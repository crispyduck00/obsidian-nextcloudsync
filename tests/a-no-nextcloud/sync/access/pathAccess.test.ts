import { AccessNode, AccessSnapshot, PathAccess } from '../../../../src/sync/access/PathAccess';
import { protectRemoteWrites } from '../../../../src/sync/access/protectRemoteWrites';
import { IWebDAVClient } from '../../../../src/network/IWebDAVClient';
import { NetworkError } from '../../../../src/types';

function node(path: string, permissions?: string, props: Partial<AccessNode> = {}): AccessNode {
  return { path, fileId: path || 'root', permissions, directory: false, ...props };
}

describe('effective Nextcloud access', () => {
  it('uses the child rights and protects mounted roots and their ancestors', () => {
    const access = new PathAccess('vault');
    access.observe([
      node('Parent', 'GDNVCK', { directory: true }),
      node('Parent/Team', 'RGMDNVCK', { directory: true, mountRoot: true, mountType: 'group' }),
      node('Parent/Team/School', 'G', { directory: true }),
      node('Parent/Team/School/Read.md', 'G'),
      node('Parent/Team/School/Write.md', 'GWNV'),
    ], '');
    expect(access.denial('rename', 'Parent', 'Other', true)).toMatchObject({ reason: 'mount', blockedBy: 'Parent/Team' });
    expect(access.denial('delete', 'Parent/Team')).toMatchObject({ reason: 'mount' });
    expect(access.denial('create-file', 'Parent/Team/New.md')).toBeUndefined();
    expect(access.denial('create-file', 'Parent/Team/School/New.md')).toMatchObject({ reason: 'read-only' });
    expect(access.readOnly('Parent/Team/School/Read.md')).toBe(true);
    expect(access.readOnly('Parent/Team/School/Write.md')).toBe(false);
    expect(access.denial('delete', 'Parent/Team/School/Write.md')).toMatchObject({ reason: 'read-only' });
  });

  it('uses create rights at the actual target and separates N, V and D', () => {
    const access = new PathAccess('vault');
    access.observe([
      node('Source.md', 'GN'),
      node('Open', 'GCK', { directory: true }),
      node('Files', 'GC', { directory: true }),
      node('Open/Item.md', 'GV'),
    ]);
    expect(access.denial('rename', 'Source.md', 'Next.md')).toBeUndefined();
    expect(access.denial('move', 'Source.md', 'Open/Next.md')).toMatchObject({ reason: 'read-only' });
    expect(access.denial('move', 'Open/Item.md', 'Files/Item.md')).toBeUndefined();
    expect(access.denial('create-folder', 'Files/Nested')).toMatchObject({ blockedBy: 'Files' });
    expect(access.denial('create-file', 'Files/Nested/Next.md')).toMatchObject({ blockedBy: 'Files' });
    expect(access.denial('delete', 'Open/Item.md')).toMatchObject({ reason: 'read-only' });
  });

  it('retains the restrictions of a missing share and refuses to bind a replacement identity', () => {
    const access = new PathAccess('vault');
    const share = node('Shared', 'SG', { directory: true, mountRoot: true });
    const child = node('Shared/Note.md', 'G');
    access.observe([share, child], '');
    access.observe([], '');
    expect(access.unavailablePaths()).toEqual(['Shared']);
    expect(access.held(child.path)).toBe(true);
    access.observe([{ ...share, fileId: 'other', permissions: 'GCK', mountRoot: false }], '');
    expect(access.unavailablePaths()).toEqual(['Shared']);
    expect(access.node(share.path)?.fileId).toBe('Shared');
    access.observe([share, child], '');
    expect(access.unavailablePaths()).toEqual([]);
    expect(access.readOnly(child.path)).toBe(true);
  });

  it('holds a new share that replaces a previously writable private file at the same path', () => {
    const access = new PathAccess('vault');
    const original = node('Note.md', 'GWDNV');
    access.observe([original], '');
    access.observe([node(original.path, 'SG', { fileId: 'incoming-share', mountRoot: true })], '');
    expect(access.unavailable(original.path)).toBe(true);
    expect(access.node(original.path)?.fileId).toBe(original.fileId);
    access.observe([original], '');
    expect(access.held(original.path)).toBe(false);
  });

  it('allows a verified move and ordinary private deletion to reconcile', () => {
    const access = new PathAccess('vault');
    const mount = node('Team', 'GMCK', { directory: true, mountRoot: true });
    const moved = node('Team/Old.md', 'GW');
    access.observe([mount, moved, node('Private.md', 'GW')], '');
    access.observe([mount, { ...moved, path: 'Team/New.md' }], '');
    expect(access.held(moved.path)).toBe(false);
    expect(access.held('Private.md')).toBe(false);
  });

  it('holds missing RC25 files only on the first complete vault listing', () => {
    const missing = node('Missing share.md');
    const moved = node('Old name.md');
    const normal = node('Visible.md', 'GWDNV');
    const entries = jest.fn(() => [missing, moved, normal]);
    const tracked = { id: () => undefined, entries };
    let saved: AccessSnapshot | undefined;
    const access = new PathAccess('vault', undefined, snapshot => { saved = snapshot; }, tracked);

    access.observe([normal], 'Folder');
    expect(entries).not.toHaveBeenCalled();
    access.observe([normal, { ...moved, path: 'New name.md' }], '');
    expect(access.unavailablePaths()).toEqual([missing.path]);
    expect(access.held(moved.path)).toBe(false);

    const restarted = new PathAccess('vault', saved, undefined, tracked);
    restarted.observe([{ ...missing, fileId: 'replacement', permissions: 'GW' }], '');
    expect(restarted.node(missing.path)?.fileId).toBe(missing.fileId);
    expect(restarted.held(missing.path)).toBe(true);
    expect(restarted.held(normal.path)).toBe(false);
    restarted.observe([{ ...missing, permissions: 'G' }], '');
    expect(restarted.unavailablePaths()).toEqual([]);
    expect(restarted.readOnly(missing.path)).toBe(true);
    expect(entries).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, ''])('holds a writable replacement before the first permissions baseline (%s)', completeAt => {
    const original = node('Former share.md', 'G', { fileId: 'original' });
    const replacement = node(original.path, 'GWDNV', { fileId: 'new-private-file' });
    const tracked = { id: () => original.fileId, entries: () => [original] };
    let saved: AccessSnapshot | undefined;
    const access = new PathAccess('vault', undefined, snapshot => { saved = snapshot; }, tracked);

    access.observe([replacement], completeAt);
    expect(access.node(original.path)?.fileId).toBe(original.fileId);
    expect(access.held(original.path)).toBe(true);

    const restarted = new PathAccess('vault', saved, undefined, tracked);
    restarted.observe([replacement], '');
    expect(restarted.held(original.path)).toBe(true);
    restarted.observe([original], '');
    expect(restarted.held(original.path)).toBe(false);
  });

  it.each([undefined, ''])('lets an ordinary writable file be replaced after observing its permissions (%s)', completeAt => {
    const original = node('Private.md', 'GWDNV');
    const replacement = { ...original, fileId: 'other-private-file' };
    const tracked = { id: () => original.fileId, entries: () => [original] };
    const access = new PathAccess('vault', undefined, undefined, tracked);
    access.observe([original], completeAt);
    access.observe([replacement], '');
    expect(access.node(original.path)?.fileId).toBe(replacement.fileId);
    expect(access.held(original.path)).toBe(false);
  });

  it('keeps pending changes across restarts, scoped to the account', () => {
    let saved: AccessSnapshot | undefined;
    const access = new PathAccess('account A', undefined, snapshot => { saved = snapshot; });
    access.observe([node('File.md', 'G')]);
    access.record({ path: 'File.md', action: 'update', reason: 'read-only' });
    expect(new PathAccess('account A', saved).held('File.md')).toBe(true);
    expect(new PathAccess('account B', saved).held('File.md')).toBe(false);
  });

  it('leaves old rights in force if the server omits the optional property', () => {
    const access = new PathAccess('vault');
    access.observe([node('File.md', 'G')]);
    access.observe([{ path: 'File.md', fileId: 'File.md', directory: false }]);
    expect(access.readOnly('File.md')).toBe(true);
    expect(access.denial('update', 'Unknown.md')).toBeUndefined();
  });

  it('parks one rejected 403 with a targeted probe and never repeats the denied PUT', async () => {
    const access = new PathAccess('vault');
    const put = jest.fn().mockRejectedValue(new NetworkError(403, 'Not permitted', 'PUT'));
    const probe = jest.fn(async (path: string) => {
      const current = node(path, 'G');
      access.observe([current]);
      return current;
    });
    access.observe([node('File.md', 'GW')]);
    const client = protectRemoteWrites({ uploadFile: put, probeAccess: probe } as unknown as IWebDAVClient, access);
    for (let i = 0; i < 2; i++) {
      await expect(client.uploadFile('File.md', new ArrayBuffer(1), undefined, { ifMatchEtag: 'old' })).rejects.toMatchObject({
        issue: { path: 'File.md', reason: 'read-only' },
      });
    }
    expect(put).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(access.pending()).toHaveLength(1);
  });

  it('probes the source and destination folder after a MOVE is refused', async () => {
    const access = new PathAccess('vault');
    const path = 'Quick.md';
    const target = 'School/Quick.md';
    const source = node(path, 'GWVND');
    const folder = node('School', 'GCK', { directory: true });
    access.observe([source, folder]);
    const moveFile = jest.fn().mockRejectedValue(new NetworkError(403, 'Not permitted', 'MOVE'));
    const probeAccess = jest.fn(async (p: string) => {
      const current = p === path ? source : { ...folder, permissions: 'G' };
      access.observe([current]);
      return current;
    });
    const client = protectRemoteWrites({ moveFile, probeAccess } as unknown as IWebDAVClient, access);
    await expect(client.moveFile(path, target)).rejects.toMatchObject({
      issue: { action: 'move', path, target, blockedBy: 'School', reason: 'read-only' },
    });
    await expect(client.moveFile(path, target)).rejects.toThrow();
    expect(probeAccess.mock.calls).toEqual([[path], ['School']]);
    expect(moveFile).toHaveBeenCalledTimes(1);
    expect(access.held(target)).toBe(true);
  });

  it.each(['chunked upload', 'versions restore'])('parks a 403 from %s until the file access is checked', async kind => {
    const access = new PathAccess('vault');
    const path = 'School/Note.md';
    const initial = node(path, 'GW');
    access.observe([initial]);
    const write = jest.fn().mockRejectedValue(new NetworkError(403, 'Not permitted', 'MOVE'));
    const probeAccess = jest.fn(async () => {
      const current = { ...initial, permissions: 'G' };
      access.observe([current]);
      return current;
    });
    const client = protectRemoteWrites({ uploadChunked: write, restoreVersion: write, probeAccess } as unknown as IWebDAVClient, access);
    const tryWrite = () => kind === 'chunked upload'
      ? client.uploadChunked(path, new ArrayBuffer(2), 1, { ifMatchEtag: 'old' })
      : client.restoreVersion({ versionId: 'old', href: 'old', lastModified: 0, size: 2 }, path, { path, etag: 'current' });
    await expect(tryWrite()).rejects.toMatchObject({ issue: { path, action: 'update', reason: 'read-only' } });
    await expect(tryWrite()).rejects.toThrow();
    expect(write).toHaveBeenCalledTimes(1);
    expect(probeAccess.mock.calls).toEqual([[path]]);
  });

  it.each([401, 412, 423, 507])('keeps HTTP %i in its existing error path', async status => {
    const access = new PathAccess('vault');
    const error = new NetworkError(status, 'failure', 'PUT');
    const probe = jest.fn();
    const client = protectRemoteWrites({
      uploadFile: async () => { throw error; },
      probeAccess: probe,
    } as unknown as IWebDAVClient, access);
    await expect(client.uploadFile('File.md', new ArrayBuffer(1))).rejects.toBe(error);
    expect(access.pending()).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
  });
});
