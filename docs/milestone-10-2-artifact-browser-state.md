# Milestone 10.2C - Artifact-browser renderer state

## What changed

The renderer's artifact-browser state now lives in `src/renderer/hooks/use-artifact-browser-state.ts`.

It owns:

- the selected run's saved or live page and asset records;
- deferred search, page filters, asset filters, and gallery/list mode;
- selected artifact fallback when filters change;
- page and asset preview loading; and
- artifact counts and visual-media totals used by the existing browser component.

## Compatibility

The artifact browser keeps its existing props and behavior. Page results remain preferred when available, an existing valid selection remains selected, and previews still load the same summary, text, metadata, transcript, OCR, tags, screenshots, and thumbnails.

## Tests

New unit coverage verifies the stable selection fallback rules for pages, assets, and empty filter results.

## Next

The next Milestone 10.2 package can isolate comparison and timeline state for the selected run.
