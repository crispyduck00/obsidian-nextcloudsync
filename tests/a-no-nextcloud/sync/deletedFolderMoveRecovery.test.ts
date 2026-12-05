import { StateDB } from '../../../src/data/StateDB';
import { MergeBaseStore } from '../../../src/data/MergeBaseStore';
import { CleanSideStore } from '../../../src/data/CleanSideStore';
import { SyncEngine } from '../../../src/sync/SyncEngine';
import { PendingFolderMoves } from '../../../src/sync/PendingFolderMoves';
import { DEFAULT_SETTINGS, FileState, NetworkError, PendingFolderMove } from '../../../src/types';
import { makeFakeAdapter } from '../support/fakeAdapter';
import { makeLocalAdapter, makeSummary } from '../support/engineHarness';

const source = '00 Quick/111';
const destination = '20 Workspace/111';
const sibling = '00 Quick/1112/keep.md';
const pluginDir = '.obsidian/plugins/nextcloud-sync';
const file = (path: string): FileState => ({
  path, localHash: 'body', remoteId: 'body', idType: 'sha256', size: 4, mtime: 1,
  remoteFileId: path, isConflicted: false,
});

const flushers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const flush of flushers.splice(0)) await flush(); });

async function fixture(isRemoteMirrorOpen?: () => boolean) {
  const adapter = makeFakeAdapter();
  const db = new StateDB(adapter, pluginDir, 'device');
  const bases = new MergeBaseStore(adapter, pluginDir, 'device');
  const clean = new CleanSideStore(adapter, pluginDir, 'device');
  flushers.push(async () => { await db.flush(); await bases.flush(); await clean.flush(); });
  const settings = { ...DEFAULT_SETTINGS, serverUrl: 'https://cloud.example', username: 'test', excludedFolders: [] };
  adapter._files.set(`${pluginDir}/state-device.json`, JSON.stringify({
    deviceId: 'device', lastSyncTime: 1, syncToken: null, files: {}, directories: {}, remoteRootFileId: 'root-id',
  }));
  await db.load();
  for (const path of ['00 Quick', '20 Workspace', source]) db.setDir({ path, remoteFileId: `${path}-id` });
  for (const path of [`${source}/note.md`, sibling]) {
    db.setFile(file(path));
    bases.set(path, `base:${path}`);
  }
  for (const path of [`${destination}/old.md`, sibling]) clean.set(path, {
    local: 'local', remote: 'remote', localMtime: 1, remoteMtime: 2, localSize: 5, remoteSize: 6,
  });
  db.setSyncToken('old-token');
  db.setRemoteRootEtag('old-etag');
  const localObjects = new Map<string, 'file' | 'folder'>([[pluginDir, 'folder'], ['00 Quick', 'folder'], ['20 Workspace', 'folder']]);
  const local = {
    exists: jest.fn(async (path: string) => localObjects.has(path)),
    isFolder: jest.fn(async (path: string) => localObjects.get(path) === 'folder'),
    atomicWrite: jest.fn(), atomicWriteBinary: jest.fn(), remove: jest.fn(),
  };
  const remoteObjects = new Map<string, { directoryId: string | null }>();
  const parents = new Map(['', '00 Quick', '20 Workspace'].map(path => [path, { fileId: path ? `${path}-id` : 'root-id', protected: false }]));
  const client = {
    statFolderMovePath: jest.fn(async (path: string) => remoteObjects.get(path) ?? null),
    inspectDirectory: jest.fn(async (path: string) => parents.get(path) ?? null),
    moveTrackedFolder: jest.fn(), uploadFile: jest.fn(), deleteFile: jest.fn(), createDirectory: jest.fn(),
  };
  const statusBar = { setErrorCount: jest.fn(), setConflictCount: jest.fn(), setStatus: jest.fn() };
  const engine = new SyncEngine({
    app: { vault: { getName: () => 'vault' } }, settings, stateDB: db, localAdapter: local,
    baseStore: bases, cleanSideStore: clean, pluginDir, configDir: '.obsidian', statusBar, isRemoteMirrorOpen,
    webdavFactory: { createClient: jest.fn(async () => ({ client, features: { isNextcloud: true } })) },
  } as never);
  engine.rememberFolderRename(source, destination);
  engine.rememberFolderDeletion(destination);
  await db.flush();
  const selected = db.getPendingFolderMoves()[0];
  return { adapter, db, bases, clean, engine, selected, settings, localObjects, remoteObjects, parents, client, local, statusBar };
}

