# Release Notes

## 2026-04-11

### Packaged build acceptance

- Added an installed-build smoke pass against the packaged Windows app.
- Found and fixed a packaged Selenium issue where Selenium Manager resolved from inside `app.asar` instead of the unpacked binary path.
- Added explicit packaged-path resolution for Selenium Manager in the scraper and saved-session browser flows.
- Updated Electron Builder unpack rules so `selenium-webdriver/bin/**/*` stays available as a real executable in packaged builds.
- Fixed `run-manifest.json` so it now saves the final run status instead of an earlier `running` snapshot.
- Rebuilt Windows release artifacts and verified a packaged scheduled smoke scrape completes successfully.

### Installer-path acceptance

- Ran the real NSIS installer into an isolated test folder.
- Verified the installed app launches from the installed path.
- Verified the installed app can execute the headless `--run-schedule` entrypoint from the installed binary path.
- Confirmed a completed installer-path smoke scrape with saved text, screenshot, metadata, manifest, and image downloads.

### Headless stability

- Fixed a main-process `EPIPE` crash path during headless smoke runs when stdout or stderr pipes close early.
- Replaced direct `console.log` and `console.error` writes in the headless event path with guarded stream writes that tolerate broken pipes.

### Onboarding polish

- Added `Quick start` starter presets in the main job form for storefront, news-feed, and docs/PDF first runs.
- Added a `Run readiness` checklist so blank-state setup is easier to sanity-check before the first scrape.
- Added a short first-scrape guide to the README.

### In-app visibility

- Added a `Release notes` panel inside the desktop app so progress and recent fixes are visible without leaving the UI.
- Added support for reading the real `RELEASE_NOTES.md` file from both dev and packaged builds.

### Broader target validation

- Expanded the site QA suite with a `python-ftp` public release-mirror target.
- Re-ran the representative public-site smoke suite and passed all five targets: storefront, news feed, public forum, PDF repository, and release mirror.

### Embedded preview hardening

- Added safer embedded-preview state handling so the preview panel no longer assumes the `webview` always loads cleanly.
- Added embedded preview refresh and `Open page` controls.
- Added screenshot fallback messaging when a site will not embed or the preview is still catching up.

### Renderer safety and visibility

- Fixed an embedded-preview initialization-order crash that could blank the renderer before React painted the UI.
- Added a top-of-workspace release digest so recent progress and remaining phased work are visible without hunting through the sidebar.
- Added a renderer error boundary so future React render failures show a readable recovery panel instead of a black window.

### Product progress

- Desktop Selenium scraping with a live browser window and in-app monitoring is in place.
- The app now captures text, images, documents, audio, and video into site-organized folders you choose per run.
- OpenAI, local, and no-enrichment modes are supported, with budget controls and quick presets for API cost management.
- Saved login sessions, repeat jobs, Windows Task Scheduler mode, dedupe rules, run manifests, report bundles, compare views, and timeline views are all implemented.
- Real-site QA coverage now includes public-site crawl smoke tests, dedupe checks, and saved-session lifecycle checks.

### Remaining work

- More onboarding polish and first-run guidance in the installed build.
- Wider validation across login-heavy and site-specific targets, especially with real saved sessions.
- More embedded-preview coverage before deciding whether it should stay a fallback view or become a primary browser mode.

## 2026-04-10

### Foundation and core workflows

- Created the Electron + React + TypeScript desktop app shell.
- Added Selenium-driven Chrome scraping with live progress, logs, screenshots, and saved result streams.
- Added per-run save-folder selection and structured local output folders.
- Added artifact metadata, JSON/CSV exports, report generation, enrichment hooks, session profiles, schedules, and local SQLite persistence.
