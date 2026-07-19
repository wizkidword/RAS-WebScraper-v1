# RAS WebScraper v1

Windows desktop scraper scaffold built with Electron, React, TypeScript, and Selenium.

See [RELEASE_NOTES.md](./RELEASE_NOTES.md) for the running progress log and packaged-build milestones.

## Current slice

- Desktop control surface for scrape jobs
- Visible Chrome automation via Selenium
- Real-time progress, logs, saved page stream, and asset stream
- Auto-scroll settling, explicit user-selected load-more actions, and pagination candidate prioritization
- Optional TCDB family completion with a visible, user-selected total-page hard cap
- Richer media discovery from lazy-loaded attributes, posters, inline backgrounds, and media links
- Per-run save directory selection
- Site-organized output with subfolders for text, images, documents, audio, video, screenshots, metadata, and exports
- JSON and CSV export files
- Optional API-first enrichment hooks for image OCR/tagging, page summaries, audio/video transcription, and video thumbnails
- Persistent Chrome-based login session profiles for internal portals and social sites
- Saved schedules with both app-open timers and Windows Task Scheduler background tasks
- Per-site repeat-run rules for skipping known pages or duplicate assets across later runs

## Run locally

```bash
npm install
npm run dev
```

To enable OpenAI enrichment without exporting an environment variable each time, create a local `.env.local` file based on `.env.example`.

## First Scrape In 60 Seconds

1. Open the desktop app.
2. In `New job`, use one of the `Quick start` presets or paste a real start URL.
3. Pick a save folder.
4. Keep the first pass small, ideally `1` to `5` pages.
5. Click `Run preflight` and fix any blocked items. It checks the target policy, local tools, saved session, output folder, free space, and effective limits without launching Chrome.
6. Click `Start scrape`.

After the first run starts, the workspace fills in with run details, manifest data, saved files, reports, and compare/history tools.

## Build

```bash
npm run build
```

## Real-Site QA

```bash
npm run qa:sites
```

This runs a tiny public-site smoke suite against:
- `books` for ecommerce-style listings
- `hacker-news` for text-heavy feed crawling
- `freecodecamp-forum` for public community-style pages
- `irs-pdfs` for document discovery and downloads
- `python-ftp` for public release-mirror coverage

To rerun only one target:

```bash
node scripts/site-qa.js irs-pdfs
```

Each QA suite writes its own fresh output tree under `qa-output/<timestamp>` plus a JSON and Markdown report under `qa-reports`.

To verify repeat-run deduplication behavior:

```bash
npm run qa:dedupe
```

To verify saved-session lifecycle behavior with a local cookie-persistence probe:

```bash
npm run qa:sessions
```

## Package For Windows

```bash
npm run dist:win
```

Packaged artifacts land in the `release` folder. The app now looks for `.env.local` and `.env` in both the Electron user-data folder and next to the packaged `.exe`, so you can keep your OpenAI key outside the app bundle.

## Continuous Integration

GitHub Actions runs the Windows verification workflow on pull requests and pushes to `main`. It uses a clean locked install, checks dependency security, runs all deterministic tests, builds the production app, and validates the unpacked Windows package inputs.

## Signed Windows Releases

Normal local packaging (`npm run dist:win`) intentionally remains unsigned. Production tags go through a protected signing workflow that requires environment-provided certificate credentials, creates SHA-256 checksums, validates Authenticode signatures, and creates a draft GitHub release for manual publication. It does not enable automatic update delivery.

See [docs/milestone-10-5-signed-release.md](./docs/milestone-10-5-signed-release.md) for the one-time secret setup, exact tag rule, and release verification steps.

## Optional Local Enrichment Runtime

Local OCR and transcription require CPython 3.9 through 3.12. Install the pinned runtime dependencies from the repository root:

```bash
python -m pip install --requirement scripts/requirements-local-enrichment.txt
```

Video transcription and video thumbnails also require FFmpeg on your `PATH`. `Run preflight` verifies the compatible Python version, the exact selected local packages, and a working FFmpeg before Chrome starts. Packaging ships only the local helper and its requirements file; developer QA scripts are not included in the release.

## Notes

