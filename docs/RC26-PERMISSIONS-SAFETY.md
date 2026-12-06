# RC26 permission safety follow-up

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
