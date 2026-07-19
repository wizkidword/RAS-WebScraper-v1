# Milestone 8.5 - Meaningful change detection

## What changed

- Added a shared, hash-based comparator for page and asset snapshots. It identifies text, title, heading, status, redirect-destination, page-set, asset-set, and asset-content/status changes without treating equal text or file lengths as evidence of equality.
- Every new page identity records a SHA-256 hash for its ordered, whitespace-normalized headings.
- Completed runs now write an immutable manifest at `metadata/run-manifests/<run-id>.json` as well as updating the latest `metadata/run-manifest.json`. The desktop app reads the per-run manifest first, so an older run remains comparable after a newer crawl finishes.
- A completed normal crawl compares its durable checkpoint against the preceding completed crawl of the same output root and saves a concise summary and examples in its manifest.
- Page and asset removals are reported only when the crawl revisited known pages and exhausted its queue. A skip-known or partial crawl explicitly reports that removals were not verified.

## Tests

- Unit coverage verifies a same-length page can be detected through different text hashes, plus title, heading, status, redirect, page-set, asset-set, and asset-hash changes.
- Checkpoint integration coverage verifies completed snapshots remain readable as change-detection baselines.

## Compatibility

- No database migration is required. Existing manifests and page identities remain readable; older page identities simply do not produce heading-specific differences until they are crawled again.
