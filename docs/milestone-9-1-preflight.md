# Milestone 9.1 - Preflight and dry-run screen

## What changed

- Added a `Run preflight` control before the scrape action. Starting a manual run now performs the same preflight again, so a stale green result cannot bypass a newly changed configuration.
- The preflight reports the parsed target URL and hostname, how the allowed-domain list applies, and whether DNS resolved the target to a public or private/reserved address.
- When robots checking is enabled, it fetches and evaluates `robots.txt` for the starting page before Chrome opens. A disallowed starting page blocks the run; an unavailable policy is clearly shown as a warning and the normal crawl-time check is still performed.
- The selected output folder is created when needed, tested with a temporary write that is immediately removed, and checked for free space when the filesystem can report it.
- It verifies Google Chrome, bundled Selenium Manager, the selected saved-session profile, local Python/FFmpeg requirements, and OpenAI setup without exposing keys or private profile contents.
- The summary shows enforced page, asset, output-size, duration, queue, redirect, enrichment, OpenAI, and TCDB family-expansion ceilings.
- The main-process launch boundary now repeats the preflight for manual, resumed, and scheduled runs. A blocking result prevents Chrome from launching.

## Safety and compatibility

- The dry run does not create a Selenium browser session or send scraped content to an enrichment provider.
- Its only output-folder mutation is a uniquely named empty probe file that is deleted immediately. A failed probe is also cleaned up on a best-effort basis.
- DNS, robots, and command checks have bounded failure paths. An unavailable robots policy or unresolved public hostname is a warning rather than a silent pass.
- Saved session validation here confirms that the profile is present and not already open. Actual authentication freshness is intentionally left for Milestone 9.2.
- Existing job and schedule configurations need no migration.

## Tests

- Unit coverage exercises an all-ready run, private-network blocking before robots is fetched, robots disallowance, missing session profiles, local-tool fallback behavior, OpenAI privacy/configuration warnings, and effective safety-limit reporting.
