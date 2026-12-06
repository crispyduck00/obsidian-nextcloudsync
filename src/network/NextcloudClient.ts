import { RequestUrlParam, RequestUrlResponse } from 'obsidian';
import { requestUrlWithTimeout } from './requestWithTimeout';
import { parseServerUrl } from './serverUrl';
import {
  NextcloudFeatures,
  RemoteFileInfo,
  RemoteDirInfo,
  SyncChanges,
  FileVersion,
  NetworkError,
  SyncTokenExpiredError,
  ConflictError,
  FolderMoveBlockedError,
  FeatureUnsupportedError,
  FileLockedError,
  MaintenanceModeError,
  PreconditionFailedError,
  RemoteRootMissingError,
  RemoteRootChangedError,
  RemoteDirCreateError,
  VaultRootOutcome,
  ServerLockedError,
  AppPasswordReader,
  CredentialsNotFoundError,
} from '../types';
import { IWebDAVClient, type DirectoryCreationObserver, type RemoteRootInfo, type TrackedDirectories, type UploadOptions } from './IWebDAVClient';
import { DavSyncSettings } from '../types';
import { toRemotePath, fromRemotePath, hrefToRelative, encodeRemoteUrl, encodeServerUrl, ensureRemoteDir, mkcolStrict, prepareMissingParentRetry, isTransportFailure } from './remotePath';
import { RemoteDirCache } from './RemoteDirCache';
import { sha256 } from '../util/hash';
import { PARSE_YIELD_EVERY } from '../util/limits';
import { NO_CACHE_HEADERS } from './noCacheHeaders';
import {
  readMultistatus, readSyncToken, readHref, readProp, readStatusText,
  readIsCollection, readDavProps, readOwncloudProps, readNextcloudProps, readLockDiscoveryOwner,
  readPropPatchOutcome, MultistatusUnreadableError, NC_NS, readRemovalProtection, confirmsEmptyCollection,
} from './dav/propfind';
import { isValidCreationMs, creationSeconds } from '../util/creationTime';
import { withRetry } from '../util/retry';
import { FolderMoveDav } from './dav/folderMove';
import type { AccessNode, AccessObserver } from '../sync/access/PathAccess';

const ACCESS_PROPERTIES = '<oc:permissions/><nc:is-mount-root/><nc:mount-type/>'
  + '<nc:is-protected/><nc:is-deletable/><nc:is-renameable/><nc:is-moveable/>';

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  <d:prop>
    <d:getetag/>
    <d:getcontentlength/>
    <d:getlastmodified/>
    <d:resourcetype/>
    <d:sync-token/>
    <oc:checksums/>
    <oc:fileid/>
    <nc:creation_time/>
  </d:prop>
</d:propfind>`;

const ACCESS_BODY = PROPFIND_BODY.replace('<oc:fileid/>', '<oc:fileid/>' + ACCESS_PROPERTIES);

const DIRECTORY_PROTECTION_BODY = `<?xml version="1.0"?>
<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  <d:prop><d:resourcetype/><oc:fileid/><oc:permissions/><nc:is-mount-root/><nc:mount-type/>
    <nc:is-protected/><nc:is-deletable/><nc:is-renameable/><nc:is-moveable/></d:prop>
</d:propfind>`;

// Depth:0 PROPFIND for D:lockdiscovery only, sent once after a 423.
const LOCKDISCOVERY_BODY = `<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:lockdiscovery/></D:prop></D:propfind>`;

const REPORT_BODY = (syncToken: string) => `<?xml version="1.0" encoding="utf-8" ?>
<d:sync-collection xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  <d:sync-token>${syncToken}</d:sync-token>
  <d:sync-level>infinite</d:sync-level>
  <d:prop>
    <d:getetag/>
    <d:getcontentlength/>
    <d:getlastmodified/>
    <d:resourcetype/>
    <oc:checksums/>
    <oc:fileid/>
    <nc:creation_time/>
  </d:prop>
