import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { authHeaderOf, makeClient } from '../support/clientFactory';
import { makeDevice, restartDevice } from '../support/engineDevice';
import { describeLive, requireUser2 } from '../support/env';
import { decodeBuf, textBuf } from '../support/helpers';
import { recordRequests } from '../support/requestRecorder';

// The lab runner supplies a local OCC wrapper scoped to a disposable server and its ACL-enabled mount.
const acl = process.env.NEXTCLOUD_TEST_ACL_COMMAND;
const root = process.env.NEXTCLOUD_TEST_ACL_VAULT;
const mount = process.env.NEXTCLOUD_TEST_ACL_MOUNT;
const run = promisify(execFile);

describeLive('Nextcloud access with a real Team Folder and two accounts', getEnv => {
  const liveIt = acl && root && mount ? it : it.skip;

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
    const device = makeDevice(viewerEnv, root!, leaf);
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

  liveIt('syncs an incoming read-only file and holds its local copy after the share is removed', async () => {
    const ownerEnv = getEnv();
    const peer = requireUser2(ownerEnv);
    const viewerEnv = { serverUrl: peer.serverUrl, username: peer.username, appPassword: peer.password, syncFolder: '' };
    const owner = makeClient(ownerEnv, root!);
    const receiver = makeClient(viewerEnv, '');
    const file = 'share-access-' + Date.now() + '.md';
    const shares = new URL('/ocs/v2.php/apps/files_sharing/api/v1/shares', ownerEnv.serverUrl).href;
    const headers = { Authorization: authHeaderOf(ownerEnv), 'OCS-APIRequest': 'true', 'Content-Type': 'application/x-www-form-urlencoded' };
    let shareId: string | undefined;
    try {
      await owner.uploadFile(file, textBuf('Shared read-only\n'));
      const response = await fetch(shares + '?format=json', { method: 'POST', headers, body: new URLSearchParams({
        path: '/' + root! + '/' + file, shareType: '0', shareWith: peer.username, permissions: '1',
      }) });
      const result = await response.json() as { ocs: { data?: { id?: string } } };
      shareId = result.ocs.data?.id;
      expect(shareId).toBeDefined();
      await receiver.moveFile(file, root! + '/' + file);
      const device = makeDevice(viewerEnv, root!, file);
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(device.engine.pathAccess.node(file)?.mountRoot).toBe(true);
      expect(device.engine.pathAccess.denial('rename', file, 'Different.md')).toMatchObject({ reason: 'mount' });
      expect(device.engine.pathAccess.readOnly(file)).toBe(true);
      expect((await owner.statFile(file, true))?.permissions).toContain('W');
      expect(device.vault.readLocal(file)).toBe('Shared read-only\n');
      await owner.uploadFile(file, textBuf('Owner update\n'));
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(device.vault.readLocal(file)).toBe('Owner update\n');
      expect((await fetch(shares + '/' + shareId, { method: 'DELETE', headers })).ok).toBe(true);
      shareId = undefined;
      await device.engine.syncManual({ manual: true, refreshRemote: true });
      expect(device.engine.pathAccess.unavailable(file)).toBe(true);
      expect(device.vault.readLocal(file)).toBe('Owner update\n');
    } finally {
      if (shareId) await fetch(shares + '/' + shareId, { method: 'DELETE', headers }).catch(() => undefined);
      const original = await owner.statFile(file).catch(() => null);
      if (original?.fileId) await owner.deleteFile(file, original.fileId).catch(() => undefined);
    }
  });
});
