# Milestone 9.5 - Local notifications

## What changed

RAS WebScraper now uses Windows-native local notifications for the most important unattended-run signals:

- a scrape completed;
- a scrape failed;
- a completed scrape detected changes against its baseline;
- a saved session changed to Expired; and
- an automated saved job could not start.

The notifications are emitted by the Electron main process, so they also work for headless Windows Task launches. There are no cloud accounts, webhooks, external notification services, or renderer-controlled notification requests.

## Privacy and behavior

- Toast contents deliberately exclude URLs, output paths, scraped text, error stacks, cookies, session details, and failure messages.
- A session toast appears only when a known saved session changes to Expired. Opening the app with an already-expired profile does not create a repeated startup notification.
- A scheduled run that reaches Chrome and then fails receives the normal run-failed notification. The scheduled-start notification is reserved for a job blocked before it begins.
- If native notifications are unavailable or Windows rejects a toast, the scraper continues normally. The app records a non-sensitive local log message only when showing a supported notification fails.

## Tests

- Unit tests cover completed, failed, change-detected, session-expired, scheduled-start-blocked, unsupported-platform, and delivery-failure behavior.
