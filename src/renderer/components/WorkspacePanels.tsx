import { useMemo, useState, type Dispatch, type SetStateAction } from "react";
import type { RunManifest, RunReportBundle, StoredRun } from "../../shared/types";
import { failureSummaryForManifest, formatCrawlFailureCategory, getManifestFailures } from "../../shared/crawl-failures";
import {
  formatCrawlChangeReason,
  formatCrawlChangeSummary,
  type CrawlChangeComparison
} from "../../shared/change-detection";
import {
  formatAssetTypeLabel,
  formatRunDuration,
  formatRunEndedAt,
  formatRunStatus,
  formatRunTrigger,
  formatSignedDelta,
  formatTimestamp,
  manifestPathForRun,
  summarizeRunOutcome,
  timelineFilterOptions,
  timelineSortOptions,
  type CompareDeltaItem,
  type ManifestInspectorMode,
  type TimelineEntry,
  type TimelineFilter,
  type TimelinePreset,
  type TimelineSort
} from "../app-shell-support";

type CompareSummary = CrawlChangeComparison;

type SiteTimelineSummary = {
  runCount: number;
  filteredCount: number;
  newest: StoredRun;
  oldest: StoredRun;
  pageDelta: number;
  assetDelta: number;
};

type ManifestConfigSummary = {
  mode: string;
  domains: string;
  content: string;
  enrichment: string;
  rules: string;
  crawl: string;
  browser: string;
  session: string;
  provider: string;
  budget: string;
};

interface WorkspacePanelsProps {
  hasSavedRuns: boolean;
  selectedRun: StoredRun | null;
  progressRunId?: string;
  isRunManifestLoading: boolean;
  selectedRunManifest: RunManifest | null;
  manifestInspectorMode: ManifestInspectorMode;
  setManifestInspectorMode: Dispatch<SetStateAction<ManifestInspectorMode>>;
  manifestConfigSummary: ManifestConfigSummary | null;
  manifestJson: string | null;
  reportExportRunId: string | null;
  openRunOutput: (run: StoredRun) => Promise<void>;
  openRunManifest: (run: StoredRun) => Promise<void>;
  resumeRun: (run: StoredRun) => Promise<void>;
  retryFailedRun: (run: StoredRun) => Promise<void>;
  retryRunId: string | null;
  exportSelectedRunReport: (run: StoredRun) => Promise<void>;
  isRunReportBundleLoading: boolean;
  selectedRunReportBundle: RunReportBundle | null;
  availableReportFiles: RunReportBundle["files"];
  openRunArtifact: (run: StoredRun, artifactId: string, successMessage: string, failureMessage: string) => Promise<void>;
  siteTimelineSummary: SiteTimelineSummary | null;
  timelineFilter: TimelineFilter;
  setTimelineFilter: Dispatch<SetStateAction<TimelineFilter>>;
  timelineSort: TimelineSort;
  setTimelineSort: Dispatch<SetStateAction<TimelineSort>>;
  timelinePresetName: string;
  setTimelinePresetName: Dispatch<SetStateAction<string>>;
  saveTimelinePreset: () => void;
  timelinePresets: TimelinePreset[];
  activeTimelinePresetId: string | null;
  applyTimelinePreset: (preset: TimelinePreset) => void;
  deleteTimelinePreset: (presetId: string) => void;
  filteredTimelineEntries: TimelineEntry[];
  compareRun: StoredRun | null;
  setSelectedRunId: Dispatch<SetStateAction<string | null>>;
  setCompareRunId: Dispatch<SetStateAction<string>>;
  comparableRuns: StoredRun[];
  isCompareRunManifestLoading: boolean;
  compareRunManifest: RunManifest | null;
  compareDeltaCards: CompareDeltaItem[];
  compareSummary: CompareSummary | null;
}