</d:sync-collection>`;

// OCS answered nothing: the capability set used when OCS is not asked at all or does not answer.
const NO_CAPABILITIES = { ocsAnswered: false, version: '', hasChecksums: false, hasFilesLocking: false, hasBulkUpload: false };

function readCreatedFileId(headers?: Record<string, string>): string | null {
  // Nextcloud's OC-FileId contains the padded numeric oc:fileid and its instance suffix.
  const header = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === 'oc-fileid')?.[1];
  return /^0*([1-9]\d*)(?:oc[a-z0-9]+)?$/i.exec(header?.trim() ?? '')?.[1] ?? null;
}

function reportUpload(response: RequestUrlResponse, opts?: UploadOptions): void {
  if (opts?.onUploadedEtag) {
    const etag = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === 'etag')?.[1];
    if (etag) opts.onUploadedEtag(etag.replace(/"/g, ''));
  }
  if (response.status !== 201 || !opts?.onlyIfAbsent || !opts.onCreatedFileId) return;
  const fileId = readCreatedFileId(response.headers);
  if (fileId) opts.onCreatedFileId(fileId);
}

// Reads a probe body as a JSON object; anything else is "no evidence", never an exception (docs/spec.md §3).
function readJsonObject(res: RequestUrlResponse): Record<string, unknown> | null {
  try {
    const v: unknown = res.json;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
    return v as Record<string, unknown>;
  } catch {
    // The body is not JSON: treat it as no evidence rather than failing the connection.
    return null;
  }
}

export class NextcloudClient implements IWebDAVClient {
  private features: NextcloudFeatures | null = null;
  private readonly createdDirs = new RemoteDirCache();
  private existingRootRequired = false;
  private knownDirectories?: TrackedDirectories;
  private accessObserver?: AccessObserver;
  onTeamMountListing?: IWebDAVClient['onTeamMountListing'];

  constructor(
    private readonly settings: DavSyncSettings,
    private readonly readAppPassword: AppPasswordReader,
    // Remote base folder (usually the Vault name); '' = directly under the files root.
    private readonly remoteBase: string = '',
    private readonly diag?: (msg: string) => void,
  ) {}

  observeAccess(observer: AccessObserver): void { this.accessObserver = observer; }

  async probeAccess(path: string, includeAcl = false): Promise<AccessNode | null> {
    const res = await this.reqReadonly({
      url: this.remoteUrl(path), method: 'PROPFIND', throw: false,
      body: includeAcl ? ACCESS_BODY.replace('<oc:fileid/>', '<oc:fileid/><nc:acl-enabled/>') : ACCESS_BODY,
      headers: { Authorization: this.authHeader, Depth: '0', 'Content-Type': 'application/xml; charset=utf-8', ...NO_CACHE_HEADERS },
    });
    if (res.status === 404) {
      this.accessObserver?.missing(path);
      return null;
    }
    if (res.status !== 207) throw new NetworkError(res.status, res.text, 'PROPFIND');
    const responses = readMultistatus(res.text, { op: 'probeAccess', path, status: res.status, method: 'PROPFIND' });
    const response = responses.find(entry => hrefToRelative(this.baseUrl, this.remoteBase, readHref(entry)) === path);
    const prop = response && readProp(response);
    if (!prop) return null;
    const node = this.readAccessNode(path, prop);
    this.accessObserver?.observe([node]);
    return node;
  }

  private readAccessNode(path: string, prop: Element): AccessNode {
    const value = (name: string, ns = NC_NS) => prop.getElementsByTagNameNS(ns, name)[0]?.textContent?.trim();
    const bool = (name: string) => {
      const raw = value(name)?.toLowerCase();
      return raw === 'true' || raw === '1' ? true : raw === 'false' || raw === '0' ? false : undefined;
    };
    const permissions = value('permissions', 'http://owncloud.org/ns');
    const mountRoot = bool('is-mount-root');
    const mountType = value('mount-type');
    const protection = bool('is-protected');
    // This DAV boolean is an empty successful prop when Group Folders reports false.
    const aclEnabled = value('acl-enabled') === '' ? false : bool('acl-enabled');
    const restricted = [['is-deletable', 'D'], ['is-renameable', 'N'], ['is-moveable', 'V']]
      .filter(([name]) => bool(name) === false).map(([, flag]) => flag).join('');
    return { path, fileId: readOwncloudProps(prop).fileId, directory: readIsCollection(prop),
      ...(permissions !== undefined ? { permissions } : {}), ...(mountRoot !== undefined ? { mountRoot } : {}),
      ...(mountType !== undefined ? { mountType } : {}), ...(protection !== undefined ? { protected: protection } : {}),
      ...(aclEnabled !== undefined ? { aclEnabled } : {}),
      ...(permissions !== undefined || restricted ? { restricted } : {}) };
  }

  private get baseUrl(): string {
    // encodeServerUrl: the configured Server URL may end in a subfolder containing a space or
    // non-ASCII characters, and it is the base of every request URL (see remotePath.ts).
    return encodeServerUrl(this.settings.serverUrl.replace(/\/$/, ''));
  }

  // Derived by stripping /remote.php/... or /public.php/... and everything after it from the WebDAV endpoint URL (docs/spec.md §3).
  private serverBaseUrl(): string {
    return encodeServerUrl(parseServerUrl(this.settings.serverUrl).rootUrl.replace(/\/$/, ''));
  }

  // Base URL for the account-only DAV namespaces (versions, uploads). A public link share has no account behind its
  // credentials, so building this URL is refused before any request leaves (docs/spec.md §3).
  private davBase(namespace: 'versions' | 'uploads'): string {
    if (parseServerUrl(this.settings.serverUrl).isPublicShare) {
      throw new FeatureUnsupportedError(namespace === 'versions' ? 'versions' : 'chunked-upload');
    }
    return `${this.serverBaseUrl()}/remote.php/dav/${namespace}/${encodeURIComponent(this.settings.username)}`;
  }

  private remoteUrl(rel: string): string {
    return encodeRemoteUrl(this.baseUrl, toRemotePath(this.remoteBase, rel));
  }

  private get authHeader(): string {
    const password = this.readAppPassword();
    // Read on every request so a changed secret applies without a restart (docs/spec.md §15.2).
    if (!password) throw new CredentialsNotFoundError();
    const credentials = `${this.settings.username}:${password}`;
    const bytes = new TextEncoder().encode(credentials);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
    return `Basic ${btoa(binary)}`;
  }

  // ms; 0 = unbounded. Read live so a settings change applies on the next request.
  private get timeoutMs(): number {
    return (this.settings.networkTimeoutSeconds ?? 0) * 1000;
  }

  private req(params: RequestUrlParam): Promise<RequestUrlResponse> {
    return requestUrlWithTimeout(params, this.timeoutMs);
  }

  // Read-only requests (PROPFIND/GET) retry up to 2x: req() rejects only when no HTTP response arrived, so every rejection here is
  // transient. Logs one debug line per retry. Writes and the REPORT-based sync-token/getChanges calls stay on plain req() (docs/spec.md §5.6a).
  private reqReadonly(params: RequestUrlParam): Promise<RequestUrlResponse> {
    return withRetry(() => this.req(params), 2, 1000, (err) => {
      this.diag?.(`reqReadonly retry: ${params.method ?? 'GET'} ${params.url} (${err instanceof Error ? err.message : String(err)})`);
      return true;
    });
  }

  async connect(): Promise<NextcloudFeatures> {
    const { rootUrl, isPublicShare } = parseServerUrl(this.settings.serverUrl);
    const status = await this.probeStatus(rootUrl);
    // A public link share authenticates with the share token; sending that to OCS counts as a failed login for the server's
    // brute-force protection, which then blocks the source IP with 429. So no OCS request is sent for a public share (docs/spec.md §3).
    const cap = isPublicShare ? NO_CAPABILITIES : await this.probeCapabilities(rootUrl);
    const syncToken = await this.getSyncToken();

    // Detection comes from what the probes ANSWERED. Capabilities is the primary witness (every flag derives from it);
    // the /status.php versionstring is the second, so a genuine Nextcloud with OCS closed off (401/403) or a public share
    // is not misfiled as plain WebDAV. The product name field is deliberately not read: it can be customised or absent.
    // Neither answering means WebDAVFactory should use StandardWebDAVClient.
    const isNextcloud = cap.ocsAnswered || status.versionString !== null;

    this.features = {
      isNextcloud,
      version: cap.version || status.versionString || '',
      hasChecksums: cap.hasChecksums,
      hasFilesLocking: cap.hasFilesLocking,
      hasBulkUpload: cap.hasBulkUpload,
      hasAccountDav: isNextcloud && !isPublicShare,
      syncToken,
    };
    return this.features;
  }

  /** GET <root>/status.php without credentials. Throws MaintenanceModeError when the server says so; otherwise returns the versionstring witness (null = no witness). */
  private async probeStatus(rootUrl: string): Promise<{ versionString: string | null }> {
    const res = await this.reqReadonly({ url: rootUrl + '/status.php', method: 'GET', headers: { ...NO_CACHE_HEADERS }, throw: false });
    if (res.status !== 200) return { versionString: null };
    const body = readJsonObject(res);
    if (body?.maintenance === true) {
      throw new MaintenanceModeError();
    }
    return { versionString: typeof body?.versionstring === 'string' ? body.versionstring : null };
  }

  /** GET <root>/ocs/v1.php/cloud/capabilities with credentials. Every capability flag derives from this answer. */
  private async probeCapabilities(rootUrl: string): Promise<{
    ocsAnswered: boolean;
    version: string;
    hasChecksums: boolean;
    hasFilesLocking: boolean;
    hasBulkUpload: boolean;
  }> {
    const res = await this.reqReadonly({
      url: rootUrl + '/ocs/v1.php/cloud/capabilities?format=json',
      method: 'GET',
      headers: { Authorization: this.authHeader, 'OCS-APIRequest': 'true', ...NO_CACHE_HEADERS },
      throw: false,
    });
    if (res.status !== 200) return NO_CAPABILITIES;
    const ocs = readJsonObject(res)?.ocs;
    const data = typeof ocs === 'object' && ocs !== null ? (ocs as Record<string, unknown>).data as Record<string, unknown> | undefined : undefined;
    const versionString = (data?.version as Record<string, unknown> | undefined)?.string;
    const caps = data?.capabilities as Record<string, unknown> | undefined;
    const checksums = caps?.checksums as Record<string, unknown> | undefined;
    // When the files_lock app is enabled, capabilities.files.locking contains a version string.
    const files = caps?.files as Record<string, unknown> | undefined;
    // capabilities.dav.bulkupload (a version string) when supported; absent => per-file PUT.
    const dav = caps?.dav as Record<string, unknown> | undefined;
    return {
      ocsAnswered: data != null,
      version: typeof versionString === 'string' ? versionString : '',
      hasChecksums: Array.isArray(checksums?.supportedTypes) && (checksums.supportedTypes as string[]).length > 0,
      hasFilesLocking: files?.locking != null && files.locking !== false,
      hasBulkUpload: dav?.bulkupload != null && dav.bulkupload !== false,
    };
  }

  async getFiles(path: string): Promise<RemoteFileInfo[]> {
    const observeMounts = path === '' && this.settings.useClientPush && !!this.onTeamMountListing;
    const res = await this.reqReadonly({
      url: this.remoteUrl(path),
      method: 'PROPFIND',
      headers: {
        Authorization: this.authHeader,
        Depth: 'infinity',
        'Content-Type': 'application/xml; charset=utf-8',
        ...NO_CACHE_HEADERS,
      },
      body: this.accessObserver ? ACCESS_BODY : observeMounts
        ? PROPFIND_BODY.replace('<oc:fileid/>', '<oc:fileid/><nc:mount-type/><nc:is-mount-root/>')
        : PROPFIND_BODY,
      throw: false,
    });
    // A 404 on the vault folder itself is NOT an empty listing (issue #50, docs/spec.md §5.2): an empty listing drives absence-based
    // deletion, a missing folder drives a re-seed. Subpaths keep the empty meaning.
    if (res.status === 404) {
      this.accessObserver?.missing(path);
      if (path === '') throw new RemoteRootMissingError();
      return [];
    }
    if (res.status !== 207) throw new NetworkError(res.status, res.text, 'PROPFIND');
    const files = await this.parsePropfindResponse(res.text, { op: 'getFiles', path, status: res.status, method: 'PROPFIND' }, observeMounts);
    // App ACL metadata can require a database lookup. Ask once per affected mount, only when
    // an otherwise ordinary deletion might instead be an ACL-hidden path.
    const observer = this.accessObserver;
    if (observer) await Promise.all(observer.groupAbsences().map(async mount => {
      const group = await this.probeAccess(mount, true).catch(() => null);
      if (group) observer.confirmOrdinaryGroupAbsence(group);
    }));
    return files;
  }

  // Depth:0 state of ONE file (docs/spec.md §5.7), parsed by the SAME parsePropfindResponse as the full scan so processRemoteFile
  // can be reused. A collection yields no entry, hence null. Unlike getFiles, a non-207 other than 404 THROWS: reading an
  // ambiguous failure as "absent" would send the caller down the create path and blind-overwrite the file.
  async statFile(remotePath: string, includePermissions = false): Promise<RemoteFileInfo | null> {
    const res = await this.reqReadonly({
      url: this.remoteUrl(remotePath),
      method: 'PROPFIND',
      headers: {
        Authorization: this.authHeader,
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
        ...NO_CACHE_HEADERS,
      },
      body: this.accessObserver ? ACCESS_BODY
        : includePermissions ? PROPFIND_BODY.replace('<oc:fileid/>', '<oc:fileid/><oc:permissions/>') : PROPFIND_BODY,
      throw: false,
    });
    if (res.status === 404) {
      this.accessObserver?.missing(remotePath);
      return null;
    }
    if (res.status !== 207) throw new NetworkError(res.status, res.text, 'PROPFIND');
    const entries = await this.parsePropfindResponse(res.text, { op: 'statFile', path: remotePath, status: res.status, method: 'PROPFIND' });
    return entries.find(file => file.path === remotePath) ?? null;
  }

  async getRootInfo(): Promise<RemoteRootInfo> {
    // Root-ETag short-circuit (docs/spec.md §8a.5): a single Depth:0 PROPFIND on the vault root. Nextcloud
    // returns oc:fileid in the same response, which lets Client Push recognise root-folder ETag
    // propagation without a second request. Never throws: every ambiguous outcome returns nulls so
    // callers conservatively use the ordinary full reconciliation path.
    try {
      const res = await this.reqReadonly({
        url: this.remoteUrl(''),
        method: 'PROPFIND',
        headers: { Authorization: this.authHeader, Depth: '0', 'Content-Type': 'application/xml; charset=utf-8', ...NO_CACHE_HEADERS },
        body: this.accessObserver ? ACCESS_BODY : PROPFIND_BODY,
        throw: false,
      });
      if (res.status !== 207) return { etag: null, fileId: null };
      const responses = readMultistatus(res.text, { op: 'getRootInfo', path: '', status: res.status, method: 'PROPFIND' });
      this.verifyListedRoot(responses);
      const prop = readProp(responses[0]);
      if (!prop) return { etag: null, fileId: null };
      if (this.accessObserver && hrefToRelative(this.baseUrl, this.remoteBase, readHref(responses[0])) === '') {
        this.accessObserver.observe([this.readAccessNode('', prop)]);
      }

      const etagRaw = prop.getElementsByTagNameNS('DAV:', 'getetag')[0]?.textContent?.replace(/"/g, '') ?? null;
      const etag = etagRaw && etagRaw.length > 0 ? etagRaw : null;
      const rootFileId = readOwncloudProps(prop).fileId?.trim() || null;
      return { etag, fileId: rootFileId };
    } catch {
      return { etag: null, fileId: null };
    }
  }

  async getRootEtag(): Promise<string | null> {
    return (await this.getRootInfo()).etag;
  }

  async getDirectories(path: string): Promise<RemoteDirInfo[]> {
    const res = await this.reqReadonly({
      url: this.remoteUrl(path),
      method: 'PROPFIND',
      headers: {
        Authorization: this.authHeader,
        Depth: 'infinity',
        'Content-Type': 'application/xml; charset=utf-8',
        ...NO_CACHE_HEADERS,
      },
      body: PROPFIND_BODY,
      throw: false,
    });
    if (res.status === 404) {
      if (!path && this.existingRootRequired) throw new RemoteRootMissingError();
      return [];
    }
    if (res.status !== 207) throw new NetworkError(res.status, res.text, 'PROPFIND');
    return await this.parsePropfindDirectories(res.text, { op: 'getDirectories', path, status: res.status, method: 'PROPFIND' });
  }

  async inspectDirectory(path: string, includeDescendants = false, isExcluded?: (path: string) => boolean): Promise<{ protected: boolean; fileId: string | null } | null> {
    const res = await this.reqReadonly({
      url: this.remoteUrl(path), method: 'PROPFIND', body: DIRECTORY_PROTECTION_BODY, throw: false,
      headers: { Authorization: this.authHeader, Depth: includeDescendants ? 'infinity' : '0',
        'Content-Type': 'application/xml; charset=utf-8', ...NO_CACHE_HEADERS },
    });
    if (res.status === 404) return null;
    if (res.status !== 207) throw new NetworkError(res.status, res.text, 'PROPFIND');
    const responses = readMultistatus(res.text, { op: 'inspectDirectory', path, status: res.status, method: 'PROPFIND' });
    let found = false;
    let fileId: string | null = null;
    let protectedEntry = false;
    for (const [index, response] of responses.entries()) {
      if (index > 0 && index % PARSE_YIELD_EVERY === 0) await new Promise(resolve => window.setTimeout(resolve, 0));
      const relative = hrefToRelative(this.baseUrl, this.remoteBase, readHref(response));
      if (relative !== path && (!includeDescendants || !relative?.startsWith(`${path}/`))) continue;
      const prop = readProp(response);
      if (relative === path && prop && readIsCollection(prop)) {
        found = true;
        fileId = readOwncloudProps(prop).fileId;
      }
      if (!prop || readRemovalProtection(prop) || (relative !== null && isExcluded?.(relative))) protectedEntry = true;
    }
    if (!found) throw new Error(`Nextcloud did not confirm directory ${path}.`);
    return { protected: protectedEntry, fileId };
  }

  async isRemoteDirEmpty(path: string): Promise<boolean> {
    // Depth:1 lists the collection plus its children; "empty" (rmdir semantics) iff the only response is the collection itself.
    // Conservative on any ambiguity, including an unreadable body, so a recursive DELETE never targets a dir that might hold data.
    const res = await this.reqReadonly({
      url: this.remoteUrl(path),
      method: 'PROPFIND',
      headers: { Authorization: this.authHeader, Depth: '1', 'Content-Type': 'application/xml; charset=utf-8', ...NO_CACHE_HEADERS },
      body: PROPFIND_BODY,
      throw: false,
    });
    if (res.status !== 207) return false;
    try {
      const responses = readMultistatus(res.text, { op: 'isRemoteDirEmpty', path, status: res.status, method: 'PROPFIND' });
      return confirmsEmptyCollection(responses, href => hrefToRelative(this.baseUrl, this.remoteBase, href) === path);
    } catch {
      return false;
    }
  }

  requireExistingVaultRoot(required: boolean): void {
    this.existingRootRequired = required;
  }

  private directoryCreationObserver?: DirectoryCreationObserver;

  trackKnownDirectories(state: TrackedDirectories, observeCreation?: DirectoryCreationObserver): void {
    this.knownDirectories = state;
    this.directoryCreationObserver = observeCreation;
  }

  private get directoryContext() {
    return {
      baseUrl: this.baseUrl, authHeader: this.authHeader, timeoutMs: this.timeoutMs,
      existingRoot: this.existingRootRequired ? this.remoteBase : undefined,
      mayCreateDirectory: (path: string) => {
        const relative = fromRemotePath(this.remoteBase, path);
        return !relative || !this.knownDirectories?.getDir(relative);
      },
      beginMkdir: (path: string) => {
        const relative = fromRemotePath(this.remoteBase, path);
        const finish = relative ? this.directoryCreationObserver?.(relative) : undefined;
        return finish ? (headers?: Record<string, string>) => finish(readCreatedFileId(headers)) : undefined;
      },
    };
  }

  // Fails if any level could not be created: watch mode tracks the folder right after this returns, and a tracked folder
  // the server lacks drives delete propagation (issue #46).
  async createDirectory(path: string): Promise<'created' | undefined> {
    const tracked = this.knownDirectories?.getDir(path);
    if (tracked) {
      const current = await this.inspectDirectory(path);
      if (!current || (tracked.remoteFileId && current.fileId !== tracked.remoteFileId)) {
        throw new Error(`Folder ${path} is missing, inaccessible or a different collection on Nextcloud.`);
      }
      return undefined;
    }
    // ensureRemoteDir MKCOLs every segment of the path it is given EXCEPT the last (it assumes a
    // trailing file name), so append a dummy segment to have `path` itself (and its ancestors) created.
    return ensureRemoteDir(
      this.directoryContext,
      toRemotePath(this.remoteBase, `${path}/_`),
      this.createdDirs,
    );
  }

  async createVaultRoot(): Promise<VaultRootOutcome> {
    if (this.existingRootRequired) throw new RemoteRootMissingError();
    // A client whose remote base IS the files root has no vault folder to create; answering 'exists'
    // keeps the caller on its no-destructive-action path rather than inventing a re-seed.
    if (!this.remoteBase) return 'exists';
    const ctx = this.directoryContext;
    // Ancestors are best-effort (as in the first upload); only the vault folder is judged strictly, since its 201-vs-405 decides
    // whether the caller may reset tracking and re-seed. The swallow is explicit: a transient 423 on an ancestor must not stop mkcolStrict.
    await ensureRemoteDir(ctx, this.remoteBase, this.createdDirs).catch(() => undefined);
    const outcome = await mkcolStrict(ctx, this.remoteBase);
    // A 201 means the vault folder was absent, so every cached "already created" entry under it is stale; otherwise an EMPTY
    // directory (no write to fail and re-drive MKCOL) never reappears after the re-seed.
    if (outcome === 'created') this.createdDirs.clear();
    return outcome;
  }

  async deleteCollection(path: string): Promise<void> {
    const res = await this.req({
      url: this.remoteUrl(path), method: 'DELETE', headers: { Authorization: this.authHeader, ...NO_CACHE_HEADERS }, throw: false,
    });
    if (res.status === 404) return; // already gone — the desired end state.
    if (res.status < 200 || res.status >= 300) throw new NetworkError(res.status, res.text, 'DELETE');
  }

  async getChanges(syncToken: string): Promise<SyncChanges> {
    // Run the sync-collection REPORT scoped to the base folder (the Vault folder) only.
    const res = await this.req({
      url: this.remoteUrl(''),
      method: 'REPORT',
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'application/xml; charset=utf-8',
        ...NO_CACHE_HEADERS,
      },
      body: REPORT_BODY(syncToken),
      throw: false,
    });
    if (res.status === 410) throw new SyncTokenExpiredError();
    if (res.status !== 207) throw new NetworkError(res.status, res.text, 'REPORT');
    return await this.parseSyncChanges(res.text, { op: 'getChanges', path: '', status: res.status, method: 'REPORT' });
  }

  async downloadFile(remotePath: string, ifMatchEtag?: string): Promise<ArrayBuffer> {
    const headers = { Authorization: this.authHeader, ...NO_CACHE_HEADERS,
      ...(ifMatchEtag ? { 'If-Match': `"${ifMatchEtag.replace(/^"|"$/g, '')}"` } : {}) };
    const res = await this.reqReadonly({ url: this.remoteUrl(remotePath), method: 'GET', headers, throw: false });
    if (res.status !== 200) throw new NetworkError(res.status, '', 'GET');
    // Return the bytes directly (no shared field) so concurrent downloads cannot race each other.
    return res.arrayBuffer;
  }

  // A PUT or DELETE just came back 423. Always throws: ServerLockedError naming the lock owner, or the plain NetworkError.
  // The owner lookup is best-effort and must never replace or hide the original 423 (docs/spec.md §6.5a).
  private async errorFor423(path: string, method: 'PUT' | 'DELETE', originalText: string): Promise<never> {
    try {
      const res = await this.reqReadonly({
        url: this.remoteUrl(path),
        method: 'PROPFIND',
        headers: { Authorization: this.authHeader, Depth: '0', 'Content-Type': 'application/xml; charset=utf-8', ...NO_CACHE_HEADERS },
        body: LOCKDISCOVERY_BODY,
        throw: false,
      });
      if (res.status === 207) {
        const owner = readLockDiscoveryOwner(res.text);
        if (owner) throw new ServerLockedError(path, method, owner);
      }
    } catch (err) {
      if (err instanceof ServerLockedError) throw err;
      // The lookup itself failed (transport error, unreadable body) — fall through to the plain
      // NetworkError below rather than let this failure mask the original 423.
    }
    throw new NetworkError(423, originalText, method);
  }

  async uploadFile(
    remotePath: string, data: ArrayBuffer, mtime?: number,
    opts?: UploadOptions,
  ): Promise<void> {
    // PUT first and MKCOL the parents only on a missing parent, then retry once: drops the per-upload directory probe on the common path.
    const checksum = `SHA256:${opts?.precomputedSha256 ?? await sha256(data)}`;
    const headers: Record<string, string> = {
      Authorization: this.authHeader,
      'OC-Checksum': checksum,
      ...NO_CACHE_HEADERS,
    };
    // X-OC-MTime (Unix seconds) tells Nextcloud to preserve the local file's modification time.
    if (mtime) headers['X-OC-MTime'] = String(Math.floor(mtime / 1000));
    // X-OC-CTime (Unix seconds) sets the creation time (docs/spec.md §9.7); an invalid value is not sent.
    if (opts?.ctime !== undefined && isValidCreationMs(opts.ctime)) headers['X-OC-CTime'] = String(creationSeconds(opts.ctime));
    // If-Match optimistic concurrency: a remote changed since this etag returns 412.
    if (opts?.ifMatchEtag) headers['If-Match'] = `"${opts.ifMatchEtag.replace(/^"|"$/g, '')}"`;
    if (opts?.onlyIfAbsent) headers['If-None-Match'] = '*';
    if (opts?.ifMatchEtag && opts.expectedRemoteChecksum
      && !(await this.matchesFileRevision(remotePath, opts.ifMatchEtag, opts.expectedRemoteChecksum))) {
      throw new PreconditionFailedError(remotePath);
    }

    let res = await this.req({ url: this.remoteUrl(remotePath), method: 'PUT', headers, body: data, throw: false });
    // Missing parent: create the ancestors, then retry the PUT once. Standard WebDAV answers 409, Nextcloud 404; handle both.
    let dirError: RemoteDirCreateError | null = null;
    if (!opts?.ifMatchEtag && (res.status === 409 || res.status === 404)) {
      dirError = await prepareMissingParentRetry(this.directoryContext, toRemotePath(this.remoteBase, remotePath), this.createdDirs);
      if (isTransportFailure(dirError)) throw dirError;
      res = await this.req({ url: this.remoteUrl(remotePath), method: 'PUT', headers, body: data, throw: false });
    }
    if (res.status === 412) throw new PreconditionFailedError(remotePath); // remote changed (If-Match)
    if (res.status === 423) {
      // A server-side lock explains the failure on its own; dirError (from a MISSING-parent retry, an unrelated cause)
      // never applies here. errorFor423 always throws.
      await this.errorFor423(remotePath, 'PUT', res.text);
    }
    // A parent we could not create explains the failure better than the PUT's own status, so it wins, but only after the retry had its chance.
    if (res.status < 200 || res.status >= 300) throw dirError ?? new NetworkError(res.status, res.text, 'PUT');
    reportUpload(res, opts);
  }

  async recalcChecksum(remotePath: string): Promise<string | null> {
    // Nextcloud's ChecksumUpdatePlugin computes the hash server-side for an existing file
    // (no download) and persists it, returning it in the OC-Checksum response header.
    const res = await this.req({
      url: this.remoteUrl(remotePath),
      method: 'PATCH',
      headers: { Authorization: this.authHeader, 'X-Recalculate-Hash': 'sha256', ...NO_CACHE_HEADERS },
      throw: false,
    });
    if (res.status !== 204 && res.status !== 200) return null;
    const header = res.headers['oc-checksum'] ?? res.headers['OC-Checksum'] ?? '';
    const m = header.match(/SHA256:([0-9a-fA-F]+)/i);
    return m ? m[1].toLowerCase() : null;
  }

  async moveFile(oldPath: string, newPath: string, ifMatchEtag?: string): Promise<void> {
    // Ensure the destination parent exists before MOVE. This deliberately does NOT drop stale cache entries: if the folder went away
    // after we created it, the MKCOL is skipped, the MOVE 404s, and the recovery below puts it back.
    const ctx = this.directoryContext;
    const target = toRemotePath(this.remoteBase, newPath);
    // A failure here is DISCARDED on purpose. This call is speculative — it runs before the MOVE has
    // said anything — so it cannot explain a MOVE that fails for some entirely unrelated reason. Only
    // the recovery below, which the server's own "missing parent" answer triggers, may do that.
    await ensureRemoteDir(ctx, target, this.createdDirs).catch((err) => {
      if (!(err instanceof RemoteDirCreateError)) throw err;
    });
    const condition: Record<string, string> = ifMatchEtag ? { 'If-Match': `"${ifMatchEtag.replace(/^"|"$/g, '')}"` } : {};
    const move = () => this.req({
      url: this.remoteUrl(oldPath),
      method: 'MOVE',
      headers: { Authorization: this.authHeader, Destination: this.remoteUrl(newPath), Overwrite: 'F', ...condition, ...NO_CACHE_HEADERS },
      throw: false,
    });
    let res = await move();
    let dirError: RemoteDirCreateError | null = null;
    // Same missing-parent recovery as uploadFile: a destination folder another device deleted leaves a stale "already created" entry
    // that makes the MKCOL above a no-op.
    if (!ifMatchEtag && (res.status === 409 || res.status === 404)) {
      dirError = await prepareMissingParentRetry(ctx, target, this.createdDirs);
      if (isTransportFailure(dirError)) throw dirError;
      res = await move();
    }
    if (res.status === 412) throw new ConflictError(newPath);
    if (res.status < 200 || res.status >= 300) throw dirError ?? new NetworkError(res.status, res.text, 'MOVE');
  }

  private readonly folderMoves = new FolderMoveDav({
    send: (path, method, headers, body) => {
      const request = { url: this.remoteUrl(path), method, headers: { Authorization: this.authHeader, ...headers }, body, throw: false };
      return method === 'PROPFIND' ? this.reqReadonly(request) : this.req(request);
    },
    relativePath: href => hrefToRelative(this.baseUrl, this.remoteBase, href),
    url: path => this.remoteUrl(path),
  });

  statFolderMovePath(path: string): Promise<{ directoryId: string | null } | null> {
    return this.folderMoves.stat(path);
  }

  async moveTrackedFolder(source: string, destination: string, fileId: string, canSend: () => Promise<boolean>,
    isExcluded: (path: string) => boolean): Promise<void> {
    if (!this.features?.hasAccountDav || !this.features.hasFilesLocking) throw new FolderMoveBlockedError('unsupported');
    try {
      await this.folderMoves.move(source, destination, fileId, canSend, isExcluded);
    } finally {
      this.createdDirs.clear();
    }
  }

  private async matchesFileRevision(path: string, etag: string, checksum: string): Promise<boolean> {
    const current = await this.statFile(path);
    return current?.etag === etag.replace(/^"|"$/g, '')
      && (current.checksum ?? await this.recalcChecksum(path)) === checksum;
  }

  async deleteFile(path: string, expectedRemoteId: string, ifMatchEtag?: string): Promise<void> {
    if (ifMatchEtag && /^[a-f0-9]{64}$/i.test(expectedRemoteId)
      && !(await this.matchesFileRevision(path, ifMatchEtag, expectedRemoteId))) {
      throw new NetworkError(412, '', 'DELETE');
    }
    const condition: Record<string, string> = ifMatchEtag ? { 'If-Match': `"${ifMatchEtag.replace(/^"|"$/g, '')}"` } : {};
    const res = await this.req({
      url: this.remoteUrl(path), method: 'DELETE', headers: { Authorization: this.authHeader, ...condition, ...NO_CACHE_HEADERS }, throw: false,
    });
    // Blind delete: a 404 means already gone, the desired end state; no pre-deletion existence probe is needed.
    if (res.status === 404) return;
    // A server-side lock explains the failure on its own; errorFor423 always throws.
    if (res.status === 423) await this.errorFor423(path, 'DELETE', res.text);
    if (res.status < 200 || res.status >= 300) throw new NetworkError(res.status, res.text, 'DELETE');
  }

  // Always null: Nextcloud's files DAV does not implement the sync-collection REPORT (Sabre answers 415), so sending it cost a
  // guaranteed-415 round-trip and wrote a server-side ERROR stack trace on every plugin load (issue #37, docs/spec.md §18).
  // getChanges() is kept: it is the only implementation of the incremental path should a token ever arrive.
  async getSyncToken(): Promise<string | null> {
    return null;
  }

  async remoteExists(remotePath: string): Promise<boolean> {
    // Targeted existence probe (PROPFIND Depth 0). Only a definitive 404 means "gone"; any other
    // status (incl. transient errors) is treated as "present" so callers never delete on ambiguity.
    try {
      const res = await this.reqReadonly({
        url: this.remoteUrl(remotePath),
        method: 'PROPFIND',
        headers: { Authorization: this.authHeader, Depth: '0', ...NO_CACHE_HEADERS },
        throw: false,
      });
      return res.status !== 404;
    } catch {
      return true; // conservative: never report "gone" on a failed check
    }
  }


  async listVersions(fileId: string): Promise<FileVersion[]> {
    if (!fileId) throw new FeatureUnsupportedError('versions');
    const collectionUrl = `${this.davBase('versions')}/versions/${encodeURIComponent(fileId)}`;
    const res = await this.reqReadonly({
      url: collectionUrl,
      method: 'PROPFIND',
      headers: {
        Authorization: this.authHeader,
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
        ...NO_CACHE_HEADERS,
      },
      body: `<?xml version="1.0"?>
