# Milestone 10.2B - Run-history renderer state

## What changed

The renderer's run-history state now lives in `src/renderer/hooks/use-run-history-state.ts`.

It owns:

- paginated saved-run loading and selection;
- the active run retained when new scrape events arrive;
- retention settings and cleanup status;
- safe cleanup refresh-page selection; and
- history-only versus history-and-output deletion actions.

## Compatibility

The history page remains 25 runs at a time. Cleanup still protects active runs, keeps shared or unverified output safe, and refreshes to a valid page after removals. The existing history UI receives the same state values and actions.

## Tests

New unit coverage verifies safe cleanup messaging and page selection after cleanup.

## Next

The next Milestone 10.2 package can isolate the selected-run detail, artifact preview, and comparison/timeline state.
