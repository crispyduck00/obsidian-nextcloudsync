// One-way reset: make the vault look like the server, then leave the state DB so the next ordinary sync
// sees no difference. Planning and applying are separate calls; a plan that could not be built reliably
// returns `ok: false` with no actions, so a failed remote listing yields ZERO deletions.
import { TFolder, Vault, App, normalizePath } from 'obsidian';
import { RemoteFileInfo, RemoteDirInfo, SyncSessionSummary } from '../../types';
import { buildMirrorPlan, MirrorPlan, MirrorResult, LocalFileEntry } from '../mirrorPlan';
import { planStateConvergence, planDirConvergence, leftoverFileState } from './convergence';
import { remoteIdOf, remoteRevisionChanged, withTrustedChecksum } from '../remoteIdentity';
import { convergedState } from '../identity/contentIdentity';
import { LocalAdapter, type LocalWriteExpectation } from '../../data/LocalAdapter';
import { StateDB } from '../../data/StateDB';
import { IStatusBar } from '../../ui/StatusBarItem';
import { IWebDAVClient } from '../../network/IWebDAVClient';
import { SyncJournal } from '../session/SyncJournal';
import { MergeBaseRecorder } from '../session/MergeBaseRecorder';
import type { OversizeSkipNotifier } from '../session/OversizeSkipNotifier';
import type { PluginSessionPort } from '../plugins/PluginSyncCoordinator';
import { TransferService } from '../transfer/TransferService';
import { DeletionService } from '../deletion/DeletionService';
import { LocalScanner } from '../scan/LocalScanner';
import { RemoteListingSource } from '../scan/RemoteListingSource';
import { invalidateLocalSignature, withLocalSignature } from '../../data/localSignature';
import { FileLogger } from '../../util/FileLogger';
import { sha256 } from '../../util/hash';
import { assertTrackedParentReadable, replacedRemoteFolders } from '../directory/RemoteFolderGuard';
import { partitionPluginManifestsLast } from '../plugins/pluginPaths';
import { assertUnambiguousLocalPaths } from '../scan/localPathIdentity';

// A port because the counters are shared with an ordinary sync; the status bar must show one notion of progress.
export interface MirrorProgress {
  begin(total: number): void;
  tick(): number;
}

export interface MirrorDeps {
  app: App;
  localAdapter: Pick<LocalAdapter, 'stat' | 'readBinary' | 'list'>;
  stateDB: Pick<StateDB,
    'getFile' | 'setFile' | 'getAllFiles' | 'deleteFile' | 'deleteDir'
    | 'getAllDirs' | 'getDir' | 'setDir' | 'setRemoteRootEtag' | 'setSyncToken'>
    & Partial<Pick<StateDB, 'getRemoteRootFileId'>>;
  statusBar: IStatusBar;
  journal: SyncJournal;
  mergeBase: MergeBaseRecorder;
  plugins: PluginSessionPort;
  transfer: TransferService;
  deletion: DeletionService;
  localScanner: Pick<LocalScanner, 'collectLocalStats'>;
  remoteListing: Pick<RemoteListingSource, 'resolveRemoteChecksums'>;
  progress: MirrorProgress;
  // Turns the mirror's skip tally into the end-of-run notice (docs/spec.md §9.4a).
  oversizeSkips: Pick<OversizeSkipNotifier, 'sessionFinished'>;
  enumerateIncludedConfigPaths(): Promise<string[]>;
  isSystemExcluded(path: string): boolean;
  hasPendingRenames?(): boolean;
  isPermissionHeld?(path: string): boolean;
  isReadOnly?(path: string): boolean;
  // Writes the state DB, the merge bases and the history to disk; rejects when a write fails.
  persist(): Promise<void>;
  // Mirror can run before any sync has, so this may need to connect.
  connect(): Promise<IWebDAVClient>;
  logger?: Pick<FileLogger, 'log'>;
}

// Path reported in MirrorResult.errors when the final state save fails (it belongs to no file).
export const STATE_SAVE_ERROR_PATH = '(state save)';

export class MirrorService {
  constructor(private readonly deps: MirrorDeps) {}

