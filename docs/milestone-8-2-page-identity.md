# Milestone 8.2 — Complete page identity records

## Completed

- Added a backward-compatible `identity` record to every newly scraped page. Older saved manifests remain readable without it.
- The record stores requested URL, observed redirect endpoints, final URL, accepted canonical URL, normalized crawl key, retrieval time, navigation status, and available HTTP/redirect counts from browser navigation timing.
- It also records SHA-256 hashes for the complete extracted-content payload and whitespace-normalized text, plus output paths, robots decision, and the selected session profile ID when one was used.
- Page metadata now embeds the complete identity record, and page CSV exports include its URL, hash, navigation, robots, and session fields.
- Hash construction is deterministic for metadata and structured-data keys, so identical page content produces stable evidence across runs.

## Verification

- Unit coverage verifies identity provenance, output paths, hashes, redirect endpoints, and normalized-text behavior.
- The normal type-check, full test suite, production build, and Electron package build are run before handoff.

## Next

Milestone 8.3 will move live crawl indexing from the portable `site-index.json` file into SQLite tables with unique URL indexes.
