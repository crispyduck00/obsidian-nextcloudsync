# RC26 permission feature validation

This branch is the RC25 integration of the independent permission-aware sync topic. The RC25 baseline is `ab50e473619f57a74723dc218c7e2158edc126fd`. The topic starts at upstream 1.0.18 and is reviewed independently from the integration.

The integration uses the fork's activity gate, existing exact-path move guards, local replacement protection and mobile sync status. Pending permission issues do not restart writes on their own. Returning rights let the user recheck a blocked action before normal reconciliation. The activity history and first-sync behavior use the existing integration paths.

## Verification environments

- Unit tests cover the action policy, offline state, identity changes, refused operations, mount guards, linked notes and simulated editor saves. The independent-topic run excludes the upstream desktop-mockup fixture when its HTML is absent from the source checkout.
- Live DAV tests use Nextcloud 35.0.2.2, Group Folders 23.0.2 and two disposable accounts. The checks include rights changes at an unchanged file ETag, a persisted local draft, an ordinary neighbor upload, rights recovery, read revocation and normal team-folder moves. The permissions suite also covers a read-only share, draft copy and discard, and mirror mode.
- Plain WebDAV is checked against an isolated Apache DAV instance.
- Native desktop acceptance uses the checked-in WebdriverIO scenario. The Linux runner rejected Electron's local socket at startup. Android device acceptance and the remaining native explorer, menu, drag-and-drop and add-on scenarios are release gates.

## Scope of a manual RC

A packaged candidate must retain the existing Fast Nextcloud Sync plugin ID and state layout, use `crispyduck00` in the product metadata and pass the native test-vault gate. Local references in an exported draft depend on its destination folder. A missing path in an ACL-enabled mount remains protected if Nextcloud cannot establish whether the user lost visibility or the file disappeared.

[Development integration workflow](INTEGRATION-WORKFLOW.md) · [Permission-aware sync behavior](permission-aware-sync.md)
