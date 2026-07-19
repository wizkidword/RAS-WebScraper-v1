import { contextBridge, ipcRenderer } from "electron";
import type {
  LoginSessionRequest,
  ScrapeEvent,
  ScrapeJobConfig,
  ScraperAPI,
  ReleaseNotesDocument,
  RunReportBundle,
  RunReportExportResult,
  SessionProfile,
  SessionWindowState,
  StartJobResult,
  StoredRun,
  ScheduledJob
} from "../shared/types";

type SaveSchedulePayload = Omit<ScheduledJob, "id" | "createdAt" | "updatedAt" | "lastRunAt" | "lastSuccessfulRunAt" | "lastFailureAt" | "lastFailureReason" | "nextRunAt" | "lastAttempt" | "retryState"> & {
  id?: string;
};

const api: ScraperAPI = {
  pickSaveDirectory: () => ipcRenderer.invoke("dialog:pickSaveDirectory"),
  openExternalUrl: (targetUrl: string): Promise<boolean> => ipcRenderer.invoke("shell:openExternal", targetUrl),
  getRunManifest: (runId: string) => ipcRenderer.invoke("scraper:manifest", runId),
  getRunReportBundle: (runId: string): Promise<RunReportBundle> => ipcRenderer.invoke("scraper:report-bundle", runId),
  getReleaseNotes: (): Promise<ReleaseNotesDocument> => ipcRenderer.invoke("docs:release-notes"),
  openReleaseNotes: (): Promise<boolean> => ipcRenderer.invoke("docs:open-release-notes"),
  readRunArtifact: (runId: string, artifactId: string, maxChars?: number): Promise<string | null> =>
    ipcRenderer.invoke("run-artifact:read-text", runId, artifactId, maxChars),
  revealRunArtifact: (runId: string, artifactId: string): Promise<boolean> =>
    ipcRenderer.invoke("run-artifact:reveal", runId, artifactId),
  openRunArtifact: (runId: string, artifactId: string): Promise<boolean> =>
    ipcRenderer.invoke("run-artifact:open", runId, artifactId),
  exportRunReport: (runId: string): Promise<RunReportExportResult> =>
    ipcRenderer.invoke("scraper:export-report", runId),
  runPreflight: (config: ScrapeJobConfig) => ipcRenderer.invoke("scraper:preflight", config),
  startJob: (config: ScrapeJobConfig): Promise<StartJobResult> => ipcRenderer.invoke("scraper:start", config),
  resumeJob: (runId: string): Promise<StartJobResult> => ipcRenderer.invoke("scraper:resume", runId),
  retryFailedRun: (runId: string): Promise<StartJobResult> => ipcRenderer.invoke("scraper:retry-failed", runId),
  stopActiveJob: (): Promise<boolean> => ipcRenderer.invoke("scraper:stop"),
  getRunHistory: (request) => ipcRenderer.invoke("run-history:page", request),
  getRunHistoryRetention: () => ipcRenderer.invoke("run-history:retention"),
  saveRunHistoryRetention: (settings) => ipcRenderer.invoke("run-history:save-retention", settings),
  applyRunHistoryRetention: () => ipcRenderer.invoke("run-history:apply-retention"),
  deleteRunHistory: (runId, mode, vacuumAfterCleanup = false) =>
    ipcRenderer.invoke("run-history:delete", runId, mode, vacuumAfterCleanup),
  getRecentRuns: (): Promise<StoredRun[]> => ipcRenderer.invoke("scraper:runs"),
  listSessions: (): Promise<SessionProfile[]> => ipcRenderer.invoke("sessions:list"),
  openLoginSession: (request: LoginSessionRequest): Promise<SessionProfile> => ipcRenderer.invoke("sessions:open", request),
  checkSessionHealth: (profileId: string): Promise<SessionProfile> => ipcRenderer.invoke("sessions:health", profileId),
  closeLoginSession: (): Promise<boolean> => ipcRenderer.invoke("sessions:close"),
  deleteSession: (profileId: string): Promise<boolean> => ipcRenderer.invoke("sessions:delete", profileId),
  getSessionWindowState: (): Promise<SessionWindowState> => ipcRenderer.invoke("sessions:state"),
  listSchedules: (): Promise<ScheduledJob[]> => ipcRenderer.invoke("schedules:list"),
  getScheduleHealth: () => ipcRenderer.invoke("schedules:health"),
  saveSchedule: (schedule: SaveSchedulePayload): Promise<ScheduledJob> => ipcRenderer.invoke("schedules:save", schedule),
  deleteSchedule: (scheduleId: string): Promise<boolean> => ipcRenderer.invoke("schedules:delete", scheduleId),
  runScheduleNow: (scheduleId: string): Promise<StartJobResult> => ipcRenderer.invoke("schedules:run-now", scheduleId),
  onScrapeEvent: (listener: (event: ScrapeEvent) => void) => {
    const channel = "scraper:event";
    const handler = (_event: Electron.IpcRendererEvent, payload: ScrapeEvent) => listener(payload);
    ipcRenderer.on(channel, handler);

    return () => {
      ipcRenderer.removeListener(channel, handler);
    };
  }
};

contextBridge.exposeInMainWorld("scraperAPI", api);
