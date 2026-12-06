import { StateDB } from '../../../../src/data/StateDB';
import { SyncEngine } from '../../../../src/sync/SyncEngine';
import { DEFAULT_SETTINGS } from '../../../../src/types';
import { makeFakeAdapter } from '../../support/fakeAdapter';

it('keeps a permission issue if credentials change during the verification request', async () => {
  const pluginDir = '.obsidian/plugins/nextcloud-sync';
  const stateDB = new StateDB(makeFakeAdapter(), pluginDir, 'device');
  let credential = 'initial';
  const path = 'Team/Note.md';
  const node = { path, fileId: 'original', permissions: 'GW', directory: false };
  const client = {
    probeAccess: jest.fn(async () => {
      credential = 'replacement';
      return node;
    }),
  };
  const engine = new SyncEngine({
    settings: { ...DEFAULT_SETTINGS }, stateDB, localAdapter: {}, statusBar: {},
    readAppPassword: () => credential,
    webdavFactory: { createClient: async () => ({ client, features: { isNextcloud: true } }) },
    pluginDir, configDir: '.obsidian',
  } as never);
  engine.pathAccess.observe([node]);
  const issue = { path, action: 'update', reason: 'read-only' } as const;
  engine.pathAccess.record(issue);
  const sync = jest.spyOn(engine, 'syncManual').mockResolvedValue();
  try {
    await expect(engine.retryPermissionIssue(issue)).rejects.toThrow();
    expect(engine.pathAccess.issue(path)).toBe(issue);
    expect(sync).not.toHaveBeenCalled();
  } finally { await stateDB.flush(); }
});
