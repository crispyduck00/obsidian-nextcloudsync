# Development integration workflow

`integration/all-topics` is the tested integration branch for the `crispyduck00/obsidian-nextcloudsync` development fork. The name **Fast Nextcloud Sync** is reserved for the standalone installable repository/plugin (`crispyduck00/fast-nextcloud-sync`).

## Current candidate status

**RC26 (`0.2.0-rc.26`) is the manual test candidate for the regular sync line.** Mirror from remote verifies skipped local content again when applying its preview. [Independent fix](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/47) · [Verification and manual package](RC26-MIRROR-VALIDATION.md)

## RC25 validation history

RC25 (`0.2.0-rc.25`) added detection of external replacements of tracked files up to 20 MiB in Sync now when size and modification time match the saved index. The normal conflict strategy applies. [RC25 verification and manual package](RC25-VALIDATION.md)

## RC24 validation history

RC24 added confirmed folder creations and moves to Recent activity, including empty folders created by Watch. Confirmed moves show both paths. [RC24 verification and manual package](RC24-VALIDATION.md)

## RC23 validation history

**RC23 (`0.2.0-rc.23`) is the manual candidate for a separate test vault.** Before an inferred file MOVE, the engine verifies the source bytes. Android structural Watch rechecks that its engine and account are still current. The selected topics and draft PRs remain the same. [Plan, regression evidence and package](RC23-VALIDATION.md)

## RC22 validation history

**RC22 (`0.2.0-rc.22`) is ready for a separate test vault. Hold live rollout.** It resumes deferred Watch work after deleted-move cleanup and uses the existing Mirror guard. Android retains its retry if connectivity changes during cleanup. The wider retest reproduced two issues shared with RC21. An inferred file rename can trust an unchanged ETag after an intervening edit, and a stopped Android engine can resume structural reconciliation after teardown. [RC22 validation and manual package](RC22-VALIDATION.md)

## RC21 validation history

**RC21 (`0.2.0-rc.21`) prepares Quick and Team Folder moves for a controlled test-vault run.** Ordinary folders can move between personal storage and Team Folders or between Team Folders. Sync Status can clear one pending folder move after its paths have been removed on both sides. Android shows sync errors in the theme’s error color.