<d:propfind xmlns:d="DAV:" xmlns:nc="http://nextcloud.org/ns">
  <d:prop>
    <d:getlastmodified/>
    <d:getcontentlength/>
    <d:getcontenttype/>
    <d:getetag/>
    <nc:version-label/>
    <nc:version-author/>
    <nc:has-preview/>
  </d:prop>
</d:propfind>`,
      throw: false,
    });
    if (res.status === 404) return [];
    if (res.status !== 207) throw new NetworkError(res.status, res.text, 'PROPFIND');
    return this.parseVersions(res.text, fileId);
  }

  async getVersionContent(version: FileVersion, fileId: string): Promise<ArrayBuffer> {
    if (!fileId) throw new FeatureUnsupportedError('versions');
    const res = await this.reqReadonly({
      url: this.versionUrl(version, fileId),
      method: 'GET',
      headers: { Authorization: this.authHeader, ...NO_CACHE_HEADERS },
      throw: false,
    });
    if (res.status !== 200) throw new NetworkError(res.status, '', 'GET');
    return res.arrayBuffer;
  }

  async restoreVersion(version: FileVersion, fileId: string, target?: { path: string; etag: string }): Promise<void> {
    if (!fileId) throw new FeatureUnsupportedError('versions');
    const destination = `${this.davBase('versions')}/restore/target`;
    // The request URL is in the account's versions tree. A tagged DAV condition checks the
    // live file at its vault-relative URL, since If-Match would check the historical version.
    const condition: Record<string, string> = target ? { If: this.fileEtagCondition(this.remoteUrl(target.path), target.etag) } : {};
    const res = await this.req({
      url: this.versionUrl(version, fileId),
      method: 'MOVE',
      headers: { Authorization: this.authHeader, Destination: destination, ...condition, ...NO_CACHE_HEADERS },
      throw: false,
    });
    if (res.status < 200 || res.status >= 300) throw new NetworkError(res.status, res.text, 'MOVE');
  }

  private versionUrl(version: FileVersion, fileId: string): string {
    return `${this.davBase('versions')}/versions/${encodeURIComponent(fileId)}/${encodeURIComponent(version.versionId)}`;
  }

  private fileEtagCondition(url: string, etag: string): string {
    return `<${url}> (["${etag.replace(/^"|"$/g, '')}"])`;
  }

  private parseVersions(xml: string, fileId: string): FileVersion[] {
    const versions: FileVersion[] = [];
    const parser = new DOMParser();
    const doc = parser.parseFromString(xml, 'text/xml');
    const responses = doc.getElementsByTagNameNS('DAV:', 'response');
    for (let i = 0; i < responses.length; i++) {
      const resp = responses[i];
      const href = resp.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent ?? '';
      // Skip a trailing slash (the collection itself).
      if (href.endsWith('/')) continue;
      const segments = decodeURIComponent(href).split('/').filter(Boolean);
      const versionId = segments[segments.length - 1] ?? '';
      // Exclude the collection itself (the fileId folder) and restore.
      if (!versionId || versionId === fileId) continue;
      const prop = resp.getElementsByTagNameNS('DAV:', 'prop')[0];
      const lastModifiedStr = prop?.getElementsByTagNameNS('DAV:', 'getlastmodified')[0]?.textContent ?? '';
      const lastModified = lastModifiedStr ? new Date(lastModifiedStr).getTime() : 0;
      const size = parseInt(prop?.getElementsByTagNameNS('DAV:', 'getcontentlength')[0]?.textContent ?? '0', 10);
      const mimeType = prop?.getElementsByTagNameNS('DAV:', 'getcontenttype')[0]?.textContent?.trim() ?? '';
      const etag = prop?.getElementsByTagNameNS('DAV:', 'getetag')[0]?.textContent?.trim() ?? '';
      const label = prop?.getElementsByTagNameNS('http://nextcloud.org/ns', 'version-label')[0]?.textContent?.trim() ?? '';
      const authorText = prop?.getElementsByTagNameNS('http://nextcloud.org/ns', 'version-author')[0]?.textContent?.trim() ?? '';
      const previewText = prop?.getElementsByTagNameNS('http://nextcloud.org/ns', 'has-preview')[0]?.textContent?.trim().toLowerCase() ?? '';
      versions.push({
        versionId, href, lastModified, size,
        label,
        author: authorText || null,
        mimeType,
        etag,
        hasPreview: previewText === 'true' || previewText === '1',
      });
    }
    // Newest first (descending by lastModified).
    versions.sort((a, b) => b.lastModified - a.lastModified);
    return versions;
  }


  async uploadChunked(
    remotePath: string, data: ArrayBuffer, chunkSizeBytes: number,
    opts?: UploadOptions & { mtime?: number },
  ): Promise<void> {
    const uploadId = `obsidian-${this.settings.deviceId.slice(-8)}-${Date.now()}`;
    const sessionUrl = `${this.davBase('uploads')}/${uploadId}`;
    // Nextcloud's chunk assembler can complete a MOVE despite a stale destination ETag.
    if (opts?.ifMatchEtag) return this.uploadFile(remotePath, data, opts.mtime, opts);
    const finalUrl = this.remoteUrl(remotePath);
    const total = data.byteLength;

    // Compute the SHA-256 once here; reuse it for both the OC-Checksum header and
    // post-assembly verification so the full buffer is never hashed more than once.
    const sum = opts?.precomputedSha256 ?? await sha256(data);

    try {
      const mk = await this.req({ url: sessionUrl, method: 'MKCOL', headers: { Authorization: this.authHeader, ...NO_CACHE_HEADERS }, throw: false });
      if (mk.status < 200 || mk.status >= 300) throw new NetworkError(mk.status, mk.text, 'MKCOL');

      // PUT each chunk named by its start byte offset (15-digit zero-padded) so lexical order = assembly order.
      for (let offset = 0; offset < total; offset += chunkSizeBytes) {
        const end = Math.min(offset + chunkSizeBytes, total);
        const chunk = data.slice(offset, end);
        const chunkName = String(offset).padStart(15, '0');
        const put = await this.req({
          url: `${sessionUrl}/${chunkName}`,
          method: 'PUT',
          headers: { Authorization: this.authHeader, ...NO_CACHE_HEADERS },
          body: chunk,
          throw: false,
        });
        if (put.status < 200 || put.status >= 300) throw new NetworkError(put.status, put.text, 'PUT');
      }

      // Ensure the final file's parent exists, then assemble by MOVE-ing .file. Drop stale "already created" entries first so a folder
      // another device deleted is re-created. The failure is kept but not acted on yet: the MOVE fails for many reasons unrelated to the parent.
      const dirError = await prepareMissingParentRetry(this.directoryContext, toRemotePath(this.remoteBase, remotePath), this.createdDirs);
      const moveHeaders: Record<string, string> = {
        Authorization: this.authHeader,
        Destination: finalUrl,
        'OC-Total-Length': String(total),
        // Persist the SHA-256 on the assembled file (same rationale as uploadFile).
        'OC-Checksum': `SHA256:${sum}`,
        ...NO_CACHE_HEADERS,
      };
      if (opts?.onlyIfAbsent) moveHeaders.Overwrite = 'F';
      // Same rules as uploadFile: the MOVE carries the times, and whatever the server does not acknowledge is set afterwards.
      const sentMtime = opts?.mtime ? Math.floor(opts.mtime / 1000) : null;
      const sentCtime = opts?.ctime !== undefined && isValidCreationMs(opts.ctime) ? creationSeconds(opts.ctime) : null;
      if (sentMtime !== null) moveHeaders['X-OC-MTime'] = String(sentMtime);
      if (sentCtime !== null) moveHeaders['X-OC-CTime'] = String(sentCtime);
      const move = await this.req({
        url: `${sessionUrl}/.file`,
        method: 'MOVE',
        headers: moveHeaders,
        throw: false,
      });
      if (move.status === 412) throw new PreconditionFailedError(remotePath); // remote changed (If-Match)
      // The assembling MOVE has no retry (the upload session is single-use), so when the server says the parent is missing, the level
      // we could not create IS the explanation, instead of "HTTP 404 (MOVE)". Any other failure is reported as itself.
      const parentMissing = move.status === 404 || move.status === 409;
      if (move.status < 200 || move.status >= 300) {
        throw (parentMissing && dirError) ? dirError : new NetworkError(move.status, move.text, 'MOVE');
      }

      await this.completeAssembledTimes(remotePath, move.headers, sentMtime, sentCtime);

      // Verify the checksum after assembly (FR-012), passing the precomputed hash to avoid hashing the buffer twice.
      await this.verifyRemoteChecksum(remotePath, data, sum);
      reportUpload(move, opts);
    } catch (err) {
      // On abort, discard the session so no incomplete file is left at the final path (FR-011).
      await this.req({ url: sessionUrl, method: 'DELETE', headers: { Authorization: this.authHeader, ...NO_CACHE_HEADERS }, throw: false }).catch(() => undefined);
      throw err;
    }
  }

  // PROPPATCH for the attributes the assembling MOVE did not acknowledge with `accepted`; only attributes that were sent are
  // completed. Best-effort: a failure is logged and never fails the upload.
  private async completeAssembledTimes(
    remotePath: string, headers: Record<string, string> | undefined, mtimeSec: number | null, ctimeSec: number | null,
  ): Promise<void> {
    const accepted = (name: string): boolean => {
      const key = Object.keys(headers ?? {}).find((k) => k.toLowerCase() === name);
      return key !== undefined && (headers?.[key] ?? '').trim().toLowerCase() === 'accepted';
    };
    const props: string[] = [];
    if (mtimeSec !== null && !accepted('x-oc-mtime')) props.push(`<d:lastmodified>${mtimeSec}</d:lastmodified>`);
    if (ctimeSec !== null && !accepted('x-oc-ctime')) props.push(`<nc:creation_time>${ctimeSec}</nc:creation_time>`);
    if (props.length === 0) return;
    try {
      const res = await this.proppatch(remotePath, props.join(''));
      if (res.status !== 207) console.warn(`PROPPATCH after chunked upload failed: HTTP ${res.status} ${remotePath}`);
    } catch (err) {
      console.warn(`PROPPATCH after chunked upload failed: ${remotePath}`, err);
    }
  }

  private proppatch(remotePath: string, propXml: string): Promise<RequestUrlResponse> {
    return this.req({
      url: this.remoteUrl(remotePath),
      method: 'PROPPATCH',
      headers: { Authorization: this.authHeader, 'Content-Type': 'application/xml; charset=utf-8', ...NO_CACHE_HEADERS },
      body: `<?xml version="1.0" encoding="utf-8" ?>\n<d:propertyupdate xmlns:d="DAV:" xmlns:nc="${NC_NS}">\n  <d:set><d:prop>${propXml}</d:prop></d:set>\n</d:propertyupdate>`,
      throw: false,
    });
  }

  async setCreationTime(remotePath: string, seconds: number): Promise<'applied' | 'rejected'> {
    const res = await this.proppatch(remotePath, `<nc:creation_time>${seconds}</nc:creation_time>`);
    if (res.status === 207) {
      try {
        return readPropPatchOutcome(res.text, NC_NS, 'creation_time');
      } catch (err) {
        if (err instanceof MultistatusUnreadableError) throw new NetworkError(207, res.text, 'PROPPATCH');
        throw err;
      }
    }
    if ([400, 403, 405, 409, 415, 422, 501].includes(res.status)) return 'rejected';
    throw new NetworkError(res.status, res.text, 'PROPPATCH');
  }

  // Fetches the remote checksum after upload and compares it with the local SHA-256; skipped if unavailable.
  // A precomputed hash avoids rehashing the same buffer (uploadChunked).
  private async verifyRemoteChecksum(remotePath: string, data: ArrayBuffer, precomputed?: string): Promise<void> {
    const res = await this.reqReadonly({
      url: this.remoteUrl(remotePath),
      method: 'PROPFIND',
      headers: { Authorization: this.authHeader, Depth: '0', 'Content-Type': 'application/xml; charset=utf-8', ...NO_CACHE_HEADERS },
      body: `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><oc:checksums/></d:prop></d:propfind>`,
      throw: false,
    });
    if (res.status !== 207) return;
    const m = res.text.match(/SHA256:([0-9a-fA-F]+)/i);
    if (!m) return;
    const remoteHash = m[1].toLowerCase();
    const localHash = precomputed ?? await sha256(data);
    if (remoteHash !== localHash) {
      throw new NetworkError(0, `Checksum mismatch after chunked upload: ${remotePath}`);
    }
  }


  async lockFile(remotePath: string): Promise<string> {
    const res = await this.req({
      url: this.remoteUrl(remotePath),
      method: 'LOCK',
      headers: { Authorization: this.authHeader, 'X-User-Lock': '1', ...NO_CACHE_HEADERS },
      throw: false,
    });
    if (res.status === 423) throw new FileLockedError(remotePath);
    if (res.status < 200 || res.status >= 300) throw new NetworkError(res.status, res.text, 'LOCK');
    // Nextcloud's files_lock app returns the token in the XML body (<nc:lock-token>files_lock/…),
    // NOT in a Lock-Token response header. Parse the body first; fall back to headers for
    // RFC-4918 servers that do use the header. Without this the token is '' and UNLOCK cannot
    // release the lock (it would leak until the next sync's recovery).
    let token = '';
    try {
      const doc = new DOMParser().parseFromString(res.text, 'text/xml');
      token = doc.getElementsByTagNameNS('http://nextcloud.org/ns', 'lock-token')[0]?.textContent?.trim() ?? '';
    } catch {
      token = '';
    }
    if (!token) token = res.headers['lock-token'] ?? res.headers['oc-lock-token'] ?? '';
    return token;
  }

  async unlockFile(remotePath: string, token: string): Promise<void> {
    try {
      await this.req({
        url: this.remoteUrl(remotePath),
        method: 'UNLOCK',
        headers: { Authorization: this.authHeader, 'Lock-Token': token, 'X-User-Lock': '1', ...NO_CACHE_HEADERS },
        throw: false,
      });
    } catch {
      // Best-effort. A leftover lock is recovered on the next sync (FR-016).
    }
  }

  private verifyListedRoot(responses: Element[]): void {
    const state = this.knownDirectories;
    if (!state) return;
    const root = responses.find(response => hrefToRelative(this.baseUrl, this.remoteBase, readHref(response)) === '');
    const prop = root && readProp(root);
    const fileId = prop && readIsCollection(prop) ? readOwncloudProps(prop).fileId : null;
    const expected = state.getRemoteRootFileId();
    if (expected && fileId !== expected) throw new RemoteRootChangedError();
    if (fileId && !expected) state.setRemoteRootFileId(fileId);
  }

  private async parsePropfindResponse(
    xml: string, ctx: { op: string; path: string; status: number; method: 'PROPFIND' | 'REPORT' },
    observeMounts = false,
  ): Promise<RemoteFileInfo[]> {
    const mounts = observeMounts ? new Map<string, string>() : undefined;
    let root: RemoteRootInfo | undefined;
    const results: RemoteFileInfo[] = [];
    const access = this.accessObserver ? [] as AccessNode[] : undefined;
    const responses = readMultistatus(xml, ctx);
    if (ctx.op === 'getFiles' && ctx.path === '') {
      try { this.verifyListedRoot(responses); }
      catch (error) { this.accessObserver?.missing(''); throw error; }
    }
    for (let i = 0; i < responses.length; i++) {
      // Yield periodically so parsing a large Depth:infinity listing does not freeze the UI or trigger an Android ANR (FR-027).
      if (i > 0 && i % PARSE_YIELD_EVERY === 0) await new Promise((r) => window.setTimeout(r, 0));
      const resp = responses[i];
      const prop = readProp(resp);
      if (!prop) continue;
      const path = hrefToRelative(this.baseUrl, this.remoteBase, readHref(resp));
      if (path === null || (ctx.op === 'statFile' && path !== ctx.path)) continue;
      if (access) access.push(this.readAccessNode(path, prop));
      if (readIsCollection(prop)) {
        if (mounts) {
          if (path === '') root = { fileId: readOwncloudProps(prop).fileId, etag: readDavProps(prop).etag };
          if (prop.getElementsByTagNameNS(NC_NS, 'mount-type')[0]?.textContent === 'group'
              && (path === '' || /^(true|1)$/.test(prop.getElementsByTagNameNS(NC_NS, 'is-mount-root')[0]?.textContent ?? ''))) {
            const id = readOwncloudProps(prop).fileId;
            if (id) mounts.set(path, id);
          }
        }
        continue;
      }

      if (path === '') continue;
      const { etag, size, lastModified } = readDavProps(prop);
      const { checksum, fileId } = readOwncloudProps(prop);
      const { creationTime } = readNextcloudProps(prop);
      const permissions = prop.getElementsByTagNameNS('http://owncloud.org/ns', 'permissions')[0]?.textContent?.trim();
      results.push({ path, fileId, checksum, etag, size, lastModified, creationTime, ...(permissions ? { permissions } : {}) });
    }
    if (access) this.accessObserver?.observe(access, ctx.op === 'getFiles' ? ctx.path : undefined);
    if (root?.fileId && root.etag && mounts) this.onTeamMountListing?.(root, mounts);
    return results;
  }

  private async parsePropfindDirectories(
    xml: string, ctx: { op: string; path: string; status: number; method: 'PROPFIND' | 'REPORT' },
  ): Promise<RemoteDirInfo[]> {
    const results: RemoteDirInfo[] = [];
    const responses = readMultistatus(xml, ctx);
    if (ctx.path === '') this.verifyListedRoot(responses);
    for (let i = 0; i < responses.length; i++) {
      if (i > 0 && i % PARSE_YIELD_EVERY === 0) await new Promise((r) => window.setTimeout(r, 0));
      const resp = responses[i];
      const prop = readProp(resp);
      if (!prop) continue;
      if (!readIsCollection(prop)) continue; // mirror of parsePropfindResponse: here we KEEP only collections.

      const path = hrefToRelative(this.baseUrl, this.remoteBase, readHref(resp));
      if (path === null || path === '') continue; // outside the base folder, or the base folder itself
      const { etag, lastModified } = readDavProps(prop);
      const { fileId } = readOwncloudProps(prop);
      results.push({ path, fileId, etag, lastModified });
    }
    return results;
  }

  private async parseSyncChanges(
    xml: string, ctx: { op: string; path: string; status: number; method: 'PROPFIND' | 'REPORT' },
  ): Promise<SyncChanges> {
    const modified: RemoteFileInfo[] = [];
    const deleted: string[] = [];
    // Validate FIRST: an unreadable body must never resolve to "no changes, empty token", which reads as "in sync" and stalls the vault.
    const responses = readMultistatus(xml, ctx);
    const newSyncToken = readSyncToken(xml);

    for (let i = 0; i < responses.length; i++) {
      // Yield periodically (anti-ANR) — see parsePropfindResponse.
      if (i > 0 && i % PARSE_YIELD_EVERY === 0) await new Promise((r) => window.setTimeout(r, 0));
      const resp = responses[i];
      const path = hrefToRelative(this.baseUrl, this.remoteBase, readHref(resp));
      if (path === null || path === '') continue; // Skip entries outside the base folder or the folder itself
      if (readStatusText(resp)?.includes('404')) {
        deleted.push(path);
        continue;
      }
      const prop = readProp(resp);
      if (!prop) continue;
      const { etag, size, lastModified } = readDavProps(prop);
      const { checksum, fileId } = readOwncloudProps(prop);
      const { creationTime } = readNextcloudProps(prop);
      modified.push({ path, fileId, checksum, etag, size, lastModified, creationTime });
    }
    return { modified, deleted, newSyncToken };
  }
}
