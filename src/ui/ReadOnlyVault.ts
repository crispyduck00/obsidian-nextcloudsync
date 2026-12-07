import { App, MarkdownView, Notice, TAbstractFile, TFile, TFolder, normalizePath, setIcon, setTooltip } from 'obsidian';
import type { Menu, MenuItem, View, WorkspaceLeaf } from 'obsidian';
import { AccessAction, AccessIssue, PathAccess, PathAccessError } from '../sync/access/PathAccess';
import { parentDir } from '../sync/policy';

interface MutableView extends MarkdownView {
  setMode?(mode: { type: string }): Promise<boolean>;
  writeData?(file: TFile, value: string, previous: string): Promise<void>;
  lastSavedData?: string | null;
}
interface Explorer extends View {
  tree?: {
    getSelectedItems(): { file: TAbstractFile }[];
    handleDeleteSelectedItems?(event: KeyboardEvent): void;
    focusedItem?: { file: TAbstractFile };
  };
  handlePaste?(event: ClipboardEvent): Promise<void>;
  startRenameFile?(file: TAbstractFile): Promise<void>;
}
type MenuWithItems = Menu & { items?: (MenuItem & { iconEl?: HTMLElement })[] };

function below(path: string, parent: string): boolean {
  return path === parent || path.startsWith(parent + '/');
}

function linkName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '').toLowerCase();
}

function shortLinkName(link: string): string | undefined {
  const path = link.split('#', 1)[0];
  let decoded = path;
  try { decoded = decodeURIComponent(path); } catch { /* Treat a malformed escape as literal text. */ }
  return decoded && !decoded.includes('/') ? linkName(decoded) : undefined;
}

export class ReadOnlyVault {
  private readonly views = new Map<View, (() => void)[]>();
  private readonly leaves = new Map<WorkspaceLeaf, (() => void)[]>();
  private readonly cleanup: (() => void)[] = [];
  private readonly switching = new Set<MarkdownView>();
  private readonly preserving = new Set<MarkdownView>();
  private readonly nativeProcess: App['vault']['process'];
  private frame: number | undefined;
  private disposed = false;

  constructor(private readonly app: App, private readonly access: PathAccess) {
    this.nativeProcess = app.vault.process.bind(app.vault);
    this.guardVault();
    for (const ref of [app.workspace.on('file-open', this.schedule), app.workspace.on('active-leaf-change', this.schedule),
      app.workspace.on('layout-change', this.schedule)]) {
      this.cleanup.push(() => app.workspace.offref(ref));
    }
    const filesMenu = app.workspace.on('files-menu', (menu, files, source) => {
      if (source !== 'file-explorer-context-menu') return;
      this.disableMenu(menu, this.firstDenied('delete', files), 'trash-2');
      this.disableMenu(menu, this.firstDenied('move', files), 'folder-plus');
    });
    this.cleanup.push(() => app.workspace.offref(filesMenu));
    this.schedule();
  }

