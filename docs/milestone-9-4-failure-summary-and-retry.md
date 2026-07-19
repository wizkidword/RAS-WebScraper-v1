# Milestone 9.4 - Failure summary and targeted retry

## What changed

- Each run manifest now records actionable page, asset, and run-wide failures as they happen.
- Failures are grouped into navigation, URL/network policy, robots, authentication, asset download, size/resource limit, extraction, enrichment, persistence, cancellation, and other causes.
- Run details show the category counts, explain whether a target is retryable, and can reveal only failed targets.
- The artifact browser also has a `Failed only` asset filter.
- `Retry failed targets` starts a new, clearly marked retry run that uses the saved configuration and trusted failure records from the selected run.
  - It revisits only failed pages and the source pages needed for failed assets.
  - It does not rediscover links or expand the original completed crawl.
  - It remains subject to the same URL rules, robots settings, limits, session checks, and cancellation controls.
- Older manifests remain useful: failed asset records are shown as inferred failures even though they predate the new durable failure list.

## Durability and safety

- Failure records are written through the existing crawl checkpoint path and included in both the working and immutable per-run manifests.
- Database schema version 5 adds a bounded JSON failure payload to each checkpoint. Existing checkpoints load with an empty list.
- The retry IPC command accepts only a run ID. The main process reads the original manifest and derives the target URLs itself; renderer content cannot submit arbitrary retry URLs.
- Policy, robots, resource-limit, cancellation, persistence, and run-wide failures are intentionally not offered for targeted retry because repeating them would not safely fix the underlying condition.

## Tests

- Unit tests cover failure classification, retryability, targeted retry plan construction, and compatibility with legacy failed-asset manifests.
- The existing checkpoint/database integration coverage verifies that schema migrations and durable checkpoint writes continue to work.
