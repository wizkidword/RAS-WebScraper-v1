# Milestone 9.3 - Schedule health view

## What changed

- Saved-job cards now present a compact health view rather than making users reconstruct status from the run list.
- Each card shows its last attempt, last success, last failure, last failure reason, active run ID, and next planned run.
- Failure details now persist independently from later successful runs, so a later success does not erase the last useful diagnosis.
- Windows-background schedules inspect their real Task Scheduler registration on demand. The view distinguishes:
  - registered and matching the current app launch path;
  - missing;
  - registered but stale because the executable, arguments, or working directory changed;
  - unavailable or uninspectable.
- The health view also reports whether the schedule's required saved session is Healthy, Expired, Unknown, missing, or not required.
- A `Refresh health` action rechecks task registration and session status without changing the schedule or launching Chrome.

## Safety and compatibility

- Task inspection is read-only. It does not create, alter, run, or delete a Windows scheduled task.
- The report does not include cookie data, session contents, or secrets.
- Existing schedule records load with empty last-failure fields; no database migration is needed.
- Paused jobs and app-open timers correctly show that a Windows background task is not required instead of appearing broken.

## Tests

- Unit tests cover durable rejected/failed attempt details plus registered, missing, stale-launch-path, and not-required Windows task health states.
