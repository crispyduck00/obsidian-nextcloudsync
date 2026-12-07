import { parentDir } from '../policy';

export type AccessAction = 'update' | 'create-file' | 'create-folder' | 'rename' | 'move' | 'delete';
export type AccessReason = 'read-only' | 'mount' | 'unavailable' | 'refused';

export interface AccessNode {
  path: string;
  fileId: string | null;
  directory: boolean;
  permissions?: string;
  mountRoot?: boolean;
  mountType?: string;
  protected?: boolean;
  restricted?: string;
  aclEnabled?: boolean;
  unavailable?: 'missing' | 'replaced';
}

export interface AccessIssue {
  path: string;
  action: AccessAction;
  reason: AccessReason;
  target?: string;
  blockedBy?: string;
}

export interface AccessSnapshot {
  scope: string;
  nodes: AccessNode[];
  issues: AccessIssue[];
  rootListed?: boolean;
}

interface TrackedAccess {
  id(path: string): string | null | undefined;
  entries(): readonly AccessNode[];
}

export interface AccessObserver {
  observe(nodes: readonly AccessNode[], completeAt?: string): void;
  missing(path: string): void;
  groupAbsences(): string[];
  confirmOrdinaryGroupAbsence(group: AccessNode): void;
}

const flags: Record<AccessAction, string> = {
  update: 'W', 'create-file': 'C', 'create-folder': 'K', rename: 'N', move: 'V', delete: 'D',
};
const messages: Record<AccessReason, string> = {
  'read-only': 'Nextcloud does not allow this change.',
  mount: 'The Nextcloud mount point is protected. Manage its location in Nextcloud.',
  unavailable: 'The Nextcloud path is no longer visible or its identity changed.',
  refused: 'Nextcloud refused the action. Its effective permission could not be confirmed.',
};

export class PathAccessError extends Error {
  constructor(readonly issue: AccessIssue) {
    super(messages[issue.reason] + (issue.blockedBy && issue.blockedBy !== issue.path ? ' ' + issue.blockedBy : ''));
    this.name = 'PathAccessError';
  }
}

function within(path: string, root: string): boolean {
  return path === root || (root ? path.startsWith(root + '/') : true);
}

function mount(node: AccessNode): boolean {
  return node.mountRoot === true || (node.path === '' && node.mountType === 'group');
}

function denies(node: AccessNode, flag: string): boolean {
  return node.restricted?.includes(flag) === true
    || (node.permissions !== undefined && !node.permissions.includes(flag));
}

function restrictedNode(node: AccessNode): boolean {
  return mount(node) || node.protected === true || !!node.restricted || (node.permissions !== undefined
    && (!node.permissions.includes('G') || !(node.directory ? /[CK]/ : /W/).test(node.permissions)));
}

export class PathAccess implements AccessObserver {
  private readonly nodes = new Map<string, AccessNode>();
  private readonly issues = new Map<string, AccessIssue>();
  private rootListed = false;

  constructor(
    private readonly scope: string, previous?: AccessSnapshot,
    private readonly changed?: (state: AccessSnapshot) => void,
    private readonly tracked?: TrackedAccess,
  ) {
    if (previous?.scope !== scope || !Array.isArray(previous.nodes) || !Array.isArray(previous.issues)) return;
    for (const node of previous.nodes) this.nodes.set(node.path, node);
    for (const issue of previous.issues) this.issues.set(issue.path, issue);
    this.rootListed = previous.rootListed === true;
  }

  private publish(): void {
    this.changed?.({ scope: this.scope, nodes: [...this.nodes.values()], issues: this.pending(), rootListed: this.rootListed });
  }

  observe(nodes: readonly AccessNode[], completeAt?: string): void {
    const paths = new Set(nodes.map(node => node.path));
    const ids = new Map<string, number>();
    let changed = false;
    for (const node of nodes) {
      if (node.fileId) ids.set(node.fileId, (ids.get(node.fileId) ?? 0) + 1);
      const old = this.nodes.get(node.path);
      // Before the first full listing, a legacy identity can belong to a revoked share.
      const checkIdentity = restrictedNode(node) || (!this.rootListed && !old?.fileId);
      const priorId = old?.fileId ?? (checkIdentity ? this.tracked?.id(node.path) : undefined);
      if (priorId && node.fileId && priorId !== node.fileId && (checkIdentity || this.sensitive(node.path))) {
        if (old?.unavailable !== 'replaced') {
          this.nodes.set(node.path, { ...(old ?? node), fileId: priorId, unavailable: 'replaced' });
          changed = true;
        }
        continue;
      }
      if (old?.unavailable && !node.fileId) continue;
      const fresh: AccessNode = { ...old, ...node, fileId: node.fileId ?? old?.fileId ?? null, unavailable: undefined };
      if (!old || old.fileId !== fresh.fileId || old.permissions !== fresh.permissions || old.directory !== fresh.directory
        || old.mountRoot !== fresh.mountRoot || old.mountType !== fresh.mountType || old.protected !== fresh.protected
        || old.restricted !== fresh.restricted || old.unavailable !== fresh.unavailable) {
        this.nodes.set(node.path, fresh);
        changed = true;
      }
    }
    if (completeAt !== undefined) {
      for (const [path, node] of this.nodes) {
        if (!within(path, completeAt) || paths.has(path)) continue;
        // A single reappearance of the same identity is a server-side move.
        if (node.fileId && ids.get(node.fileId) === 1 && !mount(node) && !this.issues.has(path)) {
          this.nodes.delete(path);
          changed = true;
        } else if (this.sensitive(path)) {
          changed = this.setMissing(path) || changed;
        } else {
          this.nodes.delete(path);
          changed = true;
        }
      }
    }
    if (completeAt === '' && !this.rootListed) {
      // Older indexes cannot tell a revoked share from a deletion before the first permissions listing.
      for (const node of this.tracked?.entries() ?? []) {
        if (node.fileId && !paths.has(node.path) && !this.nodes.has(node.path) && ids.get(node.fileId) !== 1) {
          this.nodes.set(node.path, { ...node, unavailable: 'missing' });
        }
      }
      this.rootListed = true;
      changed = true;
    }
    if (changed) this.publish();
  }

