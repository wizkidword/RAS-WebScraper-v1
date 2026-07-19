# Security policy

## Supported versions

Security fixes are applied to the current `main` branch and the latest `0.1.x` release line.

## Reporting a vulnerability

Please do **not** publish security vulnerabilities, private URLs, credentials, session data, or proof-of-concept exploit details in a public GitHub issue.

Use this repository's private vulnerability-reporting channel in GitHub Security to submit a report. Include:

- a concise description of the impact;
- affected version or commit;
- safe reproduction steps;
- proof-of-concept material with secrets and private targets removed; and
- any suggested mitigation, if known.

You can expect acknowledgement and triage before public disclosure. When a report is confirmed, the fix and disclosure timing will be coordinated through the private advisory.

## Security design priorities

- Electron renderer isolation, validated IPC boundaries, and restrictive artifact/report content policies.
- Target, network, robots, URL, downloader, resource, and concurrency checks before and during crawling.
- Dedicated local browser profiles and health checks for authenticated sessions.
- Opt-in cloud enrichment with origin restrictions and credential-like text redaction.
- No credentials, browser data, release certificates, or user-generated crawl output in source control.

For general setup help or non-security bugs, use [GitHub Issues](https://github.com/wizkidword/RAS-WebScraper-v1/issues).
