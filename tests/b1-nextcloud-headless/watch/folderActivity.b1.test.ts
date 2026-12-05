import { describeLive } from '../support/env';
import { makeDevice, restartDevice } from '../support/engineDevice';
import { cleanupWorkspace } from '../support/isolation';
import { setupWorkspace } from '../support/workspace';

describeLive('Folder activity against Nextcloud', getEnv => {
  it('persists one Watch entry for an empty folder and records a remote folder on the receiving device', async () => {
    const env = getEnv();
    const { client: writer, ws } = await setupWorkspace(env);
    const device = makeDevice(env, ws.remoteBase, 'folder-activity', { recordActivity: true });

    try {
      await device.sync();
      device.vault.seedFolder('Empty');
      expect(await device.engine.createSingleFolderForMobileWatch('Empty')).toBe(true);
      expect(await writer.isRemoteDirEmpty('Empty')).toBe(true);

      const restarted = await restartDevice(env, ws.remoteBase, device);
      // Replaying the event against a known collection must not add another success.
      await restarted.engine.createSingleFolderForMobileWatch('Empty');
      await writer.createDirectory('From Nextcloud');
      restarted.vault.seedFolder('Created by full sync');
      await restarted.sync();
      await restarted.sync();

      const entries = restarted.engine.getStatusReport().history;
      expect(entries.filter(entry => entry.folderAction === 'created')).toHaveLength(3);
      expect(entries).toEqual(expect.arrayContaining([
        expect.objectContaining({ folderAction: 'created', path: 'Empty', op: 'uploaded' }),
        expect.objectContaining({ folderAction: 'created', path: 'Created by full sync', op: 'uploaded' }),
        expect.objectContaining({ folderAction: 'created', path: 'From Nextcloud', op: 'downloaded' }),
      ]));
      expect(restarted.vault.folderExists('From Nextcloud')).toBe(true);
    } finally {
      await cleanupWorkspace(writer, ws);
    }
  });
});