  private sensitive(path: string): boolean {
    const node = this.nodes.get(path);
    if (node?.unavailable || this.issues.has(path) || (node && restrictedNode(node))) return true;
    return this.ancestor(path, entry => mount(entry) || entry.protected === true) !== undefined;
  }

  private ordinaryGroupPath(node: AccessNode): AccessNode | undefined {
    if (node.unavailable !== 'missing' || mount(node) || this.issues.has(node.path) || node.protected
      || !(node.directory ? /[CK]/ : /W/).test(node.permissions ?? '')) return undefined;
    return this.ancestor(parentDir(node.path), entry => mount(entry) || entry.protected === true);
  }

  groupAbsences(): string[] {
    const groups = new Set<string>();
    for (const node of this.nodes.values()) {
      const owner = this.ordinaryGroupPath(node);
      if (owner?.mountType === 'group' && !owner.unavailable && owner.fileId) groups.add(owner.path);
    }
    return [...groups];
  }

  confirmOrdinaryGroupAbsence(group: AccessNode): void {
    if (group.aclEnabled !== false || this.node(group.path)?.fileId !== group.fileId || this.unavailable(group.path)) return;
    let changed = false;
    for (const node of this.nodes.values()) {
      if (this.ordinaryGroupPath(node)?.path === group.path) changed = this.nodes.delete(node.path) || changed;
    }
    if (changed) this.publish();
  }

  missing(path: string): void {
    if (this.setMissing(path)) this.publish();
  }

  /** A verified, intentional delete performed by this client. */
  forget(path: string): void {
    if (this.nodes.delete(path)) this.publish();
  }

  private setMissing(path: string, reason: AccessNode['unavailable'] = 'missing'): boolean {
    const node = this.nodes.get(path);
    if (!node || node.unavailable === 'replaced' || node.unavailable === reason || !this.sensitive(path)) return false;
    this.nodes.set(path, { ...node, unavailable: reason });
    return true;
  }

  private ancestor(path: string, predicate: (node: AccessNode) => boolean): AccessNode | undefined {
    for (let current = path; ; current = parentDir(current)) {
      const node = this.nodes.get(current);
      if (node && predicate(node)) return node;
      if (!current) return undefined;
    }
  }

  unavailable(path: string): boolean {
    return this.ancestor(path, node => node.unavailable !== undefined || denies(node, 'G')) !== undefined;
  }

  node(path: string): AccessNode | undefined { return this.nodes.get(path); }
  hasMetadata(): boolean { return this.nodes.size > 0; }
  pending(): AccessIssue[] { return [...this.issues.values()]; }
  issue(path: string): AccessIssue | undefined { return this.issues.get(path); }

  unavailablePaths(): string[] {
    return [...this.nodes.values()].filter(node => this.unavailable(node.path)
      && (!node.path || !this.unavailable(parentDir(node.path)))).map(node => node.path);
  }

  held(path: string): boolean {
    if (this.unavailable(path)) return true;
    for (const issue of this.issues.values()) {
      if (within(path, issue.path) || (issue.target !== undefined && within(path, issue.target))) return true;
    }
    return false;
  }

  record(issue: AccessIssue): void {
    const old = this.issues.get(issue.path);
    if (old?.action === issue.action && old.reason === issue.reason && old.target === issue.target && old.blockedBy === issue.blockedBy) return;
    this.issues.set(issue.path, issue);
    this.publish();
  }

  clear(path: string): void {
    if (this.issues.delete(path)) this.publish();
  }

  readOnly(path: string): boolean {
    const node = this.nodes.get(path);
    return this.unavailable(path) || (!!node && !node.directory && denies(node, 'W'));
  }

  denial(action: AccessAction, path: string, target?: string, directory = false): AccessIssue | undefined {
    const issue = (reason: AccessReason, blockedBy = path): AccessIssue => ({ path, action, reason, target, blockedBy });
    if (this.unavailable(path)) return issue('unavailable');
    if (target && this.unavailable(target)) return issue('unavailable', target);
    const creation = action === 'create-file' || action === 'create-folder';
    const structural = action === 'move' || action === 'rename' || action === 'delete';
    const source = this.nodes.get(path);
    if (structural && source && (mount(source) || source.protected)) return issue('mount');
    if (structural && (directory || source?.directory)) {
      for (const entry of this.nodes.values()) {
        if (entry.path === path || !within(entry.path, path)) continue;
        if (mount(entry) || entry.protected) return issue('mount', entry.path);
        if (entry.unavailable || denies(entry, 'G')) return issue('unavailable', entry.path);
        if (denies(entry, flags[action])) return issue('read-only', entry.path);
      }
    }
    if (!creation && source && denies(source, flags[action])) return issue('read-only');

    if (creation || (target && action === 'move')) {
      const owner = parentDir(target ?? path);
      const parent = this.ancestor(owner, node => node.directory);
      if (parent) {
        const flag = parent.path !== owner || action === 'create-folder' || directory || source?.directory ? 'K' : 'C';
        if (denies(parent, flag)) return issue('read-only', parent.path);
      }
    }
    return undefined;
  }

}
