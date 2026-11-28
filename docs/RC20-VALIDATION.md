# RC20 manual-first setup validation

28 November 2026. **Ready for a controlled test-vault run.** No stable release or BRAT rollout was performed.

## Frozen sources

- Candidate runtime: `eea8c43253cbe88797bcb5e29151f3507e6672f2`.
- Independent fix: `4281206254a20fd9fc60f0f64f3fa92b8b59408a`, directly descended from pristine upstream 1.0.18 through only its own topic commits.
- Upstream/main: `21f89023fdaee58068276df3cff876fcc74a1e95`.
- Draft PR: [#44](https://github.com/crispyduck00/obsidian-nextcloudsync/pull/44).
- The subsequent validation-record merge changes documentation only; the test package remains tied to the frozen runtime above.

## Executed checks

[Verification run 46175727043](https://github.com/crispyduck00/obsidian-nextcloudsync/actions/runs/46175727043) checks out the explicit source SHAs rather than a moving branch.

| Gate | Result |
| --- | --- |
| Independent upstream topic: source build, lint, source/unit type checks | Passed |
| Independent topic: five focused suites | 78 passed, zero failed/skipped |
| Integrated candidate: source build, lint, source/unit type checks | Passed |
| Complete integrated unit discovery, 252 suites, Node 26.13.1 | 3,847 passed, zero failed, six existing optional cases skipped |
| Secret scan | Passed |
| Manual package assembly and artifact upload | Passed |

The focused tests cover missing/corrupt/legacy state, unchanged and empty vaults, state persistence and restart, failed confirmation saves, internal server-root re-seeding, intentional size skips, startup, all file/folder Watch mutations, HTTP-503/transfer failure, cancellation, mirror planning versus application, and a real plugin-host startup/restart. Four additional integration-only cases cover full and targeted Push, Watch recovery and the periodic timer. These cases overlap the full unit total and must not be added to it.

Local pre-interruption evidence was 77 focused cases, 3,842 complete integration cases with six existing optional skips, and four extra Push/timer cases. The final frozen public CI is authoritative, including the additional intentional-size-skip regression. Its full JSON is embedded in the package.

## Manual package

[Fast-Nextcloud-Sync-0.2.0-rc.20-Testpaket](https://github.com/crispyduck00/obsidian-nextcloudsync/actions/runs/46175727043/artifacts/15275398139) contains the installable three-file plugin, instructions, full unit JSON, provenance and hashes. Artifact size: 387,726 bytes.

| Item | SHA-256 |
| --- | --- |
| Artifact ZIP | `60e758bb366f76c38d9803b308d6afb1be32a9ce3a700b6c509b7af90c8e50e7` |
| main.js | `651680338c58df95be72559a3487ada39603dd6d0acb2f37dbc3a9b9608a9fe9` |
| manifest.json | `ab1fd9310c52f5639f8b70502204fc84b011f58c61c0ff3d8e981ebdf376d634` |
| styles.css | `f3a6d70efb09e4ec798a1bbd231c757b1c1cad4c5d7714a79b3bab7a6af5a5e6` |

The package preserves the Fast Nextcloud Sync plugin identity and uses version `0.2.0-rc.20`. The standalone repository remains at `4149bfacd73471e04109577c396be3d59657fa2e`; RC19 remains at `4242bede3fb7ebf665db228eff0557c81b3821f8`.

## Behaviour and limits

A fresh device pauses automatic full and Watch sync until the first successful manual Sync now or Mirror from remote. Errors and cancellation retain the pause across restart. Normal intentional size skips are respected and do not permanently block setup. Existing configured devices retain automatic sync and the current conflict rules.

Copy only `main.js`, `manifest.json` and `styles.css` onto a new device. A copied complete valid state still identifies an existing device. Later activation of config/plugin scope is unchanged. Mirror from remote adopts the server contents; ordinary Sync now can upload newer local default JSON.

These checks use simulated Obsidian hosts and in-memory DAV test doubles. They do not claim a new real-Nextcloud or physical Windows/Android replay for this setup-only change. Prior RC19 network evidence remains historical. No production data was modified.