- Chrome is the default browser target for the first version.
- Set `OPENAI_API_KEY` in your environment before running if you want the enrichment toggles to call the API.
- The enrichment provider can now be set to `OpenAI`, `Local`, or `None`.
- Local OCR uses `rapidocr-onnxruntime`, and local transcription uses `faster-whisper` through one persistent `scripts/local_enrich.py` worker, so models are reused across a run.
- OpenAI enrichment budgets can be tuned per run from the desktop UI. Disabling the financial cap never removes fixed safety ceilings for enrichment inputs, calls, and runtime.
- The OpenAI budget panel includes quick presets plus a rough call and summary-token preview so you can switch between low-cost and high-coverage runs faster.
- Every enrichment attempt is recorded with its requested and actual provider, fallback/failure reason, source hash, timing, local tool or cloud model, and available usage/cost details in the saved run manifest and exports.
- Cloud enrichment is opt-in. It requires explicit approval, resets to off when you select a saved login session, can be restricted to exact source origins, and redacts credential-like text before cloud summaries or enrichment logs are created.
- The same panel now shows a rough dollar estimate using the app's current OpenAI model mix and conservative media assumptions.
- Pricing estimates show their verification age: they become advisory after 90 days and are hidden after 365 days until the pricing table is reviewed.
- CSV exports neutralize spreadsheet formulas from scraped values; use the companion JSON exports when you need exact unmodified data.
- Generated HTML reports apply a restrictive Content Security Policy: scripts and network access are blocked, and media reports may display only their saved local images.
- In-app saved-image previews use a restricted `ras-artifact:` protocol that resolves only known artifacts inside the selected run; renderer code does not build `file://` paths.
- The desktop app opens only explicitly supported saved media and document types. Other artifacts, including generated HTML reports, are revealed in their containing folder instead of being opened directly.
- Crawl deduplication now uses a stable URL key that removes fragments and configured tracking parameters while retaining meaningful query parameters; saved page metadata keeps the requested URL, final URL, and any accepted canonical URL.
- Advanced page URL rules can now include or exclude path prefixes and regular expressions, and retain or remove named query parameters before queueing. The app validates rules before starting and shows live per-rule skip counts; signed asset URLs are not rewritten.
- The preflight and dry-run panel checks the parsed target and allowed-domain scope, public/private network status, robots policy, output-folder writability and space, Chrome/Selenium, selected local tools, OpenAI readiness, saved-session health, and effective run/TCDB ceilings before Chrome starts. Blocking findings prevent a launch; warnings remain visible for review.
- Saved sessions can now prove they are still signed in through a configured health-check URL and expected URL or CSS selector. Scheduled authenticated runs require a healthy result and are marked failed if a crawl captures only that session's configured login page.
- Saved job cards now show their last attempt/success/failure, failure reason, active run, next run, Windows Task registration health (including stale executable paths), and required saved-session health. Use `Refresh health` for a read-only current check.
- Run details now group page, asset, and run failures into actionable categories, can show failed targets only, and can retry only the retryable failed pages/assets without rediscovering a completed crawl.
- Windows-native local notifications now flag completed or failed runs, detected changes, expired saved sessions, and scheduled jobs blocked before start. Toasts contain no URLs, scraped data, paths, cookies, or error stacks.
- Run history is paginated instead of being silently capped at an initial fixed list. You can save a local age and/or count retention policy, remove history alone, or remove history plus output folders only when no other retained run shares that folder; optional database compaction runs after cleanup.
- Newly saved pages also carry an identity record with observed navigation endpoints/status, content, normalized-text, and heading SHA-256 hashes, robots decision, session profile ID, and output paths for reliable comparison and recovery.
- Video thumbnail generation uses local `ffmpeg` when available.
- Saved login sessions use dedicated Chrome profile folders under the Electron user-data directory.
- Scheduled jobs can now run either while the app is open or through native Windows Task Scheduler background tasks.
- Saved schedules can be edited back into the main form, run immediately on demand, and paused or re-enabled from the schedule list.
- Schedule cards now show the last known outcome plus a short recent run history so you can tell whether automation is actually landing cleanly.
- Recent runs now support one-click open for the output folder and the saved `run-manifest.json`, with a dedicated run-details panel in the app.
- Selecting a saved run now loads its manifest into an in-app artifact browser, so page text, metadata, screenshots, transcripts, OCR, tags, and thumbnails are reachable without leaving the app first.
- The artifact browser now includes inline previews for screenshots, image assets, thumbnails, page summaries, page text, transcripts, OCR output, and tag files so you can inspect saved results before opening them externally.
- Saved runs can now export a report bundle into the run `metadata` folder, including `run-report.md`, `run-report.html`, `run-report-media.html`, `run-pages.csv`, and `run-assets.csv`, and the app opens the overview HTML right after export.
- The desktop UI now also shows which report-bundle files already exist for the selected run, so you can reopen saved HTML and CSV outputs without regenerating them first.
- Completed runs retain an immutable, run-ID manifest alongside the latest site manifest, so previous crawl snapshots stay available after a later crawl.
- Selected runs can now be compared against another saved run from the same site using hashes and structured provenance: text, titles, headings, redirects, status, asset sets, and page/asset additions are reported without relying on text or file length. Removals are shown only when full coverage makes that conclusion safe.
- Runs from the same site now show up in a timeline panel so you can jump between snapshots and set a baseline for comparison without hunting through the full recent-runs list.
- The site timeline now supports quick views like failures, new-media runs, and bigger changes, plus alternate sort orders when you want the most dramatic shifts first.
- Timeline views can now be saved per site inside the app, so your favorite filters and sort orders are one click away when you come back later.
- Each site root now keeps a lightweight `site-index.json` so repeat runs can skip known pages or duplicate files without needing SQLite first.
- The main process supports `--run-schedule <schedule-id>` as the headless entrypoint used by Windows Task Scheduler tasks.
- Windows background tasks register under the current signed-in Windows user and use an interactive token, so they are designed for runs while you are signed into Windows.
- Embedded browser preview groundwork is in place, with the in-app webview available as an alternate visual mode beside the separate Selenium browser window.
- App state now lives in a local SQLite database in the Electron user-data folder, with one-time migration from the earlier JSON store files.
- Packaged builds load the local Python enrichment helper from `resources/scripts/local_enrich.py`, which is copied in during Electron Builder packaging.
- Packaged builds now also resolve Selenium Manager from the unpacked app resources so the Windows release can launch Chrome automation outside `app.asar`.
