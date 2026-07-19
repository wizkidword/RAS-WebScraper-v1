# Capabilities and architecture

RAS WebScraper is a Windows desktop research tool. It keeps the user in control of the browser while turning an approved crawl into a structured, inspectable local archive.

## End-to-end flow

```mermaid
flowchart LR
  A[Desktop workspace] --> B[Preflight]
  B -->|approved target and limits| C[Visible Chrome and Selenium]
  C --> D[Extraction and download pipeline]
  D --> E[Local run store]
  E --> F[Artifacts, reports, exports]
  E --> G[Timeline and change detection]
  D --> H[Optional enrichment]
  H -->|local OCR or transcription| E
  H -->|explicit cloud approval| E
```

## Crawl control

The app presents a visible Chrome session and tracks the work as it happens. It can settle dynamic pages through scrolling, assess pagination candidates, and expose user-selected load-more actions. Crawls can be limited by pages, depth, time, site rules, domain boundaries, URL rules, and optional TCDB-family completion caps.

Before the browser opens, preflight checks the target policy, public/private network status, robots decision, output location, available space, Chrome/Selenium readiness, selected enrichment tooling, saved-session health, and effective limits. Blocking conditions prevent the run; warnings stay visible for review.

## Research archive

Each run can retain:

- requested, final, and accepted canonical URLs;
- page text, titles, headings, statuses, redirects, screenshots, and structured metadata;
- images, documents, audio, video, thumbnails, OCR, transcripts, tags, and summaries;
- JSON and CSV exports plus Markdown and HTML report bundles; and
- an immutable run manifest alongside the latest site manifest.

Artifacts are stored under the selected output location in a per-site layout. The desktop workspace can reopen known safe artifact types and use a restricted local protocol for image previews.

## Repeatability and comparison

Each site can maintain a lightweight index to skip previously seen pages or duplicate assets on later runs. Completed runs are available in a timeline with filters and saved views. Comparison uses content, normalized text, headings, redirects, statuses, and asset sets; it does not rely on text or file length alone.

## Sessions and schedules

Saved sessions use dedicated Chrome profile folders. An optional health check can verify that a profile is still authenticated before an authenticated crawl or schedule proceeds. Jobs can run on demand, on an app-open timer, or using a Windows Task Scheduler task for the signed-in Windows user.

Schedules retain their last known outcomes, recent run history, task-registration health, executable-path changes, and required-session health. The app avoids overlapping jobs that would use the same profile.

## Enrichment choices

| Mode | Intended use |
| --- | --- |
| None | Capture and organize without enrichment. |
| Local | OCR via RapidOCR and transcription via Faster Whisper on the local machine. |
| OpenAI | Explicitly approved cloud enrichment with budgets, origin restrictions, and credential-like text redaction. |

Local OCR/transcription requires CPython 3.9–3.12 and the pinned packages in `scripts/requirements-local-enrichment.txt`; video tasks also require FFmpeg. The app’s preflight reports missing or incompatible tooling before a run begins.

## Local data and security boundaries

Application state is stored in a local SQLite database under the Electron user-data directory, with migration from the earlier JSON store. Saved session profiles also live locally. API keys are read from the user-data directory or beside a packaged executable when the user deliberately supplies them; they are not committed or bundled.

The main process validates renderer IPC input, renderer security settings are deliberately restrictive, reports use a restrictive content security policy, and non-supported artifact types are revealed in their containing folder instead of opened directly.

## Delivery and verification

Windows CI uses a clean locked install and runs the dependency audit, package preflight, type checks, unit tests, integration fixtures, production build, and unpacked Electron package validation. The production-release workflow is separate: it requires protected-environment approval and real signing credentials, validates checksums and Authenticode signatures, and creates a draft release rather than publishing automatically.
