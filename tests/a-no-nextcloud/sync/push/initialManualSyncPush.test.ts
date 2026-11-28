// Integration-only contract: the independent first-sync policy also guards the fork's Push paths.
import { buildOversizeWorld } from '../../support/oversizeWorld';

const world = () => buildOversizeWorld({ manualInitialSync: true,
  local: [['Draft.md', 'local draft']], remote: [['Remote.md', 'remote note']] });

test.each(['push', 'watch recovery', 'targeted push'])('%s cannot bypass the initial manual sync gate', async (kind) => {
  const w = await world();
  if (kind === 'push') await expect(w.engine.syncForClientPush()).resolves.toBe(false);
  else if (kind === 'watch recovery') await expect(w.engine.syncForWatchRecovery()).resolves.toBe(false);
  else {
    w.stateDB.setFile({ path: 'Remote.md', localHash: 'old', remoteId: 'old', idType: 'etag',
      remoteFileId: 'remote-note', size: 11, mtime: 1, isConflicted: false });
    await expect(w.engine.reconcileRemoteFileIds({ fileIds: ['remote-note'], rootFileId: null })).resolves.toBe('busy');
  }
  for (const fn of [w.client.getFiles, w.client.statFile, w.client.uploadFile, w.client.downloadFile, w.client.deleteFile]) {
    expect(fn).not.toHaveBeenCalled();
  }
  expect(w.vault.get('Draft.md')!.body).toBe('local draft');
  expect(w.remote.get('Remote.md')!.body).toBe('remote note');
  expect(w.stateDB.isInitialSyncPending()).toBe(true);
  await w.stateDB.flush();
});

test('the periodic timer stays paused until a manual sync, then resumes its existing schedule', async () => {
  jest.useFakeTimers();
  const w = await world();
  try {
    w.engine.startAutoSync(1);
    await jest.advanceTimersByTimeAsync(180_001);
    expect(w.client.getFiles).not.toHaveBeenCalled();
    await w.manual();
    expect(w.stateDB.isInitialSyncPending()).toBe(false);
    w.client.getFiles.mockClear();
    await jest.advanceTimersByTimeAsync(60_001);
    expect(w.client.getFiles).toHaveBeenCalled();
  } finally {
    w.engine.stopAutoSync();
    await w.stateDB.flush();
    jest.useRealTimers();
  }
});
