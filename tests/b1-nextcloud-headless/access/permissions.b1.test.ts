import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { makeClient } from '../support/clientFactory';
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
      expect(restarted.vault.readLocal(file)).toBe('Kept locally\n');
      await setRights('clear');
      await restarted.engine.syncManual({ manual: true, refreshRemote: true });
      expect(restarted.engine.pathAccess.unavailable(file)).toBe(false);
    } finally {
      network.restore();
      await setRights('clear').catch(() => undefined);
      await owner.deleteCollection(folder).catch(() => undefined);
    }
  });
});