  private guardVault(): void {
    const { vault, fileManager } = this.app;
    const update = (file: TFile) => this.assert(this.access.denial('update', file.path));
    const remove = (file: TAbstractFile) => this.assert(this.firstDenied('delete', [file]));
    const move = (file: TAbstractFile, to: string, checkBacklinks = true) =>
      this.assert(this.moveDenial(file, normalizePath(to), checkBacklinks));
    const create = (path: string, folder = false) => this.assert(this.access.denial(folder ? 'create-folder' : 'create-file', normalizePath(path)));
    this.patch(this.cleanup, vault, 'modify', next => async (file, data, opts) => { update(file); return next(file, data, opts); });
    this.patch(this.cleanup, vault, 'modifyBinary', next => async (file, data, opts) => { update(file); return next(file, data, opts); });
    this.patch(this.cleanup, vault, 'append', next => async (file, data, opts) => { update(file); return next(file, data, opts); });
    this.patch(this.cleanup, vault, 'process', next => async (file, fn, opts) => { update(file); return next(file, fn, opts); });
    this.patch(this.cleanup, vault, 'create', next => async (path, data, opts) => { create(path); return next(path, data, opts); });
    this.patch(this.cleanup, vault, 'createBinary', next => async (path, data, opts) => { create(path); return next(path, data, opts); });
    this.patch(this.cleanup, vault, 'createFolder', next => async path => { create(path, true); return next(path); });
    this.patch(this.cleanup, vault, 'copy', next => async (file, path) => { create(path, file instanceof TFolder); return next(file, path); });
    this.patch(this.cleanup, vault, 'delete', next => async (file, force) => { remove(file); return next(file, force); });
    this.patch(this.cleanup, vault, 'trash', next => async (file, system) => { remove(file); return next(file, system); });
    // Unlike FileManager, a raw rename does not rewrite links itself. Some add-ons do so from its event.
    this.patch(this.cleanup, vault, 'rename', next => async (file, to) => { move(file, to, false); return next(file, to); });
    this.patch(this.cleanup, fileManager, 'renameFile', next => async (file, to) => { move(file, to); return next(file, to); });
    this.patch(this.cleanup, fileManager, 'trashFile', next => async file => { remove(file); return next(file); });
    const prompts = fileManager as typeof fileManager & { promptForDeletion?(file: TAbstractFile): Promise<boolean> };
    this.patch(this.cleanup, prompts, 'promptForDeletion', next => async file => {
      const denied = this.firstDenied('delete', [file]);
      if (!denied) return next(file);
      new Notice(new PathAccessError(denied).message);
      return false;
    });
    this.patch(this.cleanup, fileManager, 'processFrontMatter', next => async (file, fn, opts) => {
      update(file);
      return next(file, fn, opts);
    });
  }

  private patch<T, K extends keyof T>(cleanup: (() => void)[], owner: T, key: K, wrapper: (old: NonNullable<T[K]>) => T[K]): void {
    const old = owner[key];
    if (typeof old !== 'function') return;
    const inherited = !Object.hasOwn(owner as object, key);
    const bound = old.bind(owner) as NonNullable<T[K]>;
    const guarded = wrapper(bound);
    let active = true;
    const installed = ((...args: unknown[]) => {
      const call = (active ? guarded : bound) as (...args: unknown[]) => unknown;
      return call(...args);
    }) as T[K];
    owner[key] = installed;
    cleanup.push(() => {
      active = false; // Another plugin may still call through this wrapper.
      if (owner[key] !== installed) return;
      if (inherited) delete owner[key];
      else owner[key] = old;
    });
  }

  private assert(denied?: AccessIssue): void {
    if (!denied) return;
    const error = new PathAccessError(denied);
    new Notice(error.message);
    throw error;
  }

  private firstDenied(action: AccessAction, files: readonly TAbstractFile[]): AccessIssue | undefined {
    for (const file of files) {
      const denied = this.access.denial(action, file.path, undefined, file instanceof TFolder);
      if (denied) return denied;
    }
  }

  private moveDenial(file: TAbstractFile, target: string, fileManager = true): AccessIssue | undefined {
    if (target === file.path) return undefined;
    const action = parentDir(file.path) === parentDir(target) ? 'rename' : 'move';
    const denied = this.access.denial(action, file.path, target, file instanceof TFolder);
    if (denied) return denied;

    const enabled = (this.app as App & { plugins?: { enabledPlugins?: ReadonlySet<string> } }).plugins?.enabledPlugins;
    const headingSync = enabled?.has('obsidian-filename-heading-sync');
    const updatesLinks = fileManager || enabled?.has('advanced-rename-and-delete-handler') || enabled?.has('folder-notes');
    const blockedBy = headingSync && file instanceof TFile && file.extension === 'md' && this.access.readOnly(file.path)
      ? file.path : updatesLinks ? this.protectedLinkSource(file, target, action === 'move') : undefined;
    if (blockedBy) return { path: file.path, target, action, reason: 'read-only', blockedBy };
  }