The changes belong to `fixes/persistent-file-renames` ([Draft PR #38](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/38)) and `features/mobile-sync-status` ([Draft PR #15](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/15)). Both branches remain directly based on upstream 1.0.18. The integration connects recovery to the shared activity gate, Watch events and the vault availability check. The maintained selection remains 29 topics.

The frozen integration passed 3,882 unit cases with six existing optional skips, 16 live folder cases and one additional read-only Group Folder retry case. The built plugin also passed an RC20 state upgrade and recovery test in a simulated Android host. [RC21 validation and manual package](RC21-VALIDATION.md) records the source tree, checks, installation and device test.

**Pre-live retest: hold RC21 for live use.** An unrelated Watch edit can remain queued after the new deleted-move cleanup finishes. [Pre-live retest and follow-up checks](RC21-PRE-LIVE-RETEST.md) records the reproduction and expanded verification of the frozen package.

## RC20 validation history

**RC20 passed its frozen-source CI and is ready for a controlled test-vault run.** It adds only the manual-first setup gate requested after the RC19 device-copy test. A newly configured device without usable sync state does not run automatic full or Watch operations until a successful manual Sync now or Mirror from remote. There is no setup wizard or mirror-to-remote feature. Existing conflict strategies remain unchanged.

The independent fix is `fixes/initial-manual-sync`, head `4281206254a20fd9fc60f0f64f3fa92b8b59408a` (Draft PR #44), directly on pristine upstream 1.0.18. The maintained selection is now 29 topics: six features, twenty-two fixes and the fork-documentation topic. Push and activity-gate adaptations are composed in the integration; four integration-only tests cover full/targeted Push, Watch recovery and the periodic timer.

Local validation completed before an execution-environment interruption: 77 focused upstream cases passed; the RC19 integration passed 3,842 unit cases with six existing optional skips, plus four additional Push/timer cases. Build, source/unit type checks, lint and secret scans passed. Final frozen public-source CI passed 78 focused upstream cases and all 3,847 integrated unit cases (six existing optional skips), with build, source/unit type checks, lint and secret scan green. [RC20 validation and package hashes](RC20-VALIDATION.md) records the exact sources and artifact. No new real-Nextcloud replay or physical-device test is claimed for this setup-only patch.

Install only `main.js`, `manifest.json` and `styles.css` when updating an existing test device. Preserve its state and credentials. On a fresh device, copy only those distributable files, sign in, select the desired config/plugin scope, then manually choose Mirror from remote to adopt the server contents or Sync now to reconcile both sides. A complete copied valid state remains an existing device, and later scope activation has no new setup flow. The standalone repository, stable release and RC19 archive remain unchanged.

[Setup fix](topics/fixes-initial-manual-sync.md) · [Selected topics](TOPIC-INVENTORY.md)

## RC19 validation history

**RC19 passed the daily-use follow-up and is ready for a controlled test-vault run. RC18 and earlier candidates are withdrawn.** The follow-up found one additional RC18 composition defect: after the first upload created and recorded a new parent, the earlier directory listing made a later sibling look inaccessible. The sibling stayed local with a visible error; there was no demonstrated data loss.

The correction stays in `fixes/guarded-folder-reconciliation`, head `c1b6d36a84f45edb9bf8d8bd6e8914c08c586b81` (Draft PR #36), independently based on pristine upstream 1.0.18. It snapshots the missing tracked parents before upload workers run. Current parent identity/access and conditional file writes remain guarded. The runtime delta from RC18 is one file, five added lines and one removed line. No dependency, setting, queue or scheduler was added.

Fresh validation on the corrected composition:

| Group | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Full unit discovery, Node 26, 249 suites | 3,821 | 0 | 6 existing private-HTML cases |
| Complete owner guard test file (overlaps unit total) | 34 | 0 | 0 |
| Focused daily/server/add-on/package gate, 9 suites | 31 | 0 | 0 |

Source and unit type checks, production build, lint, secret scan and the unit open-handle check pass. The 31-case gate uses isolated Nextcloud 35.0.2.2, Group Folders 23.0.2 and two users. It includes a connected daily journey with 13 verified checkpoints; new/existing-parent sibling uploads; observed directory-deletion safety; released Folder Notes/Heading Sync hooks; templates; the repeated-ETag regression; and two tests loading the actual RC19 bundle with existing upgrade settings. Both published add-on bundle hashes match the RC18 evidence.

Daily checks cover rapid edits, zero-byte notes, Unicode names, rename and nested MOVE with stable IDs, edits from the second user, restart with unsent local text, separated-edit auto-merge, visible adjacent-line conflicts, manual resolution, valid same-basename PNG/PDF uploads and replacement, deletion without resurrection, and convergence without repeated remote mutations.

The tested local runtime is `14c36dc5e9a254060290bcf40ceaf18deac5e233`; the public equivalent is `431b721e8c6c6a844896a6e7fd8e69b03a04583a`. Both have tree `bab0499e143597f21f51f883cb55c75769484a8c`. Subsequent documentation changes do not alter runtime/build inputs. The manual package preserves the Fast Nextcloud Sync identity, uses version `0.2.0-rc.19`, and changes only the version in the RC18 product manifest.

A test-environment failure interrupted an earlier follow-up run. Its unfinished results are not counted; the complete unit and 31-case gate above were rerun after recovery. RC18's historical full 350-case NC35 gate, native-method/filesystem tests, Apache DAV tests and 330-second Push idle measurement remain in the next section as prior evidence, not fresh RC19 runs. This focused follow-up does not claim a new full server/platform matrix. Native Windows and physical Android acceptance remain the user's controlled test.

Replace only `main.js`, `manifest.json` and `styles.css` in the test plugin directory while Obsidian is closed. Preserve settings, secret references, device IDs, state and pending moves. Use the same RC19 package on both test devices. The standalone repository, stable release and BRAT rollout remain unchanged.

[Fix details](NEW-FOLDER-SIBLINGS.md) · [Selected topic inventory](TOPIC-INVENTORY.md)

## Purpose

Keep upstream `main` pristine while maintaining independently reviewable fixes and features that can
be rebased, tested and proposed upstream one topic at a time.

`integration/all-topics` is the only integration branch. Topic branches are intentionally isolated.

## Upstream base

- Upstream repository: `siosig/obsidian-nextcloudsync`
- Current upstream base: `1.0.18` (`21f89023fdaee58068276df3cff876fcc74a1e95`)
- Fork `main`: kept identical to upstream

## Branch model

- `main` — pristine upstream mirror
- `fixes/*` — isolated bug fixes, normally based directly on `main`
- `features/*` — isolated features, normally based directly on `main`
- `integration/all-topics` — tested integration of selected fixes and features
- `backup/*` — temporary safety references retained during branch reconstruction
- `validation/*` — temporary CI-only branches, safe to remove after validation

A feature may have a functional dependency on a fix, but the feature branch must not be stacked on
that fix branch. Dependencies are documented in the corresponding draft PR.

### CI workflow note

The development fork keeps `main` identical to upstream, including upstream-owned GitHub Actions workflows. Topic branches therefore inherit those workflows unchanged. A topic with an open Draft PR may legitimately receive both a `push` and a `pull_request` workflow run. Fork-only CI-noise changes are not kept as product `fixes/*` topics; correctness and upstream-aligned branch history take priority over eliminating duplicate successful CI runs.

## Integrated features

### Client Push

Branch: `features/client-push`

Adds optional Nextcloud `notify_push` support with:
- WebSocket transport and reconnect/backoff
- automatic endpoint discovery and manual override
- vault-root scoping
- debounced/coalesced push scheduling
- selective reconciliation of known pushed file IDs
- conservative fallback to a normal full sync for ambiguous/structural cases

The normal SyncEngine remains authoritative for merge/conflict decisions. An error can explicitly
require manual resolution. Push consumes that hint while the error stays visible, the root
checkpoint remains invalid and the shared full-run result stays incomplete for Mobile recovery.
Deferred Watch edits remain queued behind the failed reconciliation. Ordinary transport failures
retain the existing bounded retry; a later genuine hint or configured/manual sync remains eligible.

### Android foreground Watch

Branch: `features/mobile-watch`

Adds opt-in Android foreground watch behavior:
- local file create/modify debounce
- network/Wi-Fi-only awareness
- pending work across temporary network loss
- foreground/background lifecycle handling
- authoritative structural recovery
- post-full-sync recovery when structural events overlap a running scan
- one-time Android opt-in migration

iOS remains disabled.

### Compact Android sync status

Branch: `features/mobile-sync-status`

Adds a compact Android action-strip sync indicator:
- syncing / idle / success
- conflicts and errors
- network-blocked state
- optional Client Push realtime background/pulse
- click-through to the existing Sync Status UI
- reduced-motion support

The current layout keeps the tap target unchanged while making the foreground icon slightly smaller
and visually biased to the right.

### Enhanced Nextcloud Version History

Branch: `features/version-history`

Adds a richer UI around versions retained by Nextcloud:
- version metadata and author information when exposed by Nextcloud
- Compare current / Compare previous
- desktop side-by-side and mobile unified diff views
- retained-version Line History
- read-only Version Browser with timeline navigation and Markdown Rendered / Source modes
- restore entry points from history, compare, line history, and the browser
- logical Current-state handling across ordinary storage and Team / Group Folder restore semantics

Line History is retained-version provenance rather than Git blame; pruned intermediate versions cannot be reconstructed.

### Configurable edit debounce

Branch: `features/watch-debounce`

Makes the per-file quiet period for Sync on change configurable. Desktop and Android use the same
queue, and further edits extend that file's deadline. Manual sync uses the authoritative full-sync path.

### New-item first-upload delay

Branch: `features/new-item-delay`

Adds a separate configurable grace period for newly observed notes and folders. It gives filename,
heading and Folder Notes hooks time to settle before first upload. Renames retain the original
creation deadline, and manual sync flushes the grace through the existing reconciliation path.

## Integrated fixes

- `fixes/sync-activity-coordination`
  - serializes full sync against lightweight/watch operations with a shared/exclusive gate
  - owns Mirror-dialog exclusion, deferred structural scans and asynchronous host lifecycle ownership

- `fixes/guard-local-download`
  - preserves real local edits during downloads, restores and the sync-own-write event window
  - rechecks an ignored user deletion once through the existing own-write timer, after verifying that the path is still missing and tracked by the same owner
  - routes force-download and transfer/Mirror replacement callers through the existing guarded atomic-write contract; both public failure/next-full-sync model regressions pass on the combined runtime

- `fixes/remote-rename-safety`
  - reconciles token-reported remote renames from an authoritative complete listing instead of changing tracking alone
  - stops ambiguous local filesystem aliases and different Unicode spellings before reconciliation or Mirror can delete the wrong resource
  - accepts a manually corrected exact server filename only after matching its existing Nextcloud ID and compatible tracking, merge-base and clean-side metadata; clears the cached local signature so content is read again
  - protects direct deletion from legacy same-ID Unicode aliases without rewriting names, guessing a move or adding a new journal

- `fixes/local-vault-availability`
  - holds reconciliation when the local adapter cannot provide a trustworthy vault view

- `fixes/upload-snapshot`
  - records the exact uploaded body and its local signature without trusting a later file read

- `fixes/preserve-prefix-merges`
  - preserves both texts when independently created notes share a prefix

- `fixes/watch-connection-recovery`
  - contains Watch connection failures and permits later ordinary reconciliation to recover

- `fixes/remote-file-id-index`
  - preserves correct reverse remote-file-ID mappings across path replacement

- `fixes/refresh-remote-file-identity`
  - refreshes remote identity metadata even when content is unchanged

- `fixes/watch-rename-pending-upload`
  - preserves a debounced local edit across a rename

- `fixes/watch-own-debug-log`
  - ignores writes to the plugin's active diagnostic log in Watch mode

- `fixes/automatic-sync-collision-feedback`
  - keeps automatic busy collisions silent while retaining manual feedback

- `fixes/compare-markdown-diff`
  - keeps Markdown eligible for text comparison independently of auto-merge file types

- `fixes/conflict-marker-state`
  - keeps marker-based conflicts unresolved while a complete conflict-marker set remains present

- `fixes/optional-settings-mockup-test`
  - allows the public test suite to run without the intentionally untracked local settings mockup

- `fixes/watch-folder-delete-safety`
  - introduced a preflight check for shared folder deletion. The current folder reconciliation topic retains remote collections during routine sync and Watch.

- `fixes/version-restore-state-convergence`
  - records the server's real remote identity, mtime and file ID after a version restore so the next sync does not falsely merge/re-upload the restored file

- `fixes/oversize-root-etag`
  - keeps the remote metadata of size-skipped paths available during the root-ETag short circuit

- `fixes/guarded-folder-reconciliation`
  - verifies protected collections and child operations, preserves pending edits when a folder becomes invisible, and bounds local removal
  - checks live revision preconditions before shared writes and keeps an established Nextcloud root from being silently created again
  - refreshes the remote listing on explicit Sync now, including permission changes with an unchanged root ETag
  - keeps the original Nextcloud folder ID across syncs and holds local work when a folder is replaced at the same path
  - retains remote collections after local deletion, propagates independently verified file deletions, and keeps Watch moves within the selected sync scope

- `fixes/persistent-file-renames`
  - persists blocked file and folder moves per device along with the original Nextcloud identities
  - holds both paths through lock, read-only and conflict states. A full sync resumes the conditional MOVE after access returns.
  - retains acknowledged first PUT/MKCOL identities through concurrent local rename and move events
  - recognizes a manually corrected server-normalized filename only when the destination has the original Nextcloud ID and the old local filename is absent
  - the integration sends relevant Client Push IDs through the full-sync gate even with an unchanged root ETag and keeps the directory identity checks

- `fixes/scoped-version-history`
  - verifies the live vault path and file ID before opening, comparing or restoring versions
  - the integration also uses this verification in the enhanced history and line history views

## Historical RC15 topic reconstruction

The selected set contains six feature topics, twenty fix topics and `docs/fork-overview`. Every
selected topic starts directly from the pinned upstream commit, contains no merge commit and does
not contain another selected topic. Follow-up commits remain within the owning topic. All 27 heads
are merged into `integration/all-topics`, preserving its previous canonical history.

The reconstruction preserves every tracked runtime and build input from the tested RC15 candidate
`d72545c032a294e954e27e38b14496ff66eac0d1`. Additional regression tests and documentation explain
the isolated topics and their composition. That reconstruction added no runtime behavior beyond RC15. The RC16 changes below are separate follow-ups.

| Overlap | Integration responsibility |
| --- | --- |
| Push and root proof | Compose `fixes/oversize-root-etag` listing generations, guarded-folder root identity and version-convergence confirmed revisions. Pending moves keep ambiguous hints on the authoritative fallback path. |
| Restore and enhanced history | Apply the general local-write and revision guards to enhanced-history entry points and the separately scoped version lookup. |
| Upload and pending moves | Combine one immutable upload snapshot with conditional creation, confirmed server identity and revision receipts. |
| Edit debounce and new-item delay | Share one queue and central held-path predicates with persistent move recovery. Manual sync flushes creation grace. |
| Mirror and host lifecycle | Compose the shared activity gate with Watch queues, Push parking and Android status. Late callbacks may act only on the current plugin/engine owner. |
| Folder reconciliation | Reuse guarded-root, creation-receipt and local-write contracts while retaining independent delete and move intent. |

These are adaptations between independently usable topics. Shared helpers are composed once.
A bug in a feature stays in that feature topic. General fixes own upstream behavior, and a new
independent behavior gets its own feature topic.

## RC16 ownership and composition

The selection contains **28 topics: six features, twenty-one fixes and one documentation
topic**. The new general topic is `fixes/remote-rename-safety`, directly based on the same pristine
upstream commit. Existing topics receive their own follow-up fixes; this work adds no feature.

| Change | Owning topic |
| --- | --- |
| Filesystem/Unicode name safety and authoritative remote-rename reconciliation | `fixes/remote-rename-safety` |
| User deletion during the own-write window and guarded replacement callers | `fixes/guard-local-download` |
| Push consumption of explicitly manual safety holds | `features/client-push` |
| Recognition of an already-arrived server-normalized file rename | `fixes/persistent-file-renames` |
| New-item directory-listing unit fixture correction; assertions unchanged | `features/new-item-delay` |
| Observed-folder-deletion test barrier at the intended child-processing phase; assertions unchanged | `fixes/guarded-folder-reconciliation` |
| Candidate status, validation history and branch workflow | `docs/fork-overview` |

All selected topics remain independent patches on upstream `1.0.18`. Follow-up commits advance their
owning topic without stacking a feature on a fix. Draft PRs document any optional contracts and the
combined integration keeps its previous history.

The name-safety fix uses raw filesystem entries to distinguish an exact local name from a resolved
alias. NFC is only an ambiguity comparison; sync paths are not globally normalized or lowercased.
The existing guarded-write API handles replacement failures. No second rename algorithm, recovery
journal or content-baseline inference is added.

Composition reuses the existing held-path predicates and pending-rename assertion. A metadata
re-key cannot claim a destination reserved by another pending rename. The owning assertion keeps
its existing message and reports the same optional manual-resolution error contract as the general
name guard. Push handles that contract without importing or requiring the general fix. The shared
full-sync result remains incomplete for other callers; a visible manual hold is not successful
Mobile structural recovery.

The frozen RC16 source snapshot `efa2991392327f1820ba89c0eb589fbc46be2e2d` passes all 248
default-discovered suites: 3,790 tests pass and the six existing optional settings-mockup cases stay
skipped. All 3,668 previous cases retain their result status; 122 cases are added. Source/unit type
checks, production build, lint and the frozen-snapshot secret scan pass. The archive verifies all
605 tracked Git blobs. The standard Nextcloud replay passes 383 cases with fifteen known skips
across 82 selected files: 80 suites execute and two pre-existing suites remain entirely skipped.
Separate acceptance reports pass nine add-on/mount cases, eleven compatibility/failure cases,
twenty-four safety models and one real Unicode-name recovery case. These groups are recorded
separately and are not added to the default unit or standard live counters.

The change from RC15 is a net 258 TypeScript runtime lines across twelve files, including one
67-line shared name-safety helper and seven StateDB lines for a private identity-cache generation.
There is no persisted-state schema change or new queue/timer; own-write deletion reuses its
existing expiry timer. Follow-ups remain in their owning topic.

The new general fix and six existing-topic updates remain isolated: own-write handling, Client
Push, persistent renames, the two owning test fixtures and fork documentation. No new feature is
introduced. Dependency-path and external add-on synchronization corrections belong to the test
harness; they change no runtime behavior or final payload/identity assertions.

[Upstream 1.0.18 validation](UPSTREAM-1.0.18-VALIDATION.md) records the exact sources, hashes,
resolved fixture failures and acceptance limits. Earlier RC15 passing counts remain historical
evidence and do not restore approval of RC15. Native Windows and Android acceptance remains open.

## Superseded topics

Upstream 1.0.13 already covers `fixes/mirror-empty-remote-directories` and `fixes/mirror-state-persistence`. They are retained in the 0.1.1 archive and are not re-applied as duplicate changes. Their former Draft PRs document the supersession.

## Validation

Integration validation includes:

- `pnpm build`
- `pnpm lint`
- full `pnpm test`
- secret scan

The integration branch includes all currently selected `features/*`, `fixes/*`, and maintained
fork-documentation topic heads. Historical RC15 checks used simulated desktop/Android Obsidian hosts
with real isolated Nextcloud DAV, Versions, Team Folders and notify_push connections. RC16 repeats
the full pinned standard matrix and affected acceptance checks on the proven identical runtime.
Native Windows and Android acceptance remains required; host simulations and older interactive
checks do not replace that step.

## Upstream workflow

When upstream publishes a new version:

1. Archive the previous integration. Align fork `main` with the pinned upstream commit and use expected old heads when updating rebased refs.
2. Rebase/test each `fixes/*` and `features/*` branch independently.
3. Drop any fix that upstream has already incorporated.
4. Rebuild `integration/all-topics` from the remaining tested topics.
5. Run full integration validation.
6. Perform a short real-device smoke test.

This keeps every topic independently understandable and upstreamable.

## Pull-request documentation

Each topic has a public **Draft Pull Request against this fork's own `main`**.

These draft PRs are documentation/review surfaces only. They are not requests to merge into upstream.
If the upstream maintainer is interested in a topic, the corresponding isolated branch can later be
proposed upstream without changing the integration branch.

## Future work

Potential future feature:
- conflict-copy based conflict handling, replacing marker propagation for unresolved conflicts

That work is intentionally not mixed into the current fixes/features.

## 1.0.13 adaptation

The old development integration is preserved as `archive/integration-0.1.1`; the standalone stable `0.1.1` tag/release is unchanged. Each maintained product topic has `docs/topics/<topic>.md` with its scope, independence and composition dependencies. `docs/UPSTREAM-1.0.13-VALIDATION.md` records integration evidence and the remaining live acceptance work.

Selected plugins run only inside upstream's full bundle sessions. Known plugin Push IDs are deferred without certifying the root checkpoint. Unknown/generic/structural hints and invalid root baselines still take conservative full reconciliation; plugin selection/restart holds may legitimately invalidate the baseline. There is no promise to suppress every server metadata event or full listing.

A new standalone test build stays on a separate branch with a manually installable ZIP until the real-server/device acceptance matrix passes. Do not replace stable 0.1.1 or erase its local settings/tracking to test this upgrade.

BRAT can select public prereleases by default. Do not assume a prerelease flag protects existing installations: keep unaccepted builds out of GitHub Releases and retain stable main/release 0.1.1 until rollout is intentional.

## 1.0.17 development candidate

The Beta.1 integration is retained at `archive/integration-0.2.0-beta.1`. The manual Beta.2 test build is compiled from the development integration and uses the Fast Nextcloud Sync manifest identity for the upgrade test. Run the separate test-vault acceptance before promoting the sources to the standalone plugin.

[Upstream 1.0.17 validation](UPSTREAM-1.0.17-VALIDATION.md) records the automated and live checks, including the size-limit fix and its interaction with Push.

## 1.0.18 development candidate

Beta.2 is retained at `archive/integration-0.2.0-beta.2`. The Beta.3 manual build adds upstream's live app-password refresh and carries the Push adaptation in the independent Client Push topic. The other feature and fix patches remain directly based on upstream.

The manual acceptance builds `0.2.0-rc.15` and `0.2.0-rc.16` are withdrawn. The fresh RC16
replay supersedes its earlier passing claims. RC17 validation and its package digest are recorded at the top of this document. Its manual package must retain the Fast Nextcloud Sync
plugin identity and preserve settings, Secret Storage selection, device identity, tracking,
pending moves and history. Verify the recorded package digest and public CI before installing it
for native-device acceptance. The standalone repository, stable release and BRAT rollout remain a
separate promotion after real-vault acceptance.

[Upstream 1.0.18 validation](UPSTREAM-1.0.18-VALIDATION.md) records compatibility checks and real-vault acceptance.
