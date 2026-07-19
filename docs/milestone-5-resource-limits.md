# Milestone 5.1–5.6 resource limits, cancellation, safe actions, explicit TCDB scope, and scalable counts

## Completed

- Added one main-process `RunLimits` model with safe defaults for page, queue, duration, redirects, DOM/text, asset, output, screenshot, enrichment, and child-process ceilings.
- Added runtime validation for optional user-raised overrides. Invalid, fractional, unknown, negative, or above-hard-cap values are rejected before a run starts.
- Kept hard resource ceilings independent from the optional OpenAI cost-budget switch.
- The crawler now caps extracted page text, page links, and asset candidates before they can grow the crawl queue or asset work indefinitely.
- Queue admission stops at the configured maximum and records skipped URLs in the run manifest.
- Asset downloads now inspect `Content-Length` and read response bodies as bounded streams. Oversized fixed-length or chunked assets are skipped without being accumulated into an unbounded buffer.
- Captured assets, screenshots, page text, and page metadata count against the run output budget. Oversized screenshots and image captures are skipped; the manifest records aggregate limit hits and sample URLs.
- A run stops accepting new pages when its duration or output budget is exhausted, and preserves the resource-limit summary in its final manifest.
- One coordinator-owned abort signal now reaches the scraper, browser, fetch requests, OpenAI requests, and local enrichment work.
- Stopping a run clears the crawl queue, quits Selenium, and terminates registered Python and FFmpeg process trees. Windows process trees are terminated with `taskkill /t /f`.
- Local enrichment text writes are now atomic: work is written to a temporary file, then renamed only if the run is still active. Temporary text, audio-extraction, thumbnail, and TCDB-compression files are removed when cancellation interrupts work.
- Cancellation is terminally reported as `cancelled` by the coordinator and `stopped` in the persisted scrape record, rather than being turned into a failed scrape. Callbacks from an earlier run are ignored.
- The base crawler no longer scans a page for broad “next,” “more,” or “continue” controls and clicks the first match.
- Dynamic clicking is now opt-in through an explicit load-more CSS selector. Existing configurations with a click count but no selector do not receive browser click authority.
- The visible configuration warning explains the risk. The browser also refuses form controls, submit inputs, data-entry controls, disabled or hidden controls, navigational links, and controls with account, agreement, payment, destructive, or submission wording.
- TCDB family completion is now a separate opt-in setting. The normal page limit remains the stop point unless the user explicitly enables finishing discovered TCDB family members.
- The TCDB family hard cap is displayed before the run starts, persisted with the run configuration, validated to be at least the normal page limit, and never exceeds 10,000 pages.
- The previous implicit `100+ pages = up to 5,000 pages` rule has been removed. Runtime logs now identify the normal limit and the explicit cap, and report when that cap is reached.
- Saved-asset totals and per-type totals now update incrementally as each asset is finalized. The crawler no longer rescans every prior asset to recompute the successful total after each new asset.

## Verified

- `npm run typecheck`
- `npm test` — 56 tests, including incremental saved-asset count coverage

Milestone 5 is complete.