  private protectedLinkSource(file: TAbstractFile, target: string, moving: boolean): string | undefined {
    const { metadataCache } = this.app;
    const names = new Set<string>();
    let namesCollected = false;
    const addNames = (item: TAbstractFile): void => {
      if (item instanceof TFolder) item.children?.forEach(addNames);
      else names.add(linkName(target + item.path.slice(file.path.length)));
    };

    // The public cache can identify known dependent notes. It cannot describe arbitrary add-on writes.
    for (const [source, links] of Object.entries(metadataCache.resolvedLinks ?? {})) {
      if (!this.access.readOnly(source)) continue;
      const destinations = Object.keys(links);
      if (!destinations.length) continue;
      if (destinations.some(link => below(link, file.path))
          || ((moving || file instanceof TFolder) && below(source, file.path))) return source;

      // Introducing a duplicate short name may change what a protected note resolves to.
      const cache = metadataCache.getCache?.(source);
      const references = [...cache?.links ?? [], ...cache?.embeds ?? [], ...cache?.frontmatterLinks ?? []];
      if (!references.length) continue;
      if (!namesCollected) {
        addNames(file);
        namesCollected = true;
      }
      const duplicates = new Set(destinations.map(linkName).filter(name => names.has(name)));
      if (references.some(ref => duplicates.has(shortLinkName(ref.link) ?? ''))) return source;
    }
  }

  private disableMenu(menu: Menu, denied: AccessIssue | undefined, icon: string): void {
    if (!denied) return;
    for (const item of (menu as MenuWithItems).items ?? []) {
      if (item.iconEl?.querySelector('.lucide-' + icon)) item.setDisabled(true);
    }
    menu.addItem(item => item.setIcon('lock').setTitle(new PathAccessError(denied).message).setDisabled(true));
  }

