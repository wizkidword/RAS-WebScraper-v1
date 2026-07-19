# Milestone 10.1B - Crawler browser-session boundary

## What changed

The crawler's Selenium browser lifecycle now lives in `src/main/services/crawl-browser.ts` instead of the main scraper loop.

It owns:

- Chrome launch arguments, persistent-profile selection, download preferences, and eager page loading;
- Selenium Manager selection, including the existing startup-only fallback to Chrome's normal manager resolution;
- browser command timeouts;
- recoverable local Chrome-session disconnect detection; and
- document-readiness polling with the existing cancellation behavior.

## Compatibility

Chrome receives the same options, download settings, page-load strategy, and 45-second command timeouts as before. A bundled Selenium Manager failure still retries once only when Chrome itself failed to start. Session drops are still detected and relaunched by the crawler loop.

## Tests

New unit coverage verifies Chrome option construction, the bundled-manager fallback, non-startup failure propagation, disconnect classification, and readiness waiting without using a real browser.

## Next

The next focused Milestone 10.1 package can extract page navigation and content extraction helpers from the remaining crawler orchestration loop.
