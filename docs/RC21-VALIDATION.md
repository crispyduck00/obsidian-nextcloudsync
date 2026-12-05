# RC21 Quick and Team Folder move validation

5 December 2026. **Manual candidate `0.2.0-rc.21` for a controlled test vault.**

## Frozen sources

| Item | Git object |
| --- | --- |
| Candidate runtime | `7ec606b01808ebca00bfb15bb51c0392bceb61ef` |
| Verified source and test tree before the documentation merge | `3eb27ac7b5499396ab01091b7c4d3db4dd8e9bac` |
| `fixes/persistent-file-renames` ([Draft PR #38](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/38)) | `3835f8df61f5a55bd453df2c7b7da868d34fea9c` |
| `features/mobile-sync-status` ([Draft PR #15](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/15)) | `c06236ea98ab5407ffc07d764db425fc0fddc168` |
| Pristine upstream 1.0.18 / fork `main` | `21f89023fdaee58068276df3cff876fcc74a1e95` |

The maintained set consists of 28 functional topics and `docs/fork-overview` ([Draft PR #20](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/20)). Each topic starts from the pinned upstream and advances its own branch independently. The integration composes those topics with the existing activity gate, Watch events and vault availability check. [Selected topic inventory](TOPIC-INVENTORY.md)

## Behavior

RC20 supports moving single notes across storage boundaries. Its folder preflight stops before sending `MOVE` when a parent on either side is a mount root. RC21 allows a source or destination ancestor outside the common path if Nextcloud identifies it as an ordinary collection (`nc:is-mount-root=false`) or a Group Folder mount (`nc:is-mount-root=true` and `nc:mount-type=group`). This lets ordinary folders follow Quick → Team Folder A → Team Folder B → Quick. Other mount types and missing mount metadata keep the move pending. Nextcloud handles the native `MOVE` with `Overwrite: F`. The plugin confirms the original folder ID at the destination before updating tracking. The checks for excluded paths, mount roots within the moved tree, protected descendants, lock ownership and original identity still apply. The persisted intent allows the plugin to reconcile after a lost response.

When a move was abandoned and its folders were intentionally deleted on both sides, **Sync Status → Forget deleted move** clears the tracking for that entry. It checks every recorded path, including any previously attempted destination, and verifies the remote root and parents. Changed identity, scope, access, new local events or an overlapping pending move can block cleanup. The action updates local tracking and invalidates the cached listing. A failed save restores the pending entry and baselines. Automatic retry keeps ambiguous missing paths pending because a WebDAV 404 can also mean the caller has lost visibility.

The Android error icon uses the theme error color. Client Push continues to control the icon background.

## Executed checks

| Gate | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Full integrated unit suite, 254 suites, with open-handle detection | 3,882 | 0 | 6 existing optional settings-mockup cases |
| Focused checks on the independent rename topic | 63 | 0 | 0 |
| Integrated real Nextcloud folder suites, three suites | 16 | 0 | 0 |
| Group Folder read-only and retry after restored permission | 1 | 0 | 0 |

Source and test type checks, production build, ESLint, Secretlint and whitespace checks passed on the frozen candidate with Node 26.13.1 and pnpm 12.15.0 using the frozen lockfile. A second production build reproduced the staged `main.js` byte for byte. The same dependency layout also reproduced the published RC20 `main.js` from its frozen runtime. Seven new focused cases exercise external, shared and federated mounts, missing mount metadata, a mount inside the moved tree and a late destination collision. These cases are included in the unit total.

The built `main.js` loaded in a simulated Android Obsidian host with RC20 state. Canceling recovery kept the pending entry, confirming removed the selected entry and restarting kept unrelated tracking.

The earlier implementation, tree `a743a13ea175cfcbcce45ff1378290d4bb83252a`, passed 3,875 unit tests and 16 real Nextcloud tests before the ancestor check was narrowed. The live replay on the final tree is recorded separately above. The isolated Nextcloud 35.0.2.2 server with Group Folders 23.0.2 uses two synthetic users and real mounts with locks, versions and trash enabled.

Six mount tests cover the full move route, IDs, contents, binary attachments, empty directories, second-device convergence, shared visibility, restart after a lost response, destination collisions and protected mount roots. They check that a version recorded in Team Folder A remains readable with the same historical bytes after moving to Team Folder B. Personal and Group Folder version providers use different storage. The recovery test checks that cleanup uses `PROPFIND` after a denied move and deletion on both sides. It restarts the plugin, then checks two ordinary syncs for server mutations and resurrection. Nine existing regressions cover locks, replacement targets, edits and missing children.

The three live suites passed on the frozen final tree in 388.218 seconds.

The separate permissions run moved into a read-only Group Folder. Nextcloud returned HTTP 403 to `MOVE`. The original folder and note retained their IDs and bytes, and the local draft and pending entry were preserved. After granting write access and restarting, Nextcloud accepted the native `MOVE` with HTTP 201. The folder and note IDs survived and the draft reached the destination.

Two existing standalone full-suite failures reproduced on the unchanged rename-topic parent. The independent-topic count above is for the focused checks. Physical Android and Windows acceptance and the wider server matrix remain separate from these checks.

Run the unit checks with `pnpm exec jest --runInBand --detectOpenHandles`. The three real-server suites are `teamFolderMoves.b1.test.ts`, `deletedFolderMoveRecovery.b1.test.ts` and `pendingFolderMoves.b1.test.ts` in `tests/b1-nextcloud-headless/watch/`. Use the existing B1 `NEXTCLOUD_*` settings and `NEXTCLOUD_TEST_MOVE_VAULT` for a disposable vault with two pre-existing writable Group Folder mounts. The mount names default to `20 Workspace` and `30 Personal` and can be set with `NEXTCLOUD_TEST_MOVE_TEAM_A` and `NEXTCLOUD_TEST_MOVE_TEAM_B`.

## Manual package

`Fast-Nextcloud-Sync-0.2.0-rc.21-Testpaket.zip` (387,400 bytes) is the manual package delivered to the maintainer. It contains the three plugin files, license, installation instructions, provenance, SHA-256 checksums and test evidence for the unit suites, real Nextcloud folder suites, permissions run and simulated Android host.

| Item | SHA-256 |
| --- | --- |
| Artifact ZIP | `d8c6f66bef985ac4af078678cdf2f523e51a5bb61947ffec77fa5aa80ad112ea` |
| `main.js` | `04a442df28efb7ad1a94d955973b3a6fd2b86684522b301e4dca18263313fd85` |
| `manifest.json` | `fc3ff3119ce4b8f7ecacc8a077fc7b5e6c495a553da97963652d1395feac364f` |
| `styles.css` | `6cb7460904fe171d0748e58ddb6d420741fb3d6945f26c03afc8834d80663697` |

The package uses plugin ID `fast-nextcloud-sync`, version `0.2.0-rc.21` and minimum Obsidian version `1.13.0`. Close Obsidian and replace `main.js`, `manifest.json` and `styles.css` in `<Vault>/.obsidian/plugins/fast-nextcloud-sync/`. Keep the existing settings, Secret Storage selection, device ID and sync state.

In a test vault, create a note and a folder in Quick and sync. Move them into Workspace, then into a second Team Folder, syncing after each move. On the second device, verify the expected location and contents. Device acceptance includes checking the red Android error icon and the targeted recovery action with disposable data.
