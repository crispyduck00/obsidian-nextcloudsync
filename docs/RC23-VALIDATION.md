# RC23 pre-live fixes and validation

## Implementation plan (5 December 2026)

1. Reproduce the two RC22 findings on the unmodified code. For inferred and pre-origin file rename records, change the bytes while retaining identity, size, modification time and ETag. For Android structural Watch, release a deferred operation after the host has replaced or unloaded its engine.
2. On `fixes/persistent-file-renames`, verify the bounded remote body against the tracked local SHA-256 before a same-directory inferred MOVE. Reuse the existing size cap, conflict hold and guarded MOVE. Keep the explicit Obsidian rename path and folder policy intact.
3. On `features/mobile-watch`, recheck engine ownership at the asynchronous handoff before starting a successor and before acknowledging recovery. A temporary stop on a still-current engine must allow recovery after maintenance.
4. Exercise both independent topics, then merge them separately into `integration/all-topics`. Check the packaged build, the full integrated unit suite, actual Nextcloud DAV and plain DAV. Cover unchanged content, peer changes, read failures, restarts, reused successors, Mirror, and personal-to-Team and Team-to-Team moves. Record actual results and platform limits before offering a test candidate.

## Scope and Git ownership

| Item | Tested revision |
| --- | --- |
| Upstream 1.0.18 and fork main | `21f89023fdaee58068276df3cff876fcc74a1e95` |
| Persistent file renames, draft PR [#38](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/38) | `8492f0cd51fdba6ea23230bbb62bfd286b75a440` |
| Android foreground Watch, draft PR [#14](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/14) | `7125418621a0d37baf004f1eedf166c3f56a4c00` |
| Integrated runtime, before release documentation | `b8d1c5f6a51ec9198037f654ad5ff23dbd6f27ba`, tree `ed8255443ad1eadcf4a26205257c970692fe91fc` |

Both corrections extend the topic that introduced the affected behavior. Pristine upstream has no Android structural Watch recovery entry point. The two topic heads share only the upstream base and enter the integration through separate merges. The 29 selected topics remain independently based on upstream.

The product diff from RC22 spans three files, with 17 insertions and 28 deletions. The file-rename topic uses upstream's existing body download. The integration keeps its revision-conditional GET. Only an inferred or legacy same-parent rename below or at the existing 20 MiB limit needs this verification read. A conflict or failed read keeps the paths reserved. The file MOVE keeps its ETag and destination preconditions. A server that reuses the ETag for a further write between verification and MOVE cannot provide an atomic content guarantee across those two DAV requests.

Android Watch checks the captured engine, username, endpoint and enabled setting on either side of the asynchronous handoff. A currently running successor may satisfy the request. The host can still resume after temporary maintenance. In-flight cleanup reads can finish after teardown. No additional full scan can be launched by that retired recovery.

## Regression evidence

On the original runtime, a fixed-mtime, equal-length peer edit resulted in moving the wrong revision. The detached engine issued PATCH and DELETE against a disposable Nextcloud note while a cleanup refusal unwound. The original RC22 ZIP also started an extra scan after both unload and engine replacement in the registered Android handler. RC23 was exercised with the same ordering. Tests check server paths, exact bytes, file ID, pending entries, DAV calls and the persisted checkpoint.

The independently runnable topic checks passed 61 rename cases and 53 mobile cases. Both source type checks and ESLint passed. The full standalone rename topic had the same four failing suites as its unchanged parent (two assertion failures, one missing upstream UI fixture and one failing test stub). The isolated Watch topic passed 3,255 cases and its upstream UI fixture was missing on both the parent and updated topic. The full integrated suite passed 3,903 tests across 254 suites, with six existing skips and no reported open handles.

The tracked regressions exercise the [rename queue](../tests/a-no-nextcloud/sync/pendingFileRenames.test.ts), [Android recovery](../tests/a-no-nextcloud/sync/watch/mobileWatchRecovery.test.ts), [registered Vault event](../tests/a-no-nextcloud/sync/watch/mobilePluginEvents.test.ts), [same-length peer edit](../tests/b1-nextcloud-headless/network/pendingFileRenameRecovery.b1.test.ts) and [cleanup/engine replacement](../tests/b1-nextcloud-headless/watch/deletedFolderMoveRecovery.b1.test.ts). For the real Team Folder suite, supply a personal vault parent and two writable Group Folder mounts. The [route tests](../tests/b1-nextcloud-headless/watch/teamFolderMoves.b1.test.ts) exercise a personal folder, both mounts, two users, attachments, an empty folder, collision handling and a lost MOVE response.

A separate 72-case rename matrix varied event origin (observed, inferred or legacy), actual bytes, reported checksum, unchanged or changed ETag, and destination directory. It checked the exact GET and MOVE arguments, the retained conflict and the positive path for unchanged contents. All 72 combinations passed. Both production builds produced identical plugin assets, including a clean checkout installed from the frozen lockfile with Node 26.13.1 and pnpm 12.15.0. The source and test TypeScript checks, ESLint, Secretlint, whitespace checks and the [integrated GitHub workflow](https://github.com/crispyduck00/obsidian-nextcloudsync/actions/runs/47542331794) passed.

## Server and package checks

The full serial run against Nextcloud 35.0.2.2, Group Folders 23.0.2, Redis and notify_push 1.4.2 passed all 360 executed tests across 75 tracked suites, with 15 existing skips. A separate four-suite run passed all 16 cases with open-handle detection, including Quick → Team A → Team B → Quick, two-user visibility, conflict holds and recovery. Apache mod_dav 2.4.71 passed all seven tests.

The fixture needed a real personal parent on both accounts for the two nested Team Folder mounts. A subsequent two-worker run passed 358 cases and failed two setup-dependent checks. SQLite logged a lock in the synthetic share-acceptance hook, and the environment proxy answered the reserved unreachable hostname. The final serial run let the unreachable-host test exercise DNS failure directly.

The Android checks used the actual built plugin, registered Vault callbacks and a simulated Obsidian host. They exercised reload, unload, an existing successor, a temporary stop, error icon styling and its accessible label. With real DAV they also checked changed and unchanged bytes under identical server metadata, an explicit rename after a peer edit, read failures, loss of the source during verification, and both refused and absent-path cleanup replies. A detached engine sent no new scan or content mutation, while the active-engine control processed the legitimate deletion. A real 403 at the group mount kept the draft and the original. Restoring group permissions and reloading completed the move with the original folder and note IDs.

RC20 treated a mounted ancestor as a protected boundary before sending the folder MOVE. The established Team Folder fix permits a recognized group mount as an ancestor while protecting the mount root itself. Two direct upgrade probes used the [frozen RC20 source](https://github.com/crispyduck00/obsidian-nextcloudsync/tree/17879ac52f2d7def5d52d6b35552457e2e8e2b25) to generate real pending records. They reopened the same test vault and retained its device ID and checkpoint in RC23. The first retried the move with its original IDs. The second explicitly forgot the move after both paths had been removed. On a cold connection it read the server status and capabilities, then used only DAV PROPFIND. Another engine reload verified the cleared queue in both cases.

## Manual candidate

All 20 packaged-host checks passed, including 14 with real Nextcloud. Physical Android, native Windows and the production vault remain outside this run. Use the test vault first.

`Fast-Nextcloud-Sync-0.2.0-rc.23-Testpaket.zip` contains the installable three-file plugin, instructions, checksums, license and provenance. The product manifest changes only the RC version from RC22. Keep the existing plugin directory, settings, credentials and sync index when replacing the three files with Obsidian closed.

| Item | SHA-256 |
| --- | --- |
| `ZIP` | `3e80c9c4c6371a0932243091ace5f75d9b198dc800b4c5d3a292e81021ec2292` |
| `main.js` | `95c2c290cdea56f5b14c8a6d8c96afa1badb496cd8920ab40a9bf7ce19a07a91` |
| `manifest.json` | `8addbb372108f99b3cb829cd46872b73adbe4abd141f31ff4d89a7c14b33e4fa` |
| `styles.css` | `6cb7460904fe171d0748e58ddb6d420741fb3d6945f26c03afc8834d80663697` |

## Final candidate retest (5 December 2026)

The frozen RC23 candidate `8dff379799b4ff2e336de825c3555560c1038986` and the delivered ZIP were retested before the user's update.

| Fresh check | Result |
| --- | --- |
| Full integrated unit suite with open-handle detection | 3,903 passed, 6 existing skips, 254 suites |
| Real Nextcloud focus with Team Folders, peer catch-up, locks, deleted-move recovery, inferred renames, Wi-Fi return and real WebSocket Push | 33 passed, 7 suites, no skips |
| Exact ZIP in the simulated Android host, including real RC20 state upgrades and 14 real-server checks | 20 passed, no skips |
| Apache mod_dav | 7 passed, no skips |
| Independent code review and four targeted regression suites | No new actionable finding, 53 passed |
| Source/test type checks, production rebuild, lint, Secretlint and whitespace | Passed |

The fresh production bundle matches the ZIP byte for byte. The ZIP SHA-256 remains `3e80c9c4c6371a0932243091ace5f75d9b198dc800b4c5d3a292e81021ec2292`. No open handles were reported by these runs. This retest is a focused server run alongside the full unit suite; the earlier 360-case full Nextcloud run remains recorded above. Physical Android and native Windows acceptance are still pending. The candidate and its installable package remain at RC23.
