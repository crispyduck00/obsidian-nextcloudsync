# RC22 Watch recovery validation

5 December 2026. **RC22 is ready for a separate test vault. Hold live rollout.** The RC21 Watch and Mirror findings are corrected. The pre-live assessment documents two defects that are present in both candidates. See the [additional edge-case run](#additional-pre-live-edge-case-run) for the engine teardown case.

## Change and Git ownership

- The independent [persistent rename topic](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/38) uses the existing Watch drain after deleted-move cleanup succeeds or fails. It releases the busy flags before draining and respects a stop. A Watch error leaves the cleanup result intact.
- The integrated build uses the existing Mirror/busy guard. An Android file Watch call that encounters cleanup at the per-path lock waits for that cleanup to release the gate. If the engine stops or the network becomes unavailable, the Android lifecycle retains its existing retry. The callback applies only to Android file Watch during this cleanup.
- The product delta is 24 inserted and five removed lines across `SyncEngine.ts` and `WatchOperations.ts`. The branch model, state schema, settings, dependencies, scheduler and normal folder MOVE policy are unchanged.

| Git object | SHA |
| --- | --- |
| Upstream 1.0.18 and fork `main` | `21f89023fdaee58068276df3cff876fcc74a1e95` |
| `fixes/persistent-file-renames` | `a09b65a435aa97bbbeb1762a0ca732bc13a40bf7` |
| RC22 runtime merge | `ab19be9959de638c0181e1c6e6fe3ec6820dc4f3` |
| RC22 runtime tree before final documentation | `c2421f9db506ff283c07f41fad0244e97b5daaaf` |

## Executed checks

| Check | Result |
| --- | --- |
| Full integrated unit suite | 3,888 passed, 6 existing skips across 254 suites, no open handles |
| Focused Watch, Mirror and cleanup suite | 290 passed, no skips or open handles |
| Focused independent rename topic | 69 passed, no skips or open handles |
| Source/test type checks, production build, ESLint, Secretlint and whitespace checks | Passed |
| Nextcloud 35.0.2.2, Group Folders 23.0.2, Redis and notify_push 1.4.2 | All 75 tracked suites plus 2 scratch overlap tests. 360 passed, 1 failed, 15 existing skips |
| Focused real Nextcloud subset | 35 passed, including both new overlap cases, real WebSocket Push, locks and the native Team Folder route |
| Apache mod_dav 2.4.71 | 7 passed, no skips or open handles |
| Exact bundle in a simulated Android Obsidian host | 14 checks with DAV doubles and 9 against Nextcloud. Upgrade, icon, Mirror, both Watch paths and native Team Folder moves passed |

The new Watch tests fail on the original code. The exact RC21 package also reproduces both the stalled upload and the missing Mirror guard. The RC22 server overlap tests verify the note's exact bytes on a second engine, the original ID of an unrelated queued MOVE and zero content mutations on the forgotten paths. The selected hold survives refusal and restart. In the packaged Android probe a deterministic 403 is injected while the server is live. No note request is issued on the blocked network. The original note bytes reach Nextcloud on Wi-Fi return, without a manual sync or second edit. The packaged native MOVE receives a genuine Nextcloud 403 at a read-only Team Folder. After restoring permissions and restarting, ordinary retry completes the MOVE with the original IDs, files and empty child folder.

The full standalone-topic run has four failing suites that also fail on its unchanged parent, including the missing upstream settings fixture. The all-topics integration passes the entire unit suite. An overloaded first server run was interrupted after loopback fixture timeouts and Redis errors. The reported matrix uses the completed reduced-concurrency runs. Native Windows and a physical Android device still need acceptance.

## Existing inferred file-rename failure

`pendingFileRenameRecovery.b1.test.ts` failed once in the full matrix. It expects a conflict hold when the plugin infers a local file rename and a second device has meanwhile changed the server file. If the second write has the same size and lands in the same second, Nextcloud can report the same ETag with a different checksum. The current ETag shortcut can then send a MOVE after the contradictory checksum has been treated as untrusted. The reproduction checks the server checksum and ETag before reconciliation and records the actual DAV response.

The isolated original suite passed 7 of 7 on each build. Five diagnostic repetitions on each build yielded three unchanged-ETag cases with a MOVE on frozen RC21 and two on RC22. All five preserved the original file ID and newer remote contents at the new path. With distinct ETags, all five other probes correctly held the inferred move. This code path is shared by the two candidates and is separate from the cleanup fix. Keep it as a separate review item before live rollout.

## Additional pre-live edge-case run

The run used [frozen RC22](https://github.com/crispyduck00/obsidian-nextcloudsync/tree/e650986103a7611e50ad371dedd097ba55e22cef) and the original ZIP. ZIP checksums, source and test type checks, lint, Secretlint and a fresh production build passed. Both built assets matched the exact ZIP bytes. The full unit suite again passed 3,888 cases across 254 suites, with six existing skips and no open handles. Apache mod_dav 2.4.71 passed all seven tests with no open handles.

The real Nextcloud run used two Jest workers and completed in about 390 seconds. All 75 tracked suites and the two additional overlap tests yielded 360 passes, one failure and 15 existing skips. The failure was the same inferred rename assertion as above. The native Team Folder, identity, lock, lost-response, permission, recovery, Wi-Fi and real WebSocket Push cases passed. Jest reported a worker forced closed at the end of the broad run. The focused run with open-handle detection reported none.

Thirteen additional real-server diagnostic probes ran twice. These are checks of observed behavior and data integrity. In the recorded replay, four of five same-length edits shared the original ETag and were followed by a MOVE. A controlled upload with the original size and identical timestamp reproduced the MOVE despite a changed server checksum. Changing either the file size or timestamp produced a fresh ETag and held the rename. The unchanged-file control moved as expected. All controls retained the proper server bytes and original file ID.

The exact ZIP passed 26 upgrade and edge-case checks in a simulated Android Obsidian host, including nine with a real Nextcloud server. Additional probes covered an overlapping Mirror that is then canceled, queued edits while offline and hidden, and sequential cleanup of two independent moves. On foreground return, the two queued notes uploaded their latest bytes once each. The native MOVE sequence preserved folder and note identities, attachments and an empty child folder. A genuine permissions failure retained the source and local draft through restart, then succeeded after the Team Folder ACL was restored.

With two devices editing the same unrelated note during cleanup, the normal conflict resolver preserved both edits with conflict markers and kept the Nextcloud file ID. Restoring a remote path before its absence check correctly kept the pending move. When a peer restored the source or destination immediately after that path's final absence check, cleanup cleared the pending move. Neither cleanup performed a MOVE or DELETE. An ordinary sync downloaded the restored note with its exact bytes and original restored ID in both cases. The three restore controls had the same outcomes on RC21.

### Android structural Watch after engine teardown

With the exact RC21 and RC22 bundles running in a simulated Android Obsidian host, pause **Forget deleted move** during a remote path check. Emit an unrelated local deletion through the registered Android Vault event, then reinitialize or unload the plugin before the remote response arrives. Structural Watch awaits the current cleanup and requests a fresh scan. After teardown, the detached engine can clear its stop flag and start that scan.

Both bundles reproduced all three variants: reinitialization with a refused cleanup request, unload with a refused cleanup request and reinitialization with absent-path replies. The detached scan made four directory probes and a sync REPORT in each variant. In the absent-path variant, six reads that belonged to the original cleanup also finished after stop. The test deliberately refused the REPORT. No content writes occurred in these probes. The stopped engine still advanced the persisted sync timestamp, which no longer matched the replacement engine's in-memory state.

Both matched controls without the unrelated Android deletion produced zero DAV requests after stop and kept the persisted timestamp on reinitialization and unload.

Both exact bundles also reproduced the reinitialization case with a real, disposable Nextcloud vault. The cleanup refusal was injected to control the order. The detached engine then issued a successful DAV DELETE (HTTP 204) for the note the test had deleted locally before reinitialization. The other test note retained its ID and exact contents. In each run the stopped engine advanced its timestamp on disk while the replacement's in-memory timestamp stayed at the original value. A separate reverse-order Mirror probe passed on RC22. Mirror waited for cleanup, then the still-current engine reconciled the structural event after Mirror closed.

The release check for this path is that reload, unload and account replacement leave a detached engine unable to start a new scan or persist new state. A live engine must still follow up on structural changes after an ordinary cleanup. This lifecycle issue and the same-ETag rename issue both precede RC22.

The Android host was simulated throughout. A physical Android client and native Windows integration remain untested. The executor continues to deny the Unix domain socket needed to start desktop Obsidian.

## Manual package

`Fast-Nextcloud-Sync-0.2.0-rc.22-Testpaket.zip` contains the three plugin files, installation instructions, license, checksums and provenance. The two production builds use Node 26.13.1 and pnpm 12.15.0 and match the staged assets byte for byte.

| Item | SHA-256 |
| --- | --- |
| ZIP | `be572bc1f5cf82c152ae74bf1535aaa7189990adb1e69194a851a34253ff3a1b` |
| `main.js` | `8248b6fe3a0468836267ef7e1d825ffd0edaa67e7d7c2f7bc592337c7449ff60` |
| `manifest.json` | `30f93ecc342402594c806fbe9c1ec252e0a210653a73064937debc39d5e4a959` |
| `styles.css` | `6cb7460904fe171d0748e58ddb6d420741fb3d6945f26c03afc8834d80663697` |

Use the installable plugin ID `fast-nextcloud-sync`, version `0.2.0-rc.22` and Obsidian 1.13.0 or later. Close Obsidian and replace the three plugin files in the test vault while preserving the device's settings, credentials and sync index. Verify Quick → Workspace → second Team Folder, Android error color and the cleanup workflow with expendable files.
