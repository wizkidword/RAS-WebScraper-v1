# Milestone 4.1–4.5 run coordination, reliable scheduling, and session safety

## Completed

- Replaced the main-process global stop handle with `RunCoordinator`, which serializes starts and stops and gives every run one generated `runId`.
- A run now owns an immutable copy of its configuration, an abort signal, its terminal state, the live Selenium driver, and registries reserved for child processes, temporary files, and leases.
- Scraper lifecycle events now update coordinator state only when their `runId` matches the active run. Late callbacks from an older run are ignored.
- A requested stop aborts the active run, closes only that run's browser, waits for cleanup, and ends as `cancelled` even if the runner finishes before its terminal event is delivered.
- Scheduled headless runs now wait by `runId`, rather than relying on a mutable global runner handle.
- The application now takes Electron's OS-managed single-instance lock before startup. This makes the UI and Windows Task Scheduler share one database writer and one browser capacity.
- A second invocation forwards a validated `--run-schedule` identifier to the primary instance. The primary instance coalesces duplicate forwarding and accepts or rejects the request through the same coordinator used by UI runs.
- Invalid forwarded schedule identifiers are ignored. Because the lock is owned by the operating system rather than a persisted lock file, it is released if the primary process exits unexpectedly instead of requiring unsafe manual stale-lock deletion.
- Schedule loading is now separate from timer activation. Headless Windows Task runs load their saved schedule state without starting an in-app timer, so their accepted run can be recorded safely.
- Every schedule now retains its latest attempt: source (`ui` or `windows-task`), run ID, start time, final status, completion time, and failure reason when applicable. Rejected attempts are recorded without changing the last successful/started run time.
- A terminal event is applied only to the matching attempt. A fast completion that arrives while its attempt record is being written is retained and applied immediately afterward.
- Scheduler ticks are now non-overlapping. A slow due-run check cannot start a second concurrent tick.
- Schedules use the computer's local timezone. Daily and weekly entries are wall-clock times; during a spring daylight-saving gap, the local clock's next valid time is used. During a repeated fall hour, the persisted next-run timestamp is advanced after the accepted run, so the app does not intentionally run the job twice.
- Missed runs are skipped rather than replayed at startup. A future in-app retry survives restart; a retry that was missed while the app was closed is skipped and the normal future schedule resumes.
- In-app scheduled failures retry after 5, 15, and 60 minutes at most. Manual and Windows Task runs do not start surprise in-app retries. A completed run clears its retry state and records `lastSuccessfulRunAt` separately from the latest attempt and latest accepted start.
- Saved-browser profile folders are now derived exclusively from a validated profile ID below the app-controlled profile root. A path stored in the database is display metadata only and cannot direct Chrome or deletion elsewhere on disk.
- Profile deletion verifies that its target is a real direct child of that root and rejects traversal, absolute-path, and symlink escapes. A missing owned directory is harmlessly treated as already cleaned up.
- A scrape run leases its selected saved profile until the scraper has fully finished. A leased profile cannot be reopened for login or deleted mid-run.
- Login setup now uses cleanup in `finally`: if driver creation, navigation, or profile persistence fails, its driver is quit, active-window state is cleared, and a newly-created incomplete profile directory is removed only through the verified-path routine.

## Verified

- `npm run typecheck`
- `npm test` — 44 tests, including tampered profile-path deletion, symlink rejection, profile leases, and failed-login cleanup
- `npm run build`
- `npm run pack` — Windows unpacked-package smoke check

## Next

- Proceed with the next approved work-plan milestone.
