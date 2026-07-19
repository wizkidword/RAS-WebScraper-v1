# Milestone 0 baseline

This repository uses npm with a lockfile version of 3. The supported local baseline at the start of this work was Node `20.19.0` and npm `10.8.2`.

## Runtime inventory

| Area | Current baseline |
| --- | --- |
| Electron | `^41.2.0` |
| React | `^19.2.5` |
| Selenium | `^4.43.0` |
| sql.js | `^1.14.1` |
| Vite | `^8.0.8` |
| TypeScript | `^6.0.2` |
| Test runner | Vitest `^4.1.10` |

Vitest is the only dependency introduced by this milestone. It provides deterministic TypeScript unit and local integration tests without requiring a browser, internet access, or a cloud service.

## Commands

- `npm run typecheck` checks renderer, shared, and main-process TypeScript without emitting files.
- `npm run test` runs all deterministic tests.
- `npm run test:unit` runs pure helper and renderer-boundary tests.
- `npm run test:integration` runs the local hostile-site fixture.
- `npm run build` builds the renderer and Electron main process.
- `npm run pack` creates an unpacked Windows package for smoke testing.
- Existing live-site QA remains available as `npm run qa:sites`, `npm run qa:dedupe`, and `npm run qa:sessions`; it is not part of the deterministic baseline.

## Persisted state and output baseline

- The database is stored at Electron `userData/app.sqlite`; legacy JSON migrations use `runs.json`, `sessions.json`, and `schedules.json` in the same directory.
- A run writes under the user-selected save directory, nested by a label derived from the start URL unless the selected directory already has that label. Each run has `text`, `images`, `documents`, `audio`, `video`, `screenshots`, `metadata`, and `exports` folders.
- Runs currently use `idle`, `running`, `completed`, `failed`, and `stopped` statuses. Schedules use `app-open` or `windows-task` execution modes.
- In development, runtime environment files may be loaded from user-data, executable, working-directory, or app paths. In packaged builds, this milestone now accepts environment files only from application-owned user data.
- Windows Task Scheduler launches the packaged executable with `--run-schedule <id>`; development tasks launch Electron with the compiled main script followed by that flag.

## Deterministic hostile-site fixture

`tests/fixtures/hostile-site.ts` runs two loopback HTTP origins. It exposes normal pages, redirects, oversized responses, misleading content, cookie-protected assets, hanging responses, per-origin robots content, large pages, duplicate/canonical URLs, and form controls. Future network and crawler changes must extend these tests rather than add a live-site dependency.