  async planRemoteMirror(onPhase?: (label: string) => void): Promise<MirrorPlan> {
    if (this.deps.hasPendingRenames?.()) {
      return buildMirrorPlan([], [], [], () => false, false, 'Resolve pending renames in Sync status before mirroring.');
    }
    onPhase?.('Connecting to the server…');
    let client: IWebDAVClient;
    try {
      client = await this.deps.connect();
    } catch (err) {
      return buildMirrorPlan([], [], [], () => false, false, `Not connected to the server: ${(err as Error).message}`);
    }

    // Authoritative remote listing (no short-circuit); a failure aborts with zero deletions.
    onPhase?.('Reading the remote file list…');
    let remoteFiles: RemoteFileInfo[];
    let remoteDirs: RemoteDirInfo[];
    try {
      remoteFiles = await client.getFiles('');
      remoteDirs = await client.getDirectories('');
    } catch (err) {
      return buildMirrorPlan([], [], [], () => false, false, `Failed to list the remote: ${(err as Error).message}`);
    }

    this.deps.plugins.begin('manual');
    try {
      await this.deps.plugins.prepare(client, remoteFiles);
      const replaced = replacedRemoteFolders(remoteDirs, this.deps.stateDB, path => this.deps.isSystemExcluded(path));
      if (replaced.size > 0) {
        return buildMirrorPlan([], [], [], () => false, false, `A different Nextcloud folder is now at ${[...replaced][0]}. Check the remote path and permissions.`);
      }
      try {
        return await this.planFromListing(client, remoteFiles, remoteDirs, onPhase);
      } catch (err) {
        return buildMirrorPlan([], [], [], () => false, false, `Could not safely compare local paths: ${(err as Error).message}`);
      }
    } finally {
      this.deps.plugins.discard();
    }
  }

  // Builds the plan once the plugin session has selected the listed plugins (they decide isSystemExcluded).
  private async planFromListing(
    client: IWebDAVClient, remoteFiles: RemoteFileInfo[], remoteDirs: RemoteDirInfo[], onPhase?: (label: string) => void,
  ): Promise<MirrorPlan> {
    onPhase?.('Comparing with local files…');
    const localStats = new Map<string, { size: number; mtime: number }>();
    await this.deps.localScanner.collectLocalStats(localStats);
    for (const p of await this.deps.enumerateIncludedConfigPaths()) {
      const st = await this.deps.localAdapter.stat(p);
      if (st) localStats.set(p, { size: st.size, mtime: st.mtime });
    }

    await this.assertLocalPathIdentity(localStats.keys(), remoteFiles.map(file => file.path));
    const localDirs = this.readLocalDirs();
    await this.assertLocalPathIdentity(localDirs, remoteDirs.map(dir => dir.path), 'folder');

    // An unobserved revision may advertise a previous version's checksum, including on a fresh device.
    // Resolve only same-size candidates. A missing or different-sized local file needs the body anyway.
    const knownHashes = new Map<string, string>();
    remoteFiles = remoteFiles.map(remote => {
      const base = this.deps.stateDB.getFile(remote.path);
      const checked = withTrustedChecksum(remote, base, true);
      if (!checked.checksum && base?.idType === 'etag' && !base.isConflicted && !remoteRevisionChanged(checked, base)
          && remote.size === base.size && remote.fileId === base.remoteFileId) {
        knownHashes.set(remote.path, base.localHash);
      }
      return checked;
    });
    const comparable = remoteFiles.filter(r => localStats.get(r.path)?.size === r.size && !this.deps.isSystemExcluded(r.path));
    onPhase?.('Checking server checksums…');
    await this.deps.remoteListing.resolveRemoteChecksums(client, comparable.filter(r => !knownHashes.has(r.path)), localStats);

    onPhase?.('Checking local files…');
    // Hash only when the remote counterpart has a checksum to compare against; otherwise it is downloaded anyway.
    const remoteChecksum = new Map(comparable.map(r => [r.path, r.checksum ?? knownHashes.get(r.path)]));
    const localFiles: LocalFileEntry[] = [];
    for (const [path, st] of localStats) {
      let hash = '';
      const cs = remoteChecksum.get(path);
      if (cs != null) {
        try {
          hash = await sha256(await this.deps.localAdapter.readBinary(path));
        } catch {
          hash = '';
        }
      }
      localFiles.push({ path, hash, knownRemoteHash: knownHashes.get(path), size: st.size, mtime: st.mtime });
    }

    const held = new Set<string>();
    for (const { path } of localFiles) if (await this.keepsPermissionDraft(path)) held.add(path);
    return buildMirrorPlan(remoteFiles, localFiles, localDirs,
      path => this.deps.isSystemExcluded(path) || this.deps.isPermissionHeld?.(path) === true || held.has(path), true, null, remoteDirs);
  }

