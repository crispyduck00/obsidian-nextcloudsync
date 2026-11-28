import { StateDB } from '../../../src/data/StateDB';
import { buildOversizeWorld, CONFIG_DIR } from '../support/oversizeWorld';
import { makeStateAdapter } from '../support/engineHarness';
import { Platform } from '../support/obsidian';

const DIR = `${CONFIG_DIR}/plugins/nextcloud-sync`;
const PATH = `${DIR}/state-dev1.json`;
const CONFIG = `${CONFIG_DIR}/app.json`;
const remoteConfig = '{"attachmentFolderPath":"Attachments"}';
const freshConfig = '{}';

const world = () => buildOversizeWorld({
  manualInitialSync: true,
  local: [[CONFIG, freshConfig], ['Draft.md', 'unsent local draft']],
  remote: [[CONFIG, remoteConfig], ['Remote.md', 'remote note']],
  settings: { syncConfigFolder: true, configSync: { bookmarks: true, others: true } },
});

async function reloaded(storage: ReturnType<typeof makeStateAdapter>) {
  const db = new StateDB(storage, DIR, 'dev1');
  await db.load();
  return db;
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  Platform.isMobile = false;
  jest.restoreAllMocks();
});

describe('initial sync state', () => {
  test.each(['missing', 'corrupt'])('%s state waits for a manual choice', async (kind) => {
    const storage = makeStateAdapter();
    if (kind === 'corrupt') await storage.write(PATH, 'invalid JSON');
    expect((await reloaded(storage)).isInitialSyncPending()).toBe(true);
  });

  test.each([
    { lastSyncTime: 123, syncToken: null, directories: {} },
    { lastSyncTime: 0, syncToken: 'token', directories: {} },
    { lastSyncTime: 0, syncToken: null, directories: { Notes: { path: 'Notes', remoteFileId: '1' } } },
  ])('preserves an established legacy state: %j', async (over) => {
    const storage = makeStateAdapter();
    await storage.write(PATH, JSON.stringify({ deviceId: 'dev1', files: {}, ...over }));
    expect((await reloaded(storage)).isInitialSyncPending()).toBe(false);
  });

  test('an empty uninitialized legacy state is paused', async () => {
    const storage = makeStateAdapter();
    await storage.write(PATH, JSON.stringify({ deviceId: 'dev1', files: {}, lastSyncTime: 0, syncToken: null }));
    expect((await reloaded(storage)).isInitialSyncPending()).toBe(true);
  });

  test('confirmation survives restart, including an empty vault; reset closes the gate again', async () => {
    const storage = makeStateAdapter();
    const db = await reloaded(storage);
    await db.confirmInitialSync();
    const again = await reloaded(storage);
    expect(again.isInitialSyncPending()).toBe(false);
    await again.reset();
    expect((await reloaded(storage)).isInitialSyncPending()).toBe(true);
    await again.confirmInitialSync();
    await StateDB.resetFile(storage, DIR, 'dev1');
    expect((await reloaded(storage)).isInitialSyncPending()).toBe(true);
  });

  test('failed confirmation save leaves the gate closed', async () => {
    const storage = makeStateAdapter();
    const db = await reloaded(storage);
    jest.spyOn(storage, 'write').mockRejectedValueOnce(new Error('disk full'));
    await expect(db.confirmInitialSync()).rejects.toThrow('disk full');
    expect(db.isInitialSyncPending()).toBe(true);
  });

  test('internal server-root reseeding preserves an established approval', async () => {
    const storage = makeStateAdapter();
    const db = await reloaded(storage);
    await db.reset(false);
    expect(db.isInitialSyncPending()).toBe(true);
    await db.confirmInitialSync();
    await db.reset(false);
    expect((await reloaded(storage)).isInitialSyncPending()).toBe(false);
  });
});

