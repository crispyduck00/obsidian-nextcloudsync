// A SyncEngine "device" over an in-memory FakeVault and a real NextcloudClient; the only way to verify
// cross-device behaviour such as empty-directory pruning and concurrent renames.
import { SyncEngine } from '../../../src/sync/SyncEngine';
import { LocalAdapter } from '../../../src/data/LocalAdapter';
import { StateDB } from '../../../src/data/StateDB';
import { MergeBaseStore } from '../../../src/data/MergeBaseStore';
import { CleanSideStore } from '../../../src/data/CleanSideStore';
import { SyncHistoryStore } from '../../../src/data/SyncHistoryStore';
import { NextcloudClient } from '../../../src/network/NextcloudClient';
import type { CreationTimeSupport } from '../../../src/data/creationTimeProbe';
import { IWebDAVClient } from '../../../src/network/IWebDAVClient';
import { AppPasswordReader, DavSyncSettings, DEFAULT_SETTINGS, NextcloudFeatures } from '../../../src/types';
import { LiveEnv } from './env';
import { FakeVault } from './fakeVault';

const PLUGIN_DIR = '.obsidian/plugins/nextcloud-sync';
const CONFIG_DIR = '.obsidian';

const noopStatusBar = {
  setStatus(): void {}, setProgress(): void {}, setConflictCount(): void {},
  setErrorCount(): void {}, setSyncComplete(): void {},
};

export interface Device {
  engine: SyncEngine;
  vault: FakeVault;
  localAdapter: LocalAdapter;
  stateDB: StateDB;
  baseStore: MergeBaseStore;
  cleanSideStore: CleanSideStore;
  historyStore?: SyncHistoryStore;
  client: NextcloudClient;
  settings: DavSyncSettings;
  permissionAware: boolean;
  sync(): Promise<void>;
}

type DeviceOptions = Partial<DavSyncSettings> & {
  onTeamMountDiscovered?: () => void;
  recordActivity?: boolean;
  permissionAware?: boolean;
};

export function makeDevice(
  env: LiveEnv, remoteBase: string, deviceId: string,
  { onTeamMountDiscovered, recordActivity, permissionAware = false, ...over }: DeviceOptions = {},
  vault: FakeVault = new FakeVault(), creationTimeSupport: CreationTimeSupport = 'settable',
  readAppPassword: AppPasswordReader = () => env.appPassword,
  preloadedState?: StateDB,
): Device {
  vault.seedFolder(PLUGIN_DIR);
  const settings: DavSyncSettings = {
    ...DEFAULT_SETTINGS,
    serverUrl: env.serverUrl,
    username: env.username,
    deviceId,
    ...over,
  };
  const localAdapter = new LocalAdapter(vault.adapter, vault.vault, undefined, async () => creationTimeSupport);
  const stateDB = preloadedState ?? new StateDB(vault.adapter, PLUGIN_DIR, deviceId);
  // Per-device merge base store wired as in production, so b1 runs the real 3-way merge with a true base.
  const baseStore = new MergeBaseStore(vault.adapter, PLUGIN_DIR, deviceId);
  // Clean-side snapshot store wired as in production, so b1 exercises force-resolution recovery across devices.
  const cleanSideStore = new CleanSideStore(vault.adapter, PLUGIN_DIR, deviceId);
  const historyStore = recordActivity ? new SyncHistoryStore(vault.adapter, PLUGIN_DIR) : undefined;
  const client = new NextcloudClient(settings, readAppPassword, remoteBase);
  const webdavFactory = {
    async createClient(): Promise<{ client: IWebDAVClient; features: NextcloudFeatures }> {
      const features = await client.connect();
      return { client, features };
    },
  };
  const engine = new SyncEngine({
    app: vault.app,
    settings,
    localAdapter,
    stateDB,
    baseStore,
    cleanSideStore,
    historyStore,
    statusBar: noopStatusBar,
    webdavFactory,
    onTeamMountDiscovered,
    permissionAware,
    readAppPassword,
    pluginDir: PLUGIN_DIR,
    configDir: CONFIG_DIR,
    isLocalVaultAvailable: () => localAdapter.isFolder(PLUGIN_DIR),
  } as never);
  return { engine, vault, localAdapter, stateDB, baseStore, cleanSideStore, historyStore, client, settings, permissionAware,
    sync: () => engine.syncManual({ manual: true }) };
}

// Models an app restart: a fresh engine over the same vault with every store re-read from disk.
export async function restartDevice(
  env: LiveEnv, remoteBase: string, d: Device, over: DeviceOptions = {},
): Promise<Device> {
  const stateDB = new StateDB(d.vault.adapter, PLUGIN_DIR, d.settings.deviceId);
  await stateDB.load();
  const next = makeDevice(env, remoteBase, d.settings.deviceId,
    { permissionAware: d.permissionAware, ...over, recordActivity: !!d.historyStore }, d.vault, undefined, undefined, stateDB);
  await next.baseStore.load();
  await next.cleanSideStore.load();
  await next.historyStore?.load();
  return next;
}
