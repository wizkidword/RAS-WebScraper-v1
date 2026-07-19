# Milestone 9.2 - Session health checks

## What changed

- Saved sessions now keep a separate health-check URL plus an expected signed-in URL, CSS selector, or both.
- `Check health` opens a short-lived Chrome instance using the saved profile, visits that health-check URL, verifies the expected destination and/or page marker, then closes Chrome.
- Each result is persisted as `Healthy`, `Expired`, or `Unknown`, with a short non-secret explanation and timestamp. Cookie values, browser contents, query values, and Selenium error stacks are never saved or shown.
- The preflight panel now uses the recorded health status. An expired profile blocks the run; an unknown profile remains visible as a warning for manual work.
- Scheduled authenticated runs force a new health check at startup and require a confirmed healthy result. They are rejected clearly if the session is unknown or expired.
- A narrow final safeguard marks the schedule attempt failed if the completed crawl captured exactly the configured login page after a redirect. The saved session is then marked expired so the next attempt cannot silently repeat it.

## How to use it

1. Select the saved session in the main job form, or click `Edit` on a saved session card.
2. Set a signed-in health-check URL and at least one expected signed-in URL or page selector.
3. Click `Open login window`, sign in if needed, and close that window.
4. Click `Check health`. A healthy result allows scheduled authenticated jobs to start.

## Safety and compatibility

- A health check never reads cookie values or sends them through Electron IPC, logs, manifests, reports, or enrichment.
- Chrome's normal same-site cookie rules remain in force; the app does not export or manually replay cookies.
- Health checks use the existing validated, application-owned profile path and cannot run while that profile is open for login or leased by a scrape.
- Existing saved profiles remain usable. They begin as `Unknown` until an expected signed-in condition is configured and verified.

## Tests

- Unit coverage verifies health-check configuration requirements, URL verification with query-value tolerance, expired login redirects, exact login-page-only schedule detection, and the SessionManager's short-lived driver lifecycle and persisted healthy status.
