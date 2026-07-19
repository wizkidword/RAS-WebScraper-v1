# Milestone 6.1 — Financial budgets and independent safety ceilings

## Completed

- Split the optional OpenAI financial budget from mandatory enrichment safety limits.
- Added fixed ceilings for enrichment call volume, per-operation calls, image/audio/video input sizes, and summary input length.
- Applied those safety limits to both OpenAI and local enrichment, including fallback work, so a cloud failure cannot create an unbounded local retry path.
- Preserved the existing run-duration and child-process limits independently of the OpenAI budget switch.
- Updated the desktop budget panel so a disabled financial budget is shown as **Safety-capped**, not unlimited.
- Updated the README to make the same distinction.

## Verified

- `npm run typecheck`
- `npm test`
- `npm run test:unit`
- `npm run test:integration`
- `npm run build`
- `npm run pack`

## Security assumptions and limitations

- The budget switch controls optional OpenAI spending only; it is not permission to bypass fixed resource ceilings.
- The next package, Milestone 6.2, will add explicit request timeouts and bounded OpenAI response reads. Existing cancellation propagation and Python/FFmpeg process limits remain in place from Milestone 5.

## Next

Milestone 6.2 will tighten cancellation and bounded I/O around cloud requests and enrichment intermediates.
