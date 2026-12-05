import { SyncEngine } from '../../../../src/sync/SyncEngine';
import { DEFAULT_SETTINGS } from '../../../../src/types';

function makeEngine(): SyncEngine {
  return new SyncEngine({
    app: {},
    settings: { ...DEFAULT_SETTINGS, syncOnWifiOnly: false },
    localAdapter: {},
    stateDB: {},
    statusBar: {},
    webdavFactory: {},
    pluginDir: '',
    configDir: '.obsidian',
  } as never);
}

describe('SyncEngine.syncForWatchRecovery', () => {
  it('awaits an already-running authoritative full sync instead of starting a second one', async () => {
    const engine = makeEngine();
    const internals = engine as unknown as {
      currentRun: Promise<boolean> | null;
      syncManualWithResult: () => Promise<boolean>;
    };

    internals.currentRun = Promise.resolve(true);
    const startAnother = jest.fn(async () => true);
    internals.syncManualWithResult = startAnother;

    await expect(engine.syncForWatchRecovery()).resolves.toBe(true);
    expect(startAnother).not.toHaveBeenCalled();
  });

  it('starts a fresh full sync when structure changed during the already-running sync', async () => {
    const engine = makeEngine();
    const internals = engine as unknown as {
      currentRun: Promise<boolean> | null;
      syncManualWithResult: () => Promise<boolean>;
    };

    let finishCurrent!: (value: boolean) => void;
    const current = new Promise<boolean>((resolve) => { finishCurrent = resolve; });
    internals.currentRun = current;
    const freshFullSync = jest.fn(async () => true);
    internals.syncManualWithResult = freshFullSync;

    const recovery = engine.syncForWatchRecovery(true);
    // Production syncManualWithResult clears currentRun in its finally when this run settles.
    internals.currentRun = null;
    finishCurrent(true);

    await expect(recovery).resolves.toBe(true);
    expect(freshFullSync).toHaveBeenCalledTimes(1);
  });

  it.each(['resolve', 'reject'])('does not start a successor on a detached engine after %s', async mode => {
    const engine = makeEngine();
    const state = engine as unknown as { currentRun: Promise<boolean> | null; syncManualWithResult: () => Promise<boolean> };
    const start = jest.fn(async () => true);
    state.syncManualWithResult = start;
    let active = true;
    let finish!: () => void;
    state.currentRun = new Promise((resolve, reject) => {
      finish = () => mode === 'resolve' ? resolve(true) : reject(new Error('cleanup refused'));
    });
    const recovery = engine.syncForWatchRecovery(true, () => active);
    engine.requestStop();
    active = false;
    state.currentRun = null;
    finish();
    await expect(recovery).resolves.toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps recovery pending if the engine is replaced during an authoritative run (fresh=%s)', async fresh => {
    const engine = makeEngine();
    const state = engine as unknown as { currentRun: Promise<boolean> | null; syncManualWithResult: () => Promise<boolean> };
    let active = true;
    let finish!: (ok: boolean) => void;
    const run = new Promise<boolean>(resolve => { finish = resolve; });
    state.currentRun = fresh ? Promise.resolve(true) : run;
    const start = jest.fn(async () => true);
    state.syncManualWithResult = start;
    const recovery = engine.syncForWatchRecovery(fresh, () => active);
    state.currentRun = run;
    await Promise.resolve();
    await Promise.resolve();
    active = false;
    finish(true);
    await expect(recovery).resolves.toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it('uses the ordinary full-sync path when no authoritative run is active', async () => {
    const engine = makeEngine();
    const internals = engine as unknown as {
      currentRun: Promise<boolean> | null;
      syncManualWithResult: () => Promise<boolean>;
    };

    internals.currentRun = null;
    const ordinaryFullSync = jest.fn(async () => true);
    internals.syncManualWithResult = ordinaryFullSync;

    await expect(engine.syncForWatchRecovery()).resolves.toBe(true);
    expect(ordinaryFullSync).toHaveBeenCalledTimes(1);
  });

  it('reports an active full-sync failure as incomplete recovery', async () => {
    const engine = makeEngine();
    const internals = engine as unknown as {
      currentRun: Promise<boolean> | null;
      syncManualWithResult: () => Promise<boolean>;
    };

    internals.currentRun = Promise.reject(new Error('full sync failed'));
    const startAnother = jest.fn(async () => true);
    internals.syncManualWithResult = startAnother;

    await expect(engine.syncForWatchRecovery()).resolves.toBe(false);
    expect(startAnother).not.toHaveBeenCalled();
  });
});
