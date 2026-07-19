# Milestone 10.5 - Signed Windows release process

## Purpose

This repository has two deliberately separate Windows packaging paths:

- `npm run dist:win` is the ordinary developer packaging command. It remains unsigned so it can be run locally without production credentials.
- `npm run release:win` is the production release command. It enables executable signing, requires signing credentials, and fails before building if they are missing.

The release workflow creates a **draft** GitHub release only. It does not publish a release automatically and it does not add an in-app auto-update delivery mechanism.

## One-time repository setup

Create a protected GitHub environment named `production`, and add these environment secrets there:

| Secret | Purpose |
| --- | --- |
| `WIN_CSC_LINK` | Base64-encoded Windows code-signing PFX certificate. |
| `WIN_CSC_KEY_PASSWORD` | Password for that PFX certificate. |

Use a currently valid code-signing certificate. Store only the secret names in repository files; never commit the certificate, password, decoded PFX, or a `.env` file containing either value. If the base64 certificate approaches the Windows environment-variable limit, follow Electron Builder's certificate-chain guidance and omit the unneeded chain from the PFX.

Protect the `production` environment with the required release approvers. That keeps signing credentials unavailable to ordinary pull-request and CI runs.

## Creating a signed release

1. Confirm the Windows CI workflow is green.
2. Set `package.json` to the intended release version and commit it through the normal review process.
3. Create and push the exact matching tag. For example, package version `0.1.0` requires tag `v0.1.0`.
4. Approve the protected `production` environment when GitHub requests it.
5. The signed release workflow runs a clean install, audit, tests, package preflight, signing preflight, signed build, checksum generation, and signature/checksum validation.
6. Review the generated draft release and `SHA256SUMS.txt`, then manually publish the draft when it is ready.

The workflow rejects a malformed tag, a tag that does not exactly match `package.json`, missing signing secrets, an unsigned executable, a bad signature, or changed/missing checksum-covered artifacts.

## Local verification

The following checks can be used after a signed build exists in `release`:

```powershell
npm run release:checksums
npm run release:verify
```

`release:verify` confirms every top-level release `.exe` is listed in `SHA256SUMS.txt`, recomputes its SHA-256 value, and requires a valid Authenticode signature. It is expected to reject the ordinary unsigned output from `npm run dist:win`.

The release checksum and verification commands use PowerShell 7 (`pwsh`), which is provided by the GitHub Windows runner. Install PowerShell 7 before using those commands for local release verification.

To exercise the production build locally, supply the two signing environment variables only in the current secure shell/session and run:

```powershell
$env:RELEASE_TAG = "v0.1.0"
npm run release:win
npm run release:checksums
npm run release:verify
```

Do not paste certificate values into PowerShell history, issue trackers, pull requests, or repository files.
