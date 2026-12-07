import { NetworkError } from '../../../src/types';
import { describeLive } from '../support/env';
import { makeDevice, restartDevice } from '../support/engineDevice';
import { textBuf } from '../support/helpers';
import { cleanupWorkspace } from '../support/isolation';
import { recordRequests } from '../support/requestRecorder';
import { setupWorkspace } from '../support/workspace';

describeLive('Recovery of an already deleted folder move against Nextcloud', getEnv => {
  it('leaves the remote note and persisted checkpoint intact when the Watch owner changes during cleanup', async () => {
    const env = getEnv();
    const { client: writer, ws } = await setupWorkspace(env);
    try {
      await writer.uploadFile('Source/test.md', textBuf('folder content'));
      await writer.uploadFile('Peer.md', textBuf('keep these bytes'));
      const id = (await writer.statFile('Peer.md'))?.fileId;
      const d = makeDevice(env, ws.remoteBase, 'retired-watch');
      await d.sync();
      const checkpoint = d.stateDB.getLastSyncTime();
      d.engine.rememberFolderRename('Source', 'Target');
      await d.engine.flushState();
      let entered!: () => void, release!: () => void;
      const checking = new Promise<void>(resolve => { entered = resolve; });
      const resume = new Promise<void>(resolve => { release = resolve; });
      jest.spyOn(d.client, 'inspectDirectory').mockImplementationOnce(async () => {
        entered();
        await resume;
        throw new NetworkError(403, '', 'PROPFIND');
      });
      const cleanup = d.engine.forgetDeletedFolderMove(d.stateDB.getPendingFolderMoves()[0]);
      const refused = expect(cleanup).rejects.toThrow();
      await checking;
      await d.vault.adapter.remove('Peer.md');
      let owner = d.engine;
      const watch = d.engine.syncForWatchRecovery(true, () => owner === d.engine);
      d.engine.requestStop();
      const replacement = await restartDevice(env, ws.remoteBase, d);
      owner = replacement.engine;
      const recorder = recordRequests();
      try {
        release();
        await refused;
        const recovered = await watch;
        expect(recorder.requests).toEqual([]);
        expect(recovered).toBe(false);
      } finally {
        recorder.restore();
      }
      const reloaded = await restartDevice(env, ws.remoteBase, replacement);
      expect([d, replacement, reloaded].map(device => device.stateDB.getLastSyncTime())).toEqual(Array(3).fill(checkpoint));
      expect((await writer.statFile('Peer.md'))?.fileId).toBe(id);
      expect(await writer.downloadFile('Peer.md')).toEqual(textBuf('keep these bytes'));
    } finally {
      await cleanupWorkspace(writer, ws);
    }
  });

  it('forgets only a deleted move and does not recreate or delete anything after restart and sync', async () => {
    const env = getEnv();
    const { client: writer, ws } = await setupWorkspace(env);
    try {
      await writer.uploadFile('Source/note.md', textBuf('test note'));
      await writer.uploadFile('Keep.md', textBuf('unrelated note'));
      const keepId = (await writer.statFile('Keep.md'))?.fileId;
      const device = makeDevice(env, ws.remoteBase, 'deleted-move-recovery', { permissionAware: true });
      await device.sync();
      device.vault.seedFolder('Target');
      await device.vault.adapter.rename('Source/note.md', 'Target/note.md');
      device.vault.deleteLocalTree('Source');
      device.engine.rememberFolderRename('Source', 'Target');
      jest.spyOn(device.client, 'moveTrackedFolder').mockRejectedValueOnce(new NetworkError(403, 'test denial', 'MOVE'));
      await device.sync();
      expect(device.stateDB.getPendingFolderMoves()).toEqual([expect.objectContaining({ issue: 'protected' })]);
      expect(device.engine.getStatusReport().permissionIssues).toEqual([]);

      device.vault.deleteLocalTree('Target');
      device.engine.rememberFolderDeletion('Target');
      await writer.deleteFile('Source', '');
      await device.sync();
      expect(device.stateDB.getPendingFolderMoves()).toEqual([expect.objectContaining({ issue: 'conflict' })]);
      const selected = device.stateDB.getPendingFolderMoves()[0];
      const recorder = recordRequests();
      try {
        await device.engine.forgetDeletedFolderMove(selected);
        expect(recorder.requests.length).toBeGreaterThan(0);
        expect(recorder.requests.every(request => request.method === 'PROPFIND')).toBe(true);
        expect(device.engine.getStatusReport().pendingFolderMoves).toEqual([]);
        expect(device.engine.getStatusReport().permissionIssues).toEqual([]);
        expect(device.engine.getStatusReport().summary?.errorCount).toBe(0);
        expect(device.stateDB.getFile('Keep.md')?.remoteFileId).toBe(keepId);
        await device.engine.flushState();

        const restarted = await restartDevice(env, ws.remoteBase, device);
        recorder.clear();
        await restarted.sync();
        await restarted.sync();
        expect(restarted.engine.getStatusReport().pendingFolderMoves).toEqual([]);
        expect(restarted.engine.getStatusReport().summary?.errorCount).toBe(0);
        expect(restarted.vault.folderExists('Source')).toBe(false);
        expect(restarted.vault.folderExists('Target')).toBe(false);
        expect(restarted.vault.readLocal('Keep.md')).toBe('unrelated note');
        expect(recorder.requests.filter(request => ['PUT', 'MOVE', 'DELETE', 'MKCOL'].includes(request.method))).toEqual([]);
        expect(await writer.statFolderMovePath('Source')).toBeNull();
        expect(await writer.statFolderMovePath('Target')).toBeNull();
        expect((await writer.statFile('Keep.md'))?.fileId).toBe(keepId);
      } finally {
        recorder.restore();
      }
    } finally {
      await cleanupWorkspace(writer, ws);
    }
  });
});
