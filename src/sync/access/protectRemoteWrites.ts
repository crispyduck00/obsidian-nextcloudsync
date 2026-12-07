import { IWebDAVClient, UploadOptions } from '../../network/IWebDAVClient';
import { parentDir } from '../policy';
import { NetworkError } from '../../types';
import { AccessAction, AccessIssue, AccessNode, PathAccess, PathAccessError } from './PathAccess';

/** Recheck only the paths involved in an actual permission failure or an explicit retry. */
export async function refreshAccess(client: IWebDAVClient, issue: AccessIssue): Promise<(AccessNode | null | undefined)[]> {
  const creation = issue.action === 'create-file' || issue.action === 'create-folder';
  const paths = new Set([creation ? parentDir(issue.path) : issue.path]);
  if (issue.target) paths.add(parentDir(issue.target));
  return Promise.all([...paths].map(async path => client.probeAccess?.(path)));
}

export function protectRemoteWrites(
  client: IWebDAVClient, access: PathAccess,
  hasPendingRename?: (source: string, destination: string) => boolean,
): IWebDAVClient {
  client.observeAccess?.(access);
  const reject = (issue: AccessIssue, tracked: boolean): never => {
    // The existing rename queue owns these issues, including recovery when the paths change.
    if (!tracked) access.record(issue);
    throw new PathAccessError(issue);
  };
  const perform = async <T>(
    action: AccessAction, path: string, operation: () => Promise<T>, target?: string, directory = false, tracked = false,
  ): Promise<T> => {
    const denied = access.denial(action, path, target, directory);
    if (denied) reject(denied, tracked);
    if (access.held(path) || (target && access.held(target))) {
      reject(access.issue(path) ?? { path, action, target, reason: 'refused' }, tracked);
    }
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof NetworkError) || error.status !== 403) throw error;
      const issue = { path, action, target, reason: 'refused' as const };
      await refreshAccess(client, issue).catch(() => undefined);
      return reject(access.denial(action, path, target, directory) ?? issue, tracked);
    }
  };
  const writeAction = (path: string, opts?: UploadOptions): AccessAction =>
    opts?.onlyIfAbsent || (!opts?.ifMatchEtag && !access.node(path)) ? 'create-file' : 'update';
  const moveAction = (path: string, target: string): AccessAction =>
    parentDir(path) === parentDir(target) ? 'rename' : 'move';

  const guarded: Partial<IWebDAVClient> = {
    uploadFile: (path, data, time, opts) =>
      perform(writeAction(path, opts), path, () => client.uploadFile(path, data, time, opts)),
    uploadChunked: (path, data, size, opts) =>
      perform(writeAction(path, opts), path, () => client.uploadChunked(path, data, size, opts)),
    createDirectory: path => perform('create-folder', path, () => client.createDirectory(path), undefined, true),
    createVaultRoot: () => perform('create-folder', '', () => client.createVaultRoot(), undefined, true),
    deleteFile: (path, id, etag) => perform('delete', path, async () => {
      await client.deleteFile(path, id, etag);
      access.forget(path);
    }),
    deleteCollection: path => perform('delete', path, async () => {
      await client.deleteCollection(path);
      access.forget(path);
    }, undefined, true),
    moveFile: (path, target, etag) =>
      perform(moveAction(path, target), path, () => client.moveFile(path, target, etag), target, false, hasPendingRename?.(path, target)),
    restoreVersion: (version, fileId, target) => target
      ? perform('update', target.path, () => client.restoreVersion(version, fileId, target))
      : client.restoreVersion(version, fileId, target),
    lockFile: path => perform(writeAction(path), path, () => client.lockFile(path)),
    // Ctime alignment during a read-only download is optional metadata.
    setCreationTime: async (path, seconds) => access.denial('update', path) || access.held(path)
      ? 'rejected' : client.setCreationTime(path, seconds),
  };
  if (client.moveTrackedFolder) {
    guarded.moveTrackedFolder = (path, target, id, canSend, isExcluded) =>
      perform(moveAction(path, target), path, () => client.moveTrackedFolder!(path, target, id, canSend, isExcluded), target, true, true);
  }
  return new Proxy(client, {
    get(target, key, receiver) {
      if (Object.prototype.hasOwnProperty.call(guarded, key)) return Reflect.get(guarded, key) as unknown;
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}
