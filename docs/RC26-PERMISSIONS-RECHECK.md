# RC26 permission feature pre-live recheck

The original validation head `4a6f4d55864b1971f2b7259918eb05cb9d7ac67b` was replayed before testing any corrections. The follow-up is on `features/permission-aware-read-only` at `e97435bae90eccb4e71693d2bec2e5e608d90b40`, directly based on upstream 1.0.18. The integration test branch combines that follow-up with the original RC25-derived validation tree.

## Reproduced defects and fixes

| Case | Original observation | Corrected behavior |
| --- | --- | --- |
| A different incoming share takes the path of a previously writable private file | The effective access could be attached to the new identity and the plugin could replace the local copy. | Keep the local copy and its original identity. If the permission cache is absent, use the identity in the ordinary sync index. |
| A share vanishes before an RC25 device can record permissions | A clean local copy moved to the trash after a normal full scan. This was reproduced using two accounts on real Nextcloud. | On the first complete vault listing, keep identifiable tracked paths until their original identity can be verified. An identity that has clearly moved can still reconcile. A deletion before the upgrade is also kept when the available metadata cannot distinguish it from a revoked share. |
| A local-only draft appears in a folder without permission to create files | Mirror planned to delete the draft before a permission issue had been recorded. | Check the parent's create permission when planning and applying Mirror. |
| A synced community plugin file has a local edit and the remote bundle is read-only | The bundle's download path could replace the edit. | Keep the changed file and record the ordinary permission issue with its previous sync base intact. |
| An add-on wraps a guarded Obsidian method before the user switches accounts | The old wrapper continued to enforce the former account's rights. | Deactivate old guards during cleanup, including calls still routed through a later wrapper. |

The upgrade check uses the first complete DAV listing and the existing index. Live request assertions cover a known prohibited update and a write that loses permission between listing and PUT. The latter uses a single scoped permission probe.

## Checks

| Check | Result |
| --- | --- |
| Replayed original validation, integration unit tests | 3,928 passed across 258 suites, 6 existing skips |
| Replayed original validation, Nextcloud and Apache | 33 Nextcloud and 7 Apache DAV cases passed |
| Corrected integration, unit tests | 3,937 passed across 258 suites, 6 existing skips. Open-handle detection passed. |
| Independent upstream topic, unit tests | 3,212 passed across 200 suites with open-handle detection. The optional settings mockup fixture is absent from that source checkout. |
| Corrected integration, Nextcloud 35 DAV run | 68 passed, including all 7 access scenarios. The WebSocket case initially failed in the DAV-only environment. The two existing chunk failure stubs and the opt-in Team Folder idle test were skipped on this run. |
| Corrected integration, Nextcloud 35 Push and Team Folder catch-up | Both cases passed after configuring `notify_push` 1.4.2 and a writable Team Folder on the same isolated Nextcloud 35.0.2.2 server. This gives 70 passing Nextcloud 35 cases across the two runs. |
| Corrected integration, Nextcloud 34.0.6 | 11 persistent file-rename and recovery cases passed. The real `notify_push` WebSocket case also passed in a separate run. |
| Corrected integration, Apache DAV | 7 passed |
| Build, type checks, ESLint, secret scan and Git diff check | Passed on the integration. Build, ESLint, secret scan and Git diff check passed on the independent topic. GitHub Secret scan passed for both source commits. |

The corrected integration build's `main.js` SHA-256 is `b880e7313b24e95cdf366e4181a66b5c2d325b333d5a14120a44e9fe64b65bab`.

## Acceptance scope

| Case group | Verification |
| --- | --- |
| Effective permissions and independent content actions | Unit policy tests cover separate create, update, rename, move and delete rights, missing DAV properties and account-scoped cached rights. The live ACL scenario exercises nested exceptions, editable neighbors and rights changes at the same ETag. |
| Team Folders and share topology | The Nextcloud laboratory uses Nextcloud 35.0.2.2, Team Folders 23.0.2 and two disposable accounts. It covers the root and nested mounts, a received single-note share, the owner's updates, a same-path replacement share and Quick ↔ Team Folder moves with their original file identities. |
| Data retention | The live scenarios cover restart with a draft, copy into an allowed folder with a name collision, explicit use of the server copy, trash of a local-only draft, rights recovery, an old RC25 index and Mirror. Targeted unit tests exercise the edit race and the read-only plugin bundle case. |
| Transport failures | Tests cover actual HTTP 403 after a permission change during PUT. Controlled errors cover chunked upload, version restore and MOVE, including checks of the destination folder. Authentication, conditional revisions, temporary locks and quota errors keep their existing paths in the policy tests. The implemented upload modes use direct and chunked writes. |
| Obsidian actions | Simulated host tests verify the Reading view switch, an unsaved editor buffer, a concurrent local write, property edits, protected backlinks, mixed-selection Delete and Cut/Paste and add-on hooks after switching accounts. Native UI behavior for these actions, explorer menus, drag-and-drop and add-ons still requires a separate-vault test. |

The native desktop runner cannot start Electron because the environment rejects its Unix socket. The repository's Docker runner and an Android runtime are unavailable here. The production acceptance step remains open. RC25 remains the manual test version. Promotion to the standalone release and BRAT follows native acceptance.
