import { randomUUID } from 'node:crypto';
import { browser, expect } from '@wdio/globals';
import { DOMParser } from '@xmldom/xmldom';
import { requireLiveEnv } from '../../b1-nextcloud-headless/support/env';

const live = requireLiveEnv();

interface Account {
  serverUrl: string;
  username: string;
  password: string;
}

function authorization(account: Account): string {
  return 'Basic ' + Buffer.from(`${account.username}:${account.password}`).toString('base64');
}

async function dav(account: Account, method: string, path: string, body?: string, depth = '0'): Promise<Response> {
  const url = `${account.serverUrl.replace(/\/+$/, '')}/${path.split('/').map(encodeURIComponent).join('/')}`;
  return fetch(url, {
    method, body,
    headers: {
      Authorization: authorization(account), ...(method === 'PROPFIND' ? { Depth: depth, 'Content-Type': 'application/xml' } : {}),
    },
  });
}

async function shares<T>(owner: Account, method: string, shareId?: string, params?: Record<string, string>): Promise<T> {
  const base = owner.serverUrl.split('/remote.php/')[0];
  const url = `${base}/ocs/v2.php/apps/files_sharing/api/v1/shares${shareId ? '/' + encodeURIComponent(shareId) : ''}?format=json`;
  const res = await fetch(url, {
    method,
    headers: {
      'OCS-APIRequest': 'true', Authorization: authorization(owner), Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params ? new URLSearchParams(params) : undefined,
  });
  const payload = await res.json() as { ocs?: { meta?: { statuscode?: number | string }; data?: T } };
  const status = Number(payload.ocs?.meta?.statuscode);
  if (!res.ok || (status !== 100 && status !== 200)) throw new Error(`Share fixture ${method} failed: HTTP ${res.status}, OCS ${status}.`);
  return payload.ocs?.data as T;
}

async function waitForShareRights(recipient: Account, mount: string, note: string, writable: boolean): Promise<string> {
  // OCS can acknowledge a share change before it appears in the recipient's recursive listing.
  const body = '<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><oc:fileid/><oc:permissions/></d:prop></d:propfind>';
  const deadline = Date.now() + 5_000;
  const suffix = `/${encodeURIComponent(mount)}/${encodeURIComponent(note)}`;
  for (;;) {
    const res = await dav(recipient, 'PROPFIND', mount, body, 'infinity');
    const xml = await res.text();
    if (res.status === 207) {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const file = Array.from(doc.getElementsByTagNameNS('DAV:', 'response')).find(response =>
        response.getElementsByTagNameNS('DAV:', 'href').item(0)?.textContent?.endsWith(suffix));
      const property = (name: string) => file?.getElementsByTagNameNS('http://owncloud.org/ns', name).item(0)?.textContent;
      const fileId = property('fileid');
      const permission = property('permissions');
      if (fileId && permission?.includes('G') && permission.includes('W') === writable) return fileId;
    }
    if (Date.now() >= deadline) throw new Error(`The fixture note did not acquire the expected share rights (writable=${writable}).`);
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

describe('read-only Nextcloud paths in Obsidian', () => {
  it('saves an open draft, guards native and add-on entry points, and restores normal editing when disabled', async () => {
    const result = await browser.executeObsidian(async ({ app }) => {
      const plugin = (app as any).plugins.plugins['nextcloud-sync'];
      const previousSettings = plugin.settings;
      const root = 'Injected school access fixture';
      const team = `${root}/Team`;
      const path = `${team}/Blocked.md`;
      const leaf = app.workspace.getLeaf(false);
      const view = () => leaf.view as unknown as { editor: { setValue(text: string): void }; getMode(): string };
      plugin.settings = {
        ...previousSettings, serverUrl: 'http://127.0.0.1:21440/remote.php/dav/files/fixture/', username: 'fixture',
        deviceId: 'school-b2-injected', startupSyncDelaySeconds: 0, syncIntervalMinutes: 0,
        watchOnChangeEnabled: false, useClientPush: false, permissionAware: false,
      };
      try {
        await plugin.initSyncEngine();
        await app.vault.createFolder(root);
        await app.vault.createFolder(team);
        const file = await app.vault.create(path, 'Original\n');
        const existing = await app.vault.create(`${team}/Writable.md`, 'Writable\n');
        await leaf.openFile(file, { state: { mode: 'source' } });
        const before = view().getMode();
        const access = [
          { path: root, fileId: 'p', directory: true, permissions: 'GDNVCK' },
          { path: team, fileId: 'm', directory: true, permissions: 'RGMDNVCK', mountType: 'group', mountRoot: true },
          { path, fileId: 'blocked', directory: false, permissions: 'G' },
          { path: existing.path, fileId: 'allowed', directory: false, permissions: 'GWDNV' },
        ];
        plugin.settings.permissionAware = true;
        await plugin.initSyncEngine();
        view().editor.setValue('Unsynced open draft\n');
        plugin.syncEngine.pathAccess.observe(access);
        for (let i = 0; i < 40 && view().getMode() !== 'preview'; i++) await new Promise(resolve => setTimeout(resolve, 50));
        const requested = leaf.getViewState();
        await leaf.setViewState({ ...requested, state: { ...requested.state, mode: 'source' } });
        const refusals = [];
        for (const action of [
          () => app.vault.modify(file, 'Unexpected overwrite'),
          () => app.vault.process(file, () => 'Unexpected process'),
          () => app.fileManager.processFrontMatter(file, data => { data.state = 'changed'; }),
          () => app.fileManager.renameFile(file, `${team}/Blocked renamed.md`),
          () => app.fileManager.trashFile(file),
          () => app.vault.rename(app.vault.getFolderByPath(root)!, 'Renamed parent'),
        ]) {
          try { await action(); refusals.push(null); }
          catch (error) { refusals.push((error as { issue?: { reason?: string } }).issue?.reason ?? 'unexpected'); }
        }
        await app.vault.modify(existing, 'Allowed update\n');
        const newFile = await app.vault.create(`${team}/New.md`, 'Allowed creation\n');
        const guarded = {
          refusals, draft: await app.vault.read(file), mode: view().getMode(), newPath: newFile.path,
          issues: plugin.syncEngine.getStatusReport().permissionIssues,
          badge: leaf.view.containerEl.querySelector('.ncs-readonly-note')?.getAttribute('aria-label'),
          writable: await app.vault.read(existing),
        };

        await plugin.syncEngine.flushState();
        plugin.settings.permissionAware = false;
        await plugin.initSyncEngine();
        await leaf.setViewState({ ...requested, state: { ...requested.state, mode: 'source' } });
        await app.vault.process(file, () => 'Allowed when disabled\n');
        return { before, guarded, after: view().getMode(), afterBody: await app.vault.read(file),
          badgeRemoved: leaf.view.containerEl.querySelector('.ncs-readonly-note') === null };
      } finally {
        plugin.teardownSyncEngine();
        leaf.detach();
        const folder = app.vault.getFolderByPath(root);
        if (folder) await app.vault.delete(folder, true);
        plugin.settings = previousSettings;
      }
    });
    expect(result.before).toBe('source');
    expect(result.guarded.mode).toBe('preview');
    expect(result.guarded.refusals).toEqual(['read-only', 'read-only', 'read-only', 'read-only', 'read-only', 'mount']);
    expect(result.guarded.badge).toBe('Read only in Nextcloud');
    expect(result.guarded.draft).toContain('Unsynced open draft');
    expect(result.guarded.issues).toEqual([expect.objectContaining({ action: 'update', reason: 'read-only' })]);
    expect(result.guarded.writable).toBe('Allowed update\n');
    expect(result.guarded.newPath).toBe('Injected school access fixture/Team/New.md');
    expect(result.after).toBe('source');
    expect(result.afterBody).toBe('Allowed when disabled\n');
    expect(result.badgeRemoved).toBe(true);
  });

  it('follows changes to a real user share and only sends its pending draft after an explicit retry', async function () {
    if (!live.ok || !live.env.user2) {
      if (process.env.SUITE_REQUIRE_ENV === '1') throw new Error('The native share test requires both Nextcloud fixture accounts.');
      this.skip();
      return;
    }
    const owner: Account = { ...live.env, password: live.env.appPassword };
    const recipient = live.env.user2;
    expect(recipient.username).not.toBe(owner.username);
    const root = `school-b2-${randomUUID()}`;
    const note = `${root}.md`;
    const secretId = 'school-b2-recipient';
    let shareId: string | undefined;
    try {
      expect((await dav(owner, 'MKCOL', root)).status).toBe(201);
      expect((await dav(owner, 'PUT', `${root}/${note}`, 'Owner version\n')).status).toBe(201);
      const created = await shares<{ id: number | string; file_target: string }>(owner, 'POST', undefined,
        { path: `/${root}`, shareType: '0', shareWith: recipient.username, permissions: '15' });
      shareId = String(created.id);
      // The mount name becomes the sync vault name. If the recipient uses an incoming-shares
      // folder, use it as the DAV base, keeping the scan isolated to this fixture either way.
      const mountParts = created.file_target.split('/').filter(Boolean);
      const mount = mountParts.pop();
      expect(mount).toBe(root);
      const recipientAtMount = { ...recipient,
        serverUrl: [recipient.serverUrl.replace(/\/+$/, ''), ...mountParts.map(encodeURIComponent)].join('/') + '/',
      };
      const sharedFileId = await waitForShareRights(recipientAtMount, root, note, true);
      const initial = await browser.executeObsidian(async ({ app }, scope, path, auth, secret) => {
        const plugin = (app as any).plugins.plugins['nextcloud-sync'];
        const vault = app.vault;
        const getName = vault.getName;
        const previousSettings = plugin.settings;
        // This runner reuses one Android installation. Give the recipient the fresh Nextcloud
        // session of a second device, since Capacitor can reuse a previous user's DAV cookie.
        const cookies = (window as any).Capacitor?.Plugins?.CapacitorCookies;
        const cleanup = async () => {
          plugin.teardownSyncEngine();
          vault.getName = getName;
          plugin.settings = previousSettings;
          await cookies?.clearAllCookies?.();
          for (const leaf of app.workspace.getLeavesOfType('markdown')) {
            if (leaf.getViewState().state?.file === path) leaf.detach();
          }
          const file = vault.getFileByPath(path);
          if (file) await vault.delete(file);
        };
        (window as Window & { schoolB2Cleanup?: () => Promise<void> }).schoolB2Cleanup = cleanup;
        await cookies?.clearAllCookies?.();
        vault.getName = () => scope;
        plugin.settings = {
          ...previousSettings, deviceId: scope, serverUrl: auth.serverUrl, username: auth.username, passwordSecretId: secret,
          startupSyncDelaySeconds: 0, syncIntervalMinutes: 0, watchOnChangeEnabled: false, useClientPush: false,
          permissionAware: true, syncConfigFolder: false, syncOnWifiOnly: false,
        };
        app.secretStorage.setSecret(secret, auth.password);
        await plugin.initSyncEngine();
        await plugin.runSyncNow();
        // Android can notify Obsidian of the adapter write after the sync has returned.
        const deadline = Date.now() + 3_000;
        let file = vault.getFileByPath(path);
        while (!file && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 50));
          file = vault.getFileByPath(path);
        }
        const engine = plugin.syncEngine;
        const summary = engine.getLastSessionSummary();
        const pending = engine.opts.stateDB.isInitialSyncPending();
        if (!file || pending || summary?.errorCount !== 0) {
          const exists = await vault.adapter.exists(path);
          const listed = await engine.client?.getFiles('').then(
            (files: { path: string }[]) => files.some(item => item.path === path),
            (error: { status?: number }) => Number.isInteger(error?.status) ? `HTTP ${error.status}` : 'failed',
          );
          const basic = btoa(String.fromCharCode(...new TextEncoder().encode(`${auth.username}:${auth.password}`)));
          const secrets = [auth.password, encodeURIComponent(auth.password), JSON.stringify(auth.password).slice(1, -1), secret, basic];
          const sanitize = (value: string) => secrets.filter(Boolean).reduce((text, item) => text.replaceAll(item, '[redacted]'), value)
            .replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, 'Basic [redacted]').slice(0, 400);
          const detail = (summary?.errors ?? []).slice(0, 3).map((error: { path: string; message: string }) => ({
            path: sanitize(error.path ?? ''), message: sanitize(error.message ?? ''),
          }));
          return { failure: `The recipient could not sync the shared note. Sync summary present: ${!!summary}. `
            + `Downloaded: ${summary?.downloadedCount ?? 0}. Errors: ${summary?.errorCount ?? 0}. `
            + `Initial sync pending: ${pending}. Network blocked: ${!engine.canRunWatchSync()}. On disk: ${exists}. `
            + `Listed remotely: ${listed}. Fixture vault name: ${vault.getName() === scope}. `
            + `Details: ${JSON.stringify(detail)}.` };
        }
        const leaf = app.workspace.getLeaf(false);
        await leaf.openFile(file, { state: { mode: 'source' } });
        return { body: await vault.read(file), mode: (leaf.view as any).getMode(),
          permissions: plugin.syncEngine.pathAccess.node(path)?.permissions };
      }, root, note, recipientAtMount, secretId);
      // Throw outside executeObsidian so WebDriver does not rerun the stateful setup on failure.
      if (initial.failure) throw new Error(initial.failure);
      expect(initial.body).toBe('Owner version\n');
      expect(initial.mode).toBe('source');
      expect(initial.permissions).toContain('W');

      await shares(owner, 'PUT', shareId, { permissions: '1' });
      expect(await waitForShareRights(recipientAtMount, root, note, false)).toBe(sharedFileId);
      const blocked = await browser.executeObsidian(async ({ app }, path) => {
        const plugin = (app as any).plugins.plugins['nextcloud-sync'];
        const note = app.vault.getFileByPath(path)!;
        const leaf = app.workspace.getLeavesOfType('markdown').find(item => item.getViewState().state?.file === path)!;
        // Model an add-on changing local bytes while this device still knows its earlier rights.
        await app.vault.process(note, () => 'Keep recipient draft\n');
        await plugin.runSyncNow();
        const view = () => leaf.view as unknown as { containerEl: HTMLElement; getMode(): string };
        for (let i = 0; i < 40 && view().getMode() !== 'preview'; i++) await new Promise(resolve => setTimeout(resolve, 50));
        let addOnDenied = false;
        try { await app.vault.process(note, () => 'Unexpected overwrite'); }
        catch (error) { addOnDenied = (error as Error).name === 'PathAccessError'; }
        return { addOnDenied, mode: view().getMode(), body: await app.vault.read(note),
          badge: view().containerEl.querySelector('.ncs-readonly-note')?.getAttribute('aria-label'),
          issues: plugin.syncEngine.getStatusReport().permissionIssues };
      }, note);
      expect(blocked.mode).toBe('preview');
      expect(blocked.badge).toBe('Read only in Nextcloud');
      expect(blocked.addOnDenied).toBe(true);
      expect(blocked.body).toBe('Keep recipient draft\n');
      expect(blocked.issues).toEqual([expect.objectContaining({ path: note, action: 'update', reason: 'read-only' })]);
      expect(await (await dav(owner, 'GET', `${root}/${note}`)).text()).toBe('Owner version\n');

      await shares(owner, 'PUT', shareId, { permissions: '15' });
      expect(await waitForShareRights(recipientAtMount, root, note, true)).toBe(sharedFileId);
      const hold = await browser.executeObsidian(async ({ app }, path) => {
        const plugin = (app as any).plugins.plugins['nextcloud-sync'];
        await plugin.runSyncNow();
        const file = app.vault.getFileByPath(path)!;
        return { body: await app.vault.read(file), issues: plugin.syncEngine.getStatusReport().permissionIssues,
          permissions: plugin.syncEngine.pathAccess.node(path)?.permissions };
      }, note);
      expect(hold.permissions).toContain('W');
      expect(hold.issues).toEqual([expect.objectContaining({ path: note, action: 'update', reason: 'read-only' })]);
      expect(hold.body).toBe('Keep recipient draft\n');
      expect(await (await dav(owner, 'GET', `${root}/${note}`)).text()).toBe('Owner version\n');

      const after = await browser.executeObsidian(async ({ app }, path) => {
        const plugin = (app as any).plugins.plugins['nextcloud-sync'];
        const issue = plugin.syncEngine.getStatusReport().permissionIssues.find((item: { path: string }) => item.path === path);
        await plugin.syncEngine.retryPermissionIssue(issue);
        const leaf = app.workspace.getLeavesOfType('markdown').find(item => item.getViewState().state?.file === path)!;
        const state = leaf.getViewState();
        await leaf.setViewState({ ...state, state: { ...state.state, mode: 'source' } });
        return { mode: (leaf.view as any).getMode(), issues: plugin.syncEngine.getStatusReport().permissionIssues };
      }, note);
      expect(after.mode).toBe('source');
      expect(after.issues).toEqual([]);
      expect(await (await dav(owner, 'GET', `${root}/${note}`)).text()).toBe('Keep recipient draft\n');
    } finally {
      try {
        await browser.executeObsidian(async () => {
          const session = window as Window & { schoolB2Cleanup?: () => Promise<void> };
          await session.schoolB2Cleanup?.();
          delete session.schoolB2Cleanup;
        });
      } finally {
        try {
          if (shareId) await shares(owner, 'DELETE', shareId);
        } finally {
          await dav(owner, 'DELETE', root);
        }
      }
    }
  });
});
