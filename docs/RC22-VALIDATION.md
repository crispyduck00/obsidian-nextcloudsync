# RC22 Watch recovery validation

5 December 2026. **RC22 is ready for a separate test vault. Hold live rollout.** The RC21 Watch and Mirror findings are corrected. The real Nextcloud matrix also exposed an older inferred file-rename defect that is still present.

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

## Manual package

`Fast-Nextcloud-Sync-0.2.0-rc.22-Testpaket.zip` contains the three plugin files, installation instructions, license, checksums and provenance. The two production builds use Node 26.13.1 and pnpm 12.15.0 and match the staged assets byte for byte.

| Item | SHA-256 |
| --- | --- |
| ZIP | `be572bc1f5cf82c152ae74bf1535aaa7189990adb1e69194a851a34253ff3a1b` |
| `main.js` | `8248b6fe3a0468836267ef7e1d825ffd0edaa67e7d7c2f7bc592337c7449ff60` |
| `manifest.json` | `30f93ecc342402594c806fbe9c1ec252e0a210653a73064937debc39d5e4a959` |
| `styles.css` | `6cb7460904fe171d0748e58ddb6d420741fb3d6945f26c03afc8834d80663697` |

Use the installable plugin ID `fast-nextcloud-sync`, version `0.2.0-rc.22` and Obsidian 1.13.0 or later. Close Obsidian and replace the three plugin files in the test vault while preserving the device's settings, credentials and sync index. Verify Quick → Workspace → second Team Folder, Android error color and the cleanup workflow with expendable files.
