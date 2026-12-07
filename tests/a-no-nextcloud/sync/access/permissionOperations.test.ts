import { LocalAdapter } from '../../../../src/data/LocalAdapter';
import { StateDB } from '../../../../src/data/StateDB';
import { SyncEngine } from '../../../../src/sync/SyncEngine';
import type { AccessObserver } from '../../../../src/sync/access/PathAccess';
import { computeSyncScopeFingerprint } from '../../../../src/sync/plugins/scopeFingerprint';
import { DEFAULT_SETTINGS, NetworkError, type RemoteFileInfo } from '../../../../src/types';
import { sha256 } from '../../../../src/util/hash';
import { FakeVault } from '../../../b1-nextcloud-headless/support/fakeVault';

const path = 'Team/Note.md';
const pluginDir = '.obsidian/plugins/nextcloud-sync';
const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer;

async function fixture() {
  const vault = new FakeVault();
  vault.seedFolder(pluginDir);
  vault.seedLocal(path, 'base');
  const localAdapter = new LocalAdapter(vault.adapter, vault.vault);
  const stateDB = new StateDB(vault.adapter, pluginDir, 'device');
  const localHash = await sha256(bytes('base'));
  stateDB.setFile({
    path, localHash, remoteId: 'original', remoteFileId: 'note', idType: 'etag', size: 4, mtime: 1,
    isConflicted: false, remoteEtag: 'original',
  });
  let credential = 'initial';
  const onPathAccessChange = jest.fn();
  const settings = { ...DEFAULT_SETTINGS };
  const remote: RemoteFileInfo = {
    path, fileId: 'note', checksum: await sha256(bytes('next')), etag: 'current',
    size: 4, lastModified: 2, permissions: 'G',
  };
  const client = {
    statFile: jest.fn(async () => remote),
    getFiles: jest.fn(async () => [remote]),
    getDirectories: jest.fn(async () => [{ path: 'Team', fileId: 'team' }]),
    recalcChecksum: jest.fn(async () => remote.checksum),
    downloadFile: jest.fn(async (_path: string) => bytes('next')),
    uploadFile: jest.fn(async () => { throw new NetworkError(403, '', 'PUT'); }),
    observeAccess: jest.fn((_observer: AccessObserver) => undefined),
    getRootEtag: jest.fn(async () => 'same-root'),
    getSyncToken: jest.fn(async () => null),
    getChanges: jest.fn(),
    inspectDirectory: jest.fn(async () => ({ protected: false, fileId: 'root' })),
  };
  const makeEngine = (permissionAware?: boolean, gateInitialSync = false) => new SyncEngine({
    app: vault.app, settings, localAdapter, stateDB,
    isInitialSyncPending: () => gateInitialSync && stateDB.isInitialSyncPending(),
    statusBar: { setStatus: jest.fn(), setSyncComplete: jest.fn(), setProgress: jest.fn() },
    readAppPassword: () => credential,
    onPathAccessChange, permissionAware,
    webdavFactory: { createClient: async () => ({ client, features: { isNextcloud: true } }) },
    pluginDir, configDir: '.obsidian',
  } as never);
  const engine = makeEngine(true);
  engine.pathAccess.observe([{ path, fileId: 'note', directory: false, permissions: 'G' }]);
  return {
    engine, makeEngine, client, vault, stateDB, settings, localHash, onPathAccessChange,
    changeCredential: () => { credential = 'replacement'; },
    close: async () => { localAdapter.dispose(); await stateDB.flush(); },
  };
}

it('keeps the RC26 Mirror behavior with permission awareness off even when a snapshot exists', async () => {
  const { engine, makeEngine, client, stateDB, onPathAccessChange, close } = await fixture();
  try {
    const issue = { path, action: 'update', reason: 'read-only' } as const;
    engine.pathAccess.record(issue);
    const snapshot = stateDB.snapshot().pathAccess;
    onPathAccessChange.mockClear();
    const regular = makeEngine();
    const plan = await regular.planRemoteMirror();
    expect(plan.downloads.map(entry => entry.path)).toEqual([path]);
    expect((await regular.applyRemoteMirror(plan)).downloaded).toBe(1);
    expect(client.observeAccess).not.toHaveBeenCalled();
    expect(client.getFiles).toHaveBeenCalledTimes(1);
    expect(onPathAccessChange).not.toHaveBeenCalled();
    expect(stateDB.snapshot().pathAccess).toEqual(snapshot);
    expect(regular.getStatusReport().permissionIssues).toEqual([]);
    await expect(regular.discardPermissionDraft(issue)).rejects.toThrow('permission awareness is disabled');
  } finally { await close(); }
});

it('establishes permissions from a full listing despite an existing root ETag and REPORT token', async () => {
  const { engine, client, stateDB, settings, localHash, close } = await fixture();
  try {
    stateDB.setRemoteRootEtag('same-root');
    stateDB.setSyncScopeFingerprint(computeSyncScopeFingerprint(settings));
    stateDB.setSyncToken('legacy-token');
    client.getFiles.mockImplementationOnce(async () => {
      client.observeAccess.mock.calls[0]?.[0].observe([{ path, fileId: 'note', directory: false, permissions: 'G' }], '');
      return [{ ...await client.statFile(), etag: 'original', checksum: localHash }];
    });
    await engine.syncManual();
    expect(client.observeAccess).toHaveBeenCalledTimes(1);
    expect(client.getChanges).not.toHaveBeenCalled();
    expect(client.getFiles).toHaveBeenCalledTimes(1);
    expect(engine.pathAccess.readOnly(path)).toBe(true);
    expect(Object.values(stateDB.snapshot().pathAccess ?? {})[0]?.rootListed).toBe(true);
  } finally { await close(); }
});

