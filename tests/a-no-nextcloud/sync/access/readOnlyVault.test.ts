import { App, MarkdownView, TFile, TFolder } from 'obsidian';
import { PathAccess } from '../../../../src/sync/access/PathAccess';
import { ReadOnlyVault } from '../../../../src/ui/ReadOnlyVault';

jest.mock('obsidian', () => ({ ...jest.requireActual('obsidian'), MarkdownView: class {} }));

function host() {
  const FakeFile = TFile as unknown as new (path: string) => TFile;
  const FakeFolder = TFolder as unknown as new (path: string) => TFolder;
  const file = new FakeFile('Team/Read.md');
  const sibling = new FakeFile('Team/Edit.md');
  const folder = new FakeFolder('Team');
  const parent = new FakeFolder('Parent');
  const vault = {
    rename: jest.fn(async (_item: TFile | TFolder, _to: string) => {}),
    modify: jest.fn(async (_file: TFile, _data: string) => {}),
    process: jest.fn(async (_file: TFile, fn: (previous: string) => string) => fn('current')),
    create: jest.fn(async (_path: string, _data: string) => sibling),
    copy: jest.fn(async (_file: TFile, _path: string) => sibling),
  };
  const manager = {
    renameFile: jest.fn(async (_file: TFile | TFolder, _to: string) => {}),
    trashFile: jest.fn(async (_file: TFile) => {}),
    processFrontMatter: jest.fn(async (_file: TFile, _fn: (frontmatter: unknown) => void) => {}),
  };
  const app = {
    vault, fileManager: manager, metadataCache: {
      resolvedLinks: {} as App['metadataCache']['resolvedLinks'],
      getCache: jest.fn((_path: string): ReturnType<App['metadataCache']['getCache']> => null),
    },
    plugins: { enabledPlugins: new Set<string>() },
    workspace: { on: jest.fn(), offref: jest.fn(), getLeavesOfType: () => [] },
  };
  return { app, vault, manager, file, sibling, folder, parent };
}

