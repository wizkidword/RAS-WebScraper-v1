# Milestone 1 IPC boundary

Milestone 1.5–1.7 replaces the renderer's arbitrary path APIs with trusted run and artifact capabilities.

| Renderer capability | Main-process decision |
| --- | --- |
| `getRunManifest(runId)` | Loads the persisted run, then its owned manifest. |
| `getRunReportBundle(runId)` / `exportRunReport(runId)` | Uses the persisted output root; no renderer path is accepted. |
| `readRunArtifact(runId, artifactId)` | Resolves only a declared run artifact after canonical-path containment and text-type checks. |
| `openRunArtifact(runId, artifactId)` | Opens only an explicit safe file type; otherwise the UI can reveal its folder. |
| `revealRunArtifact(runId, artifactId)` | Reveals a resolved artifact or owned output folder without accepting a path. |

Every registered IPC handler now verifies that the request comes from the active approved renderer frame, and normalizes unexpected errors before returning them to the UI. Runtime validation covers identifiers, URLs, scrape limits, schedules, session requests, and optional text fields.

At the time this follow-up was written, the renderer still used `file:` URLs for image previews from already-loaded run manifests. That deferred presentation path was completed in Milestone 7.3: previews now use the main-process-controlled `ras-artifact:` protocol. It does not restore a renderer-controlled filesystem IPC capability.

Verification for this milestone: `npm run typecheck`, `npm test` (21 tests), and `npm run build` all pass.
