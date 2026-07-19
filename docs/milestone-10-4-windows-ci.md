# Milestone 10.4 - Windows continuous integration

## What changed

Added `.github/workflows/windows-ci.yml`, which runs on pushes to `main`, pull requests, and manual dispatches.

The Windows job performs a clean `npm ci` install, then verifies:

- dependency security with `npm audit --audit-level=high`;
- package inputs and resource boundaries;
- TypeScript checks;
- unit tests and integration fixture tests;
- production renderer and main-process builds; and
- an unpacked Windows Electron package with only its intended runtime Python resources.

The dependency lock was also remediated before enabling the audit gate. It now installs with zero known audit findings, including patched `tmp` and `ws` transitive dependencies.

## Compatibility

The workflow uses Node.js 22.12.0, which meets the current `@electron/rebuild` runtime requirement. It creates no release artifact and does not require Python, FFmpeg, credentials, or signing material.

## Next

The remaining roadmap item is signed Windows release preparation, which requires release credentials and certificate authority from the repository owner.