  private guardExplorer(view: Explorer, cleanup: (() => void)[]): void {
    const tree = view.tree;
    if (!tree) return;
    this.patch(cleanup, tree, 'handleDeleteSelectedItems', next => event => {
      const denied = this.firstDenied('delete', tree.getSelectedItems().map(item => item.file));
      if (!denied) return next(event);
      event.preventDefault();
      new Notice(new PathAccessError(denied).message);
    });
    this.patch(cleanup, view, 'startRenameFile', next => async file => {
      const denied = this.firstDenied('rename', [file]);
      if (denied) new Notice(new PathAccessError(denied).message);
      else await next(file);
    });
    this.patch(cleanup, view, 'handlePaste', next => async event => {
      const clipboard = event.clipboardData?.getData('obsidian/files');
      if (clipboard) {
        let data: { operation?: string; paths?: string[] } = {};
        try { data = JSON.parse(clipboard) as typeof data; } catch { /* Let the host handle malformed clipboard data. */ }
        if (data?.operation === 'cut' && Array.isArray(data.paths)) {
          const focused = tree.focusedItem?.file;
          const folder = focused instanceof TFolder ? focused : focused?.parent;
          for (const path of data.paths) {
            if (typeof path !== 'string') continue;
            const file = this.app.vault.getAbstractFileByPath(path);
            if (!file) continue;
            const denied = this.moveDenial(file, normalizePath((folder?.path ?? '') + '/' + file.name));
            if (!denied) continue;
            event.preventDefault();
            new Notice(new PathAccessError(denied).message);
            return;
          }
        }
      }
      return next(event);
    });
    const onDrop = (event: DragEvent) => {
      const drag = (this.app as App & { dragManager?: { draggable?: { files?: TAbstractFile[] } } }).dragManager?.draggable;
      if (!drag?.files?.length || !(event.target instanceof Element)) return;
      const folder = event.target.closest<HTMLElement>('.nav-folder-title[data-path]')?.dataset.path;
      if (folder === undefined) return;
      for (const file of drag.files) {
        const denied = this.moveDenial(file, normalizePath(folder + '/' + file.name));
        if (!denied) continue;
        event.preventDefault();
        event.stopImmediatePropagation();
        new Notice(new PathAccessError(denied).message);
        return;
      }
    };
    view.containerEl.addEventListener('drop', onDrop, true);
    cleanup.push(() => view.containerEl.removeEventListener('drop', onDrop, true));
    const observer = new MutationObserver(this.schedule);
    observer.observe(view.containerEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-path'] });
    cleanup.push(() => observer.disconnect());
  }

  private guardView(view: MutableView, cleanup: (() => void)[]): void {
    this.patch(cleanup, view, 'setMode', next => async mode => {
      if (mode.type === 'source' && view.file && this.access.readOnly(view.file.path)) {
        new Notice('This note is read only in Nextcloud.');
        return false;
      }
      return next(mode);
    });
    this.patch(cleanup, view, 'writeData', next => async (file, value, previous) => {
      if (!this.access.readOnly(file.path) || !this.preserving.has(view)) return next(file, value, previous);
      // Save only the open buffer from before the permission change. The previous editor revision
      // must still match the on-disk contents before this local-only save is allowed.
      const denied = this.access.denial('update', file.path);
      if (denied) this.access.record(denied);
      try {
        await this.nativeProcess(file, current => {
          if (this.disposed || view.file !== file || (current !== previous && current !== value)) {
            throw new Error('The local file changed while the open draft was being saved.');
          }
          return value;
        });
      } catch (error) {
        // TextFileView sets its saved marker before awaiting writeData. Restore it as its native
        // writeData does on failure, so the next attempt cannot close an unsaved editor as clean.
        if (view.file === file && view.lastSavedData === value) view.lastSavedData = previous;
        const recovery = this.app.fileManager as App['fileManager'] & { storeTextFileBackup?(path: string, value: string): Promise<void> };
        await recovery.storeTextFileBackup?.(file.path, value);
        throw error;
      }
    });
    const preventEdit = (event: Event) => {
      if (!view.file || !this.access.readOnly(view.file.path) || !(event.target instanceof Element)) return;
      if (event.type === 'beforeinput' || event.target.closest('.task-list-item-checkbox, .metadata-add-button')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        new Notice('This note is read only in Nextcloud.');
      }
    };
    view.containerEl.addEventListener('beforeinput', preventEdit, true);
    view.containerEl.addEventListener('click', preventEdit, true);
    cleanup.push(() => {
      view.containerEl.removeEventListener('beforeinput', preventEdit, true);
      view.containerEl.removeEventListener('click', preventEdit, true);
      view.containerEl.querySelector('.ncs-readonly-note')?.remove();
    });
  }

  readonly schedule = (): void => {
    if (this.disposed || this.frame !== undefined) return;
    this.frame = window.requestAnimationFrame(() => { this.frame = undefined; this.refresh(); });
  };

  isEditing(path: string): boolean {
    for (const view of this.switching) if (view.file?.path === path) return true;
    return this.access.readOnly(path) && this.app.workspace.getLeavesOfType('markdown').some(({ view }) =>
      view instanceof MarkdownView && view.file?.path === path && view.getMode() === 'source');
  }

  private refresh(): void {
    const markdown = this.app.workspace.getLeavesOfType('markdown');
    const explorer = this.app.workspace.getLeavesOfType('file-explorer');
    const leaves = new Set([...markdown, ...explorer]);
    const attached = new Set([...leaves].map(leaf => leaf.view));
    for (const [view, cleanup] of this.views) if (!attached.has(view)) {
      cleanup.reverse().forEach(fn => fn());
      this.views.delete(view);
    }
    for (const [leaf, cleanup] of this.leaves) if (!leaves.has(leaf)) {
      cleanup.reverse().forEach(fn => fn());
      this.leaves.delete(leaf);
    }
    for (const leaf of markdown) {
      if (!this.leaves.has(leaf)) {
        const cleanup: (() => void)[] = [];
        this.leaves.set(leaf, cleanup);
        this.patch(cleanup, leaf, 'setViewState', next => async (state, ephemeral: unknown) => {
          const file: unknown = state.state?.file;
          if (state.type === 'markdown' && typeof file === 'string' && this.access.readOnly(file)) {
            state = { ...state, state: { ...state.state, mode: 'preview' } };
          }
          return next(state, ephemeral);
        });
      }
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) continue;
      if (!this.views.has(view)) {
        const cleanup: (() => void)[] = [];
        this.views.set(view, cleanup);
        this.guardView(view, cleanup);
      }
      this.refreshNote(leaf, view);
    }
    for (const leaf of explorer) {
      const view = leaf.view;
      if (!this.views.has(view)) {
        const cleanup: (() => void)[] = [];
        this.views.set(view, cleanup);
        this.guardExplorer(view, cleanup);
      }
      for (const row of view.containerEl.querySelectorAll<HTMLElement>('.nav-file-title[data-path], .nav-folder-title[data-path]')) {
        const path = row.dataset.path;
        if (path === undefined) continue;
        const normalized = normalizePath(path);
        const node = this.access.node(normalized);
        const label = node?.mountRoot ? 'Protected Nextcloud mount'
          : this.access.readOnly(normalized) ? 'Read only in Nextcloud'
            : node?.directory && node.permissions !== undefined && !/[CK]/.test(node.permissions)
              ? 'Nextcloud restricts creating content here' : '';
        this.indicator(row, label, 'ncs-readonly-path');
      }
    }
  }

