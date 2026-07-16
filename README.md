# RAS WebScraper v1

Windows desktop scraper scaffold built with Electron, React, TypeScript, and Selenium.

See [RELEASE_NOTES.md](./RELEASE_NOTES.md) for the running progress log and packaged-build milestones.

## Current slice

- Desktop control surface for scrape jobs
- Visible Chrome automation via Selenium
- Real-time progress, logs, saved page stream, and asset stream
- Auto-scroll settling, load-more clicking, and pagination candidate prioritization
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
5. Click `Start scrape`.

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

## Notes

- Chrome is the default browser target for the first version.
- Set `OPENAI_API_KEY` in your environment before running if you want the enrichment toggles to call the API.
- The enrichment provider can now be set to `OpenAI`, `Local`, or `None`.
- Local OCR uses `rapidocr-onnxruntime`, and local transcription uses `faster-whisper` through `scripts/local_enrich.py`.
- OpenAI enrichment budgets can be tuned per run from the desktop UI, or disabled entirely when you want uncapped API processing.
- The OpenAI budget panel includes quick presets plus a rough call and summary-token preview so you can switch between low-cost and high-coverage runs faster.
- The same panel now shows a rough dollar estimate using the app's current OpenAI model mix and conservative media assumptions.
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
- Selected runs can now be compared against another saved run from the same site to surface count deltas plus sampled new, missing, and changed pages and assets.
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
