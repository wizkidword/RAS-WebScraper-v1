# Milestone 8.1 — URL canonicalization

## Completed

- Added one policy-driven HTTP(S) canonicalizer for crawl queue keys, deduplication, and the portable site index.
- Canonical keys lowercase and normalize hosts, remove default ports and fragments, normalize empty paths, sort retained query parameters, and remove configured tracking parameters such as `utm_*`.
- Non-tracking query parameters remain intact by default, so meaningful URLs such as search, product, and pagination state are not discarded.
- Existing site-index URL keys are normalized when loaded so prior runs benefit from the new deduplication behavior.
- Page metadata now records the requested URL, final browser URL, accepted declared canonical URL, and normalized URL key.
- Declared canonical links are resolved relative to the final URL and accepted only when they are valid HTTP(S) URLs on the same host. Cross-host or malformed declarations are ignored.

## Verification

- Unit coverage verifies URL normalization, query preservation, configurable tracking rules, and canonical-link validation.
- Crawl artifact coverage verifies special-character paths remain resolvable.
- The normal type-check, full test suite, production build, and Electron package build are run before handoff.

## Next

Milestone 8.2 will make this provenance explicit in the page record itself, including redirect and retrieval details plus content hashes.
