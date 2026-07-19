# Milestone 10.3 - Runtime dependencies and package preflight

## What changed

- Added `scripts/requirements-local-enrichment.txt` with pinned direct dependencies for local OCR and transcription.
- Added an explicit local-runtime contract: CPython 3.9 through 3.12, `faster-whisper` 1.2.1, and `rapidocr-onnxruntime` 1.4.4.
- Strengthened run preflight to verify the compatible Python version, the exact packages selected by the active enrichment options, and a working FFmpeg when video work needs it.
- Added `npm run package:preflight`, which validates the lockfile and required production resources before every `pack`, `dist`, or `dist:win` command.
- Changed Electron Builder resources so releases contain only `local_enrich.py` and its requirements file from `scripts/`; developer QA scripts are excluded.

## Compatibility

Python and FFmpeg remain optional unless the selected enrichment options need them. A missing or mismatched local runtime blocks a local-only run. It is a warning, rather than a block, only when an enabled and configured OpenAI fallback can perform the requested work.

## Tests

Unit coverage verifies the supported Python range, required-package selection, requirements-file alignment, ready local-runtime checks, unsupported Python handling, and fallback warning behavior.

## Next

The next milestone adds continuous integration, including a Windows job for packaging-related verification.
