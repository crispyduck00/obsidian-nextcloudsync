# RC25 manual local-content verification

6 December 2026.

The RC23 and RC24 setup archives contain different 368-byte manifests with the same stored modification time. Replacing the RC23 setup files with RC24 and retaining the archived timestamps reproduced the stale Nextcloud manifest with the built RC24 plugin. The larger `main.js` uploaded in that run. The two stylesheets have identical bytes.

Sync now uses the fresh remote listing and verifies local hashes of tracked files present on both sides. The extra verification is bounded by the existing 20 MiB eager hash limit, the configured file-size limit and the in-flight byte budget. The verified hash goes through the usual conflict and conditional-write checks. Automatic sync and Watch continue to use the stat-signature fast path.

| Git object | SHA |
| --- | --- |
| Frozen RC24 integration | `4e1731009539c56991971493fd9e6f3278cdd8f4` |
| [Independent fix on upstream 1.0.18](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/46) | `3e5ee33e47e40199f21d28e30f539d14e65f2237` |
| Integrated RC25 runtime | `4840e8abbaedacd0b2b365de22175592b63ee8ca` |
| Tested runtime tree | `a465401987586c82888bd36768665d305ba81b61` |

| Check | Result |
| --- | --- |
| Full integrated unit suite | 3,913 passed across 256 suites with six existing skips |
| Independent fix | 75 focused unit cases and two isolated Nextcloud cases passed |
| Nextcloud 35.0.2.2, Group Folders 23.0.2 | 57 passed across 13 suites with two optional skips |
| Apache mod_dav | Seven passed |
| Built RC24 and RC25 on a simulated Android host | Passed with the original archive bytes and the same persisted state |
| Source and test type checks, lint, Secretlint, whitespace and matching rebuilds | Passed |

The server checks covered the two content directions, a simultaneous server edit, convergence without extra writes, unchanged file identity, excluded folders, enabled config scope, downloads, deletion protection, empty folders and cross-storage Team Folder moves. In the packaged test, RC24 uploaded only `main.js`, then RC25 uploaded the outstanding `manifest.json`. A repeat Sync now issued no file mutations. Physical Android acceptance is the remaining device check.

## Manual package

Close Obsidian, then replace `main.js`, `manifest.json` and `styles.css` in the installed plugin folder. Retain the current settings and index. Open Obsidian, choose Sync now and check the version in the Nextcloud setup copy of the manifest.

| Item | SHA-256 |
| --- | --- |
| `Fast-Nextcloud-Sync-0.2.0-rc.25-Testpaket.zip` | `21383b8a60cf60b1fd130d178e089265f66b2b2a7a300ee6c64960af8b6bfdc6` |
| `main.js` | `c5fc8d88b22c9b2ffbef364e86d57927e275135bc8a0b1eb457b83fbf3ceab9f` |
| `manifest.json` | `5c509108644df0a48c7a87b5f839ddf42e1427f7539674b9e95824979e0ed32d` |
| `styles.css` | `6cb7460904fe171d0748e58ddb6d420741fb3d6945f26c03afc8834d80663697` |
