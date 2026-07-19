# Milestone 10.1C - Crawler navigation boundary

## What changed

The crawler's reusable page-navigation behavior now lives in `src/main/services/crawl-navigation.ts`.

It owns:

- bounded rendered-page snapshots;
- optional selector waits that never block the crawl permanently;
- one safe retry for renderer or page-load timeouts;
- controlled scrolling for dynamic pages;
- opt-in dynamic actions with the existing safety restrictions; and
- returning the browser to the top of the page before extraction.

TCDB-specific challenge detection and retry policy remain in the crawler, where the run's TCDB queue and logging context belong.

## Compatibility

The new service preserves all existing delays, retry limits, links-only scroll limits, selector behavior, safety checks, and cancellation behavior.

## Tests

New unit coverage verifies snapshot reading, optional selector tolerance, navigation retry behavior, links-only settling, and blocked dynamic actions without launching Chrome.

## Next

The remaining large DOM and TCDB data-extraction script can be moved into its own service in the next focused Milestone 10.1 package.
