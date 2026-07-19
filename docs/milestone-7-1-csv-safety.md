# Milestone 7.1 — Spreadsheet-safe CSV exports

## Completed

- Added one shared CSV safety helper used by both report exports and the scrape-run `pages.csv` / `assets.csv` exports.
- Before CSV quoting, cells whose first non-whitespace character is `=`, `+`, `-`, or `@` receive a leading apostrophe.
- This keeps potentially formula-like scraped values inert when opened in Excel-like spreadsheet applications.
- JSON exports remain unchanged and are the fidelity-preserving form of the data.

## Verification

- Added regression coverage for every formula-leading character, including a value with leading whitespace.
- Confirmed ordinary text, dates, and numbers remain unchanged.

## Next

Milestone 7.2 will add a restrictive content-security policy to generated local HTML reports.
