# RC26 permission safety follow-up

## Package and branch status

[`Fast-Nextcloud-Sync-0.2.0-rc.25-Testpaket.zip`](RC25-VALIDATION.md#manual-package) is the manual package for the regular sync line at `integration/all-topics`. The RC26 labels below identify validation runs that combine this baseline with the experimental `features/permission-aware-read-only` topic. The permissions topic remains an independent patch on upstream 1.0.18. A fix applicable to RC25 belongs on the regular sync line through its owning topic after reproduction on RC25.

The native permission scenarios use controlled test vaults. Compatibility with the exact installed versions and settings of Folder Notes, Advanced Rename and Delete Handler, Filename Heading Sync, and Update modified date still needs a separate trial. A rename can cause follow-up writes from add-ons listening to vault events, including when a caller uses the direct Vault API. A trial should check protected notes and their writable neighbors for changes to paths, links, folder notes, attachments, headings and delayed frontmatter writes. The validation branch can stay unmerged while this design is evaluated.

This pass starts from the published recheck at `54531a1dfad2921e07ec887d40b13fb6a0564667`. The independent permission topic advances to `6deb8ed659806f25a361380eaa92f8f0e65bcdb3` on upstream 1.0.18. The integration at `0eee89058372bb19d8078adb142e18fa943f4b4a` combines it with the existing guarded download writer and persistent MOVE recovery.

## Reproduced defects

| Case | Result before the fix | Corrected behavior |
| --- | --- | --- |
| A local read-only file changes during a Mirror download while size and mtime stay equal | The download replaced the edit. | Mirror passes the pre-download stat and content hash to the guarded local replacement. The changed bytes and original sync base remain available. |
| A read-only file matched in the Mirror preview changes before apply with the same size and mtime | Mirror recorded the server revision as matched. | Recheck the file's bytes before marking the revision converged. |
| The app password changes while **Use server copy** is downloading a revision | The old operation replaced the draft and resolved the issue. | Recheck the captured credentials before completing the operation. The local draft and issue remain available. |
| The user opens a different writable note while a protected editor saves its draft | The other note switched to Reading view. | Check that the same leaf still contains the original view and note after the save. |
| Nextcloud refuses a MOVE recorded in the existing rename queue | The permission error became a generic retry and a second hold could stall recovery. | The pending file or folder move records the permission refusal and retains its existing recovery actions. |

Two live test suites also used the last component of the disposable test vault path instead of its full DAV path. Their devices now use the same path as the server fixture, including when a parent vault is configured. The tests for shares mounted at the recipient's root still use the share's mount name.

## Results

| Check | Result |
| --- | --- |
| Published baseline, unit tests | 3,937 passed and 6 existing skips. |
| Published baseline, full Nextcloud 35 laboratory | 359 passed and 15 existing skips. Ten failures came from the two test path fixtures and one exposed the folder MOVE recovery regression. |
| Corrected integration, unit tests | 3,941 passed across 259 suites and 6 existing skips. Open-handle detection passed. |
| Corrected independent topic, unit tests | 3,214 passed across 201 suites with open-handle detection. The optional settings mockup fixture is absent from the topic checkout. |
| Corrected integration, full Nextcloud 35 laboratory | 370 passed across 78 selected suites in the parallel run, with 15 existing skips. Both new regression cases and the existing deleted-MOVE recovery passed. The two failures involved delivery of a sibling Push hint and the visibility of a share immediately after regrant. |
| Corrected integration, individual Nextcloud 35 reruns | The real WebSocket Push scenario and the share regrant scenario both passed in separate runs. Across the full run and these reruns, 372 distinct cases passed. |
| Corrected integration, Nextcloud 34.0.6 | 17 file and folder MOVE, recovery and local-vault availability tests passed with a configured parent vault. |
| Corrected integration, Apache DAV | 7 passed. |
| Build and static checks | Production build, integration test type check, ESLint, secret scan and Git diff check passed. The independent topic passed build, ESLint and secret scan. GitHub Secret scan passed for both source commits. |

The corrected integration build's `main.js` SHA-256 is `20cf3a4c6b3174666892df267616da315795d32c8fdcf4377909f57d77c4213f`.

The Nextcloud laboratory runs on disposable vaults and accounts. Its full run includes Team Folders 23.0.2, `notify_push` 1.4.2 and the filesystem actor for multi-device propagation tests.

## Native acceptance

The environment rejects Electron's Unix socket and lacks the Docker runner and an Android runtime. The native acceptance in the existing separate-vault test plan remains open for Android and desktop. RC25 remains the current manual test version.

## Pre-live retest

The full repeat starts at `67d3c3ffe5311b9fd808aece1a4746ad92dc4f32`. The correction is on the independent permission topic at `1b061c2a145f69f7e2bdcf8deeea5120fa37d824` and on the validation branch at `fb0be8f556cffeea07e4a7589772080023ad92f7`.

With two real Nextcloud accounts, a recipient synced a read-only share, lost access and created a writable private file at the same path. The RC25-style index contained the original file ID and no permission snapshot. On the first refresh the previous implementation took over the new ID and replaced the local copy. The regression test failed on Nextcloud 34.0.6.2 before the correction and passed afterwards.

The permission observer now compares IDs at unconfirmed paths before the first full listing. Normal sync and Mirror hold the path on a mismatch. Independent first-operation checks also exercised Mirror and Watch directly after the upgrade. Watch kept the unsent local edit without sending a PUT, MOVE or DELETE. Checks reuse the existing index and DAV responses. An ordinary same-path replacement can require review during the upgrade. A confirmed writable private path continues to use ordinary reconciliation.

One parallel MOVE test stopped during setup. OCS confirmed creation of the share, while the recipient's initial DAV requests returned HTTP 404. The fixture now waits up to five seconds for read access to the test file and then runs the original sync and MOVE assertions.

| Check | Result |
| --- | --- |
| Published baseline, full Nextcloud 35.0.2.2 retest | 372 passed across 76 suites, including the serial Push and shared-write checks. 15 existing skips. |
| Corrected integration, unit tests | 3,945 passed across 259 suites, with 6 existing skips. Open-handle detection passed. |
| Corrected independent topic, unit tests | 3,218 passed across 201 suites. The optional settings mockup fixture is absent from the topic checkout. |
| Corrected integration, Nextcloud 35.0.2.2 | 20 permissions, share safety and real Push cases passed. In the first MOVE, Mirror and fallback run, 77 of 78 passed. All five file-rename cases passed after the fixture correction, giving 98 distinct passing cases across the runs. |
| Corrected integration, Nextcloud 34.0.6.2 | 18 upgrade, MOVE recovery and vault availability cases passed. The five file-rename cases passed again after the fixture correction. The separate first-operation checks passed for Mirror and Watch. |
| Corrected integration, Apache DAV | 7 passed. |
| Build and static checks | Production build, integration test type check, ESLint, secret scan and Git diff check passed. The GitHub Secret scan passed for both source commits. |

The corrected `main.js` SHA-256 is `860d3828382b7eb80e27fef417687df14fd852b99b96f6c3f274a6e95979ed74`. The Nextcloud 35 runs exercised Team Folders 23.0.2, `notify_push` 1.4.2 and disposable test accounts. The renewed B2 and B3 attempts stopped at the Docker prerequisite. Native editor and explorer acceptance remains open in the separate test vault.

## Compatibility audit against RC25

The comparison uses RC25 `ab50e473619f57a74723dc218c7e2158edc126fd`, the published RC26 validation tree `5768082f0b528a2c0333ba0af122f07d1a00e61c` and the corrected integration `a3bcd0b49c77722abdf70a80dece84b9e708c149`. The fixes are on the independent permission topic at `2eca26216b095e176b220e56352f14979001763b`.

| Reproduced case | Fix and regression coverage |
| --- | --- |
| A writable note has a backlink from a read-only note. The raw `Vault.rename` call rejected the permitted rename and move. | Scope the backlink check to `FileManager.renameFile` and the relevant explorer actions. Both APIs still check source and destination permissions. Unit tests cover same-folder rename, a move and a protected link rewrite. |
| A server directory appears at the same path as a blocked local draft. The file-only lookup returned no file, and trashing removed the local draft. | Use the existing DAV existence check for the local-only draft action. A visible file, a directory or a failed check keeps the draft. The directory regression reproduced the local removal on a real Nextcloud 34 share. |
| The host pauses normal sync before opening Mirror. The new rights were available in memory, while the saved index and UI kept the previous permissions. | Accept permission observations only during the explicit Mirror phase under the active credentials. A later stop closes that phase. Tests cover publication, a subsequent stop, credential change and an ACL change between preview and apply, followed by a reload of the stored rights. |

A parallel folder MOVE case reached a newly granted share before it appeared in the recipient's DAV tree. The first read returned 404 before the foreign-lock assertion. The file and folder MOVE fixtures now share a bounded read-only readiness check. The test still asserts the original lock, pending paths, unlock and server identity.

| Regular workflow | Observed impact |
| --- | --- |
| Unchanged automatic sync | One root `PROPFIND` in both versions in the unchanged two-note Nextcloud 34 fixture. Cache hits keep using the root ETag. |
| Sync now and configured startup | Sync now made one root request and two recursive listings in both versions. RC26 uses that fresh listing at configured startup to detect changed permissions, including with the same ETag. The metadata travels with the listing. |
| Watch and Push | Single-file operations use their existing DAV reads with permissions included. A Nextcloud 403 can trigger a targeted access check. The existing background pause remains active during Mirror. |
| Create, edit, rename, move and delete | Writable paths continue to use normal sync. The mount root, missing rights and protected link updates can block the affected action. A missing object under an ACL-enabled mount or an unconfirmed replacement from a legacy index can keep its local copy for review. |
| Mirror | In the unchanged fixture, RC25 applied after one root probe. RC26 also performed one recursive permissions listing before local changes. This catches rights changes during the confirmation. |
| Plain WebDAV | Apache DAV covers the non-Nextcloud path. The permission observer is attached to the Nextcloud client. |

The request comparison used the same Nextcloud 34 server, two identical private notes and separate disposable test folders.

The first native Android run passed the permissions scenario and timed out on three Watch and foreground-sync assertions. The two test files seeded credentials into a fresh vault. Both RC25 and RC26 require an explicit first sync before those automatic triggers can operate. The RC25 control reproduced all three timeouts with the original fixtures. The fixture follow-up at `21cc98840d763c2897eb8dc4f31e113a64a3d922` performs and verifies that first sync in setup. The events under test drive the subsequent creation, edit and foreground sync. The native validation runners prepare the ignored `specs/` directory expected by the existing Docker entry point. [RC25 control](https://github.com/crispyduck00/obsidian-nextcloudsync/actions/runs/47763303206)

| Test run | Result |
| --- | --- |
| RC25 and corrected RC26, unit tests | RC25 had 3,913 passes. Corrected RC26 had 3,950. All 3,919 RC25 case instances had the same outcome, including six existing skips. |
| Independent permission topic | 3,222 unit tests passed with the unavailable settings mockup fixture excluded. |
| Published RC26 baseline, full Nextcloud 35.0.2.2 retest | 372 passed, with 15 existing skips and one failure during test-share setup. |
| Corrected RC26, Nextcloud 35.0.2.2 | All 45 targeted permission, Mirror, MOVE, unchanged-ETag and fallback cases passed. Another 15 passed for actual WebSocket Push, parallel writes, manual content verification and chunked upload, with two existing chunked-upload skips. The foreign child-lock case passed with the corrected setup. |
| Corrected RC26, Nextcloud 34.0.6.2 | 16 focused cases passed, including the draft collision, legacy share replacement and lock recovery. The separate request comparison passed on both versions. |
| Corrected RC26, Apache WebDAV | Seven passed. |
| Native Obsidian Desktop | 35 tests passed across 13 specifications on Linux, including the Reading view, retained editor draft, protected file actions and writable sibling. [GitHub Actions run](https://github.com/crispyduck00/obsidian-nextcloudsync/actions/runs/47761811081) |
| Native Obsidian on Android 13 | All 40 tests passed across 14 specifications, including the permissions scenario, Watch creation and edit, foreground sync and cooldown. [GitHub Actions run](https://github.com/crispyduck00/obsidian-nextcloudsync/actions/runs/47763510385) |
| Build and static checks | Build, integration test type check, ESLint, diff and secret scans passed. The candidate `main.js` SHA-256 is `e8c17688b46a6d7261efd17094a944fb813c5b52d23d6fb466a7c0956d176be7`. |

The native permissions scenarios seed known rights and exercise Obsidian's editor and file APIs. The Nextcloud 35 scenarios verify the live server permissions and rights transitions with two accounts.