describe('Obsidian access guards', () => {
  let originalRequest: typeof window.requestAnimationFrame;
  let originalCancel: typeof window.cancelAnimationFrame;
  beforeEach(() => {
    originalRequest = window.requestAnimationFrame;
    originalCancel = window.cancelAnimationFrame;
    window.requestAnimationFrame = jest.fn(() => 1);
    window.cancelAnimationFrame = jest.fn();
  });
  afterEach(() => {
    window.requestAnimationFrame = originalRequest;
    window.cancelAnimationFrame = originalCancel;
  });

  it('refuses writes and mutations before Obsidian changes protected files, and cleans up on unload', async () => {
    const { app, vault, manager, file, sibling, folder, parent } = host();
    const access = new PathAccess('vault');
    access.observe([
      { path: folder.path, fileId: 'mount', directory: true, mountRoot: true, permissions: 'RGMDNVCK' },
      { path: file.path, fileId: 'read', directory: false, permissions: 'G' },
      { path: sibling.path, fileId: 'edit', directory: false, permissions: 'GWVND' },
      { path: 'Parent/Nested share', fileId: 'nested', directory: true, mountRoot: true, permissions: 'GCK' },
      { path: 'Review', fileId: 'review', directory: true, permissions: 'G' },
    ]);
    const { rename, modify, process, create, copy } = vault;
    const { trashFile, renameFile, processFrontMatter } = manager;
    const guards = new ReadOnlyVault(app as unknown as App, access);
    try {
      await expect(vault.modify(file, 'overwritten')).rejects.toMatchObject({ issue: { reason: 'read-only' } });
      await expect(vault.process(file, () => 'overwritten')).rejects.toMatchObject({ issue: { reason: 'read-only' } });
      await expect(manager.processFrontMatter(file, () => undefined)).rejects.toThrow();
      await expect(manager.trashFile(file)).rejects.toThrow();
      await expect((manager.renameFile as App['fileManager']['renameFile'])(file, 'Team/Other.md')).rejects.toThrow();
      await expect(vault.rename(folder, 'Elsewhere')).rejects.toMatchObject({ issue: { reason: 'mount' } });
      await expect(vault.rename(parent, 'Moved')).rejects.toMatchObject({ issue: { blockedBy: 'Parent/Nested share' } });
      await expect(vault.rename(sibling, 'Review/Edit.md')).rejects.toMatchObject({ issue: { blockedBy: 'Review' } });
      await expect(vault.copy(sibling, 'Review/Copy.md')).rejects.toThrow();
      for (const original of [rename, modify, process, copy, trashFile, renameFile, processFrontMatter]) {
        expect(original).not.toHaveBeenCalled();
      }
      await vault.modify(sibling, 'updated');
      await vault.create('Team/New.md', 'created');
      expect(modify).toHaveBeenCalledWith(sibling, 'updated', undefined);
      expect(create).toHaveBeenCalledWith('Team/New.md', 'created', undefined);
      expect(app.metadataCache.getCache).not.toHaveBeenCalled();
    } finally { guards.destroy(); }
    expect(vault.modify).toBe(modify);
    expect(manager.trashFile).toBe(trashFile);
  });

  it('refuses a rename that would rewrite a protected backlink', async () => {
    const { app, manager, sibling, file } = host();
    app.metadataCache.resolvedLinks = { [file.path]: { [sibling.path]: 1 } };
    const access = new PathAccess('vault');
    access.observe([{ path: file.path, fileId: 'read', directory: false, permissions: 'G' }]);
    const original = manager.renameFile;
    const guards = new ReadOnlyVault(app as unknown as App, access);
    try {
      await expect((manager.renameFile as App['fileManager']['renameFile'])(sibling, 'Other.md'))
        .rejects.toMatchObject({ issue: { blockedBy: file.path } });
      expect(original).not.toHaveBeenCalled();
    } finally { guards.destroy(); }
  });

  it.each(['Team/Renamed.md', 'Elsewhere/Edit.md'])('allows a raw Vault rename without rewriting protected backlinks (%s)', async target => {
    const { app, vault, sibling, file } = host();
    app.metadataCache.resolvedLinks = { [file.path]: { [sibling.path]: 1 } };
    const access = new PathAccess('vault');
    access.observe([
      { path: file.path, fileId: 'read', directory: false, permissions: 'G' },
      { path: sibling.path, fileId: 'edit', directory: false, permissions: 'GWDNV' },
      { path: 'Elsewhere', fileId: 'folder', directory: true, permissions: 'GCK' },
    ]);
    const nativeRename = vault.rename;
    const guards = new ReadOnlyVault(app as unknown as App, access);
    try {
      await expect(vault.rename(sibling, target)).resolves.toBeUndefined();
      expect(nativeRename).toHaveBeenCalledWith(sibling, target);
    } finally { guards.destroy(); }
  });

  it.each(['advanced-rename-and-delete-handler', 'folder-notes'])('prevents a raw rename from triggering protected link rewrites through %s', async plugin => {
    const { app, vault, sibling, file } = host();
    app.plugins.enabledPlugins.add(plugin);
    app.metadataCache.resolvedLinks = { [file.path]: { [sibling.path]: 1 } };
    const access = new PathAccess('vault');
    access.observe([{ path: file.path, fileId: 'read', directory: false, permissions: 'G' }]);
    let backlinkContents = '[[Edit|display]]';
    vault.modify.mockImplementation(async (_file, next) => { backlinkContents = next; });
    vault.rename.mockImplementation(async (_file, next) => {
      sibling.path = next;
      await vault.modify(file, '[[Other|display]]');
    });
    const nativeRename = vault.rename;
    const guards = new ReadOnlyVault(app as unknown as App, access);
    try {
      await expect(vault.rename(sibling, 'Team/Other.md')).rejects.toMatchObject({ issue: { blockedBy: file.path } });
      expect(sibling.path).toBe('Team/Edit.md');
      expect(backlinkContents).toBe('[[Edit|display]]');
      expect(nativeRename).not.toHaveBeenCalled();
      expect(access.pending()).toEqual([]);

      access.observe([{ path: file.path, fileId: 'read', directory: false, permissions: 'GW' }]);
      await vault.rename(sibling, 'Team/Other.md');
      expect(sibling.path).toBe('Team/Other.md');
      expect(backlinkContents).toBe('[[Other|display]]');
    } finally { guards.destroy(); }
  });

  it('lets normal writable moves through with a rename listener and unrelated protected links', async () => {
    const { app, vault, manager, sibling, file } = host();
    app.plugins.enabledPlugins.add('advanced-rename-and-delete-handler');
    app.metadataCache.resolvedLinks = { [file.path]: { 'Other/Unrelated.md': 1 } };
    const access = new PathAccess('vault');
    access.observe([{ path: file.path, fileId: 'read', directory: false, permissions: 'G' }]);
    const nativeRename = vault.rename;
    const nativeManager = manager.renameFile;
    nativeManager.mockImplementation(async (item, path) => { await vault.rename(item, path); });
    const guards = new ReadOnlyVault(app as unknown as App, access);
    try {
      await vault.rename(sibling, 'Elsewhere/Edit.md');
      await manager.renameFile(sibling, 'Team/New.md');
      expect(nativeRename).toHaveBeenCalledWith(sibling, 'Elsewhere/Edit.md');
      expect(nativeRename).toHaveBeenCalledWith(sibling, 'Team/New.md');
      expect(nativeManager).toHaveBeenCalledWith(sibling, 'Team/New.md');
    } finally { guards.destroy(); }
  });

  it('lets a same-path rename reach the host without inspecting link rewrites', async () => {
    const { app, manager, vault, file } = host();
    app.plugins.enabledPlugins.add('advanced-rename-and-delete-handler');
    app.metadataCache.resolvedLinks = { [file.path]: { [file.path]: 1 } };
    const access = new PathAccess('vault');
    access.observe([{ path: file.path, fileId: 'read', directory: false, permissions: 'G' }]);
    const nativeRename = vault.rename;
    const nativeManager = manager.renameFile;
    const guards = new ReadOnlyVault(app as unknown as App, access);
    try {
      await vault.rename(file, file.path);
      await manager.renameFile(file, file.path);
      expect(nativeRename).toHaveBeenCalledWith(file, file.path);
      expect(nativeManager).toHaveBeenCalledWith(file, file.path);
      expect(app.metadataCache.getCache).not.toHaveBeenCalled();
    } finally { guards.destroy(); }
  });

  it.each(['links', 'embeds', 'frontmatterLinks'])('recognizes protected duplicate short names in indexed %s', async kind => {
    const { app, manager, sibling, file } = host();
    app.metadataCache.resolvedLinks = { [file.path]: { 'Reference/Old Photo.md': 1 } };
    app.metadataCache.getCache.mockReturnValue({ [kind]: [{ link: 'Old%20Photo#Details' }] });
    const access = new PathAccess('vault');
    access.observe([{ path: file.path, fileId: 'read', directory: false, permissions: 'G' }]);
    const nativeRename = manager.renameFile;
    const guards = new ReadOnlyVault(app as unknown as App, access);
    try {
      await expect(manager.renameFile(sibling, 'Team/Old Photo.md')).rejects.toMatchObject({ issue: { blockedBy: file.path } });
      expect(nativeRename).not.toHaveBeenCalled();
      app.metadataCache.getCache.mockReturnValue({ [kind]: [{ link: 'Reference/Old%20Photo#Details' }] });
      await manager.renameFile(sibling, 'Team/Old Photo.md');
      expect(nativeRename).toHaveBeenCalledWith(sibling, 'Team/Old Photo.md');
    } finally { guards.destroy(); }
  });

  it('protects links inside a moved note that may be renamed and moved but cannot be edited', async () => {
    const { app, manager, file } = host();
    app.metadataCache.resolvedLinks = { [file.path]: { 'Image.png': 1 } };
    const access = new PathAccess('vault');
    access.observe([{ path: file.path, fileId: 'read', directory: false, permissions: 'GNV' }]);
    const nativeRename = manager.renameFile;
    const guards = new ReadOnlyVault(app as unknown as App, access);
    try {
      await expect(manager.renameFile(file, 'Elsewhere/Read.md')).rejects.toMatchObject({ issue: { blockedBy: file.path } });
      expect(nativeRename).not.toHaveBeenCalled();
    } finally { guards.destroy(); }
  });

  it('guards a raw rename that lets Filename Heading Sync edit a note without content rights', async () => {
    const { app, vault, file } = host();
    app.plugins.enabledPlugins.add('obsidian-filename-heading-sync');
    const access = new PathAccess('vault');
    access.observe([{ path: file.path, fileId: 'read', directory: false, permissions: 'GNV' }]);
    const nativeRename = vault.rename;
    const guards = new ReadOnlyVault(app as unknown as App, access);
    try {
      await expect(vault.rename(file, 'Team/Renamed.md')).rejects.toMatchObject({ issue: { blockedBy: file.path } });
      expect(nativeRename).not.toHaveBeenCalled();
    } finally { guards.destroy(); }
  });

  it('lets a new account use its own rights when another plugin has wrapped a guarded method', async () => {
    const { app, vault, file } = host();
    const original = vault.modify;
    const priorAccess = new PathAccess('reader');
    priorAccess.observe([{ path: file.path, fileId: 'old', directory: false, permissions: 'G' }]);
    const prior = new ReadOnlyVault(app as unknown as App, priorAccess);
    const guarded = vault.modify;
    const externalWrapper = jest.fn((...args: Parameters<typeof guarded>) => guarded(...args));
    vault.modify = externalWrapper;
    prior.destroy();

    const nextAccess = new PathAccess('writer');
    nextAccess.observe([{ path: file.path, fileId: 'new', directory: false, permissions: 'GW' }]);
    const next = new ReadOnlyVault(app as unknown as App, nextAccess);
    try {
      await expect(vault.modify(file, 'Allowed update')).resolves.toBeUndefined();
      expect(original).toHaveBeenCalledTimes(1);
    } finally { next.destroy(); }
    expect(vault.modify).toBe(externalWrapper);
  });

  it('preflights the entire explorer selection before bulk delete or cut/paste', async () => {
    const { app, vault, file, sibling, folder } = host();
    Object.assign(file, { name: 'Read.md' });
    Object.assign(sibling, { name: 'Edit.md' });
    Object.assign(vault, { getAbstractFileByPath: (path: string) => path === file.path ? file : sibling });
    const deleteSelected = jest.fn((_event: Event) => undefined);
    const paste = jest.fn(async (_event: Event) => {});
    let selected = [sibling, file];
    const tree = {
      handleDeleteSelectedItems: deleteSelected,
      getSelectedItems: () => selected.map(item => ({ file: item })),
      focusedItem: { file: folder },
    };
    Object.assign(folder, { path: 'Destination' });
    const explorer = {
      tree, handlePaste: paste,
      containerEl: { addEventListener: jest.fn(), removeEventListener: jest.fn(), querySelectorAll: () => [] },
    };
    Object.assign(app.workspace, { getLeavesOfType: (type: string) => type === 'file-explorer' ? [{ view: explorer }] : [] });
    const observer = globalThis.MutationObserver;
    globalThis.MutationObserver = jest.fn(() => ({ observe: jest.fn(), disconnect: jest.fn() })) as unknown as typeof MutationObserver;
    let frame!: FrameRequestCallback;
    window.requestAnimationFrame = callback => { frame = callback; return 1; };
    const access = new PathAccess('vault');
    access.observe([
      { path: file.path, fileId: 'read', directory: false, permissions: 'G' },
      { path: sibling.path, fileId: 'edit', directory: false, permissions: 'GWDNV' },
      { path: folder.path, fileId: 'destination', directory: true, permissions: 'GCK' },
    ]);
    const guards = new ReadOnlyVault(app as unknown as App, access);
    const pasteEvent = () => Object.assign(new Event('paste', { cancelable: true }), {
      clipboardData: { getData: () => JSON.stringify({ operation: 'cut', paths: selected.map(item => item.path) }) },
    });
    try {
      frame(0);
      const deleteEvent = new Event('keydown', { cancelable: true });
      tree.handleDeleteSelectedItems(deleteEvent);
      expect(deleteEvent.defaultPrevented).toBe(true);
      expect(deleteSelected).not.toHaveBeenCalled();
      const cut = pasteEvent();
      await explorer.handlePaste(cut);
      expect(cut.defaultPrevented).toBe(true);
      expect(paste).not.toHaveBeenCalled();
      selected = [sibling];
      tree.handleDeleteSelectedItems(new Event('keydown'));
      await explorer.handlePaste(pasteEvent());
      expect(deleteSelected).toHaveBeenCalledTimes(1);
      expect(paste).toHaveBeenCalledTimes(1);
    } finally {
      guards.destroy();
      globalThis.MutationObserver = observer;
    }
  });

  it.each([
    { scenario: 'a clean disk baseline', disk: 'Last saved', outcome: 'preview', kept: 'Open draft', saved: 'Open draft' },
    { scenario: 'a concurrent local edit', disk: 'Concurrent local edit', outcome: 'source', kept: 'Concurrent local edit', saved: 'Last saved' },
    { scenario: 'a leaf switching to a writable note', disk: 'Last saved', outcome: 'source', kept: 'Open draft', saved: 'Open draft', switched: true },
  ])('handles a rights change with $scenario', async ({ disk, outcome, kept, saved, switched }) => {
    const { app, vault, file, sibling } = host();
    let onDisk = disk;
    vault.process.mockImplementation(async (_file, edit) => { onDisk = edit(onDisk); return onDisk; });
    let mode = 'source';
    const stored = { type: 'markdown', state: { file: file.path, mode } };
    const view = Object.assign(new (MarkdownView as unknown as new () => object)(), {
      file,
      lastSavedData: 'Last saved',
      getMode: () => mode,
      containerEl: { addEventListener: jest.fn(), removeEventListener: jest.fn(), querySelector: () => null },
      async save() {
        const previous = this.lastSavedData;
        this.lastSavedData = 'Open draft';
        await this.writeData(file, 'Open draft', previous);
        if (switched) {
          leaf.view = {};
          stored.state.file = sibling.path;
        }
      },
      async writeData(note: TFile, value: string, _previous: string) { await vault.modify(note, value); },
    });
    const leaf = {
      view: view as object, getViewState: () => stored,
      async setViewState(state: typeof stored) { mode = state.state.mode; },
    };
    Object.assign(app.workspace, { getLeavesOfType: (type: string) => type === 'markdown' ? [leaf] : [] });
    let frame!: FrameRequestCallback;
    window.requestAnimationFrame = callback => { frame = callback; return 1; };
    const access = new PathAccess('vault');
    access.observe([{ path: file.path, fileId: 'read', directory: false, permissions: 'G' }]);
    const guards = new ReadOnlyVault(app as unknown as App, access);
    try {
      frame(0);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(onDisk).toBe(kept);
      expect(mode).toBe(outcome);
      expect(view.lastSavedData).toBe(saved);
      expect(access.issue(file.path)).toMatchObject({ action: 'update', reason: 'read-only' });
      if (outcome === 'preview') {
        await leaf.setViewState(stored);
        expect(mode).toBe('preview');
      }
    } finally { guards.destroy(); }
  });
});
