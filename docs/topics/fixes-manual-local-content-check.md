# Verify local contents on Sync now

Extracting a setup archive can replace a file with different bytes while preserving its size and modification time. The saved stat signature still matches, so a regular scan can leave the old copy on the server. RC23 and RC24 setup manifests reproduced this with the same archived timestamp.

The explicit Sync now action verifies hashes of tracked files that are present on both sides and fit within the 20 MiB eager hash threshold and the configured file-size limit. It uses a fresh remote listing and accounts for the local bytes in the existing concurrency budget. A changed hash enters the regular guarded reconciliation. Automatic scans and Watch still use the stat-signature fast path.

The topic is based directly on upstream 1.0.18. Unit checks cover the matching signature fast path and both size limits. The Nextcloud regression copies three setup assets outside Obsidian, reloads the device state and checks uploads, preserved file identity, and a clean repeat sync.
