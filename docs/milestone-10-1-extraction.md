# Milestone 10.1D - Crawler extraction boundary

## What changed

The rendered-page extraction script now lives in `src/main/services/crawl-extraction.ts`.

It owns:

- DOM text, headings, metadata, canonical URL, navigation details, links, and media-candidate collection;
- per-page text, link, and asset-candidate limits;
- TCDB card, checklist, set, and child-set extraction; and
- structured limit-hit reporting returned to the crawler loop.

The scraper retains orchestration: queue policy, TCDB challenge retries, output paths, asset downloads, persistence, and run progress.

## Compatibility

The browser-side script and the limits passed to it are unchanged. This is a responsibility move only; the scraper receives the same extraction result shape and applies the same run policies afterward.

## Tests

New unit coverage verifies the extraction-cap contract and that the TCDB-aware script receives those caps and returns its page data unchanged.

## Next

Milestone 10.1's crawler split is now complete. The remaining roadmap work begins with renderer-state separation and build/release hardening.
