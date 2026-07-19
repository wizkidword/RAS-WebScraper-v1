# Milestone 8.6 - Advanced URL rules

## What changed

- Added optional page URL rules for path-prefix includes/excludes, regular-expression includes/excludes, and query-parameter retention/removal.
- Rules are validated in both the desktop form and the main-process start boundary. Invalid paths, parameter patterns, and regular expressions stop a run before Chrome opens.
- URLs are normalized before they enter the page queue. This makes query rules part of deduplication and checkpoint identity rather than a display-only filter.
- Exclusions always win. When one or more include rules exist, a discovered page must match at least one of them. Path prefixes match complete path segments, so `/articles` does not also match `/articles-old`.
- A retention list keeps only the named query parameters; removal rules then take priority. Names support exact matching and a terminal `*` wildcard, such as `session_*`.
- Asset download URLs are deliberately not rewritten by page query rules, preventing accidental breakage of signed or authenticated asset links.
- Live progress and saved manifests show the number of discovered page URLs skipped by each applicable include/exclude rule, with a few sample URLs retained in the manifest.

## Safety and compatibility

- Expressions are bounded in length and compiled during validation. They are evaluated only against bounded HTTP(S) page URLs.
- Existing saved configurations without `urlRules` load as an empty rule set, preserving prior crawl behavior.
- No database migration is required.

## Tests

- Unit tests cover deterministic include/exclude precedence, path-boundary matching, query retention/removal, malformed expressions, invalid parameter names, and IPC-boundary validation.
