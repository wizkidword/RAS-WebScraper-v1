# Milestone 9.6 - History retention and pagination

## What changed

Run history is now loaded in explicit pages instead of using the former hard-coded 25-record query. The app shows the total saved-run count and provides Newer/Older controls, so older records remain reachable until a user chooses to clean them up.

The Run history panel saves a local retention policy with either or both of these limits:

- keep only the newest N runs; and
- delete runs older than N days.

The policy is enforced after terminal runs and can also be applied immediately from the panel. The current active run is protected from cleanup.

## Cleanup choices and safety

There are two distinct actions for a selected run and for retention cleanup:

- **Delete history only** removes the saved run record and its run-specific checkpoint/queue data. It leaves all output files in place.
- **Delete history and safe output folders** does the same database cleanup and removes an output folder only if no retained run still points to that exact folder.

Page, media, report, and index files are reused between runs of the same site. For that reason, the app intentionally keeps a shared folder rather than risking newer artifacts. It also refuses output-folder removal unless the folder has a readable app-owned run-manifest marker. The cleanup result tells the user when a folder was kept for either reason.

An optional **Compact the local history database** setting runs SQLite `VACUUM` after a successful history cleanup. Compaction is not required for correctness; it simply reclaims database space when requested.

## Verification

- Unit coverage exercises age/count retention, active-run protection, history-only cleanup, shared-output preservation, and owned unshared-output deletion.
- Integration coverage verifies all stored runs can be paged beyond 25 records, retention settings survive a database reopen, and the compaction path completes.
