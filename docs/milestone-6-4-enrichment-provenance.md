# Milestone 6.4 — Enrichment provenance

## Completed

- Added a per-attempt provenance record to every completed, failed, or cancelled enrichment action.
- Preserved the requested provider separately from the provider that actually completed the work, so an OpenAI-to-local fallback is visible instead of being mislabeled as OpenAI output.
- Recorded the source SHA-256, start/completion times, fallback and failure reasons, tool and model details, output path, and available token usage/cost information.
- The persistent local worker now returns its actual local tool, version, and model metadata with every response.
- Saved provenance in the run manifest, standard JSON exports, and both page and asset CSV exports.

## Verification

- Added a regression test for OpenAI-requested work that completes through a local fallback.
- Updated persistent-worker tests to assert returned tool, tool-version, and model metadata.

## Privacy and cost notes

- Provenance stores a SHA-256 fingerprint rather than a copy of the source content.
- It never stores API keys or request payloads.
- OpenAI usage and actual cost are recorded only when the API response provides usage data. Local execution records zero cost.
- Estimated costs are conservative, operation-specific projections; they are not billing statements.

## Next

Milestone 6.5 will add privacy controls for sensitive content and explicit user consent around optional cloud enrichment.
