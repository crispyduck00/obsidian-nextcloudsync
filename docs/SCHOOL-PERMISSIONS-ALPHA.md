# School permissions pilot

Fast Nextcloud Sync `0.3.0-alpha.1` builds on regular RC26 and the independent Nextcloud permissions prototype. Use a separate test vault and an individual Nextcloud test account. Give the reader an independent Obsidian installation or Android profile. Android's HTTP session can retain the previous Nextcloud login when changing accounts in one installation. The experimental mode is off on existing installations. Its setting takes effect when the engine starts, so restart Obsidian after changing it. Keep device settings and community-plugin configuration local to each pilot vault.

## Shares for two accounts

| Nextcloud setup | Reader account behavior |
| --- | --- |
| Individual note with a read-only user share | Read and receive owner updates. Share any required attachment or linked note separately. A link does not grant access. |
| `Schule` with `Material` and `Gemeinsam` | Allow reading in `Material`. In `Gemeinsam`, grant creation and editing, and grant deletion only if required. Test effective rights while signed in as the other account. |
| `30 Personal/Schule` | Share the selected subtree or grant access to it through Team Folder permissions. Verify that unrelated personal notes are outside the other account's view. The containing folder does not need to be shared for a direct user share. |

Keep the shares inside the Nextcloud folder that FNS uses for the recipient's test vault. If using a Team Folder, its root permissions bound the permissions available to descendants. FNS applies the effective rights sent by Nextcloud, and a mount root remains protected from rename, move and delete even when its contents are writable.

## Editing and recovery

- Enable **Respect Nextcloud permissions (experimental)**, restart and choose **Sync now**. Repeat **Sync now** when testing a permission change. The server may leave the content ETag unchanged. The client can use the last confirmed rights offline.
- Start with an empty test vault. If an unrelated local file cannot be uploaded on the first sync, downloads can still complete. Automatic sync remains paused until the outstanding error is resolved and the first manual sync completes without errors.
- A protected note shows its lock in the note header. Downloads of visible, clean copies and real owner changes continue. If an open draft cannot be saved safely during revocation, the editor stays open for recovery. A blocked saved draft offers **Save a copy**, **Use server copy** and **Check and retry** as applicable. A copy does not relocate linked attachments. Save important drafts before disabling the alpha.
- Keep Folder Notes opening enabled. In the reader vault, keep automatic Folder Note creation, name synchronization, Filename Heading Sync, Update modified date and Advanced Rename and Delete Handler off on protected paths. Use path exclusions where the installed add-on offers them, and leave the automation disabled in that vault otherwise. Enable individual automations only after testing their behavior on a copy of the intended setup.
- Known protected follow-up writes can block a rename before the path changes. For example, an editable note can have a backlink in a protected note. A user with edit access to both can rename it in Obsidian and sync the result. Obsidian plugins and other tools can use direct filesystem I/O. Previously downloaded files are still local after server access is revoked.

## Acceptance

Verify an individual reader share and a writable sibling in a Team Folder with two separate accounts. Check rights changes before a file write, a received owner update, an unmatched local draft, account switch/restart, Mirror during a rights change, pending moves and read-only mounts. Verify notes and link bytes after a denied action and confirm that the attempt created no outgoing mutation. Run the existing writable-vault, Watch, Client Push and plain WebDAV checks with the feature off.

For native clients, cover Android and desktop separately. Test the four add-ons with the actual versions and settings before enabling their structural automation in a mixed vault. Use a duplicate filename, a relative attachment, a Folder Note and a delayed frontmatter save. The runtime guards and the server's rights apply independently of those add-on settings.

## Server and development checks

- 3,963 unit cases passed, with six existing skips. Type checks, lint, Secretlint and two matching production builds passed. The first-sync regression checks that a refused local upload preserves its draft and the automatic-sync gate while the shared note downloads successfully.
- All ten live permission cases passed on Nextcloud 35.0.2.2 with Group Folders 23.0.3. The full server run plus targeted repetitions covered 375 distinct passing cases and 15 existing skips. The first run had a delayed share, a Push timeout and an unreachable-host test that the proxy turned into an HTTP response. The two timing cases passed on isolated replay. The unreachable-host case reproduced on regular RC26 and passed on both candidates when the `nonexistent.invalid` fixture bypassed the proxy. The original run therefore has three failures before the retries.
- All seven plain Apache WebDAV checks passed.
- The desktop suite passed all 36 tests in 13 specs, including the end-to-end rights change and explicit draft retry. An earlier desktop attempt missed the arrival of a note in the existing closed-file mtime case. That test passed on rerun at the same commit and in the final suite.
- The Android suite passed all 41 tests in 14 specs on the actual Obsidian APK in Redroid. Earlier full runs shared Android's existing Nextcloud session across accounts and included a `.gitkeep` in the vault template. The final run used an empty native vault template, checked the share in the recursive DAV listing, and opened a fresh recipient session. It exercised the first download, draft retention after revocation, and explicit retry after write rights returned.
- [Final build, desktop and Android results](https://github.com/crispyduck00/obsidian-nextcloudsync/actions/runs/47929305815). The four add-ons together with the pilot user's actual versions and settings still require a test on the copied vault.