it('downloads a shared note while keeping a local file whose first upload was refused', async () => {
  const { makeEngine, client, vault, stateDB, close } = await fixture();
  try {
    await vault.adapter.remove(path);
    stateDB.deleteFile(path);
    const localOnly = 'Local draft.md';
    vault.seedLocal(localOnly, 'Keep these bytes');
    const engine = makeEngine(true, true);
    client.getFiles.mockImplementationOnce(async () => {
      client.observeAccess.mock.calls[0]?.[0].observe([
        { path: '', fileId: 'root', directory: true, permissions: 'GCK' },
        { path, fileId: 'note', directory: false, permissions: 'G' },
      ], '');
      return [await client.statFile()];
    });

    await engine.syncManual({ manual: true });

    expect(client.uploadFile).toHaveBeenCalledTimes(1);
    expect(vault.readLocal(path)).toBe('next');
    expect(vault.readLocal(localOnly)).toBe('Keep these bytes');
    expect(engine.getLastSessionSummary()).toMatchObject({ downloadedCount: 1, errorCount: 1 });
    expect(engine.pathAccess.issue(localOnly)).toMatchObject({ action: 'create-file', reason: 'refused' });
    expect(stateDB.isInitialSyncPending()).toBe(true);
  } finally { await close(); }
});

it.each(['active', 'stopped', 'reauthenticated'])('publishes mirror permissions only for the active account (%s)', async outcome => {
  const { engine, client, stateDB, onPathAccessChange, changeCredential, close } = await fixture();
  try {
    await engine.abortAndWait();
    onPathAccessChange.mockClear();
    client.getFiles.mockImplementationOnce(async () => {
      if (outcome === 'stopped') engine.requestStop();
      if (outcome === 'reauthenticated') changeCredential();
      engine.pathAccess.observe([{ path, fileId: 'note', directory: false, permissions: 'GWDNV' }], '');
      return [await client.statFile()];
    });

    const plan = await engine.planRemoteMirror();
    expect(plan.ok).toBe(true);
    expect(Object.values(stateDB.snapshot().pathAccess ?? {})[0]?.nodes.find(node => node.path === path)?.permissions)
      .toBe(outcome === 'active' ? 'GWDNV' : 'G');
    expect(onPathAccessChange).toHaveBeenCalledTimes(outcome === 'active' ? 1 : 0);
  } finally { await close(); }
});

it('preserves a same-size, same-mtime edit made during a read-only mirror download', async () => {
  const { engine, client, vault, stateDB, localHash, close } = await fixture();
  try {
    const plan = await engine.planRemoteMirror();
    expect(plan.downloads.map(entry => entry.path)).toEqual([path]);
    const before = (await vault.adapter.stat(path))!;
    client.downloadFile.mockImplementationOnce(async () => {
      await vault.adapter.write(path, 'edit', { mtime: before.mtime });
      return bytes('next');
    });

    const result = await engine.applyRemoteMirror(plan);
    expect(vault.readLocal(path)).toBe('edit');
    expect(stateDB.getFile(path)?.localHash).toBe(localHash);
    expect(result.downloaded).toBe(0);
  } finally { await close(); }
});

it('keeps the previous sync base if a skipped read-only note changes after mirror planning', async () => {
  const { engine, client, vault, stateDB, localHash, close } = await fixture();
  try {
    client.getFiles.mockResolvedValueOnce([{ ...await client.statFile(), checksum: localHash }]);
    client.recalcChecksum.mockResolvedValueOnce(localHash);
    const plan = await engine.planRemoteMirror();
    expect(plan.skipped.map(entry => entry.path)).toEqual([path]);
    const before = (await vault.adapter.stat(path))!;
    await vault.adapter.write(path, 'edit', { mtime: before.mtime });

    await engine.applyRemoteMirror(plan);
    expect(vault.readLocal(path)).toBe('edit');
    expect(stateDB.getFile(path)?.remoteEtag).toBe('original');
    expect(stateDB.getFile(path)?.localHash).toBe(localHash);
  } finally { await close(); }
});

it('keeps the draft and issue if credentials change during its server download', async () => {
  const { engine, client, vault, stateDB, localHash, changeCredential, close } = await fixture();
  try {
    await vault.adapter.write(path, 'draft');
    const issue = { path, action: 'update', reason: 'read-only' } as const;
    engine.pathAccess.record(issue);
    client.downloadFile.mockImplementationOnce(async () => {
      changeCredential();
      return bytes('next');
    });

    await expect(engine.discardPermissionDraft(issue)).rejects.toThrow();
    expect(vault.readLocal(path)).toBe('draft');
    expect(stateDB.getFile(path)?.localHash).toBe(localHash);
    expect(engine.pathAccess.issue(path)).toBe(issue);
  } finally { await close(); }
});