  private async keepsPermissionDraft(path: string): Promise<boolean> {
    return await this.permissionWriteExpectation(path) === 'keep';
  }

  private async permissionWriteExpectation(path: string): Promise<LocalWriteExpectation | 'keep' | undefined> {
    if (this.deps.isPermissionHeld?.(path)) return 'keep';
    if (!this.deps.isReadOnly?.(path)) return undefined;
    const stat = await this.deps.localAdapter.stat(path);
    if (!stat) return { stat };
    const base = this.deps.stateDB.getFile(path);
    if (!base || base.isConflicted) return 'keep';
    const hash = await sha256(await this.deps.localAdapter.readBinary(path));
    return hash === base.localHash ? { stat, hash } : 'keep';
  }

  // The caller must pass an `ok:true` plan and have aborted any in-flight sync. Local-only files go through
  // the user's "Deleted files" setting, so they are recoverable.
  async applyRemoteMirror(
    client: IWebDAVClient, plan: MirrorPlan, onProgress?: (done: number, total: number) => void,
  ): Promise<MirrorResult> {
    const result: MirrorResult = { downloaded: 0, deleted: 0, skipped: plan.skipCount, createdDirs: 0, errors: [], pluginsNeedingRestart: [] };
    if (!plan.ok) return result;
    if (client.inspectDirectory) {
      try {
        await assertTrackedParentReadable(client, this.deps.stateDB, '');
        // The confirmation may have been open while Nextcloud access changed without a new ETag.
        if ('observeAccess' in client && this.deps.isPermissionHeld) await client.getFiles('');
      } catch (err) {
        result.errors.push({ path: '', message: `The mirror was stopped before any changes: ${(err as Error).message}` });
        return result;
      }
    }
    if (this.deps.hasPendingRenames?.()) {
      result.errors.push({ path: '', message: 'Resolve pending renames in Sync status before mirroring.' });
      return result;
    }

    const summary = this.deps.journal.newSummary();

    // Total = every action item (downloads + file/folder deletions).
    const total = plan.downloads.length + plan.deleteFiles.length + plan.deleteDirs.length;
    this.deps.progress.begin(total);
    this.deps.statusBar.setStatus('syncing');
    if (total > 0) this.deps.statusBar.setProgress(0, total);
    onProgress?.(0, total);
    // Two statements on purpose: `onProgress?.(this.deps.progress.tick(), ...)` would skip the tick when no
    // callback is supplied, and the status bar would never move.
    const tick = (): void => {
      const done = this.deps.progress.tick();
      onProgress?.(done, total);
    };

    // Whatever happens below, a manual run that skipped files ends with its one count notice (docs/spec.md §9.4a).
    try {
      this.deps.plugins.begin('manual');
      try {
        await this.deps.plugins.prepare(client, plan.remoteFiles);
        try {
          const localStats = new Map<string, { size: number; mtime: number }>();
          await this.deps.localScanner.collectLocalStats(localStats);
          const configPaths = await this.deps.enumerateIncludedConfigPaths();
          await this.assertLocalPathIdentity([...localStats.keys(), ...configPaths, ...plan.deleteFiles], plan.remoteFiles.map(file => file.path));
          await this.assertLocalPathIdentity([...this.readLocalDirs(), ...plan.deleteDirs], plan.remoteDirs.map(dir => dir.path), 'folder');
        } catch (err) {
          result.errors.push({ path: '', message: `The mirror was stopped before any changes: ${(err as Error).message}` });
          summary.errorCount = result.errors.length;
          this.deps.statusBar.setSyncComplete(0, 0, 0, result.errors.length);
          this.deps.oversizeSkips.sessionFinished(summary, 'manual');
          return result;
        }
        await this.runDownloads(client, plan, summary, result, tick);

        // Failures are judged after every deletion ran: a path can still disappear with its parent folder.
        const failedDeletes: Array<{ path: string; message: string; isDir: boolean }> = [];
        const removeLocal = async (path: string, isDir: boolean): Promise<void> => {
          try {
            if (await this.keepsPermissionDraft(path)) throw new Error('Local data was kept because Nextcloud access is restricted.');
            if (await client.remoteExists(path)) throw new Error('The remote path is still present or its status is uncertain. Rebuild the mirror plan.');
            const outcome = await this.deps.deletion.processRemoteDeletion(path, summary, isDir ? 'empty-directory' : 'file');
            if (outcome.status === 'deleted') result.deleted++;
            else if (outcome.status === 'failed') failedDeletes.push({ path, message: outcome.message, isDir });
          } catch (err) {
            failedDeletes.push({ path, message: (err as Error).message, isDir });
          }
          tick();
        };
        for (const path of plan.deleteFiles.filter((p) => !this.deps.isSystemExcluded(p))) await removeLocal(path, false);
        // Local-only folders, child to parent. Dir tracking is dropped inside processRemoteDeletion with the subtree's.
        for (const path of plan.deleteDirs) await removeLocal(path, true);

        const leftoverFiles = new Set<string>();
        const leftoverDirs = new Set<string>();
        for (const f of failedDeletes) {
          if (await this.deps.app.vault.adapter.exists(normalizePath(f.path))) {
            result.errors.push({ path: f.path, message: f.message });
            (f.isDir ? leftoverDirs : leftoverFiles).add(f.path);
          } else {
            result.deleted++;
          }
        }

        // Remote folders missing locally; progress is not ticked because creation is not part of the total.
        for (const path of plan.createDirs) {
          try {
            if (this.deps.isPermissionHeld?.(path)) continue;
            await this.deps.app.vault.adapter.mkdir(normalizePath(path));
            result.createdDirs++;
          } catch (err) {
            result.errors.push({ path, message: (err as Error).message });
          }
        }

        const { toTrack, toDrop } = planStateConvergence(
          plan.remoteFiles,
          new Set(plan.downloads.map((d) => d.path)),
          this.deps.stateDB.getAllFiles().map((f) => f.path),
          (p) => this.deps.isSystemExcluded(p) || this.deps.isPermissionHeld?.(p) === true,
          leftoverFiles,
        );
        const plannedByPath = new Map(plan.skipped.map((s) => [s.path, s] as const));
        // Record the compared bytes and their remote revision for files that did not need a download.
        for (const remote of toTrack) {
          const planned = plannedByPath.get(remote.path);
          const nowStat = await this.deps.localAdapter.stat(remote.path);
          const hash = planned?.hash ?? remote.checksum;
          // A local replacement can retain the size and mtime from the preview.
          if (!planned || !nowStat || nowStat.size !== planned.size || nowStat.mtime !== planned.mtime
              || !hash || await this.readLocalHash(remote.path) !== hash) {
            invalidateLocalSignature(this.deps.stateDB, remote.path);
            void this.deps.logger?.log(`mirror: ${remote.path} changed locally since the plan — left for the next sync`);
            continue;
          }
          const existing = this.deps.stateDB.getFile(remote.path);
          this.deps.stateDB.setFile({
            ...convergedState(remote, hash, nowStat, existing),
            localSize: nowStat.size, localMtime: nowStat.mtime, remoteMtime: remote.lastModified,
          });
        }
        // Also clears entries whose local file was already absent but still tracked.
        for (const path of toDrop) {
          if (await this.keepsPermissionDraft(path)) continue;
          this.deps.stateDB.deleteFile(path);
          this.deps.mergeBase.drop(path);
        }
        // A leftover stays tracked at its current content, so the next sync retries the deletion instead of uploading it.
        for (const path of leftoverFiles) {
          if (await this.keepsPermissionDraft(path)) continue;
          const st = await this.deps.localAdapter.stat(path);
          if (!st) continue;
          let localHash = '';
          try {
            localHash = await sha256(await this.deps.localAdapter.readBinary(path));
          } catch {
            localHash = '';
          }
          const remoteFileId = this.deps.stateDB.getFile(path)?.remoteFileId ?? null;
          this.deps.stateDB.setFile(await withLocalSignature(
            this.deps.localAdapter, leftoverFileState(path, localHash, st, remoteFileId),
          ));
        }
        const localDirsNow = new Set(this.readLocalDirs());
        const dirs = planDirConvergence(
          plan.remoteDirs,
          localDirsNow,
          this.deps.stateDB.getAllDirs().map((d) => d.path),
          (p) => this.deps.isSystemExcluded(p) || this.deps.isPermissionHeld?.(p) === true,
          leftoverDirs,
        );
        for (const d of dirs.toTrack) this.deps.stateDB.setDir({ path: d.path, remoteFileId: d.remoteFileId });
        for (const path of dirs.toDrop) this.deps.stateDB.deleteDir(path);
        // A leftover folder stays tracked: untracked it would be created on the server by the next sync.
        for (const path of leftoverDirs) {
          this.deps.stateDB.setDir({ path, remoteFileId: this.deps.stateDB.getDir(path)?.remoteFileId ?? null });
        }
        // Force a real full scan next sync so convergence is verified without a short-circuit.
        this.deps.stateDB.setRemoteRootEtag(null);
        this.deps.stateDB.setSyncToken('');
      } finally {
        this.finishPlugins(result);
        await this.persistSafely(result);
      }

      // Deletions are counted in summary.downloadedCount (processRemoteDeletion increments it), as in a normal sync.
      summary.errorCount = result.errors.length;
      this.deps.statusBar.setSyncComplete(0, summary.downloadedCount, 0, result.errors.length);
      this.deps.oversizeSkips.sessionFinished(summary, 'manual');
    } catch (err) {
      this.deps.oversizeSkips.sessionFinished(summary, 'manual');
      throw err;
    }

    void this.deps.logger?.log(
      `mirror: applied — downloaded=${result.downloaded}, deleted=${result.deleted}, skipped=${result.skipped}, createdDirs=${result.createdDirs}, errors=${result.errors.length}`,
    );
    return result;
  }