describe('manual first sync', () => {
  test.each([false, true])('automatic startup and all Watch writes are paused (mobile=%s)', async (mobile) => {
    Platform.isMobile = mobile;
    const w = await world();
    w.vault.get(CONFIG)!.mtime = 99_000;
    await w.automatic();
    await w.engine.syncSingleFile('Draft.md');
    await w.engine.deleteSingleFile('Remote.md');
    await w.engine.renameSingleFile('Draft.md', 'Renamed.md');
    await w.engine.createSingleFolder('Notes');
    await w.engine.deleteSingleFolder('Notes');
    await w.engine.renameSingleFolder('Notes', 'Renamed');
    expect(w.client.getFiles).not.toHaveBeenCalled();
    for (const fn of [w.client.uploadFile, w.client.downloadFile, w.client.deleteFile, w.client.createDirectory]) {
      expect(fn).not.toHaveBeenCalled();
    }
    expect(w.remote.get(CONFIG)!.body).toBe(remoteConfig);
    expect(w.vault.get(CONFIG)!.body).toBe(freshConfig);
    expect(w.vault.get('Draft.md')!.body).toBe('unsent local draft');
    expect(w.stateDB.isInitialSyncPending()).toBe(true);
    await w.stateDB.flush();
  });

  test('manual normal sync keeps the existing conflict policy, then allows automatic edits', async () => {
    const w = await world();
    w.vault.get(CONFIG)!.mtime = 99_000;
    await w.manual();
    expect(w.stateDB.isInitialSyncPending()).toBe(false);
    expect(w.remote.get(CONFIG)!.body).toBe(freshConfig);
    expect(w.remote.get('Draft.md')!.body).toBe('unsent local draft');
    expect((await reloaded(w.stateStorage)).isInitialSyncPending()).toBe(false);
    w.vault.set('Draft.md', { body: 'later edit', mtime: 100_000 });
    await w.automatic();
    expect(w.remote.get('Draft.md')!.body).toBe('later edit');
  });

  test('503 during the first manual sync stays paused after restart despite its session timestamp', async () => {
    const w = await world();
    w.client.getFiles.mockRejectedValueOnce(new Error('HTTP 503'));
    await w.manual();
    expect(w.stateDB.getLastSyncTime()).toBeGreaterThan(0);
    expect((await reloaded(w.stateStorage)).isInitialSyncPending()).toBe(true);
    w.client.getFiles.mockClear();
    await w.automatic();
    expect(w.client.getFiles).not.toHaveBeenCalled();
    expect(w.remote.get(CONFIG)!.body).toBe(remoteConfig);
  });

  test('a partial upload failure does not release the gate', async () => {
    const w = await world();
    w.client.uploadFile.mockRejectedValue(new Error('upload timeout'));
    await w.manual();
    expect(w.engine.getLastSessionSummary()!.errorCount).toBeGreaterThan(0);
    expect((await reloaded(w.stateStorage)).isInitialSyncPending()).toBe(true);
    w.client.uploadFile.mockClear();
    await w.automatic();
    expect(w.client.uploadFile).not.toHaveBeenCalled();
  });

  test('a cancelled first sync does not release the gate', async () => {
    const w = await world();
    w.client.getFiles.mockImplementationOnce(async () => {
      w.engine.requestStop();
      return w.listing();
    });
    await w.manual();
    expect((await reloaded(w.stateStorage)).isInitialSyncPending()).toBe(true);
    expect(w.client.uploadFile).not.toHaveBeenCalled();
  });

  test('planning or cancelling a mirror does not release the gate; applying it pulls remote config', async () => {
    const w = await world();
    w.vault.get(CONFIG)!.mtime = 99_000;
    const plan = await w.engine.planRemoteMirror();
    expect(plan.ok).toBe(true);
    expect(w.stateDB.isInitialSyncPending()).toBe(true);
    await w.automatic();
    expect(w.client.uploadFile).not.toHaveBeenCalled();
    const result = await w.engine.applyRemoteMirror(plan);
    expect(result.errors).toEqual([]);
    expect(w.vault.get(CONFIG)!.body).toBe(remoteConfig);
    expect(w.remote.get(CONFIG)!.body).toBe(remoteConfig);
    expect(w.client.uploadFile).not.toHaveBeenCalled();
    expect((await reloaded(w.stateStorage)).isInitialSyncPending()).toBe(false);
    await w.stateDB.flush();
  });

  test('failed mirror download keeps the gate closed', async () => {
    const w = await world();
    const plan = await w.engine.planRemoteMirror();
    w.client.downloadFile.mockRejectedValue(new Error('GET timeout'));
    const result = await w.engine.applyRemoteMirror(plan);
    expect(result.errors.length).toBeGreaterThan(0);
    expect((await reloaded(w.stateStorage)).isInitialSyncPending()).toBe(true);
    expect(w.client.uploadFile).not.toHaveBeenCalled();
  });

  test('an invalid mirror plan cannot release the gate', async () => {
    const w = await world();
    w.client.getFiles.mockRejectedValue(new Error('listing timeout'));
    const plan = await w.engine.planRemoteMirror();
    expect(plan.ok).toBe(false);
    await w.engine.applyRemoteMirror(plan);
    expect(w.stateDB.isInitialSyncPending()).toBe(true);
  });

  test('a successful mirror with unchanged files releases the gate', async () => {
    const w = await buildOversizeWorld({ manualInitialSync: true, local: [['Same.md', 'same']], remote: [['Same.md', 'same']] });
    const plan = await w.engine.planRemoteMirror();
    expect(plan.skipCount).toBe(1);
    const result = await w.engine.applyRemoteMirror(plan);
    expect(result.errors).toEqual([]);
    expect((await reloaded(w.stateStorage)).isInitialSyncPending()).toBe(false);
  });

  test('a successful first sync of an empty vault releases the gate', async () => {
    const w = await buildOversizeWorld({ manualInitialSync: true });
    await w.manual();
    expect((await reloaded(w.stateStorage)).isInitialSyncPending()).toBe(false);
  });

  test('an intentional size skip does not permanently block automatic sync', async () => {
    const w = await buildOversizeWorld({ manualInitialSync: true, local: [['Large.bin', 'x'.repeat(2048)]] });
    await w.manual();
    expect(w.engine.getLastSessionSummary()!.errorCount).toBe(0);
    expect(w.engine.getLastSessionSummary()!.oversizeSkippedPaths.has('Large.bin')).toBe(true);
    expect(w.client.uploadFile).not.toHaveBeenCalled();
    expect((await reloaded(w.stateStorage)).isInitialSyncPending()).toBe(false);
  });
});
