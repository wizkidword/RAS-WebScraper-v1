# Milestone 10.2E - Selected-run detail renderer state

## What changed

The selected run's manifest and report-detail state now lives in `src/renderer/hooks/use-selected-run-details-state.ts`.

It owns:

- manifest and report-file loading for the selected run;
- manifest configuration summaries and raw JSON display data;
- report-file availability; and
- report export, refresh, and status messaging.

## Compatibility

The workspace and artifact browser receive the same data and loading indicators as before. Manifest/report loading remains cancellation-safe when the selected run changes, and exporting a report still refreshes the file list and opens the Markdown summary when possible.

## Tests

New unit coverage verifies saved-configuration summaries and that only existing report files are offered as ready to open.

## Next

The renderer-state milestone is now complete. The next planned milestone strengthens packaging and dependency preflight safeguards.
