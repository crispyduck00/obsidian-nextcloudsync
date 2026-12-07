import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { authHeaderOf, makeClient } from '../support/clientFactory';
import { makeDevice, restartDevice } from '../support/engineDevice';
import type { Device } from '../support/engineDevice';
import { describeLive, requireUser2 } from '../support/env';
import type { LiveEnv } from '../support/env';
import { decodeBuf, textBuf } from '../support/helpers';
import { recordRequests } from '../support/requestRecorder';
import { waitForSharedFile } from '../support/share';

// The lab runner supplies a local OCC wrapper scoped to a disposable server and its ACL-enabled mount.
const acl = process.env.NEXTCLOUD_TEST_ACL_COMMAND;
const root = process.env.NEXTCLOUD_TEST_ACL_VAULT;
const mount = process.env.NEXTCLOUD_TEST_ACL_MOUNT;
const run = promisify(execFile);

function viewerOf(owner: LiveEnv): LiveEnv {
  const peer = requireUser2(owner);
  return { serverUrl: peer.serverUrl, username: peer.username, appPassword: peer.password, syncFolder: '' };
}

function sharesOf(owner: LiveEnv) {
  const url = new URL('/ocs/v2.php/apps/files_sharing/api/v1/shares', owner.serverUrl).href;
  const headers = { Authorization: authHeaderOf(owner), 'OCS-APIRequest': 'true', 'Content-Type': 'application/x-www-form-urlencoded' };
  return {
    async add(path: string, username: string): Promise<string> {
      const response = await fetch(url + '?format=json', { method: 'POST', headers, body: new URLSearchParams({
        path, shareType: '0', shareWith: username, permissions: '1',
      }) });
      const result = await response.json() as { ocs: { data?: { id?: string } } };
      const id = result.ocs.data?.id;
      if (!id) throw new Error('Nextcloud did not create the test share.');
      return id;
    },
    remove: (id: string) => fetch(url + '/' + id, { method: 'DELETE', headers }),
  };
}

async function restartWithRc25Index(env: LiveEnv, remoteBase: string, device: Device): Promise<Device> {
  await device.stateDB.flush();
  const state = device.stateDB.snapshot();
  delete state.pathAccess;
  const stateFile = `.obsidian/plugins/nextcloud-sync/state-${device.settings.deviceId}.json`;
  await device.vault.adapter.write(stateFile, JSON.stringify(state));
  return restartDevice(env, remoteBase, device);
}

