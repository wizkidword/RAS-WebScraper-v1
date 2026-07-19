# Milestone 7.4 — Safe artifact open and reveal actions

## Completed

- Kept all open and reveal requests identifier-based: the renderer supplies a run ID and known artifact ID, and the main process resolves the canonical path inside the run output directory.
- Replaced the broad extension-only open rule with an explicit extension and MIME policy for inert text/data files, images, PDFs, and common audio/video formats.
- Unknown file types, including generated HTML reports, are not opened directly. The existing UI fallback reveals their containing folder instead.
- Folder reveal now opens the folder itself; file reveal selects the known file in its containing folder.
- Shell actions now fail closed if Electron reports an error or throws unexpectedly.

## Verification

- Added coverage for supported and blocked direct-open types.
- Added an integration fixture for artifact paths containing spaces, `%`, `#`, and Unicode characters.
- The normal type-check, full test suite, production build, and Electron package build are run before handoff.

## Milestone 7 status

Milestone 7 is complete: CSV exports are spreadsheet-safe, generated reports are CSP-restricted, renderer previews use the controlled artifact protocol, and artifact shell actions remain main-process-controlled.
