# Milestone 6.6 — Stale cloud-pricing handling

## Completed

- Added an explicit verification date and two pricing-age thresholds to the built-in OpenAI cost table.
- Estimates are current through 90 days, marked **stale** from day 91 through day 365, and withheld as **unavailable** after that.
- The OpenAI budget screen now distinguishes current, stale, and unavailable pricing instead of presenting every estimate as current.
- Saved cloud-enrichment provenance now records the pricing verification date, age, and status used for each estimate.
- When pricing is unavailable, new cloud-output records retain usage data but omit calculated estimated and actual cost fields.

## Verification

- Added boundary tests for current, stale, unavailable, and invalid pricing-verification dates.
- Added provenance coverage for stale-pricing metadata.

## Current table state

The bundled OpenAI pricing table is verified as of 2026-04-11. On 2026-07-18 it is 98 days old, so the app labels its estimates as potentially stale until the table is reviewed and updated.

## Next

Milestone 7 begins protocol-controlled artifact viewing so renderer code does not load local files directly.
