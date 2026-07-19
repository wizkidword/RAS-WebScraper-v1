# Milestone 10.2A - Session and schedule renderer state

## What changed

The renderer's session and scheduling state now lives in `src/renderer/hooks/use-session-schedule-state.ts` instead of the main app shell.

It owns:

- saved Chrome-session profiles and the login-window state;
- session-health checks and editable health-check fields;
- saved schedules, schedule-health snapshots, and schedule-editor state;
- startup loading and scraper-event updates for those resources; and
- all session and schedule actions used by the existing controls and sidebar.

## Compatibility

The existing login panel and schedule sidebar still receive the same values, setters, and action handlers. Legacy schedules are still normalized to the app-open execution mode, health refreshes occur after session or schedule updates, and the same status messages are shown.

## Tests

New unit coverage verifies immutable weekday toggling and legacy schedule execution-mode normalization.

## Next

The next Milestone 10.2 package can move the run-history and timeline state into a separate renderer domain.