  private refreshNote(leaf: WorkspaceLeaf, view: MarkdownView): void {
    const path = view.file?.path;
    const locked = path !== undefined && this.access.readOnly(path);
    const host = view.containerEl.querySelector('.view-actions');
    const message = locked ? this.access.unavailable(path) ? 'Nextcloud access unavailable' : 'Read only in Nextcloud' : '';
    if (host) this.indicator(host, message, 'ncs-readonly-note');
    if (!locked || view.getMode() !== 'source' || this.switching.has(view)) return;
    this.switching.add(view);
    this.preserving.add(view);
    void view.save().then(async () => {
      if (this.disposed || leaf.view !== view || view.file?.path !== path || !this.access.readOnly(path)) return;
      const state = leaf.getViewState();
      if (state.type !== 'markdown' || state.state?.file !== path) return;
      await leaf.setViewState({ ...state, state: { ...state.state, mode: 'preview' } });
    }).catch(() => new Notice('The open draft is still in the editor. Save a copy before closing this note.'))
      .finally(() => { this.switching.delete(view); this.preserving.delete(view); });
  }

  private indicator(host: Element, message: string, className: string): void {
    const existing = host.querySelector<HTMLElement>(':scope > .' + className);
    if (!message) { existing?.remove(); return; }
    if (existing?.getAttribute('aria-label') === message) return;
    existing?.remove();
    const item = host.createEl(className === 'ncs-readonly-note' ? 'button' : 'span', { cls: className, attr: { 'aria-label': message } });
    setIcon(item, 'lock');
    setTooltip(item, message);
    if (item instanceof HTMLButtonElement) {
      item.type = 'button';
      item.classList.add('clickable-icon');
      item.addEventListener('click', () => new Notice(message === 'Read only in Nextcloud'
        ? 'Your Nextcloud account can read this note. Editing requires write access.' : message));
    }
  }

  destroy(): void {
    this.disposed = true;
    if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
    for (const cleanup of [...this.views.values(), ...this.leaves.values(), this.cleanup]) cleanup.reverse().forEach(fn => fn());
    this.app.workspace.getLeavesOfType('file-explorer').forEach(leaf =>
      leaf.view.containerEl.querySelectorAll('.ncs-readonly-path').forEach(element => element.remove()));
  }
}
