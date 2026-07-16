import type { Dispatch, RefObject, SetStateAction } from "react";
import type { ScheduledJob, StoredRun } from "../../shared/types";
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
  type EmbeddedPreviewState,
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
  editSchedule: (schedule: ScheduledJob) => void;
  runScheduleNow: (schedule: ScheduledJob) => Promise<void>;
  toggleScheduleEnabled: (schedule: ScheduledJob) => Promise<void>;
  deleteSchedule: (schedule: ScheduledJob) => Promise<void>;
  embeddedPreviewStatusLabel: string;
  embeddedPreviewState: EmbeddedPreviewState;
  embeddedPreviewError: string | null;
  embeddedPreviewTarget: string | null;
  hasDesktopAPI: boolean;
  reloadEmbeddedPreview: () => void;
  openEmbeddedPreviewExternally: () => Promise<void>;
  latestScreenshot: string | undefined;
  embeddedPreviewRef: RefObject<HTMLElement | null>;
  browserDisplayMode: "embedded-preview" | "separate-window";
  logs: LogEntry[];
  releaseNotesContent: string | null;
  releaseNotesPreview: string | null;
  releaseNotesPath: string | null;
  openArtifactPath: (targetPath: string | undefined, successMessage: string, failureMessage: string) => Promise<void>;
}

export function AppSidebar({
  schedules,
  scheduleDraft,
  setScheduleDraft,
  toggleWeekday,
  saveSchedule,
  resetScheduleEditor,
  scheduleRunLookup,
  editSchedule,
  runScheduleNow,
  toggleScheduleEnabled,
  deleteSchedule,
  embeddedPreviewStatusLabel,
  embeddedPreviewState,
  embeddedPreviewError,
  embeddedPreviewTarget,
  hasDesktopAPI,
  reloadEmbeddedPreview,
  openEmbeddedPreviewExternally,
  latestScreenshot,
  embeddedPreviewRef,
  browserDisplayMode,
  logs,
  releaseNotesContent,
  releaseNotesPreview,
  releaseNotesPath,
  openArtifactPath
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
            <span>{schedules.length === 0 ? "none yet" : `${schedules.length} saved`}</span>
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
                        <span>{schedule.lastRunAt ? `Last ${formatTimestamp(schedule.lastRunAt)}` : "Last --"}</span>
                        <span>{schedule.nextRunAt ? `Next ${formatTimestamp(schedule.nextRunAt)}` : "Paused"}</span>
                      </div>
                    </div>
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
          <span>{embeddedPreviewStatusLabel}</span>
        </div>
        <p className="section-note">
          {browserDisplayMode === "embedded-preview"
            ? embeddedPreviewState === "error"
              ? embeddedPreviewError ?? "The embedded preview had trouble loading, so this panel can fall back to saved screenshots."
              : "The in-app view follows the current page while Chrome does the scraping."
            : "Chrome stays in front while this panel keeps the latest saved screenshot."}
        </p>

        {browserDisplayMode === "embedded-preview" ? (
          <div className="preview-toolbar">
            <div className="feed-meta">
              <span>{embeddedPreviewTarget ? "Preview target ready" : "No preview URL yet"}</span>
              <span>
                {embeddedPreviewState === "ready"
                  ? "Webview connected"
                  : embeddedPreviewState === "loading"
                    ? "Connecting"
                    : embeddedPreviewState === "error"
                      ? "Using fallback when available"
                      : "Waiting"}
              </span>
            </div>
            <div className="run-actions">
              <button type="button" className="mini-button" onClick={reloadEmbeddedPreview} disabled={!hasDesktopAPI || !embeddedPreviewTarget}>
                Refresh preview
              </button>
              <button type="button" className="mini-button" onClick={() => void openEmbeddedPreviewExternally()} disabled={!embeddedPreviewTarget}>
                Open page
              </button>
            </div>
          </div>
        ) : null}

        {hasDesktopAPI && browserDisplayMode === "embedded-preview" && embeddedPreviewTarget && embeddedPreviewState !== "error" ? (
          <div className="embedded-preview-shell">
            <div className="embedded-preview-note">
              <span>Previewing</span>
              <strong>{embeddedPreviewTarget}</strong>
              <p>
                {embeddedPreviewState === "ready"
                  ? "The in-app view is following the current page while Selenium Chrome remains the active scraper browser."
                  : "The preview is catching up to the current page. If a site blocks embedding, use Open page or the saved screenshot fallback."}
              </p>
            </div>
            <webview ref={embeddedPreviewRef} className="preview-webview" src={embeddedPreviewTarget} />
          </div>
        ) : latestScreenshot ? (
          <div className="embedded-fallback-shell">
            {browserDisplayMode === "embedded-preview" ? (
              <div className="embedded-preview-note">
                <span>Screenshot fallback</span>
                <strong>{embeddedPreviewTarget ?? "Waiting for a previewable page"}</strong>
                <p>{embeddedPreviewError ?? "A saved screenshot is shown here until the embedded preview is ready again."}</p>
              </div>
            ) : null}
            <img className="preview-image" src={`file://${latestScreenshot}`} alt="Latest page screenshot" />
          </div>
        ) : (
          <div className="preview-placeholder">
            {browserDisplayMode === "embedded-preview"
              ? embeddedPreviewError ?? "Open the desktop app to use the embedded preview. Until then, saved screenshots appear here."
              : "The separate Chrome window is the live browser. Saved screenshots appear here."}
          </div>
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
            disabled={!releaseNotesPath}
            onClick={() => void openArtifactPath(releaseNotesPath ?? "", "Opened release notes.", "Unable to open release notes.")}
          >
            Open file
          </button>
        </div>
      </section>
    </aside>
  );
}
