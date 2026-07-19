# Milestone 3.1–3.5 persistence hardening

## Completed

- Deletes use sql.js `getRowsModified()` immediately after the `DELETE`, so a record is persisted as deleted only when that statement actually removed it.
- All database mutations pass through one write queue. Each successful save exports a complete snapshot through a unique temporary file, rotates the previous database to `app.sqlite.bak`, then atomically replaces the active file.
- Startup now distinguishes a missing database from unreadable or corrupt content. A corrupt database is renamed to a timestamped `.corrupt` file before a fresh database is created; it is never silently overwritten.
- A safe startup failure stops the application with a clear console message. A successful corruption recovery also posts a clear in-app recovery notice without exposing the local database path.
- The database now records its schema version and applies ordered, transactional migrations. Before an upgrade, it preserves a dedicated pre-migration backup.
- New records use a versioned payload envelope. Older supported records are read with safe defaults, while malformed records are skipped and recorded in an internal diagnostics table instead of breaking the whole list.

## Verified

- `npm run typecheck`
- `npm test` — 28 tests, including deletion persistence, corruption preservation, interrupted-save recovery, concurrent mutation serialization, schema upgrades, malformed-record isolation, and safe defaults for older schedule records
- `npm run build`
- Windows unpacked-package smoke test

## Deferred

- Session-profile and Windows Task cleanup compensation will be reviewed with the scheduler/concurrency work, where those external resources can be coordinated end to end.
