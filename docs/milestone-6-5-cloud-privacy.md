# Milestone 6.5 — Cloud enrichment privacy boundary

## Completed

- Added a saved cloud-enrichment policy to every scrape job and schedule.
- Cloud enrichment now requires a separate, explicit approval; selecting OpenAI as a provider is not sufficient.
- Selecting a different saved login session resets that approval to off, so authenticated browser profiles do not silently enable cloud processing.
- Added an optional exact source-origin allowlist. When it contains origins, content from any other origin is blocked before an OpenAI request is created.
- Added text redaction before cloud page-summary requests and before enrichment error details enter the run log or provenance record.

## Redaction behavior

- Sensitive query parameters, URL user info, authorization headers, cookies, bearer tokens, and OpenAI-style API keys are always removed from text sent to the cloud or written through enrichment logs.
- A user can additionally redact every query-value and opt into built-in email-address, phone-number, and payment-card patterns.
- The settings use only predefined pattern names, not user-entered secret values, so the saved job configuration does not become a secret store.
- OpenAI requests explicitly omit credentials. Browser session cookies and authorization state live only in the Chrome profile and are never attached to cloud API requests.
- Image and audio inputs are opaque binary data, so they cannot be safely text-redacted. They remain behind the same explicit approval and optional source-origin restriction.

## Verification

- Added tests for default-deny consent, exact origin matching, sensitive query/header redaction, and optional personal-data redaction.
- Added a backwards-compatibility test proving older saved schedules receive the default-deny cloud policy.

## Next

Milestone 6.6 will make cloud-cost estimates explicitly stale after their pricing verification date instead of presenting old pricing as current.
