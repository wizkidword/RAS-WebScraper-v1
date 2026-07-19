# RAS WebScraper

> A Windows desktop app for building structured, repeatable research archives from the web—without losing control of the browser, scope, or data.

[![Windows CI](https://github.com/wizkidword/RAS-WebScraper-v1/actions/workflows/windows-ci.yml/badge.svg)](https://github.com/wizkidword/RAS-WebScraper-v1/actions/workflows/windows-ci.yml)
[![License: ISC](https://img.shields.io/badge/License-ISC-blue.svg)](./LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078D4?logo=windows)](https://www.microsoft.com/windows)
[![Built with Electron](https://img.shields.io/badge/built%20with-Electron-47848F?logo=electron)](https://www.electronjs.org/)

RAS WebScraper combines a visible Selenium-driven Chrome session with a desktop workspace for targeted crawling, media collection, saved sessions, recurring jobs, and meaningful run-to-run comparison. It is designed for responsible, user-directed research—not blind or unlimited harvesting.

## Why RAS WebScraper

| You need to… | RAS WebScraper gives you… |
| --- | --- |
| Research a changing site over time | Immutable run manifests, timelines, baselines, and structured change detection. |
| Gather pages and media without losing context | Site-organized text, assets, screenshots, metadata, CSV/JSON exports, and report bundles. |
| Reuse an authenticated workflow safely | Dedicated Chrome profiles, session health checks, and schedule safeguards. |
| Keep a crawl bounded and explainable | Preflight checks, domain/URL rules, robots policy, duplicate handling, ceilings, and retryable failure views. |
| Add insight without making cloud sharing the default | Optional local OCR/transcription or explicit, budgeted OpenAI enrichment with privacy controls. |

## What it does

- Drives a visible Chrome browser through Selenium while showing live progress, logs, pages, and media.
- Captures pages, documents, images, audio, video, screenshots, structured metadata, and exports in a clear per-site folder layout.
- Handles scrolling, user-selected “load more” actions, pagination candidates, and optional TCDB-family completion.
- Saves and health-checks Chrome sessions for internal portals or social sites.
- Runs on demand, while the app is open, or through Windows Task Scheduler.
- Compares completed runs using content, headings, redirects, status, and asset sets—not fragile file-length guesses.

For the full feature map and architecture, see [Capabilities and architecture](./docs/capabilities.md).

## Quick start

### Requirements

- Windows 10 or 11
- Node.js 22.12 or newer
- Google Chrome

```powershell
git clone https://github.com/wizkidword/RAS-WebScraper-v1.git
cd RAS-WebScraper-v1
npm ci
npm run dev
```

Optional cloud enrichment uses an `OPENAI_API_KEY`. Copy `.env.example` to a local `.env.local`; it is ignored by Git and is never packaged into the app.

### Your first safe crawl

1. Start the app and choose a quick-start preset or enter a URL you are authorized to crawl.
2. Select an output folder and begin with a small page limit (for example, 1–5 pages).
3. Run **Preflight**. Resolve blocking policy, tool, session, output, or capacity findings.
4. Start the scrape and watch the visible Chrome session.
5. Review the saved manifest, reports, artifacts, and timeline from the workspace.

## Responsible use and privacy

RAS WebScraper is intentionally opinionated about safety:

- Preflight evaluates target scope, network safety, robots policy, output access, local tools, sessions, and configured limits before Chrome launches.
- Cloud enrichment is opt-in, can be limited to approved origins, and redacts credential-like content before cloud summaries or logs are written.
- CSV exports neutralize spreadsheet formulas from scraped values.
- Reports and artifact previews use restrictive content policies and controlled local-resource access.
- You are responsible for complying with a target site’s terms, robots policy, applicable law, and any authorization requirements.

Read the [security policy](./SECURITY.md) before reporting a vulnerability.

## Build, test, and package

```powershell
# Type checks and tests
npm run typecheck
npm test

# Build the desktop application
npm run build

# Produce ordinary unsigned Windows installer and portable artifacts
npm run dist:win
```

The automated Windows workflow performs clean-install, dependency-audit, type, test, build, and package preflight checks on changes to `main` and pull requests.

Production releases use a separate protected signing workflow. It requires a valid Windows code-signing certificate, produces SHA-256 checksums, validates Authenticode signatures, and creates a draft GitHub release for manual publication. Automatic update delivery is intentionally not enabled. See the [signed release guide](./docs/milestone-10-5-signed-release.md).

## Documentation

| Guide | When to use it |
| --- | --- |
| [Capabilities and architecture](./docs/capabilities.md) | Understand the feature set, data flow, and local storage model. |
| [Release notes](./RELEASE_NOTES.md) | Review the product’s running implementation history. |
| [Signed Windows release guide](./docs/milestone-10-5-signed-release.md) | Prepare a protected production release. |
| [Milestone records](./docs) | Trace implementation decisions and verification evidence. |
| [Contributing](./CONTRIBUTING.md) | Set up a development environment and submit improvements. |
| [Security policy](./SECURITY.md) | Report a vulnerability responsibly. |

## Project status

The core desktop workflow, safety controls, persistent local state, enrichment boundaries, run analysis, Windows automation, CI, and release preparation are implemented. Production code signing still requires the repository owner to supply a valid certificate in the protected GitHub environment.

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](./CONTRIBUTING.md), keep changes narrowly scoped, and include tests and documentation when behavior changes.

## License

Released under the [ISC License](./LICENSE).
