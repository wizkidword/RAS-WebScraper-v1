import type { Dispatch, SetStateAction } from "react";
import type { ScheduleHealthReport, ScheduledJob, StoredRun } from "../../shared/types";
import {
  formatLogLevel,
  formatRunStatus,
  formatRunTrigger,
  formatScheduleExecutionMode,
  formatScheduleStatus,
  formatTimestamp,
  scheduleExecutionOptions,
  summarizeRunOutcome,
  weekdayOptions,
  type SaveSchedulePayload
} from "../app-shell-support";

type LogEntry = {
  id: string;
  level: string;
  message: string;
  timestamp: string;
};

interface AppSidebarProps {
  schedules: ScheduledJob[];
  scheduleDraft: SaveSchedulePayload;
  setScheduleDraft: Dispatch<SetStateAction<SaveSchedulePayload>>;
  toggleWeekday: (value: number) => void;
  saveSchedule: () => Promise<void>;
  resetScheduleEditor: () => void;
  scheduleRunLookup: Map<string, StoredRun[]>;
  scheduleHealthLookup: Map<string, ScheduleHealthReport>;
  refreshScheduleHealth: () => Promise<void>;
  isScheduleHealthLoading: boolean;
  editSchedule: (schedule: ScheduledJob) => void;
  runScheduleNow: (schedule: ScheduledJob) => Promise<void>;
  toggleScheduleEnabled: (schedule: ScheduledJob) => Promise<void>;
  deleteSchedule: (schedule: ScheduledJob) => Promise<void>;
  latestCaptureStatusLabel: string;
  currentPageTarget: string | null;
  hasDesktopAPI: boolean;
  openCurrentPageExternally: () => Promise<void>;
  latestScreenshotUrl: string | undefined;
  logs: LogEntry[];
  releaseNotesContent: string | null;
  releaseNotesPreview: string | null;
  openReleaseNotes: () => Promise<void>;
}

