# Milestone 10.2D - Run timeline renderer state

## What changed

The renderer's selected-run comparison and timeline state now lives in `src/renderer/hooks/use-run-timeline-state.ts`.

It owns:

- compatible-run selection and comparison-manifest loading;
- comparison count cards and change summaries;
- same-site timeline construction, filters, and sort order; and
- saved timeline-view loading, saving, applying, and deletion.

## Compatibility

The existing workspace props and user-facing behavior are unchanged. The comparison still falls back to the newest compatible run, saved views remain scoped to a site, and timeline filters and sort choices work as before.

## Tests

New unit coverage verifies adjacent-run delta calculation, filter and sort behavior, input-order preservation, and comparison-run fallback selection.

## Next

The next Milestone 10.2 package can isolate selected-run manifest and report-detail loading from the main renderer component.
