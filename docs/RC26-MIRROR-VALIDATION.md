# FNS 0.2.0-rc.26 mirror preview follow-up

This candidate follows the regular 0.2.0-rc.25 package. The separate permissions prototype used RC26 as a validation label and was never distributed as this package. The prototype is outside this candidate.

## Reproduction and correction

After Mirror from remote builds its preview, replace a note it will skip with other bytes and preserve the original size and modification time. RC25 and pristine upstream 1.0.18 accepted the obsolete preview as current. On Nextcloud 34.0.6.2 the next automatic sync uploaded zero files with zero errors.

The apply step checks skipped local bytes against the preview. If a file changed or cannot be read, it keeps the content and last common state, clears the cached local signature and leaves reconciliation to the next normal sync. The additional read is local and only applies to files that Mirror expected to skip. The download and deletion plans are unchanged. The Android test setup now performs the existing mandatory first manual sync before checking automatic behavior.

| Check | Result |
| --- | --- |
| Regular RC25 full unit run | 3,913 passed, six existing skips |
| Regular RC25 Nextcloud 35.0.2.2 suite | 363 passed, 15 existing skips after retrying affected test fixtures |
| Upstream fix on Nextcloud 34.0.6.2 | All 12 Mirror cases passed |
| Integrated fix on Nextcloud 35.0.2.2, Group Folders 23.0.2 | 113 distinct cases passed, including 47 Mirror cases, six Team Folder cases, Watch, Push, manual sync, versions and plugin file handling |
| Integrated fix, full unit run | 3,914 passed, six existing skips. Type checks, lint, secret scan and matching builds passed. |
| Plain Apache WebDAV | Seven passed on both RC25 and the candidate |

The new live regression verifies the local edit survives Mirror, the next automatic sync uploads it under the same Nextcloud file ID, and the next run performs no transfers. The server runs use simulated Obsidian clients. Native Obsidian on desktop and Android is a separate acceptance check. Verify the upgrade from the standalone 0.1.1 release before publishing stable 0.2.0.
