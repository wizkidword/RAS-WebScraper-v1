import { contextBridge, ipcRenderer } from "electron";
import type {
  LoginSessionRequest,
  ScrapeEvent,
  ScrapeJobConfig,
  ScraperAPI,
  RunManifest,
  ReleaseNotesDocument,
  RunReportBundle,
  RunReportExportResult,
  SessionProfile,
  SessionWindowState,
  StartJobResult,
  StoredRun,
  ScheduledJob
} from "../shared/types";

type SaveSchedulePayload = Omit<ScheduledJob, "id" | "createdAt" | "updatedAt" | "lastRunAt" | "nextRunAt"> & {
  id?: string;
};

const api: ScraperAPI = {
  pickSaveDirectory: () => ipcRenderer.invoke("dialog:pickSaveDirectory"),
  openPath: (targetPath: string): Promise<boolean> => ipcRenderer.invoke("shell:openPath", targetPath),
  openExternalUrl: (targetUrl: string): Promise<boolean> => ipcRenderer.invoke("shell:openExternal", targetUrl),
  getRunManifest: (rootOutputDir: string): Promise<RunManifest | null> => ipcRenderer.invoke("scraper:manifest", rootOutputDir),
  getRunReportBundle: (rootOutputDir: string): Promise<RunReportBundle> => ipcRenderer.invoke("scraper:report-bundle", rootOutputDir),
  getReleaseNotes: (): Promise<ReleaseNotesDocument> => ipcRenderer.invoke("docs:release-notes"),
  readTextSnippet: (targetPath: string, maxChars?: number): Promise<string | null> =>
    ipcRenderer.invoke("fs:read-text-snippet", targetPath, maxChars),
  exportRunReport: (rootOutputDir: string): Promise<RunReportExportResult> =>
    ipcRenderer.invoke("scraper:export-report", rootOutputDir),
  startJob: (config: ScrapeJobConfig): Promise<StartJobResult> => ipcRenderer.invoke("scraper:start", config),
  stopActiveJob: (): Promise<boolean> => ipcRenderer.invoke("scraper:stop"),
  getRecentRuns: (): Promise<StoredRun[]> => ipcRenderer.invoke("scraper:runs"),
  listSessions: (): Promise<SessionProfile[]> => ipcRenderer.invoke("sessions:list"),
  openLoginSession: (request: LoginSessionRequest): Promise<SessionProfile> => ipcRenderer.invoke("sessions:open", request),
  closeLoginSession: (): Promise<boolean> => ipcRenderer.invoke("sessions:close"),
  deleteSession: (profileId: string): Promise<boolean> => ipcRenderer.invoke("sessions:delete", profileId),
  getSessionWindowState: (): Promise<SessionWindowState> => ipcRenderer.invoke("sessions:state"),
  listSchedules: (): Promise<ScheduledJob[]> => ipcRenderer.invoke("schedules:list"),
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
