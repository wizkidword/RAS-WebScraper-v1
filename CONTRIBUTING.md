# Contributing to RAS WebScraper

Thanks for helping improve RAS WebScraper. Please keep changes focused, tested, and safe for desktop users.

## Development setup

Requirements:

- Windows 10 or 11
- Node.js 22.12 or newer
- Google Chrome

```powershell
git clone https://github.com/wizkidword/RAS-WebScraper-v1.git
cd RAS-WebScraper-v1
npm ci
npm run dev
```

Use `.env.example` as the starting point for optional local configuration. Never commit `.env`, `.env.local`, API keys, cookies, browser profiles, output data, generated releases, or test captures.

## Before opening a pull request

Run the checks that cover the area you changed:

```powershell
npm run typecheck
npm test
npm audit --audit-level=high
npm run package:preflight
```

For a packaging-related change, also run:

```powershell
npm run pack
```

Use `npm run dist:win` only when you need installer artifacts. It is an unsigned developer build; production signing is handled by the protected release workflow.

## Change guidelines

- Preserve the Electron trust boundary: validate IPC input in the main process and do not weaken renderer isolation or content-security controls.
- Keep crawls user-directed, bounded, and explainable. Do not add a bypass for target policy, robots decisions, public-network checks, or fixed safety limits.
- Keep cloud enrichment opt-in. Do not log or persist credentials, raw secret material, or sensitive browser-session content.
- Add or update tests for behavior changes. Update docs and shared types when a user-facing contract changes.
- Keep dependencies purposeful; explain a new dependency in the pull request.

## Reporting bugs and requesting features

Use GitHub Issues for reproducible bugs and focused feature proposals. Include the app version, Windows version, the smallest safe reproduction, expected behavior, and actual behavior. Remove credentials, cookies, private URLs, and captured personal data before posting.

Security-sensitive reports belong in the [security policy](./SECURITY.md), not a public issue.
