# Permission-aware Nextcloud sync

With **Respect Nextcloud permissions (experimental)** enabled, Fast Nextcloud Sync reads the effective WebDAV rights of the signed-in account. Nextcloud applies group membership, inheritance and overrides. Each visible file or folder retains its own rights and identity in the device index. Restart Obsidian to apply the setting. The default is off. See the [School pilot](SCHOOL-PERMISSIONS-ALPHA.md) for a separate test-vault setup.

## Obsidian behavior

A Markdown note without write permission opens in Reading view and shows a lock in its header. A mount root remains protected against rename, move and delete, even when the account can create and edit its contents. Ancestor operations also check the affected subtree. The file explorer marks visible mount points and restricted paths.

The plugin checks the standard file-manager and vault operations before Obsidian changes a protected path. It checks indexed protected references on relevant rename and move paths. Additional host hooks cover the Reading view switch, editor save and common explorer batch actions. Add-ons can perform independent follow-up edits, including edits that cannot be inferred from the current link index. Their native behavior is part of desktop and Android acceptance.

## Sync behavior

A real scan reads effective permissions and mount information with its existing listings. Sync now and the configured startup sync request a refresh even when the root ETag did not change. Offline mode uses the latest confirmed rights of the current vault and account.

A failed write with HTTP 403 triggers a focused access probe. Sync status retains the blocked action until it is resolved. For a saved local draft, select a writable destination under **Save a copy**. **Check and retry** revalidates the rights before normal sync. The original can be replaced only after explicit confirmation and a verified server and local revision. The Fast Nextcloud Sync integration uses its guarded revision replacement, including an ETag-conditional download and a check of the local revision. Copying a draft preserves its bytes and relative links.

A missing object from an ACL-enabled mount or revoked share can look like a deletion. The plugin keeps the affected local files and tracking. A confirmed writable Group Folder without advanced permissions can reconcile ordinary removals. The additional check is per affected mount, because asking for its ACL flag on each file incurs server work. Previous local copies remain on the device when access is revoked.

On the first full Nextcloud listing after an upgrade from an index without permissions, the plugin holds missing tracked paths with known server identities. A deletion before the upgrade and a missing share look the same at that point. A verified move of a missing object can still reconcile. Before that first full listing, the plugin also holds a different file or folder at an unconfirmed tracked path, including a writable replacement. An ordinary replacement can require review during this upgrade. Both checks use the existing index and DAV responses.

Mirror keeps unuploaded local files in folders that forbid file creation and unsent edits to read-only files. This includes local edits to synchronized community plugin files. Before indexing a read-only file matched in the preview, Mirror verifies its current bytes again. Read-only downloads use the guarded local-write path to preserve edits made while the server response is in flight. A refused move already in the file or folder rename queue is reported there, where the original recovery controls apply.

Nextcloud enforces access on the server. Local file-manager changes and add-ons that use the raw filesystem can still change device files. The sync guards preserve device data and prevent the affected path from being uploaded, deleted or reassigned while access is unresolved.

## Verification

Run the policy and Obsidian guard unit tests from `tests/a-no-nextcloud/sync/access/`. The live scenario in `tests/b1-nextcloud-headless/access/` uses two test users and a disposable ACL-enabled Team Folder. Its OCC wrapper takes a path relative to the mount, account name and ACL arguments. The real-Obsidian scenario in `tests/b2-nextcloud-ui/scenarios/readOnlyVault.b2.test.ts` exercises the editor transition and native write, rename and delete calls.