describeLive('Nextcloud access with a real Team Folder and two accounts', getEnv => {
  const liveIt = acl && root && mount ? it : it.skip;
  const personalIt = root ? it : it.skip;

  liveIt('keeps a same-stat local edit made while Mirror downloads a read-only Group Folder file', async () => {
    const ownerEnv = getEnv();
    const viewerEnv = viewerOf(ownerEnv);
    const owner = makeClient(ownerEnv, root!);
    const leaf = `acl-mirror-race-${Date.now()}`;
    const folder = `${mount}/${leaf}`;
    const file = folder + '/Note.md';
    const device = makeDevice(viewerEnv, root!, leaf, { permissionAware: true });
    const setRights = (...rights: string[]) => run(acl!, [`${leaf}/Note.md`, viewerEnv.username, ...rights]);
    const download = device.client.downloadFile.bind(device.client);
    const hook = jest.spyOn(device.client, 'downloadFile');
    try {
      await owner.uploadFile(file, textBuf('base'));
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      const base = device.stateDB.getFile(file)!;
      const local = (await device.vault.adapter.stat(file))!;
      await setRights('-write', '-delete');
      await owner.uploadFile(file, textBuf('next'));
      const plan = await device.engine.planRemoteMirror();
      expect(plan.downloads.some(entry => entry.path === file)).toBe(true);

      hook.mockImplementation(async (path, etag) => {
        const data = await download(path, etag);
        if (path === file) await device.vault.adapter.write(file, 'edit', { mtime: local.mtime });
        return data;
      });
      await device.engine.applyRemoteMirror(plan);
      expect(device.vault.readLocal(file)).toBe('edit');
      expect(device.stateDB.getFile(file)?.localHash).toBe(base.localHash);
      expect(decodeBuf(await owner.downloadFile(file))).toBe('next');
    } finally {
      hook.mockRestore();
      await setRights('clear').catch(() => undefined);
      await owner.deleteCollection(folder).catch(() => undefined);
    }
  });

  liveIt('refreshes permissions independently of revisions, keeps a draft through restart and handles rights recovery', async () => {
    const ownerEnv = getEnv();
    const peer = requireUser2(ownerEnv);
    const viewerEnv = { serverUrl: peer.serverUrl, username: peer.username, appPassword: peer.password, syncFolder: '' };
    const owner = makeClient(ownerEnv, root!);
    const reader = makeClient(viewerEnv, root!);
    const leaf = `acl-test-${Date.now()}`;
    const folder = `${mount}/${leaf}`;
    const file = folder + '/Mixed.md';
    const sibling = folder + '/Allowed.md';
    const copies = leaf + '-copies';
    const setRights = async (...rights: string[]) => run(acl!, [`${leaf}/Mixed.md`, peer.username, ...rights]);
    const network = recordRequests();
    const device = makeDevice(viewerEnv, root!, leaf, { permissionAware: true });
    try {
      await owner.uploadFile(file, textBuf('Original\n'));
      await owner.uploadFile(sibling, textBuf('Writable\n'));
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(device.engine.pathAccess.node(mount!)?.mountRoot).toBe(true);
      expect(device.engine.pathAccess.denial('delete', mount!)).toMatchObject({ reason: 'mount' });
      expect(device.engine.pathAccess.denial('create-file', sibling)).toBeUndefined();
      expect(device.vault.readLocal(file)).toBe('Original\n');
      const original = await reader.statFile(file, true);
      expect(original?.permissions).toContain('W');

      await setRights('-write', '-delete', '-share');
      const readOnly = await reader.statFile(file, true);
      expect(readOnly?.etag).toBe(original?.etag);
      expect(readOnly?.permissions).toContain('G');
      expect(readOnly?.permissions).not.toContain('W');
      await device.vault.adapter.write(file, 'Kept locally\n');
      await device.vault.adapter.write(sibling, 'Allowed change\n');
      network.clear();
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      const requests = network.requests.slice();
      expect(requests.some(req => req.method === 'PUT' && decodeURI(req.url).endsWith('/' + file))).toBe(false);
      expect(requests.filter(req => req.method === 'PROPFIND' && req.depth === '0' && decodeURI(req.url).endsWith('/' + file))).toHaveLength(0);
      expect(device.engine.pathAccess.readOnly(file)).toBe(true);
      expect(device.engine.pathAccess.readOnly(sibling)).toBe(false);
      expect(device.engine.getStatusReport().permissionIssues).toEqual([
        expect.objectContaining({ path: file, action: 'update', reason: 'read-only' }),
      ]);
      expect(decodeBuf(await owner.downloadFile(file))).toBe('Original\n');
      expect(decodeBuf(await owner.downloadFile(sibling))).toBe('Allowed change\n');

      const restarted = await restartDevice(viewerEnv, root!, device);
      expect(restarted.engine.pathAccess.readOnly(file)).toBe(true);
      expect(restarted.engine.pathAccess.issue(file)).toBeDefined();
      await restarted.engine.syncManual({ manual: true, refreshRemote: true });
      expect(restarted.vault.readLocal(file)).toBe('Kept locally\n');

      await reader.createDirectory(copies);
      restarted.vault.seedFolder(copies);
      await restarted.vault.adapter.write(copies + '/Mixed (local draft).md', 'Existing copy\n');
      const saved = await restarted.engine.copyPermissionDraft(file, copies);
      expect(saved).toBe(copies + '/Mixed (local draft 2).md');
      expect(restarted.vault.readLocal(saved)).toBe('Kept locally\n');
      expect(restarted.vault.readLocal(copies + '/Mixed (local draft).md')).toBe('Existing copy\n');
      await restarted.engine.discardPermissionDraft(restarted.engine.pathAccess.issue(file)!);
      expect(restarted.vault.readLocal(file)).toBe('Original\n');
      expect(restarted.engine.pathAccess.issue(file)).toBeUndefined();
      expect(restarted.vault.readLocal(saved)).toBe('Kept locally\n');

      await restarted.vault.adapter.write(file, 'Kept locally\n');
      await restarted.engine.syncManual({ manual: true, refreshRemote: true });
      await setRights('clear');
      await restarted.engine.retryPermissionIssue(restarted.engine.pathAccess.issue(file)!);
      expect(restarted.engine.getStatusReport().permissionIssues).toEqual([]);
      expect(decodeBuf(await owner.downloadFile(file))).toBe('Kept locally\n');

      // Lose visibility of a previously writable file. Mirror retains the local copy and its base.
      await setRights('-read');
      await restarted.engine.syncManual({ manual: true, refreshRemote: true });
      expect(restarted.engine.pathAccess.unavailable(file)).toBe(true);
      const plan = await restarted.engine.planRemoteMirror();
      expect(plan.ok).toBe(true);
      expect(plan.deleteFiles).not.toContain(file);
      await restarted.engine.applyRemoteMirror(plan);
      expect(restarted.vault.readLocal(file)).toBe('Kept locally\n');
      expect(restarted.stateDB.getFile(file)?.remoteFileId).toBe(original?.fileId);
      await setRights('clear');
      await restarted.engine.syncManual({ manual: true, refreshRemote: true });
      expect(restarted.engine.pathAccess.unavailable(file)).toBe(false);
    } finally {
      network.restore();
      await setRights('clear').catch(() => undefined);
      await owner.deleteCollection(folder).catch(() => undefined);
      await reader.deleteCollection(copies).catch(() => undefined);
    }
  });

  liveIt.each([
    ['an index with permission metadata', false],
    ['a regular index without permission metadata', true],
  ] as const)('holds a local read-only share after the share is removed while still on %s', async (_label, upgradeFromRc25) => {
    const ownerEnv = getEnv();
    const viewerEnv = viewerOf(ownerEnv);
    const owner = makeClient(ownerEnv, root!);
    const receiver = makeClient(viewerEnv, '');
    const file = 'share-access-' + Date.now() + '.md';
    const shares = sharesOf(ownerEnv);
    let shareId: string | undefined;
    try {
      await owner.uploadFile(file, textBuf('Shared read-only\n'));
      shareId = await shares.add('/' + root! + '/' + file, viewerEnv.username);
      await receiver.moveFile(file, root! + '/' + file);
      const device = makeDevice(viewerEnv, root!, file, { permissionAware: true });
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(device.engine.pathAccess.node(file)?.mountRoot).toBe(true);
      expect(device.engine.pathAccess.denial('rename', file, 'Different.md')).toMatchObject({ reason: 'mount' });
      expect(device.engine.pathAccess.readOnly(file)).toBe(true);
      expect((await owner.statFile(file, true))?.permissions).toContain('W');
      expect(device.vault.readLocal(file)).toBe('Shared read-only\n');
      await owner.uploadFile(file, textBuf('Owner update\n'));
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(device.vault.readLocal(file)).toBe('Owner update\n');
      expect((await shares.remove(shareId)).ok).toBe(true);
      shareId = undefined;
      const active = upgradeFromRc25 ? await restartWithRc25Index(viewerEnv, root!, device) : device;
      if (upgradeFromRc25) expect(active.engine.pathAccess.node(file)).toBeUndefined();
      await active.engine.syncManual({ manual: true, refreshRemote: true });
      expect(active.vault.readLocal(file)).toBe('Owner update\n');
      expect(active.engine.pathAccess.unavailable(file)).toBe(true);
    } finally {
      if (shareId) await shares.remove(shareId).catch(() => undefined);
      const original = await owner.statFile(file).catch(() => null);
      if (original?.fileId) await owner.deleteFile(file, original.fileId).catch(() => undefined);
    }
  });

  liveIt('keeps the previous file when a different share appears at its path before the RC25 index is upgraded', async () => {
    const ownerEnv = getEnv();
    const viewerEnv = viewerOf(ownerEnv);
    const owner = makeClient(ownerEnv, root!);
    const viewer = makeClient(viewerEnv, root!);
    const incoming = makeClient(viewerEnv, '');
    const shares = sharesOf(ownerEnv);
    const file = 'share-replacement-' + Date.now() + '.md';
    let shareId: string | undefined;
    try {
      await viewer.uploadFile(file, textBuf('Original private work\n'));
      await owner.uploadFile(file, textBuf('Different file\n'));
      const device = makeDevice(viewerEnv, root!, file, { permissionAware: true });
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      const priorId = device.stateDB.getFile(file)!.remoteFileId!;
      expect(device.vault.readLocal(file)).toBe('Original private work\n');
      await viewer.deleteFile(file, priorId);
      shareId = await shares.add('/' + root! + '/' + file, viewerEnv.username);
      await incoming.moveFile(file, root! + '/' + file);
      expect((await viewer.statFile(file, true))?.fileId).not.toBe(priorId);

      const restarted = await restartWithRc25Index(viewerEnv, root!, device);
      expect(restarted.engine.pathAccess.node(file)).toBeUndefined();
      await restarted.engine.syncManual({ manual: true, refreshRemote: true });
      expect(restarted.engine.pathAccess.unavailable(file)).toBe(true);
      expect(restarted.stateDB.getFile(file)?.remoteFileId).toBe(priorId);
      expect(restarted.vault.readLocal(file)).toBe('Original private work\n');
      const plan = await restarted.engine.planRemoteMirror();
      await restarted.engine.applyRemoteMirror(plan);
      expect(restarted.vault.readLocal(file)).toBe('Original private work\n');
    } finally {
      if (shareId) await shares.remove(shareId).catch(() => undefined);
      const original = await owner.statFile(file).catch(() => null);
      if (original?.fileId) await owner.deleteFile(file, original.fileId).catch(() => undefined);
    }
  });

  personalIt('keeps the local copy when a revoked share is replaced by a writable file before upgrade', async () => {
    const ownerEnv = getEnv();
    const viewerEnv = viewerOf(ownerEnv);
    const owner = makeClient(ownerEnv, root!);
    const viewer = makeClient(viewerEnv, root!);
    const incoming = makeClient(viewerEnv, '');
    const shares = sharesOf(ownerEnv);
    const file = 'former-share-' + Date.now() + '.md';
    let shareId: string | undefined;
    try {
      await owner.createVaultRoot();
      await viewer.createVaultRoot();
      await owner.uploadFile(file, textBuf('Original shared note\n'));
      shareId = await shares.add('/' + root! + '/' + file, viewerEnv.username);
      await incoming.moveFile(file, root! + '/' + file);
      const device = makeDevice(viewerEnv, root!, file, { permissionAware: true });
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      const priorId = device.stateDB.getFile(file)!.remoteFileId!;
      expect(device.engine.pathAccess.readOnly(file)).toBe(true);

      expect((await shares.remove(shareId)).ok).toBe(true);
      shareId = undefined;
      await viewer.uploadFile(file, textBuf('A new private note\n'));
      const current = await viewer.statFile(file, true);
      expect(current?.permissions).toContain('W');
      expect(current?.fileId).not.toBe(priorId);

      const upgraded = await restartWithRc25Index(viewerEnv, root!, device);
      await upgraded.engine.syncManual({ manual: true, refreshRemote: true });
      expect(upgraded.vault.readLocal(file)).toBe('Original shared note\n');
      expect(upgraded.stateDB.getFile(file)?.remoteFileId).toBe(priorId);
      expect(upgraded.engine.pathAccess.unavailable(file)).toBe(true);

      const plan = await upgraded.engine.planRemoteMirror();
      expect(plan.downloads.some(entry => entry.path === file)).toBe(false);
      await upgraded.engine.applyRemoteMirror(plan);
      expect(upgraded.vault.readLocal(file)).toBe('Original shared note\n');
      expect(decodeBuf(await viewer.downloadFile(file))).toBe('A new private note\n');
    } finally {
      if (shareId) await shares.remove(shareId).catch(() => undefined);
      const original = await owner.statFile(file).catch(() => null);
      if (original?.fileId) await owner.deleteFile(file, original.fileId).catch(() => undefined);
      const replacement = await viewer.statFile(file).catch(() => null);
      if (replacement?.fileId) await viewer.deleteFile(file, replacement.fileId).catch(() => undefined);
    }
  });

  personalIt('keeps a local draft when its path is occupied by a newly visible server directory', async () => {
    const ownerEnv = getEnv();
    const viewerEnv = viewerOf(ownerEnv);
    const owner = makeClient(ownerEnv, root!);
    const shares = sharesOf(ownerEnv);
    const folder = 'draft-namespace-' + Date.now();
    const file = 'Draft.md';
    let shareId: string | undefined;
    try {
      await owner.createVaultRoot();
      await owner.uploadFile(`${folder}/Shared.md`, textBuf('Shared read-only\n'));
      shareId = await shares.add('/' + root! + '/' + folder, viewerEnv.username);
      await waitForSharedFile(viewerEnv, folder, 'Shared.md');
      const reader = makeClient(viewerEnv, folder);
      const device = makeDevice(viewerEnv, folder, folder, { permissionAware: true });
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      await device.vault.adapter.write(file, 'Unsynced draft\n');
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      const issue = device.engine.pathAccess.issue(file);
      expect(issue).toMatchObject({ action: 'create-file', reason: 'read-only' });

      await owner.createDirectory(`${folder}/${file}`);
      expect(await reader.inspectDirectory(file)).not.toBeNull();
      const outcome = await device.engine.discardPermissionDraft(issue!).catch(error => error as unknown);
      expect(device.vault.readLocal(file)).toBe('Unsynced draft\n');
      expect(device.vault.isTrashed(file)).toBe(false);
      expect(device.engine.pathAccess.issue(file)).toBe(issue);
      expect(outcome).toBeInstanceOf(Error);
    } finally {
      if (shareId) await shares.remove(shareId).catch(() => undefined);
      await owner.deleteCollection(folder).catch(() => undefined);
    }
  });

  liveIt('keeps an unsynced draft through Mirror and lets an explicit trash action remove it', async () => {
    const ownerEnv = getEnv();
    const viewerEnv = viewerOf(ownerEnv);
    const owner = makeClient(ownerEnv, root!);
    const leaf = 'acl-mirror-' + Date.now();
    const folder = `${mount}/${leaf}`;
    const draft = folder + '/Local.md';
    const writable = folder + '/Nested/Editable.md';
    const device = makeDevice(viewerEnv, root!, leaf, { permissionAware: true });
    try {
      await owner.uploadFile(writable, textBuf('Visible to the viewer\n'));
      await run(acl!, [leaf, viewerEnv.username, '-create', '-write', '-delete']);
      await device.vault.adapter.write(draft, 'Unsynced local draft\n');

      await device.engine.abortAndWait();
      const plan = await device.engine.planRemoteMirror();
      expect(plan.ok).toBe(true);
      expect(plan.deleteFiles).not.toContain(draft);
      expect(device.engine.pathAccess.readOnly(writable)).toBe(true);
      await run(acl!, [leaf + '/Nested/Editable.md', viewerEnv.username, '+write']);
      await device.engine.applyRemoteMirror(plan);
      expect(device.vault.readLocal(draft)).toBe('Unsynced local draft\n');
      expect(device.engine.pathAccess.readOnly(writable)).toBe(false);
      const restarted = await restartDevice(viewerEnv, root!, device);
      expect(restarted.engine.pathAccess.denial('create-file', draft)).toMatchObject({ reason: 'read-only' });
      expect(restarted.engine.pathAccess.readOnly(writable)).toBe(false);
      await device.vault.adapter.write(writable, 'Nested edit from viewer\n');
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(decodeBuf(await owner.downloadFile(writable))).toBe('Nested edit from viewer\n');
      expect(await owner.statFile(draft)).toBeNull();
      const issue = device.engine.pathAccess.issue(draft);
      expect(issue).toMatchObject({ action: 'create-file', reason: 'read-only' });
      await device.engine.discardPermissionDraft(issue!);
      expect(device.vault.readLocal(draft)).toBeNull();
      expect(device.vault.isTrashed(draft)).toBe(true);
      expect(device.engine.pathAccess.issue(draft)).toBeUndefined();
    } finally {
      await run(acl!, [leaf + '/Nested/Editable.md', viewerEnv.username, 'clear']).catch(() => undefined);
      await run(acl!, [leaf, viewerEnv.username, 'clear']).catch(() => undefined);
      await owner.deleteCollection(folder).catch(() => undefined);
    }
  });

  liveIt('allows content writes when the vault root itself is a protected Team Folder', async () => {
    const ownerEnv = getEnv();
    const viewerEnv = viewerOf(ownerEnv);
    const remoteBase = root! + '/' + mount!;
    const folder = 'acl-root-' + Date.now();
    const file = folder + '/Note.md';
    const owner = makeClient(ownerEnv, remoteBase);
    const device = makeDevice(viewerEnv, remoteBase, folder, { permissionAware: true });
    try {
      await owner.uploadFile(file, textBuf('Original\n'));
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(device.engine.pathAccess.node('')).toMatchObject({ mountRoot: true, mountType: 'group' });
      expect(device.engine.pathAccess.denial('rename', '', 'Other vault', true)).toMatchObject({ reason: 'mount' });
      expect(device.engine.pathAccess.denial('delete', '', undefined, true)).toMatchObject({ reason: 'mount' });
      expect(device.vault.readLocal(file)).toBe('Original\n');
      await device.vault.adapter.write(file, 'Edited from the Team Folder vault\n');
      await device.vault.adapter.write(folder + '/New.md', 'New note\n');
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(decodeBuf(await owner.downloadFile(file))).toBe('Edited from the Team Folder vault\n');
      expect(decodeBuf(await owner.downloadFile(folder + '/New.md'))).toBe('New note\n');
    } finally { await owner.deleteCollection(folder).catch(() => undefined); }
  });

  liveIt('checks permissions once after a PUT is refused between listing and upload', async () => {
    const ownerEnv = getEnv();
    const viewerEnv = viewerOf(ownerEnv);
    const owner = makeClient(ownerEnv, root!);
    const leaf = 'acl-race-' + Date.now();
    const folder = `${mount}/${leaf}`;
    const file = folder + '/Note.md';
    const device = makeDevice(viewerEnv, root!, leaf, { permissionAware: true });
    const requests = recordRequests();
    try {
      await owner.uploadFile(file, textBuf('Server version\n'));
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(device.engine.pathAccess.readOnly(file)).toBe(false);
      await device.vault.adapter.write(file, 'Kept after the rejected PUT\n');
      const upload = device.client.uploadFile.bind(device.client);
      const put = jest.spyOn(device.client, 'uploadFile').mockImplementationOnce(async (...args) => {
        await run(acl!, [leaf + '/Note.md', viewerEnv.username, '-write', '-delete']);
        return upload(...args);
      });
      requests.clear();
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(put).toHaveBeenCalledTimes(1);
      expect(requests.requests.some(req => req.method === 'PUT' && decodeURI(req.url).endsWith('/' + file))).toBe(true);
      expect(requests.requests.some(req => req.method === 'PROPFIND' && req.depth === '0' && decodeURI(req.url).endsWith('/' + file))).toBe(true);
      expect(device.engine.pathAccess.issue(file)).toMatchObject({ action: 'update', reason: 'read-only' });
      expect(device.vault.readLocal(file)).toBe('Kept after the rejected PUT\n');
      expect(decodeBuf(await owner.downloadFile(file))).toBe('Server version\n');
      put.mockClear();
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(put).not.toHaveBeenCalled();
      put.mockRestore();
    } finally {
      requests.restore();
      await run(acl!, [leaf + '/Note.md', viewerEnv.username, 'clear']).catch(() => undefined);
      await owner.deleteCollection(folder).catch(() => undefined);
    }
  });
});
