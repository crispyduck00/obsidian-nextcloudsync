# Require a manual first sync

This independent fix is based on pristine upstream 1.0.18 (`21f89023fdaee58068276df3cff876fcc74a1e95`).

A new device can generate newer default config JSON and silently upload it when startup sync runs. The production host now pauses automatic full and Watch operations until the first successful manual Sync now or Mirror from remote. It supplies one live policy callback to the engine; existing headless callers can retain their own policy. No setup wizard, remote mirror direction, conflict-strategy change, new setting, timer or dependency is introduced.

An optional `initialSyncPending` state field starts true for a new or reset state. A successful manual operation saves false. Failed/cancelled initial operations preserve true, even when the normal session timestamp or partial tracking was saved. A failed confirmation save keeps the in-memory gate closed. Legacy state with tracked files/directories, a sync token or a session timestamp remains established; empty uninitialized legacy state is paused. An unchanged or empty successful mirror still completes setup. Intentional size skips do not require a new setup decision.

The scope is deliberately limited: a copied complete valid state remains an existing device, and enabling config sync later does not open a new setup flow. Install only the three distributable plugin files on a new device. Resetting the index restores the manual-first requirement; internal server-root re-seeding preserves the existing approval. Normal manual sync keeps the existing conflict rules; use Mirror from remote to adopt remote config.

Integration composes the Watch busy predicate with the fork's existing mirror/activity guard. The same predicate also blocks targeted Client Push Watch reconciliation; Push and scheduled full-sync fallbacks use the automatic full-sync gate. No feature topic dependency is required.

Validation: `initialManualSync.test.ts` exercises real engine/transfer/resolver code with an in-memory DAV test double; no external server is claimed. The focused upstream run passed 77 cases across initial setup, the real plugin host, StateDB, Mirror and folder Watch. Source/unit type checks, build and lint are run before integration. Full integration validation and the manual package provenance are recorded in the candidate report.
