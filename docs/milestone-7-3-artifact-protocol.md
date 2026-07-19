# Milestone 7.3 — Main-process artifact preview protocol

## Completed

- Replaced renderer-built `file://` preview URLs with `ras-artifact:` URLs that identify a saved run and a known artifact identifier.
- The protocol handler parses and validates every request, re-resolves the requested artifact through `RunArtifactService`, and rejects artifacts that are outside their owning run directory.
- Only saved image formats (`png`, `jpg`, `jpeg`, `webp`, `gif`, and `avif`) are served through the protocol. It uses `pathToFileURL` only in the trusted main process after validation.
- Updated the renderer CSP to allow the controlled `ras-artifact:` image source and to no longer permit `file:` subresources.
- Updated the latest-capture preview, artifact preview, and gallery view to use run-owned artifact IDs rather than manifest paths.

## Verification

- Unit coverage verifies protocol URL encoding and rejection of `file:`, malformed, and traversal-shaped requests.
- Renderer CSP coverage verifies that `file:` is no longer an allowed renderer subresource scheme.
- The normal type-check, test, and production-build checks are run for the milestone before handoff.

## Next

Milestone 7.4 will finish the safe open and reveal path for run artifacts.
