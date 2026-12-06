import { browser, expect } from '@wdio/globals';

describe('read-only Nextcloud paths in Obsidian', () => {
  it('saves an open draft, enters Reading view and blocks local mutations at the native entry points', async () => {
    const result = await browser.executeObsidian(async ({ app }) => {
      const plugin = (app as any).plugins.plugins['nextcloud-sync'];
      plugin.settings.serverUrl = 'http://127.0.0.1:21440/remote.php/dav/files/fixture/';
      plugin.settings.username = 'fixture';
      plugin.settings.startupSyncDelaySeconds = 0;
      plugin.settings.syncIntervalMinutes = 0;
      plugin.settings.watchOnChangeEnabled = false;
      plugin.settings.useClientPush = false;
      await plugin.initSyncEngine();
      await app.vault.createFolder('Access Parent');
      await app.vault.createFolder('Access Parent/Team');
      const path = 'Access Parent/Team/Blocked.md';
      const file = await app.vault.create(path, 'Original\n');
      const existing = await app.vault.create('Access Parent/Team/Writable.md', 'Writable\n');
      const leaf = app.workspace.getLeaf(false);
      await leaf.openFile(file, { state: { mode: 'source' } });
      const view = leaf.view as unknown as { editor: { setValue(text: string): void }; getMode(): string };
      view.editor.setValue('Unsynced open draft\n');
      plugin.syncEngine.pathAccess.observe([
        { path: 'Access Parent', fileId: 'p', directory: true, permissions: 'GDNVCK' },
        { path: 'Access Parent/Team', fileId: 'm', directory: true, permissions: 'RGMDNVCK', mountType: 'group', mountRoot: true },
        { path, fileId: 'blocked', directory: false, permissions: 'G' },
        { path: existing.path, fileId: 'allowed', directory: false, permissions: 'GWDNV' },
      ]);
      for (let i = 0; i < 40 && view.getMode() !== 'preview'; i++) await new Promise(resolve => setTimeout(resolve, 50));
      const requested = leaf.getViewState();
      await leaf.setViewState({ ...requested, state: { ...requested.state, mode: 'source' } });
      const refusals = [];
      for (const action of [
        () => app.vault.modify(file, 'Unexpected overwrite'),
        () => app.fileManager.processFrontMatter(file, data => { data.state = 'changed'; }),
        () => app.fileManager.renameFile(file, 'Access Parent/Team/Blocked renamed.md'),
        () => app.fileManager.trashFile(file),
        () => app.vault.rename(app.vault.getFolderByPath('Access Parent')!, 'Renamed parent'),
      ]) {
        try { await action(); refusals.push(false); } catch { refusals.push(true); }
      }
      await app.vault.modify(existing, 'Allowed update\n');
      const newFile = await app.vault.create('Access Parent/Team/New.md', 'Allowed creation\n');
      const draft = await app.vault.read(file);
      const issues = plugin.syncEngine.getStatusReport().permissionIssues;
      return {
        refusals, draft, issues, mode: view.getMode(), newPath: newFile.path,
        badge: leaf.view.containerEl.querySelector('.ncs-readonly-note')?.getAttribute('aria-label'),
        writable: await app.vault.read(existing),
      };
    });
    expect(result.mode).toBe('preview');
    expect(result.refusals).toEqual([true, true, true, true, true]);
    expect(result.badge).toBe('Read only in Nextcloud');
    expect(result.draft).toContain('Unsynced open draft');
    expect(result.issues).toEqual([expect.objectContaining({ action: 'update', reason: 'read-only' })]);
    expect(result.writable).toBe('Allowed update\n');
    expect(result.newPath).toBe('Access Parent/Team/New.md');
  });
});
