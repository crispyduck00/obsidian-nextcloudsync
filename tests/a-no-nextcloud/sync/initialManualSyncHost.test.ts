import Plugin from '../../../src/main';
import { WebDAVFactory } from '../../../src/network/WebDAVFactory';
import { DEFAULT_SETTINGS } from '../../../src/types';
import { makeStateAdapter } from '../support/engineHarness';
import { Notice, Platform } from '../support/obsidian';

beforeEach(() => {
  jest.useFakeTimers();
  Platform.isMobile = true;
  Platform.isIosApp = true;
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  Platform.isMobile = false;
  Platform.isIosApp = false;
  jest.restoreAllMocks();
});

test('the real host pauses startup until Sync now, and an established restart syncs automatically', async () => {
  const adapter = makeStateAdapter();
  jest.spyOn(adapter, 'list').mockResolvedValue({ files: [], folders: [] });
  const folder = '.obsidian/plugins/nextcloud-sync';
  jest.spyOn(adapter, 'stat').mockImplementation(async (path) => path === folder
    ? { type: 'folder', size: 0, mtime: 1, ctime: 1 } : null);
  const app = {
    vault: { configDir: '.obsidian', adapter, getName: () => 'Test vault', getFiles: () => [],
      getAllFolders: () => [], getAbstractFileByPath: () => null },
    workspace: { getActiveFile: () => null },
    secretStorage: { getSecret: () => 'test-only-credential' },
    loadLocalStorage: () => null,
  };
  const client = { getFiles: jest.fn(async () => []), getDirectories: jest.fn(async () => []),
    getSyncToken: jest.fn(async () => null), getRootEtag: jest.fn(async () => null) };
  const create = jest.spyOn(WebDAVFactory.prototype, 'createClient').mockResolvedValue({
    client, features: { isNextcloud: false, hasAccountDav: false, hasBulkUpload: false },
  } as never);
  function host() {
    const p = new Plugin(app as never, { id: 'nextcloud-sync' } as never);
    p.settings = { ...DEFAULT_SETTINGS, deviceId: 'device', serverUrl: 'https://example.test/',
      username: 'test-user', startupSyncDelaySeconds: 1, syncIntervalMinutes: 0, syncOnWifiOnly: false };
    p.logger = { log: async () => undefined } as never;
    Object.assign(p, { refreshMobileConflictStatus() {} });
    return p;
  }
  function stop(p: Plugin) {
    (p as unknown as { teardownSyncEngine(): void }).teardownSyncEngine();
  }
  const first = host();
  try {
    await first.initSyncEngine();
    await jest.advanceTimersByTimeAsync(1100);
    expect(create).not.toHaveBeenCalled();
    expect(Notice.instances.some(n => n.message.startsWith('Automatic sync is paused.'))).toBe(true);
    await first.runSyncNow();
    expect(first.syncEngine!.getLastSessionSummary()!.errorCount).toBe(0);
    expect(create).toHaveBeenCalledTimes(1);
    const state = JSON.parse(await adapter.read(`${folder}/state-device.json`));
    expect(state.initialSyncPending).toBe(false);
  } finally { stop(first); }
  create.mockClear();
  const restarted = host();
  try {
    await restarted.initSyncEngine();
    await jest.advanceTimersByTimeAsync(1100);
    expect(create).toHaveBeenCalledTimes(1);
    expect(restarted.syncEngine!.getLastSessionSummary()!.errorCount).toBe(0);
  } finally { stop(restarted); }
});