export function WorkspacePanels({
  hasSavedRuns,
  selectedRun,
  progressRunId,
  isRunManifestLoading,
  selectedRunManifest,
  manifestInspectorMode,
  setManifestInspectorMode,
  manifestConfigSummary,
  manifestJson,
  reportExportRunId,
  openRunOutput,
  openRunManifest,
  resumeRun,
  retryFailedRun,
  retryRunId,
  exportSelectedRunReport,
  isRunReportBundleLoading,
  selectedRunReportBundle,
  availableReportFiles,
  openRunArtifact,
  siteTimelineSummary,
  timelineFilter,
  setTimelineFilter,
  timelineSort,
  setTimelineSort,
  timelinePresetName,
  setTimelinePresetName,
  saveTimelinePreset,
  timelinePresets,
  activeTimelinePresetId,
  applyTimelinePreset,
  deleteTimelinePreset,
  filteredTimelineEntries,
  compareRun,
  setSelectedRunId,
  setCompareRunId,
  comparableRuns,
  isCompareRunManifestLoading,
  compareRunManifest,
  compareDeltaCards,
  compareSummary
}: WorkspacePanelsProps) {
  const [showFailedOnly, setShowFailedOnly] = useState(false);
  const runFailures = useMemo(
    () => selectedRunManifest ? getManifestFailures(selectedRunManifest) : [],
    [selectedRunManifest]
  );
  const failureSummary = useMemo(
    () => selectedRunManifest ? failureSummaryForManifest(selectedRunManifest) : undefined,
    [selectedRunManifest]
  );
  if (!hasSavedRuns) {
    return (
      <section className="section-block workspace-onboarding">
        <div className="section-heading">
          <h2>First run guide</h2>
          <span>Nothing saved yet</span>
        </div>

        <p className="section-note">
          Start one scrape from this app and the run details, run manifest, report files, history, and compare tools will
          appear here automatically.
        </p>

        <div className="workspace-onboarding-grid">
          <div className="path-block">
            <span>1. Point it somewhere real</span>
            <strong>Load a Quick start preset or replace `https://example.com` with the first site you want to test.</strong>
            <p>Keep the page limit small for the first pass so you can check the output quickly.</p>
          </div>
          <div className="path-block">
            <span>2. Pick where files go</span>
            <strong>Choose a save folder before you start.</strong>
            <p>The app will make one site folder with subfolders for text, images, documents, audio, video, and metadata.</p>
          </div>
          <div className="path-block">
            <span>3. Save jobs only when you want reruns</span>
            <strong>The jobs form on the right stays a draft until you save it.</strong>
            <p>Saved jobs show up in the jobs list on the right. Manual runs still appear in recent runs after they start.</p>
          </div>
        </div>

        <div className="workspace-tip-grid">
          <div className="snippet-block">
            <span>Saved login sessions</span>
            <strong>Optional for portals and social sites</strong>
            <p className="empty-copy">Use the saved login session field on the left only when the site needs an account.</p>
          </div>
          <div className="snippet-block">
            <span>What appears here</span>
            <strong>Only app-started runs</strong>
            <p className="empty-copy">External QA harness runs do not populate this workspace. They write reports under `qa-reports` instead.</p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <>
      <section className="section-block run-details-panel">
        <div className="section-heading">
          <h2>Run details</h2>
          <span>{selectedRun ? formatRunStatus(selectedRun.status) : "None selected"}</span>
        </div>

        {!selectedRun ? (
          <p className="empty-copy">Choose a recent run to inspect its trigger, output path, manifest, and latest outcome.</p>
        ) : (
          <>
            <div className="run-details-grid">
              <div>
                <span>Source</span>
                <strong>{selectedRun.scheduleName ? selectedRun.scheduleName : "Manual run"}</strong>
                <p>{selectedRun.startUrl}</p>
              </div>
              <div>
                <span>Trigger</span>
                <strong>{formatRunTrigger(selectedRun.trigger)}</strong>
                <p>{selectedRun.scheduleId ? `Schedule ID ${selectedRun.scheduleId}` : "Started directly from the app."}</p>
              </div>
              <div>
                <span>Started</span>
                <strong>{formatTimestamp(selectedRun.startedAt)}</strong>
                <p>Ended {formatRunEndedAt(selectedRun)}</p>
                <p>{selectedRun.endedAt ? `Took ${formatRunDuration(selectedRun)}` : `${formatRunDuration(selectedRun)} elapsed`}</p>
              </div>
              <div>
                <span>Outcome</span>
                <strong>{formatRunStatus(selectedRun.status)}</strong>
                <p>{summarizeRunOutcome(selectedRun)}</p>
              </div>
            </div>

            <div className="run-details-grid compact">
              <div><span>Pages</span><strong>{selectedRun.counts.pages}</strong></div>
              <div><span>Assets</span><strong>{selectedRun.counts.assets}</strong></div>
              <div><span>Images</span><strong>{selectedRun.counts.images}</strong></div>
              <div><span>Documents</span><strong>{selectedRun.counts.documents}</strong></div>
              <div><span>Audio</span><strong>{selectedRun.counts.audio}</strong></div>
              <div><span>Video</span><strong>{selectedRun.counts.video}</strong></div>
            </div>

            {failureSummary && failureSummary.total > 0 ? (
              <section className="failure-summary-panel">
                <div className="section-heading">
                  <h3>Failure summary</h3>
                  <span>{failureSummary.total} recorded</span>
                </div>
                <p className="section-note">
                  {failureSummary.retryable > 0
                    ? `${failureSummary.retryable} target${failureSummary.retryable === 1 ? " is" : "s are"} safe to retry without rerunning the completed crawl.`
                    : "These failures are not safe to retry until the underlying policy, size, or storage issue is fixed."}
                </p>
                <div className="failure-summary-grid">
                  {failureSummary.groups.map((group) => (
                    <div key={group.category} className="failure-summary-card">
                      <span>{formatCrawlFailureCategory(group.category)}</span>
                      <strong>{group.count}</strong>
                      <p>{group.retryableCount ? `${group.retryableCount} retryable` : "Needs configuration or environment attention"}</p>
                    </div>
                  ))}
                </div>
                <div className="run-actions">
                  <button type="button" className="mini-button" onClick={() => setShowFailedOnly((current) => !current)}>
                    {showFailedOnly ? "Hide failed targets" : "Show failed only"}
                  </button>
                </div>
                {showFailedOnly ? (
                  <div className="failure-list">
                    {runFailures.map((failure) => (
                      <article key={failure.id} className="failure-list-item">
                        <div>
                          <strong>{formatCrawlFailureCategory(failure.category)}</strong>
                          <p>{failure.targetUrl ?? "Run-wide failure"}</p>
                        </div>
                        <div className="feed-meta">
                          <span>{failure.targetType}</span>
                          <span>{failure.retryable ? "retryable" : "fix first"}</span>
                        </div>
                        <p>{failure.message}</p>
                      </article>
                    ))}
                  </div>
                ) : null}
              </section>
            ) : null}

            {selectedRunManifest?.changeSummary ? (
              <div className="manifest-grid">
                <div className="path-block">
                  <span>Change summary</span>
                  <strong>{formatCrawlChangeSummary(selectedRunManifest.changeSummary)}</strong>
                  <p>
                    Compared with run {selectedRunManifest.changeSummary.baselineRunId}.
                    {selectedRunManifest.changeSummary.removalsChecked
                      ? " Removed pages and assets were checked."
                      : " Removed pages and assets were not claimed because this was a partial or skip-known crawl."}
                  </p>
                </div>
                {selectedRunManifest.changeSummary.highlights.length > 0 ? (
                  <div className="path-block">
                    <span>Examples</span>
                    <strong>{selectedRunManifest.changeSummary.highlights[0]?.label}</strong>
                    <p>
                      {selectedRunManifest.changeSummary.highlights
                        .slice(0, 3)
                        .map((highlight) => [highlight.kind, highlight.reasons?.map(formatCrawlChangeReason).join(", ")].filter(Boolean).join(": "))
                        .join(" • ")}
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}

            {selectedRunManifest?.urlRuleSummary?.skipped.length ? (
              <div className="manifest-grid">
                <div className="path-block manifest-wide-card">
                  <span>URLs skipped by rule</span>
                  <strong>{selectedRunManifest.urlRuleSummary.skipped.reduce((total, entry) => total + entry.count, 0)} discovered URLs</strong>
                  <p>{selectedRunManifest.urlRuleSummary.skipped.map((entry) => `${entry.rule}: ${entry.count}`).join(" • ")}</p>
                </div>
              </div>
            ) : null}

            {selectedRunManifest?.tcdbSummary ? (
              <div className="manifest-grid">
                <div className="path-block">
                  <span>Set family</span>
                  <strong>{selectedRunManifest.tcdbSummary.parentSetLabel}</strong>
                  <p>
                    {selectedRunManifest.tcdbSummary.parentSetSid
                      ? `TCDB set ${selectedRunManifest.tcdbSummary.parentSetSid}`
                      : "Parent set inferred from the run start URL."}
                  </p>
                </div>
                <div className="path-block">
                  <span>Child sets</span>
                  <strong>
                    {selectedRunManifest.tcdbSummary.childSetsCompleted} of {selectedRunManifest.tcdbSummary.childSetsFound} touched
                  </strong>
                  <p>{selectedRunManifest.tcdbSummary.childSetsPending} still outstanding in this set family.</p>
                </div>
                <div className="path-block">
                  <span>Cards covered</span>
                  <strong>{selectedRunManifest.tcdbSummary.cardsCovered}</strong>
                  <p>
                    {selectedRunManifest.tcdbSummary.cardsCompleted} scraped in this run,{" "}
                    {selectedRunManifest.tcdbSummary.cardsSkippedKnown} skipped because they were already in the lake.
                  </p>
                </div>
                <div className="path-block">
                  <span>Expected cards</span>
                  <strong>
                    {selectedRunManifest.tcdbSummary.expectedCards == null
                      ? "Still mapping"
                      : selectedRunManifest.tcdbSummary.expectedCards}
                  </strong>
                  <p>
                    {selectedRunManifest.tcdbSummary.cardsOutstanding == null
                      ? "Outstanding count tightens as more checklist pages are visited."
                      : `${selectedRunManifest.tcdbSummary.cardsOutstanding} still outstanding across the checklist pages this run has mapped.`}
                  </p>
                </div>
                <div className="path-block">
                  <span>Set buckets</span>
                  <strong>
                    Inserts {selectedRunManifest.tcdbSummary.completedByBucket.inserts}/{selectedRunManifest.tcdbSummary.foundByBucket.inserts}
                    , Parallels {selectedRunManifest.tcdbSummary.completedByBucket.parallels}/
                    {selectedRunManifest.tcdbSummary.foundByBucket.parallels}, Related{" "}
                    {selectedRunManifest.tcdbSummary.completedByBucket.related}/{selectedRunManifest.tcdbSummary.foundByBucket.related}
                  </strong>
                  <p>Completed bucket counts are measured against the child sets this run discovered.</p>
                </div>
                <div className="path-block">
                  <span>Still left</span>
                  <strong>
                    {selectedRunManifest.tcdbSummary.pendingSetLabels.length > 0
                      ? selectedRunManifest.tcdbSummary.pendingSetLabels.slice(0, 6).join(", ")
                      : "No child sets pending from this manifest."}
                  </strong>
                  <p>
                    {selectedRunManifest.tcdbSummary.pendingSetLabels.length > 6
                      ? `${selectedRunManifest.tcdbSummary.pendingSetLabels.length - 6} more child sets are still waiting behind these.`
                      : "This preview lists the next missing child sets from the discovered family."}
                  </p>
                </div>
              </div>
            ) : null}

            <div className="path-block">
              <span>Output folder</span>
              <strong>{selectedRun.rootOutputDir}</strong>
              <p>{manifestPathForRun(selectedRun)}</p>
            </div>

            <div className="run-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={selectedRun.status === "completed" || progressRunId === selectedRun.id}
                onClick={() => void resumeRun(selectedRun)}
              >
                Resume from checkpoint
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={!failureSummary?.retryable || progressRunId === selectedRun.id || retryRunId === selectedRun.id}
                onClick={() => void retryFailedRun(selectedRun)}
              >
                {retryRunId === selectedRun.id ? "Starting retry..." : "Retry failed targets"}
              </button>
              <button type="button" className="secondary-button" onClick={() => void openRunOutput(selectedRun)}>Open output folder</button>
              <button type="button" className="secondary-button" onClick={() => void openRunManifest(selectedRun)}>Open run manifest</button>
              <button
                type="button"
                className="secondary-button"
                disabled={reportExportRunId === selectedRun.id}
                onClick={() => void exportSelectedRunReport(selectedRun)}
              >
                {reportExportRunId === selectedRun.id ? "Exporting report..." : "Export report"}
              </button>
            </div>
          </>
        )}
      </section>

      <section className="section-block manifest-panel">
        <div className="section-heading">
          <h2>Run manifest</h2>
          <span>
            {!selectedRun ? "No run selected" : isRunManifestLoading ? "Loading manifest" : selectedRunManifest ? "Manifest ready" : "Manifest not available yet"}
          </span>
        </div>

        <div className="manifest-toolbar">
          <div className="artifact-chip-row">
            <button type="button" className={manifestInspectorMode === "config" ? "toggle-chip active" : "toggle-chip"} onClick={() => setManifestInspectorMode("config")}>
              Config summary
            </button>
            <button type="button" className={manifestInspectorMode === "json" ? "toggle-chip active" : "toggle-chip"} onClick={() => setManifestInspectorMode("json")}>
              Raw JSON
            </button>
          </div>
          {selectedRun ? (
            <div className="run-actions">
              <button type="button" className="mini-button" onClick={() => void openRunManifest(selectedRun)}>Open manifest file</button>
              <button
                type="button"
                className="mini-button"
                disabled={reportExportRunId === selectedRun.id}
                onClick={() => void exportSelectedRunReport(selectedRun)}
              >
                {reportExportRunId === selectedRun.id ? "Exporting..." : "Export report"}
              </button>
            </div>
          ) : null}
        </div>

        {!selectedRun ? (
          <p className="empty-copy">Choose a run to inspect the saved config and raw manifest here.</p>
        ) : isRunManifestLoading ? (
          <p className="empty-copy">Loading the saved manifest for this run...</p>
        ) : !selectedRunManifest ? (
          <p className="empty-copy">
            {selectedRun.id === progressRunId ? "This run is still active, so the final manifest may not be written yet." : "No saved manifest was found for this run yet."}
          </p>
        ) : manifestInspectorMode === "config" && manifestConfigSummary ? (
          <div className="manifest-grid">
            <div className="path-block"><span>Mode</span><strong>{manifestConfigSummary.mode}</strong><p>{manifestPathForRun(selectedRun)}</p></div>
            <div className="path-block"><span>Domains and content</span><strong>{manifestConfigSummary.domains}</strong><p>{manifestConfigSummary.content}</p></div>
            <div className="path-block"><span>Enrichment</span><strong>{manifestConfigSummary.provider}</strong><p>{manifestConfigSummary.enrichment}</p></div>
            <div className="path-block"><span>Browser and session</span><strong>{manifestConfigSummary.browser}</strong><p>{manifestConfigSummary.session}</p></div>
            <div className="path-block"><span>Crawl behavior</span><strong>{manifestConfigSummary.rules}</strong><p>{manifestConfigSummary.crawl}</p></div>
            <div className="path-block manifest-wide-card"><span>Budget profile</span><strong>{manifestConfigSummary.budget}</strong><p>Saved manifest and report exports live beside this run.</p></div>
          </div>
        ) : (
          <div className="manifest-json-block"><pre>{manifestJson}</pre></div>
        )}
      </section>

      <section className="section-block report-bundle-panel">
        <div className="section-heading">
          <h2>Report files</h2>
          <span>{!selectedRun ? "No run selected" : isRunReportBundleLoading ? "Checking files" : `${availableReportFiles.length} ready`}</span>
        </div>

        {!selectedRun ? (
          <p className="empty-copy">Choose a run to see which report files already exist and reopen them from here.</p>
        ) : isRunReportBundleLoading ? (
          <p className="empty-copy">Checking the run metadata folder for saved report files...</p>
        ) : selectedRunReportBundle && availableReportFiles.length > 0 ? (
          <>
            <div className="report-file-grid">
              {selectedRunReportBundle.files.map((file) => (
                <div key={file.id} className={file.exists ? "path-block report-file-card report-file-card-ready" : "path-block report-file-card"}>
                  <span>{file.label}</span>
                  <strong>{file.exists ? "Ready" : "Not exported yet"}</strong>
                  <p>{file.exists ? `Updated ${formatTimestamp(file.updatedAt)}` : "Create this report bundle to make the file available."}</p>
                  <div className="artifact-actions">
                    <button
                      type="button"
                      className="mini-button"
                      disabled={!file.exists}
                      onClick={() =>
                        void openRunArtifact(
                          selectedRun,
                          `report:${file.id}`,
                          `Opened ${file.label.toLowerCase()} for ${selectedRun.siteLabel}.`,
                          `Unable to open ${file.label.toLowerCase()} for ${selectedRun.siteLabel}.`
                        )
                      }
                    >
                      Open
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="run-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() =>
                  void openRunArtifact(
                    selectedRun,
                    "metadata-root",
                    `Opened the metadata folder for ${selectedRun.siteLabel}.`,
                    `Unable to open the metadata folder for ${selectedRun.siteLabel}.`
                  )
                }
              >
                Open metadata folder
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={reportExportRunId === selectedRun.id}
                onClick={() => void exportSelectedRunReport(selectedRun)}
              >
                {reportExportRunId === selectedRun.id ? "Refreshing reports..." : "Regenerate report bundle"}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="empty-copy">No report bundle exists for this run yet.</p>
            <div className="run-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={reportExportRunId === selectedRun.id}
                onClick={() => void exportSelectedRunReport(selectedRun)}
              >
                {reportExportRunId === selectedRun.id ? "Exporting report..." : "Create report bundle"}
              </button>
            </div>
          </>
        )}
      </section>

      <section className="section-block timeline-panel">
        <div className="section-heading">
          <h2>Run history</h2>
          <span>
            {siteTimelineSummary
              ? `${siteTimelineSummary.filteredCount} shown${siteTimelineSummary.filteredCount !== siteTimelineSummary.runCount ? ` of ${siteTimelineSummary.runCount}` : ""}`
              : "No run selected"}
          </span>
        </div>

        {!selectedRun ? (
          <p className="empty-copy">Choose a run to browse the scrape history for that site.</p>
        ) : !siteTimelineSummary ? (
          <p className="empty-copy">No saved history is available for this site yet.</p>
        ) : (
          <>
            <div className="timeline-summary-grid">
              <div className="path-block">
                <span>Newest run</span>
                <strong>{formatTimestamp(siteTimelineSummary.newest.startedAt)}</strong>
                <p>{siteTimelineSummary.newest.counts.pages} pages, {siteTimelineSummary.newest.counts.assets} assets</p>
              </div>
              <div className="path-block">
                <span>Oldest run</span>
                <strong>{formatTimestamp(siteTimelineSummary.oldest.startedAt)}</strong>
                <p>{siteTimelineSummary.oldest.counts.pages} pages, {siteTimelineSummary.oldest.counts.assets} assets</p>
              </div>
              <div className="path-block">
                <span>History trend</span>
                <strong>{formatSignedDelta(siteTimelineSummary.pageDelta)} pages / {formatSignedDelta(siteTimelineSummary.assetDelta)} assets</strong>
                <p>{selectedRun.siteLabel}</p>
              </div>
            </div>

            <div className="timeline-toolbar">
              <div className="artifact-toolbar-group">
                <span className="field-label">Views</span>
                <div className="artifact-chip-row">
                  {timelineFilterOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={timelineFilter === option.value ? "toggle-chip active" : "toggle-chip"}
                      onClick={() => setTimelineFilter(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="timeline-sort-field">
                <span>Sort</span>
                <select value={timelineSort} onChange={(event) => setTimelineSort(event.target.value as TimelineSort)}>
                  {timelineSortOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="timeline-preset-toolbar">
              <label className="timeline-preset-field">
                <span>Save this view</span>
                <input
                  type="text"
                  value={timelinePresetName}
                  onChange={(event) => setTimelinePresetName(event.target.value)}
                  placeholder="Example: Failures first"
                />
              </label>
              <div className="run-actions">
                <button type="button" className="secondary-button" onClick={saveTimelinePreset}>Save preset</button>
              </div>
            </div>

            {timelinePresets.length > 0 ? (
              <div className="timeline-preset-list">
                {timelinePresets.map((preset) => (
                  <article
                    key={preset.id}
                    className={activeTimelinePresetId === preset.id ? "timeline-preset-card timeline-preset-card-active" : "timeline-preset-card"}
                  >
                    <div>
                      <strong>{preset.name}</strong>
                      <p>
                        {timelineFilterOptions.find((option) => option.value === preset.filter)?.label} •{" "}
                        {timelineSortOptions.find((option) => option.value === preset.sort)?.label}
                      </p>
                    </div>
                    <div className="artifact-actions">
                      <button type="button" className="mini-button" onClick={() => applyTimelinePreset(preset)}>
                        {activeTimelinePresetId === preset.id ? "Applied" : "Apply"}
                      </button>
                      <button type="button" className="mini-button" onClick={() => deleteTimelinePreset(preset.id)}>Delete</button>
                    </div>
                  </article>
                ))}
              </div>
            ) : null}

            {filteredTimelineEntries.length === 0 ? (
              <p className="empty-copy">No runs match the current timeline view.</p>
            ) : (
              <div className="timeline-list">
                {filteredTimelineEntries.map((entry) => {
                  const run = entry.run;
                  return (
                    <article
                      key={run.id}
                      className={
                        selectedRun.id === run.id
                          ? "timeline-item timeline-item-selected"
                          : compareRun?.id === run.id
                            ? "timeline-item timeline-item-baseline"
                            : "timeline-item"
                      }
                    >
                      <div className="timeline-item-header">
                        <div>
                          <strong>{formatTimestamp(run.startedAt)}</strong>
                          <p>{formatRunStatus(run.status)} • {formatRunTrigger(run.trigger)}</p>
                        </div>
                        <div className="feed-meta">
                          <span>{run.counts.pages} pages</span>
                          <span>{run.counts.assets} assets</span>
                          {entry.previousRun ? <span>{formatSignedDelta(entry.pageDelta)} pages vs previous</span> : null}
                          {entry.previousRun ? <span>{formatSignedDelta(entry.assetDelta)} assets vs previous</span> : null}
                          {entry.hasNewMedia ? <span>new media</span> : null}
                          {entry.hasBigChange ? <span>big change</span> : null}
                        </div>
                      </div>
                      {entry.previousRun ? (
                        <p className="timeline-delta-copy">
                          Compared with {formatTimestamp(entry.previousRun.startedAt)}: {formatSignedDelta(entry.imageDelta)} images,{" "}
                          {formatSignedDelta(entry.audioDelta)} audio, {formatSignedDelta(entry.videoDelta)} video.
                        </p>
                      ) : (
                        <p className="timeline-delta-copy">This is the oldest saved run for this site.</p>
                      )}
                      <div className="timeline-actions">
                        <button type="button" className="mini-button" disabled={selectedRun.id === run.id} onClick={() => setSelectedRunId(run.id)}>
                          {selectedRun.id === run.id ? "Selected" : "View run"}
                        </button>
                        <button type="button" className="mini-button" disabled={selectedRun.id === run.id} onClick={() => setCompareRunId(run.id)}>
                          {compareRun?.id === run.id ? "Baseline" : "Use as baseline"}
                        </button>
                        <button type="button" className="mini-button" onClick={() => void openRunOutput(run)}>Open folder</button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}
      </section>

      <section className="section-block compare-panel">
        <div className="section-heading">
          <h2>Compare runs</h2>
          <span>{compareRun ? `Baseline ${formatTimestamp(compareRun.startedAt)}` : "No baseline selected"}</span>
        </div>

        {!selectedRun ? (
          <p className="empty-copy">Choose a run to compare it against another scrape from the same site.</p>
        ) : comparableRuns.length === 0 ? (
          <p className="empty-copy">No other saved runs for this site are available to compare yet.</p>
        ) : (
          <>
            <div className="compare-toolbar">
              <label className="compare-select-field">
                <span>Compare against</span>
                <select value={compareRun?.id ?? ""} onChange={(event) => setCompareRunId(event.target.value)}>
                  {comparableRuns.map((run) => (
                    <option key={run.id} value={run.id}>
                      {formatTimestamp(run.startedAt)} - {formatRunStatus(run.status)} - {run.counts.pages} pages / {run.counts.assets} assets
                    </option>
                  ))}
                </select>
              </label>

              {compareRun ? (
                <div className="run-actions">
                  <button type="button" className="mini-button" onClick={() => void openRunManifest(compareRun)}>Open baseline manifest</button>
                  <button type="button" className="mini-button" onClick={() => void openRunOutput(compareRun)}>Open baseline folder</button>
                </div>
              ) : null}
            </div>

            {!compareRun ? (
              <p className="empty-copy">Choose a baseline run to compare against.</p>
            ) : isCompareRunManifestLoading ? (
              <p className="empty-copy">Loading the baseline run manifest...</p>
            ) : !compareRunManifest ? (
              <p className="empty-copy">The baseline run does not have a saved manifest yet, so a detailed diff is not available.</p>
            ) : (
              <>
                <div className="compare-delta-grid">
                  {compareDeltaCards.map((delta) => (
                    <div key={delta.label} className="path-block">
                      <span>{delta.label}</span>
                      <strong>{formatSignedDelta(delta.value)}</strong>
                      <p>{selectedRun.siteLabel} vs {formatTimestamp(compareRun.startedAt)}</p>
                    </div>
                  ))}
                </div>

                <div className="compare-list-grid">
                  <div className="snippet-block">
                    <span>New pages</span>
                    <strong>{compareSummary?.pages.added.length ?? 0}</strong>
                    {compareSummary?.pages.added.length ? (
                      <ul className="compare-list">
                        {compareSummary.pages.added.slice(0, 6).map((page) => (
                          <li key={page.id}><strong>{page.title}</strong><span>{page.url}</span></li>
                        ))}
                      </ul>
                    ) : (
                      <p className="empty-copy">No new page URLs in this sample.</p>
                    )}
                  </div>

                  <div className="snippet-block">
                    <span>Removed pages</span>
                    <strong>{compareSummary?.removalsChecked ? compareSummary.pages.removed.length : "—"}</strong>
                    {!compareSummary?.removalsChecked ? (
                      <p className="empty-copy">Not claimed because this crawl did not revisit every known page.</p>
                    ) : compareSummary.pages.removed.length ? (
                      <ul className="compare-list">
                        {compareSummary.pages.removed.slice(0, 6).map((page) => (
                          <li key={page.id}><strong>{page.title}</strong><span>{page.url}</span></li>
                        ))}
                      </ul>
                    ) : (
                      <p className="empty-copy">No removed page URLs were detected.</p>
                    )}
                  </div>

                  <div className="snippet-block">
                    <span>Changed pages</span>
                    <strong>{compareSummary?.pages.changed.length ?? 0}</strong>
                    {compareSummary?.pages.changed.length ? (
                      <ul className="compare-list">
                        {compareSummary.pages.changed.slice(0, 6).map((change) => (
                          <li key={change.page.id}><strong>{change.page.title}</strong><span>{change.reasons.map(formatCrawlChangeReason).join(", ")}</span></li>
                        ))}
                      </ul>
                    ) : (
                      <p className="empty-copy">No changed page summaries in this sample.</p>
                    )}
                  </div>

                  <div className="snippet-block">
                    <span>New assets</span>
                    <strong>{compareSummary?.assets.added.length ?? 0}</strong>
                    {compareSummary?.assets.added.length ? (
                      <ul className="compare-list">
                        {compareSummary.assets.added.slice(0, 6).map((asset) => (
                          <li key={asset.id}><strong>{formatAssetTypeLabel(asset.type)}</strong><span>{asset.url}</span></li>
                        ))}
                      </ul>
                    ) : (
                      <p className="empty-copy">No new asset URLs in this sample.</p>
                    )}
                  </div>

                  <div className="snippet-block">
                    <span>Removed assets</span>
                    <strong>{compareSummary?.removalsChecked ? compareSummary.assets.removed.length : "—"}</strong>
                    {!compareSummary?.removalsChecked ? (
                      <p className="empty-copy">Not claimed because this crawl did not revisit every known page.</p>
                    ) : compareSummary.assets.removed.length ? (
                      <ul className="compare-list">
                        {compareSummary.assets.removed.slice(0, 6).map((asset) => (
                          <li key={asset.id}><strong>{formatAssetTypeLabel(asset.type)}</strong><span>{asset.url}</span></li>
                        ))}
                      </ul>
                    ) : (
                      <p className="empty-copy">No removed asset URLs were detected.</p>
                    )}
                  </div>

                  <div className="snippet-block">
                    <span>Changed assets</span>
                    <strong>{compareSummary?.assets.changed.length ?? 0}</strong>
                    {compareSummary?.assets.changed.length ? (
                      <ul className="compare-list">
                        {compareSummary.assets.changed.slice(0, 6).map((change) => (
                          <li key={change.asset.id}><strong>{formatAssetTypeLabel(change.asset.type)}</strong><span>{change.reasons.map(formatCrawlChangeReason).join(", ")}</span></li>
                        ))}
                      </ul>
                    ) : (
                      <p className="empty-copy">No changed assets in this sample.</p>
                    )}
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </section>
    </>
  );
}
