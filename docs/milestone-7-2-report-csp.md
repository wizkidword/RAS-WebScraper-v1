# Milestone 7.2 — Static report Content Security Policy

## Completed

- Added a restrictive Content Security Policy meta tag to both generated HTML reports.
- Overview reports allow no images, scripts, remote connections, media, plugins, forms, or other subresources. Their inline stylesheet is the only permitted resource type.
- Media reports retain that policy while allowing image previews only from local `file:` paths saved by the run.
- The generated policy does not permit `http:` or `https:` resources, so opening a report cannot load remote scripts or make network requests.

## Verification

- Unit coverage verifies the overview report blocks scripts, connections, and images, and that the media report permits only local file images.
- The normal type-check, test, and production-build checks are run for the milestone before handoff.

## Next

Milestone 7.3 will replace renderer-level `file://` loading with a main-process-controlled protocol.
