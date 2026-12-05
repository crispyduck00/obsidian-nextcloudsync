# RC24 folder activity validation

5 December 2026.

RC24 records new folder creations and moves in Sync Status → Recent activity. The MKCOL response tells the existing upload and Watch paths whether the requested folder was just created. Local folder creations retain their download direction. A MOVE receives one history row after confirmation, with its source and destination. The receiving device records actions it actually applies. Existing history and status filters carry over.

The separate [folder activity topic](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/45) is based on pristine upstream 1.0.18. Integration uses the completion of the existing pending folder move to report the MOVE, including recovery after a lost response.

| Git object | SHA |
| --- | --- |
| Frozen RC23 runtime and final retest documentation baseline | `fb21b8a5de8e685646d420fbea0f2d80d6b9bb43` |
| Folder activity topic | `12ee5d127a1d4d04e1e96ad7de6020640b4b67f1` |
| Integrated RC24 runtime | `998826134be7ff327d39dc5fcf798ddca2082417` |
| Tested integrated tree | `fdd2bd6948741fa48caeb782549a70c7c68705a9` |

| Check | Result |
| --- | --- |
| Full integrated unit suite | 3,908 passed, six existing skips across 255 suites |
| Focused independent topic | 49 passed |
| Nextcloud 35.0.2.2, Group Folders 23.0.2 | 18 passed across four suites |
| Apache mod_dav | Seven passed |
| Built plugin in the simulated Android host with Nextcloud | Passed. The modal showed a legacy file row, a new empty folder and a confirmed move with both paths. |
| Source and test type checks, lint, Secretlint, whitespace and matching rebuild | Passed |

The real-server checks covered empty folders created through Watch and full sync, local folder creation from Nextcloud, and persistence across restart. The lost-response test verified the original file ID, a single MOVE row after confirmation, and an empty pending queue. Unchanged paths and shared MKCOL requests did not produce duplicate entries. The Android host used registered Vault events and the actual status dialog. A physical Android or Windows client was outside this run.

## Manual package

With Obsidian closed, replace `main.js`, `manifest.json` and `styles.css` in the existing plugin directory. Keep the existing settings and index. Verify by creating and then moving a new empty folder. The history starts recording folder actions on the updated client after installation.

| Item | SHA-256 |
| --- | --- |
| `Fast-Nextcloud-Sync-0.2.0-rc.24-Testpaket.zip` | `5926193a16dd9b096c5826a8e66a156554477730fccb5152c94b916eef191cba` |
| `main.js` | `f63b827035de977ac11c7c31edd0d249c9e9e739761987232263d2506cd3e257` |
| `manifest.json` | `4ca4e12c997fdda3f006dd2b52f4b8502c0bf93a0a2cbc87093d7840870cb3eb` |
| `styles.css` | `6cb7460904fe171d0748e58ddb6d420741fb3d6945f26c03afc8834d80663697` |
