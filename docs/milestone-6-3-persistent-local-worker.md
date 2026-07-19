# Milestone 6.3 — Persistent local enrichment worker

## Completed

- Replaced one-process-per-item local enrichment with a single supervised Python worker.
- Added newline-delimited JSON requests and responses, with one serialized job at a time.
- Kept OCR and Whisper models lazy-loaded and resident after their first use.
- Bounded each worker job by the run's remaining duration, the configured child-process timeout, and the configured child-process output limit.
- Made cancellation, timeout, malformed protocol output, and worker crashes terminate the current worker so the next local job starts with a clean process.
- Added a graceful worker shutdown path for application exit and Windows Task Scheduler headless completion.

## Verified

- `npm run typecheck`
- `npm test`
- `npm run test:unit`
- `npm run test:integration`
- `npm run build`
- `npm run pack`

## Security assumptions and limitations

- Worker input paths originate from locally saved scrape artifacts and remain behind the existing enrichment input-size checks.
- The worker runs only the three fixed modes (`ocr`, `transcribe`, and `summarize`); it is not a general command runner or plugin mechanism.
- Cancelling an in-flight model operation intentionally restarts the worker because Python model libraries do not provide safe per-request interruption.

## Next

Milestone 6.4 will record requested and actual provider provenance, fallbacks, model/tool details, input hashes, timing, and failure reasons for each enrichment output.
