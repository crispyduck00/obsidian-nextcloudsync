# RC21 pre-live retest

5 December 2026. **Hold RC21 for live use.** The retest reproduced a Watch scheduling defect during the new deleted-move recovery action. The verified build remains useful for controlled tests with disposable data.

The audit used the frozen candidate [`851d1ff842841bf1459bbe0d156bb783a61d798d`](https://github.com/crispyduck00/obsidian-nextcloudsync/tree/851d1ff842841bf1459bbe0d156bb783a61d798d), tree `ef4a871be8a1cab94eb64f339d45b2e28da6ec4f`. The installed bundle was taken from the previously delivered ZIP. Its SHA-256 is `d8c6f66bef985ac4af078678cdf2f523e51a5bb61947ffec77fa5aa80ad112ea`. The archive and the checksums of the three plugin files matched the original delivery. A fresh build from the frozen source reproduced `main.js` and `styles.css` byte for byte.

## Release-blocking Watch overlap

With Watch enabled, open Sync Status and confirm **Forget deleted move** for an orphaned folder move. While the action awaits a DAV response, save a note outside the affected folders and let its Watch trigger fire. The trigger moves into the engine's deferred Watch queue. The cleanup finishes and removes its own pending move, while the unrelated note remains local and the deferred upload is not resumed. A fresh Watch event for the same note uploads the original bytes. The local note remained intact throughout the test.

This behavior was reproduced with the desktop Watch entry point, the Android wrapper and the actual `vault.modify` event in the delivered bundle running in a simulated Android host. In a separate HTTP 403 case the cleanup retained the original pending move, yet the unrelated Android edit stayed queued after foreground and allowed-network events. Android returns success for the deferred trigger, so its lifecycle discards its own retry.

A desktop folder rename and note also stayed deferred together. One successful ordinary Sync now settled both without a re-edit. It sent one MOVE with the original folder identity and uploaded the exact note body. The ordinary full-sync path drains Watch work on completion. `forgetDeletedFolderMove` marks the engine busy and clears those flags without the corresponding drain. See `SyncEngine.ts` at `forgetDeletedFolderMove`, `syncManualWithResult` and `syncSingleFileForMobileWatch`, and `WatchOperations.ts` at `syncSingleFileLocked` and `drainPending`.

A separate probe set the existing Remote Mirror host flag before invoking cleanup. The engine reported that a sync was running, but the cleanup still proceeded because it checks the narrower `running` flag. The probe verified overlap of the two operations' lifecycle guards. It did not perform Mirror writes.

## Fresh test results

| Check | Result |
| --- | --- |
| Full existing unit suite, Node 26.13.1 and pnpm 12.15.0 | 3,882 passed, 6 existing skips, 254 suites, no open handles |
| Source and test type checks, production build, ESLint, Secretlint, whitespace | Passed |
| Apache mod_dav 2.4.71 standalone WebDAV | 7 passed, no skips. Second run produced the same result |
| Real Nextcloud 35.0.2.2, Group Folders 23.0.2, Redis, notify_push 1.4.2 | All 75 files selected. 357 passed, 2 failed, 15 existing skips. The two affected suites passed both isolated reruns, 10 of 10 each. Open-handle detection on the second rerun found none |
| Delivered package in simulated Android host | 11 recovery and upgrade checks passed with DAV doubles. The separate Watch overlap reproduced in the exact bundle |
| Delivered package against real Nextcloud | Seven checks passed via registered Obsidian events in a simulated Android host. An actual 403 retained the source and local draft through restart. With write access restored, Sync now completed the MOVE |
| Additional Watch and Mirror characterization | Five deterministic cases reproduced deferred note and folder work, Android's completion signal after a 403 and admission during an open Mirror dialog. A successful manual run resumed the affected desktop work |
| Obsidian desktop UI | Obsidian 1.15.1 aborted before plugin load because the executor denied an Electron Unix socket |
| Physical Android | A device or Android runtime was unavailable |

The broad B1 run included locks, permissions, versions, multi-device conflicts, startup, first-creation renames, pending moves, Mirror, remote changes through Client Push and the Team Folder catch-up probe. All 16 cases in the three original folder MOVE and recovery suites passed again. The concurrent run missed a Push notification after a successful sibling note MOVE. The foreign-lock scenario failed earlier than the lock operation, at the initial download from a just-created share. Each was rerun in isolation on RC21 and also passed a focused RC20 control. The original two failures remain part of the recorded broad-run result.

The seven package checks moved an ordinary folder and a single note from Quick through two Team Folders and back. Successful folder hops preserved all five tested object identities, note and attachment bytes, and an empty child folder. The denied hop attempted a native MOVE and produced no fallback writes. A restart preserved tracking between the successful hops and kept the denied move pending. The simulated host used the same `main.js` binary delivered to the maintainer.

The backend tests use isolated loopback services, synthetic accounts and expendable files.

## Acceptance for a follow-up candidate

Verify that both successful and refused cleanup releases deferred, unrelated Watch edits and folder operations. An interrupted connection or Wi-Fi-only transition must preserve the Android retry. Reject cleanup while the Mirror dialog's lifecycle guard is active. Re-run the cross-team-folder, denied-access, lost-response and deleted-move cases from the frozen candidate, then verify the built package with the same upgrade and restart path.
