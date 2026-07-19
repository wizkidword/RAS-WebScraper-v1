# Milestone 10.1A - Crawler output boundary

## What changed

The crawler's output responsibility now lives in `src/main/services/crawl-output.ts` instead of the main scraper loop.

It owns:

- stable site-folder labels, including the TCDB set-label convention;
- safe filename segments and output-root selection;
- the complete per-site folder layout;
- page ordinal discovery and safe reuse of indexed paths;
- atomic text, binary, and JSON writes; and
- Markdown page artifact formatting.

The scraper now calls this service for page text, metadata, screenshots, captured assets, manifests, and export files. This also makes final CSV and JSON exports atomic rather than exposing a partially written file if a write is interrupted.

## Compatibility

The folder names, file naming convention, TCDB path behavior, and output-root selection are preserved. Existing crawl-index paths are still accepted only when they resolve inside the current run root.

## Tests

New unit coverage verifies output-label derivation, duplicate-folder avoidance, complete directory creation, ordinal continuation, path-containment checks, Markdown formatting, and atomic artifact writes without leftover temporary files.

## Next

This is the first focused package within Milestone 10.1. The next maintainability extraction should move another independent crawler responsibility, such as browser-session lifecycle or page extraction, while retaining the same test and packaging checks.