  private async assertLocalPathIdentity(localPaths: Iterable<string>, remotePaths: Iterable<string>, kind: 'file' | 'folder' = 'file'): Promise<void> {
    const included = (paths: Iterable<string>): string[] => [...paths].filter(path => !this.deps.isSystemExcluded(path));
    await assertUnambiguousLocalPaths(this.deps.localAdapter, included(localPaths), included(remotePaths), kind);
  }

  private async readLocalHash(path: string): Promise<string | null> {
    try {
      return await sha256(await this.deps.localAdapter.readBinary(path));
    } catch {
      return null;
    }
  }

  // Remote wins: forced overwrite, not a 3-way merge. Excluded paths (unlisted plugins, data.json of a plugin
  // awaiting restart) are skipped, and plugin manifests go last so a plugin is only loadable once its files are in.
  private async runDownloads(
    client: IWebDAVClient, plan: MirrorPlan, summary: SyncSessionSummary, result: MirrorResult, tick: () => void,
  ): Promise<void> {
    const eligible = plan.downloads.filter((d) => !this.deps.isSystemExcluded(d.path));
    const { rest, manifests } = partitionPluginManifestsLast(eligible, (d) => d.path, this.deps.app.vault.configDir);
    for (const remote of [...rest, ...manifests]) {
      const { remoteId, idType } = remoteIdOf(remote);
      try {
        const expected = await this.permissionWriteExpectation(remote.path);
        if (expected === 'keep') {
          throw new Error('Local data was kept because Nextcloud access is restricted.');
        }
        const before = summary.downloadedCount;
        await this.deps.transfer.downloadFile(client, remote, remoteId, idType, summary, expected);
        if (summary.downloadedCount > before) result.downloaded++;
      } catch (err) {
        result.errors.push({ path: remote.path, message: (err as Error).message });
      }
      tick();
    }
  }

  // Never throws: a failed plugin session end must not stop the state save.
  private finishPlugins(result: MirrorResult): void {
    try {
      result.pluginsNeedingRestart = this.deps.plugins.finish().pluginsNeedingRestart;
    } catch (err) {
      void this.deps.logger?.log(`mirror: plugin session finish failed — ${(err as Error).message}`, 'error');
    }
  }

  // Empty folders included; the vault root is not a folder to track.
  private readLocalDirs(): string[] {
    const vault = this.deps.app.vault as Vault & { getAllFolders?: (includeRoot?: boolean) => TFolder[] };
    return (vault.getAllFolders?.() ?? []).map((f) => f.path).filter((p) => p && p !== '/');
  }

  // Never throws: a failed save is reported as one more error so the result is not shown as a success.
  private async persistSafely(result: MirrorResult): Promise<void> {
    try {
      await this.deps.persist();
    } catch (err) {
      result.errors.push({ path: STATE_SAVE_ERROR_PATH, message: `Could not save the sync state: ${(err as Error).message}` });
      void this.deps.logger?.log(`mirror: state save FAILED — ${(err as Error).message}`, 'error');
    }
  }
}