function expectNoContentWrites(h: Awaited<ReturnType<typeof fixture>>): void {
  for (const method of [h.client.moveTrackedFolder, h.client.uploadFile, h.client.deleteFile, h.client.createDirectory,
    h.local.atomicWrite, h.local.atomicWriteBinary, h.local.remove]) expect(method).not.toHaveBeenCalled();
}

describe('Explicit recovery of an already deleted pending folder move', () => {
  it('respects the host Mirror guard before reading or forgetting the pending move', async () => {
    const h = await fixture(() => true);

    await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow('current sync');

    expect(h.client.statFolderMovePath).not.toHaveBeenCalled();
    expect(h.db.getPendingFolderMoves()).toEqual([h.selected]);
    expectNoContentWrites(h);
  });

  it.each(['success', 'network blocked', 'cancelled'] as const)(
    'keeps Android Watch retry ownership across cleanup (%s)', async outcome => {
      const h = await fixture();
      const path = 'other.md';
      const local = makeLocalAdapter({ [path]: 'An unrelated local edit' });
      Object.assign(h.local, { stat: local.stat, read: local.read, readBinary: local.readBinary });
      Object.assign(h.client, { statFile: jest.fn(async () => null) });
      const canUseNetwork = jest.spyOn(h.engine, 'canRunWatchSync').mockReturnValue(true);
      h.client.statFolderMovePath.mockImplementationOnce(async () => {
        expect(local.stat).not.toHaveBeenCalled();
        if (outcome === 'network blocked') {
          canUseNetwork.mockReturnValue(false);
          throw new NetworkError(403, 'Access denied', 'PROPFIND');
        }
        if (outcome === 'cancelled') h.engine.requestStop();
        return null;
      });

      // The file has entered the path lock's queue just before cleanup reserves the activity gate.
      const watch = h.engine.syncSingleFileForMobileWatch(path);
      const recovery = h.engine.forgetDeletedFolderMove(h.selected);
      if (outcome === 'success') await recovery;
      else if (outcome === 'network blocked') await expect(recovery).rejects.toMatchObject({ status: 403 });
      else await expect(recovery).rejects.toThrow('operation changed');

      expect(await watch).toBe(outcome === 'success');
      expect(h.client.uploadFile).toHaveBeenCalledTimes(outcome === 'success' ? 1 : 0);
      if (outcome === 'network blocked') {
        canUseNetwork.mockReturnValue(true);
        expect(await h.engine.syncSingleFileForMobileWatch(path)).toBe(true);
        expect(h.client.uploadFile).toHaveBeenCalledTimes(1);
      }
    },
  );

  it.each([false, true])('resumes an unrelated queued Watch edit after recovery (refused=%s)', async refused => {
    const h = await fixture();
    const path = 'other.md';
    const body = 'Edited while checking the deleted move';
    const local = makeLocalAdapter({ [path]: body });
    const uploads: string[] = [];
    Object.assign(h.local, { stat: local.stat, read: local.read, readBinary: local.readBinary });
    h.client.uploadFile.mockImplementation(async (target: string, data: ArrayBuffer) => {
      expect(target).toBe(path);
      uploads.push(new TextDecoder().decode(data));
    });
    Object.assign(h.client, { statFile: jest.fn(async () => null) });
    h.client.statFolderMovePath.mockImplementationOnce(async () => {
      await h.engine.syncSingleFile(path);
      expect(h.client.uploadFile).not.toHaveBeenCalled();
      if (refused) throw new NetworkError(403, 'Access denied', 'PROPFIND');
      return null;
    });

    const recovery = h.engine.forgetDeletedFolderMove(h.selected);
    if (refused) await expect(recovery).rejects.toMatchObject({ status: 403 });
    else await recovery;

    expect(uploads).toEqual([body]);
    expect(h.db.getPendingFolderMoves()).toEqual(refused ? [h.selected] : []);
  });

  it('keeps an all-missing move during automatic retry and restart, including hidden 404 responses', async () => {
    const h = await fixture();
    const moves = new PendingFolderMoves({
      state: h.db, local: h.local, scope: () => h.selected.scope, isExcluded: () => false,
      containsExcludedFolder: () => false, isCancelled: () => false,
      canWrite: jest.fn(), prepareTracking: jest.fn(),
    });
    await moves.retry(h.client as never);
    expect(h.db.getPendingFolderMoves()).toEqual([expect.objectContaining({ issue: 'conflict' })]);
    const restarted = new StateDB(h.adapter, pluginDir, 'device');
    await restarted.load();
    expect(restarted.getPendingFolderMoves()).toHaveLength(1);
    expectNoContentWrites(h);
  });

  it('forgets only the selected absent paths, invalidates the listing, and persists across restart', async () => {
    const h = await fixture();
    const unrelated = { ...h.selected, source: 'Elsewhere/A', destination: 'Elsewhere/B' };
    h.db.setPendingFolderMoves([h.selected, unrelated]);
    const summary = makeSummary();
    summary.errorCount = 2;
    summary.errors = [{ path: source, message: 'pending', pendingRename: true }, { path: 'other.md', message: 'unrelated error' }];
    (h.engine as unknown as { lastSummary: unknown }).lastSummary = summary;
    await h.engine.forgetDeletedFolderMove(h.selected);
    expect(h.db.getPendingFolderMoves()).toEqual([unrelated]);
    expect(h.db.getFile(`${source}/note.md`)).toBeUndefined();
    expect(h.db.getDir(source)).toBeUndefined();
    expect(h.db.getFile(sibling)).toEqual(file(sibling));
    expect(h.bases.get(`${source}/note.md`)).toBeUndefined();
    expect(h.bases.get(sibling)).toBe(`base:${sibling}`);
    expect(h.clean.get(`${destination}/old.md`)).toBeUndefined();
    expect(h.clean.get(sibling)).toBeDefined();
    expect(h.db.getSyncToken()).toBeNull();
    expect(h.db.getRemoteRootEtag()).toBeNull();
    expect(summary.errors).toEqual([{ path: 'other.md', message: 'unrelated error' }]);
    expect(summary.errorCount).toBe(1);
    const restarted = new StateDB(h.adapter, pluginDir, 'device');
    await restarted.load();
    expect(restarted.getPendingFolderMoves()).toEqual([unrelated]);
    expect(restarted.getFile(sibling)).toEqual(file(sibling));
    expectNoContentWrites(h);
  });

  it.each(['file', 'folder'] as const)('refuses a local replacement %s at either path', async kind => {
    const h = await fixture();
    h.localObjects.set(destination, kind);
    await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow('still exists');
    expect(h.db.getPendingFolderMoves()).toEqual([h.selected]);
    expect(h.db.getFile(`${source}/note.md`)).toBeDefined();
    expectNoContentWrites(h);
  });

  it('retains the move and baselines when the local plugin folder marker is unavailable', async () => {
    const h = await fixture();
    h.localObjects.delete(pluginDir);
    await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow('local vault is unavailable');
    expect(h.db.getPendingFolderMoves()).toEqual([h.selected]);
    expect(h.db.getFile(`${source}/note.md`)).toEqual(file(`${source}/note.md`));
    expectNoContentWrites(h);
  });

  it.each([source, destination])('refuses any remote object at %s, including a replacement file', async path => {
    const h = await fixture();
    h.remoteObjects.set(path, { directoryId: null });
    await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow('still exists');
    expect(h.db.getPendingFolderMoves()).toEqual([h.selected]);
    expectNoContentWrites(h);
  });

  it('also checks a distinct previously attempted destination', async () => {
    const h = await fixture();
    const selected: PendingFolderMove = { ...h.selected, attemptedDestination: '20 Workspace/old' };
    h.db.setPendingFolderMoves([selected]);
    h.remoteObjects.set('20 Workspace/old', { directoryId: 'original' });
    await expect(h.engine.forgetDeletedFolderMove(selected)).rejects.toThrow('still exists');
    expect(h.db.getPendingFolderMoves()).toEqual([selected]);
  });

  it.each(['missing', 'replacement'] as const)('refuses a %s remote parent despite missing child paths', async kind => {
    const h = await fixture();
    if (kind === 'missing') h.parents.delete('20 Workspace');
    else h.parents.set('20 Workspace', { fileId: 'replacement-id', protected: false });
    await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow('missing, inaccessible or changed');
    expect(h.db.getPendingFolderMoves()).toEqual([h.selected]);
    expectNoContentWrites(h);
  });

  it.each(['same', 'missing', 'replacement'] as const)('uses the existing folder-ID capability with %s parents when inspection is unsupported', async kind => {
    const h = await fixture();
    Object.assign(h.client, { inspectDirectory: undefined });
    h.client.statFolderMovePath.mockImplementation(async path => {
      const parent = h.parents.get(path);
      if (!parent || (path === '20 Workspace' && kind === 'missing')) return null;
      return { directoryId: path === '20 Workspace' && kind === 'replacement' ? 'replacement-id' : parent.fileId };
    });
    if (kind === 'same') {
      await h.engine.forgetDeletedFolderMove(h.selected);
      expect(h.db.getPendingFolderMoves()).toEqual([]);
    } else {
      await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow('missing, inaccessible or changed');
      expect(h.db.getPendingFolderMoves()).toEqual([h.selected]);
    }
    expectNoContentWrites(h);
  });

  it('does not fall back after an available inspection reports missing access', async () => {
    const h = await fixture();
    h.client.inspectDirectory.mockResolvedValueOnce(null);
    await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow('missing, inaccessible or changed');
    expect(h.client.statFolderMovePath).not.toHaveBeenCalled();
    expect(h.db.getPendingFolderMoves()).toEqual([h.selected]);
  });

  it.each([403, 423, 0])('retains the move after an ambiguous remote error %s', async status => {
    const h = await fixture();
    h.client.statFolderMovePath.mockRejectedValueOnce(new NetworkError(status, 'failure', 'PROPFIND'));
    await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow();
    expect(h.db.getPendingFolderMoves()).toEqual([h.selected]);
    expectNoContentWrites(h);
  });

  it.each(['account', 'intent', 'event', 'local'] as const)('rejects a late %s change during the remote probes', async change => {
    const h = await fixture();
    h.client.statFolderMovePath.mockImplementationOnce(async () => {
      if (change === 'account') h.settings.username = 'someone-else';
      if (change === 'intent') h.db.setPendingFolderMoves([{ ...h.selected, destination: 'New/target' }]);
      if (change === 'event') h.engine.observeFolderMoveRecoveryEvent(`${source}/new.md`);
      if (change === 'local') h.localObjects.set(source, 'folder');
      return null;
    });
    await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow();
    expect(h.db.getPendingFolderMoves()).toHaveLength(1);
    expect(h.db.getFile(`${source}/note.md`)).toBeDefined();
    expectNoContentWrites(h);
  });

  it('refuses an overlapping pending file rename', async () => {
    const h = await fixture();
    h.db.setPendingFileRenames([{ source: `${source}/old.md`, destination: 'Other/new.md', fileId: 'child', scope: h.selected.scope }]);
    await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow('overlaps');
    expect(h.db.getPendingFolderMoves()).toEqual([h.selected]);
    expectNoContentWrites(h);
  });

  it('restores a visible hold and its baselines if the state save fails', async () => {
    const h = await fixture();
    jest.spyOn(h.db, 'save').mockRejectedValueOnce(new Error('disk full'));
    await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow('disk full');
    expect(h.db.getPendingFolderMoves()).toEqual([h.selected]);
    expect(h.db.getFile(`${source}/note.md`)).toEqual(file(`${source}/note.md`));
    expect(h.bases.get(`${source}/note.md`)).toBe(`base:${source}/note.md`);
    const restarted = new StateDB(h.adapter, pluginDir, 'device');
    await restarted.load();
    expect(restarted.getPendingFolderMoves()).toEqual([h.selected]);
    expectNoContentWrites(h);
  });

  it('blocks a concurrent sync and allows stopping the recovery without dropping the move', async () => {
    const h = await fixture();
    h.client.statFolderMovePath.mockImplementationOnce(async () => {
      await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow('current sync');
      h.engine.requestStop();
      return null;
    });
    await expect(h.engine.forgetDeletedFolderMove(h.selected)).rejects.toThrow('operation changed');
    expect(h.db.getPendingFolderMoves()).toEqual([h.selected]);
    expectNoContentWrites(h);
  });

  it.each([
    [0, false, 'idle'], [0, true, 'conflict'], [1, false, 'error'], [1, true, 'error'],
  ] as const)('refreshes the badge with %s other errors and conflicted=%s', async (errors, conflicted, expected) => {
    const h = await fixture();
    const summary = makeSummary();
    summary.errorCount = 1 + errors;
    summary.errors = [{ path: source, message: 'pending', pendingRename: true },
      ...(errors ? [{ path: 'other.md', message: 'other error' }] : [])];
    (h.engine as unknown as { lastSummary: unknown }).lastSummary = summary;
    if (conflicted) h.db.setFile({ ...file(sibling), isConflicted: true });
    await h.engine.forgetDeletedFolderMove(h.selected);
    expect(h.statusBar.setErrorCount).toHaveBeenLastCalledWith(errors);
    expect(h.statusBar.setConflictCount).toHaveBeenLastCalledWith(conflicted ? 1 : 0);
    expect(h.statusBar.setStatus).toHaveBeenLastCalledWith(expected);
    expect(summary.completedAt).toBeNull();
  });
});