export function AppSidebar({
  schedules,
  scheduleDraft,
  setScheduleDraft,
  toggleWeekday,
  saveSchedule,
  resetScheduleEditor,
  scheduleRunLookup,
  scheduleHealthLookup,
  refreshScheduleHealth,
  isScheduleHealthLoading,
  editSchedule,
  runScheduleNow,
  toggleScheduleEnabled,
  deleteSchedule,
  latestCaptureStatusLabel,
  currentPageTarget,
  hasDesktopAPI,
  openCurrentPageExternally,
  latestScreenshotUrl,
  logs,
  releaseNotesContent,
  releaseNotesPreview,
  openReleaseNotes
}: AppSidebarProps) {
  return (
    <aside className="right-pane">
      <section className="section-block section-block-secondary">
        <div className="section-heading">
          <h2>Jobs</h2>
          <span>{schedules.length} saved</span>
        </div>

        <p className="section-note">
          Save the current setup only when you want repeat runs. App-open timers need this app open. Windows background
          tasks register in Task Scheduler.
        </p>

        <div className="draft-callout">
          <strong>{scheduleDraft.id ? "Editing saved job" : "Draft only"}</strong>
          <p>
            {scheduleDraft.id
              ? "Changes here will update the selected saved job when you save."
              : "The fields below are not a saved job yet. Save this draft to make it appear in the saved jobs list."}
          </p>
        </div>

        <div className="form-cluster">
          <div className="subsection-heading">
            <strong>Draft editor</strong>
            <span>
              {scheduleDraft.executionMode === "windows-task" ? "Task Scheduler" : "App-open timer"} • {scheduleDraft.frequency}
            </span>
          </div>

          <div className="inline-grid">
            <label>
              <span>Schedule name</span>
              <input value={scheduleDraft.name} onChange={(event) => setScheduleDraft((current) => ({ ...current, name: event.target.value }))} />
            </label>
            <label>
              <span>Frequency</span>
              <select
                value={scheduleDraft.frequency}
                onChange={(event) =>
                  setScheduleDraft((current) => ({
                    ...current,
                    frequency: event.target.value as ScheduledJob["frequency"]
                  }))
                }
              >
                <option value="hourly">Hourly</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
              </select>
            </label>
          </div>

          <div className="mode-grid">
            {scheduleExecutionOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className={scheduleDraft.executionMode === option.value ? "mode-button active" : "mode-button"}
                onClick={() =>
                  setScheduleDraft((current) => ({
                    ...current,
                    executionMode: option.value
                  }))
                }
              >
                <strong>{option.label}</strong>
                <span>{option.description}</span>
              </button>
            ))}
          </div>

          {scheduleDraft.frequency === "hourly" ? (
            <label>
              <span>Every N hours</span>
              <input
                type="number"
                min={1}
                max={24}
                value={scheduleDraft.intervalHours ?? 4}
                onChange={(event) =>
                  setScheduleDraft((current) => ({
                    ...current,
                    intervalHours: Number(event.target.value) || 1
                  }))
                }
              />
            </label>
          ) : (
            <label>
              <span>Time of day</span>
              <input
                type="time"
                value={scheduleDraft.timeOfDay ?? "09:00"}
                onChange={(event) =>
                  setScheduleDraft((current) => ({
                    ...current,
                    timeOfDay: event.target.value
                  }))
                }
              />
            </label>
          )}

          {scheduleDraft.frequency === "weekly" ? (
            <div className="toggle-grid">
              {weekdayOptions.map((day) => (
                <button
                  key={day.value}
                  type="button"
                  className={(scheduleDraft.weekdays ?? []).includes(day.value) ? "toggle-chip active" : "toggle-chip"}
                  onClick={() => toggleWeekday(day.value)}
                >
                  {day.label}
                </button>
              ))}
            </div>
          ) : null}

          <div className="action-row">
            <button type="button" className="primary-button" onClick={() => void saveSchedule()}>
              {scheduleDraft.id ? "Update schedule from current config" : "Save schedule from current config"}
            </button>
            <button type="button" className="secondary-button" onClick={resetScheduleEditor}>
              {scheduleDraft.id ? "Create new schedule" : "Reset draft"}
            </button>
            <button
              type="button"
              className={scheduleDraft.enabled ? "rule-pill active" : "rule-pill"}
              onClick={() => setScheduleDraft((current) => ({ ...current, enabled: !current.enabled }))}
            >
              {scheduleDraft.enabled ? "Enabled" : "Disabled"}
            </button>
          </div>
        </div>

        <div className="form-cluster">
          <div className="subsection-heading">
            <strong>Saved jobs</strong>
            <div className="subsection-actions">
              <span>{schedules.length === 0 ? "none yet" : `${schedules.length} saved`}</span>
              <button type="button" className="mini-button" onClick={() => void refreshScheduleHealth()} disabled={isScheduleHealthLoading}>
                {isScheduleHealthLoading ? "Checking…" : "Refresh health"}
              </button>
            </div>
          </div>

          <div className="run-list">
            {schedules.length === 0 ? (
              <p className="empty-copy">
                No saved jobs yet. Save the draft above to add a repeat run here with its next run time and execution mode.
              </p>
            ) : (
              schedules.map((schedule) => {
                const scheduleRuns = scheduleRunLookup.get(schedule.id) ?? [];
                const lastRun = scheduleRuns[0];
                const health = scheduleHealthLookup.get(schedule.id);

                return (
                  <article key={schedule.id} className="run-item schedule-item">
                    <div className="schedule-card-header">
                      <div>
                        <strong>{schedule.name}</strong>
                        <p>{schedule.runConfig.startUrl}</p>
                      </div>
                      <div className="feed-meta">
                        <span>{formatScheduleStatus(schedule)}</span>
                        <span>{formatScheduleExecutionMode(schedule.executionMode)}</span>
                        <span>{schedule.frequency.charAt(0).toUpperCase() + schedule.frequency.slice(1)}</span>
                      </div>
                    </div>
                    <div className="schedule-card-copy">
                      <p>{summarizeRunOutcome(lastRun)}</p>
                      <div className="run-summary-strip">
                        <span>{schedule.lastRunAt ? `Started ${formatTimestamp(schedule.lastRunAt)}` : "Started --"}</span>
                        <span>{schedule.lastSuccessfulRunAt ? `Success ${formatTimestamp(schedule.lastSuccessfulRunAt)}` : "Success --"}</span>
                        <span>{schedule.nextRunAt ? `Next ${formatTimestamp(schedule.nextRunAt)}` : "Paused"}</span>
                        <span>
                          {schedule.lastAttempt
                            ? `Attempt ${schedule.lastAttempt.status} (${schedule.lastAttempt.source === "windows-task" ? "Windows Task" : "UI"})`
                            : "Attempt --"}
                        </span>
                      </div>
                    </div>
                    <div className="schedule-health-grid">
                      <div className="schedule-health-card">
                        <span>Last attempt</span>
                        <strong>{schedule.lastAttempt ? `${schedule.lastAttempt.status} · ${formatTimestamp(schedule.lastAttempt.startedAt)}` : "No attempt yet"}</strong>
                      </div>
                      <div className="schedule-health-card">
                        <span>Last success</span>
                        <strong>{schedule.lastSuccessfulRunAt ? formatTimestamp(schedule.lastSuccessfulRunAt) : "No success yet"}</strong>
                      </div>
                      <div className={schedule.lastFailureAt ? "schedule-health-card schedule-health-card-problem" : "schedule-health-card"}>
                        <span>Last failure</span>
                        <strong>{schedule.lastFailureAt ? formatTimestamp(schedule.lastFailureAt) : "None recorded"}</strong>
                      </div>
                      <div className="schedule-health-card">
                        <span>Active run</span>
                        <strong>{health?.activeRunId ?? "None"}</strong>
                      </div>
                      <div className={`schedule-health-card schedule-health-card-${health?.windowsTask.status ?? "unknown"}`}>
                        <span>Windows task</span>
                        <strong>{health ? health.windowsTask.status.replace(/-/g, " ") : "Checking"}</strong>
                        <p>{health?.windowsTask.summary ?? "Reading task registration health."}{health?.windowsTask.taskState ? ` State: ${health.windowsTask.taskState}.` : ""}</p>
                      </div>
                      <div className={`schedule-health-card schedule-health-card-${health?.session.status ?? "unknown"}`}>
                        <span>Saved session</span>
                        <strong>{health ? health.session.status.replace(/-/g, " ") : "Checking"}</strong>
                        <p>{health?.session.summary ?? "Reading saved-session health."}</p>
                      </div>
                    </div>
                    {schedule.lastFailureReason ? <p className="schedule-failure-reason">Last failure: {schedule.lastFailureReason}</p> : null}
                    <div className="schedule-actions">
                      <button type="button" className="mini-button" onClick={() => editSchedule(schedule)}>
                        Edit
                      </button>
                      <button type="button" className="mini-button" onClick={() => void runScheduleNow(schedule)}>
                        Run now
                      </button>
                      <button type="button" className="mini-button" onClick={() => void toggleScheduleEnabled(schedule)}>
                        {schedule.enabled ? "Pause" : "Enable"}
                      </button>
                      <button type="button" className="mini-button" onClick={() => void deleteSchedule(schedule)}>
                        Delete
                      </button>
                    </div>
                    {scheduleRuns.length > 0 ? (
                      <div className="schedule-history">
                        {scheduleRuns.slice(0, 3).map((run) => (
                          <div key={run.id} className="schedule-history-row">
                            <span>{formatRunTrigger(run.trigger)}</span>
                            <span>{formatRunStatus(run.status)}</span>
                            <span>{formatTimestamp(run.startedAt)}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </article>
                );
              })
            )}
          </div>
        </div>
      </section>

      <section className="section-block preview-block">
        <div className="section-heading">
          <h2>Latest capture</h2>
          <span>{latestCaptureStatusLabel}</span>
        </div>
        <p className="section-note">Chrome remains the active scraper browser. This panel shows the latest saved screenshot instead of rendering untrusted sites in-app.</p>

        <div className="preview-toolbar">
          <div className="feed-meta">
            <span>{currentPageTarget ? "Current page ready" : "No valid page URL yet"}</span>
          </div>
          <div className="run-actions">
            <button type="button" className="mini-button" onClick={() => void openCurrentPageExternally()} disabled={!hasDesktopAPI || !currentPageTarget}>
              Open page
            </button>
          </div>
        </div>

        {latestScreenshotUrl ? (
          <img className="preview-image" src={latestScreenshotUrl} alt="Latest saved page screenshot" />
        ) : (
          <div className="preview-placeholder">The separate Chrome window is the live browser. Saved screenshots appear here after capture.</div>
        )}
      </section>

      <section className="section-block section-block-secondary">
        <div className="section-heading">
          <h2>Session log</h2>
          <span>{logs.length}</span>
        </div>
        <p className="section-note">Recent driver events, session reuse, pagination actions, and save results.</p>
        <div className="log-list">
          {logs.length === 0 ? (
            <p className="empty-copy">No log entries yet. They appear as soon as a run or session action starts.</p>
          ) : (
            logs.map((log) => (
              <article key={log.id} className={`log-item ${log.level}`}>
                <div className="log-item-header">
                  <strong>{formatLogLevel(log.level)}</strong>
                  <span>{formatTimestamp(log.timestamp)}</span>
                </div>
                <p>{log.message}</p>
              </article>
            ))
          )}
        </div>
      </section>

      <section className="section-block section-block-secondary">
        <div className="section-heading">
          <h2>Full release notes</h2>
          <span>{releaseNotesContent ? "Loaded" : "Waiting"}</span>
        </div>
        <p className="section-note">Latest progress, fixes, and acceptance milestones from this build are mirrored here.</p>
        {releaseNotesPreview ? (
          <pre className="release-notes-preview">{releaseNotesPreview}</pre>
        ) : (
          <p className="empty-copy">Release notes will appear here when the desktop app can read `RELEASE_NOTES.md`.</p>
        )}
        <div className="run-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={!releaseNotesContent}
            onClick={() => void openReleaseNotes()}
          >
            Open file
          </button>
        </div>
      </section>
    </aside>
  );
}
