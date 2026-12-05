# RC23 pre-live fixes and validation

## Implementation plan (5 December 2026)

1. Reproduce the two RC22 findings on the unmodified code. For inferred and pre-origin file rename records, change the bytes while retaining identity, size, modification time and ETag. For Android structural Watch, release a deferred operation after the host has replaced or unloaded its engine.
2. On `fixes/persistent-file-renames`, verify the bounded remote body against the tracked local SHA-256 before a same-directory inferred MOVE. Reuse the existing size cap, conflict hold and guarded MOVE. Keep the explicit Obsidian rename path and folder policy intact.
3. On `features/mobile-watch`, recheck engine ownership at the asynchronous handoff before starting a successor and before acknowledging recovery. A temporary stop on a still-current engine must allow recovery after maintenance.
4. Exercise both independent topics, then merge them separately into `integration/all-topics`. Check the packaged build, the full integrated unit suite, actual Nextcloud DAV and plain DAV. Cover unchanged content, peer changes, read failures, restarts, reused successors, Mirror, and personal-to-Team and Team-to-Team moves. Record actual results and platform limits before offering a test candidate.
