import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import type { OpenDialogOptions } from "electron";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { config as loadEnv } from "dotenv";
import { withScheduleDefaults } from "../shared/schedules";
import { getEnvCandidatePaths, resolveOptionalAppDocumentPath } from "./runtime-paths";
import { AppDatabase } from "./services/app-database";
import { RunStore } from "./services/run-store";
import { startScrapeRun } from "./services/scraper";
import { ScheduleStore } from "./services/schedule-store";
import { exportRunReport, getRunReportBundle } from "./services/run-report";
import { SchedulerService } from "./services/scheduler";
import { SessionManager } from "./services/session-manager";
import { SessionStore } from "./services/session-store";
import { WindowsTaskScheduler } from "./services/windows-task-scheduler";
import type { LoginSessionRequest, ReleaseNotesDocument, RunManifest, RunReportBundle, RunReportExportResult, RunTrigger, ScrapeJobConfig, ScrapeEvent, ScheduledJob, SessionProfile, SessionWindowState, StoredRun } from "../shared/types";

let mainWindow: BrowserWindow | null = null;
let runStore: RunStore;
let sessionStore: SessionStore;
let scheduleStore: ScheduleStore;
let sessionManager: SessionManager;
let scheduler: SchedulerService;
let windowsTaskScheduler: WindowsTaskScheduler;
let activeStopper: { stop: () => Promise<void>; finished: Promise<void> } | null = null;
let stdoutAvailable = true;
let stderrAvailable = true;

function isBrokenPipeError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const code = "code" in error ? (error as { code?: unknown }).code : undefined;
  return code === "EPIPE" || code === "ERR_STREAM_DESTROYED";
}

function safeStreamWrite(
  stream: NodeJS.WriteStream | undefined,
  message: string,
  target: "stdout" | "stderr"
): void {
  if (!stream || stream.destroyed || !stream.writable) {
    if (target === "stdout") {
      stdoutAvailable = false;
    } else {
      stderrAvailable = false;
    }
    return;
  }

  if ((target === "stdout" && !stdoutAvailable) || (target === "stderr" && !stderrAvailable)) {
    return;
  }

  try {
    stream.write(`${message}\n`);
  } catch (error) {
    if (isBrokenPipeError(error)) {
      if (target === "stdout") {
        stdoutAvailable = false;
      } else {
        stderrAvailable = false;
      }
    } else {
      throw error;
    }
  }
}

process.stdout?.on("error", (error) => {
  if (isBrokenPipeError(error)) {
    stdoutAvailable = false;
  }
});

process.stderr?.on("error", (error) => {
  if (isBrokenPipeError(error)) {
    stderrAvailable = false;
  }
});

function readCliFlag(flag: string): string | undefined {
  const exact = `--${flag}`;
  const prefixed = `${exact}=`;
  const argument = process.argv.find((value) => value === exact || value.startsWith(prefixed));
  if (!argument) {
    return undefined;
  }
  if (argument === exact) {
    const index = process.argv.indexOf(argument);
    return process.argv[index + 1];
  }
  return argument.slice(prefixed.length);
}

const headlessScheduleId = readCliFlag("run-schedule");

function sendEvent(event: ScrapeEvent): void {
  if (event.type === "run-complete" || event.type === "run-stopped" || event.type === "run-error") {
    activeStopper = null;
  }
  if (!mainWindow) {
    if (event.type === "log") {
      safeStreamWrite(process.stdout, `[${event.level}] ${event.message}`, "stdout");
    } else if (event.type === "run-error") {
      safeStreamWrite(process.stderr, event.message, "stderr");
    } else if (event.type === "run-complete") {
      safeStreamWrite(process.stdout, `Run complete: ${event.run.siteLabel} (${event.run.status})`, "stdout");
    }
  }
  mainWindow?.webContents.send("scraper:event", event);
}

function emitSessions(profiles: SessionProfile[], sessionWindow: SessionWindowState): void {
  sendEvent({ type: "session-updated", sessions: profiles, sessionWindow });
}

function emitSchedules(schedules: ScheduledJob[]): void {
  sendEvent({ type: "schedule-updated", schedules });
}

function logSystemMessage(message: string): void {
  sendEvent({
    type: "log",
    runId: `scheduler-${randomUUID().slice(0, 8)}`,
    level: "info",
    message,
    timestamp: new Date().toISOString()
  });
}

function createWindow(): void {
  const preloadPath = join(__dirname, "preload.js");
  const appPath = app.getAppPath();
  mainWindow = new BrowserWindow({
    width: 1560,
    height: 960,
    minWidth: 1280,
    minHeight: 820,
    backgroundColor: "#12100c",
    title: "RAS WebScraper",
    webPreferences: {
      contextIsolation: true,
      preload: preloadPath,
      webviewTag: true
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(join(appPath, "dist", "index.html"));
  }
}

function validateConfig(config: ScrapeJobConfig): string | null {
  if (!config.startUrl.trim()) {
    return "Start URL is required.";
  }

  try {
    new URL(config.startUrl);
  } catch {
    return "Start URL must be a valid absolute URL.";
  }

  if (!config.saveDirectory.trim()) {
    return "Choose a save directory before starting a run.";
  }

  if (config.maxPages < 1) {
    return "Max pages must be at least 1.";
  }

  return null;
}

function inferScrapeMode(startUrl: string): ScrapeJobConfig["scrapeMode"] {
  try {
    const parsed = new URL(startUrl);
    const path = parsed.pathname.toLowerCase();
    if (
      /\.?tcdb\.com$/i.test(parsed.hostname) &&
      (path.includes("/checklist.cfm") || path.includes("/viewset.cfm") || path.includes("/inserts.cfm"))
    ) {
      return "tcdb-data-lake";
    }
  } catch {
    // Fall through to generic mode.
  }

  return "generic-web";
}

function normalizeScrapeConfig(config: ScrapeJobConfig): ScrapeJobConfig {
  return {
    ...config,
    scrapeMode: config.scrapeMode ?? inferScrapeMode(config.startUrl)
  };
}

async function startManagedRun(
  config: ScrapeJobConfig,
  reason: "manual" | "scheduled",
  context: { runTrigger?: RunTrigger; scheduleId?: string; scheduleName?: string } = {}
): Promise<{ ok: boolean; error?: string }> {
  const normalizedConfig = normalizeScrapeConfig(config);
  if (activeStopper) {
    return {
      ok: false,
      error: "A scrape run is already in progress."
    };
  }

  const validation = validateConfig(normalizedConfig);
  if (validation) {
    return {
      ok: false,
      error: validation
    };
  }

  const sessionWindow = sessionManager.getWindowState();
  if (normalizedConfig.sessionProfileId && sessionWindow.active && sessionWindow.profileId === normalizedConfig.sessionProfileId) {
    return {
      ok: false,
      error: "Close the active login session window before using that saved session in a scrape run."
    };
  }

  const sessionProfile = await sessionManager.touchProfile(normalizedConfig.sessionProfileId);
  activeStopper = await startScrapeRun(
    normalizedConfig,
    runStore,
    sendEvent,
    {
      sessionProfileDir: sessionProfile?.profileDir,
      sessionProfileName: sessionProfile?.name,
      runIdPrefix: reason === "scheduled" ? "scheduled" : undefined,
      runTrigger: context.runTrigger ?? (reason === "scheduled" ? "scheduled" : "manual"),
      scheduleId: context.scheduleId,
      scheduleName: context.scheduleName
    }
  );

  return { ok: true };
}

async function markScheduleTriggered(
  schedule: ScheduledJob,
  startedAt = new Date(),
  advanceNextRun = true
): Promise<ScheduledJob> {
  const updatedSchedule = await scheduler.markTriggered(schedule.id, startedAt, advanceNextRun);
  if (!updatedSchedule) {
    throw new Error(`Unable to update schedule state for ${schedule.id}`);
  }
  return updatedSchedule;
}

async function runSavedSchedule(
  scheduleId: string,
  options: { advanceNextRun?: boolean } = {}
): Promise<{ ok: boolean; error?: string; schedule?: ScheduledJob }> {
  const savedSchedule = await scheduleStore.getSchedule(scheduleId);
  if (!savedSchedule) {
    return {
      ok: false,
      error: `Schedule not found: ${scheduleId}`
    };
  }

  const schedule = withScheduleDefaults(savedSchedule);
  const started = await startManagedRun(schedule.runConfig, "scheduled", {
    runTrigger: options.advanceNextRun ?? true ? "scheduled" : "schedule-run-now",
    scheduleId: schedule.id,
    scheduleName: schedule.name
  });
  if (!started.ok) {
    return started;
  }

  const updatedSchedule = await markScheduleTriggered(schedule, new Date(), options.advanceNextRun ?? true);
  return { ok: true, schedule: updatedSchedule };
}

app.whenReady().then(async () => {
  const userDataPath = app.getPath("userData");
  const appPath = app.getAppPath();
  for (const envPath of getEnvCandidatePaths(appPath, userDataPath)) {
    loadEnv({ path: envPath, override: false });
  }
  const database = await AppDatabase.create(join(userDataPath, "app.sqlite"), {
    runsPath: join(userDataPath, "runs.json"),
    sessionsPath: join(userDataPath, "sessions.json"),
    schedulesPath: join(userDataPath, "schedules.json")
  });
  runStore = new RunStore(database);
  sessionStore = new SessionStore(database);
  scheduleStore = new ScheduleStore(database);
  sessionManager = new SessionManager(
    sessionStore,
    join(userDataPath, "session-profiles"),
    emitSessions
  );
  scheduler = new SchedulerService(
    scheduleStore,
    emitSchedules,
    async (schedule) =>
      (
        await startManagedRun(schedule.runConfig, "scheduled", {
          runTrigger: "scheduled",
          scheduleId: schedule.id,
          scheduleName: schedule.name
        })
      ).ok,
    logSystemMessage
  );
  windowsTaskScheduler = new WindowsTaskScheduler(
    () => ({
      executablePath: process.execPath,
      mainScriptPath: join(appPath, "dist-electron", "main", "main.js"),
      packaged: app.isPackaged,
      workingDirectory: app.isPackaged ? dirname(process.execPath) : appPath
    }),
    logSystemMessage
  );

  if (!headlessScheduleId) {
    createWindow();
    await scheduler.start();
    await windowsTaskScheduler.syncAll(await scheduler.listSchedules());
  }
  emitSessions(await sessionStore.listProfiles(), sessionManager.getWindowState());
  const headlessSchedule = headlessScheduleId ? await scheduleStore.getSchedule(headlessScheduleId) : undefined;
  const initialSchedules = headlessSchedule ? [withScheduleDefaults(headlessSchedule)] : await scheduler.listSchedules();
  emitSchedules(initialSchedules);

  if (headlessScheduleId) {
    const started = await runSavedSchedule(headlessScheduleId, { advanceNextRun: true });
    if (!started.ok || !activeStopper) {
      console.error(started.error ?? "Unable to start scheduled run.");
      app.exit(1);
      return;
    }

    await activeStopper.finished;
    app.exit(0);
    return;
  }

  ipcMain.handle("dialog:pickSaveDirectory", async () => {
    const dialogOptions: OpenDialogOptions = {
      title: "Choose save folder for this scrape run",
      properties: ["openDirectory", "createDirectory"]
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle("shell:openPath", async (_event, targetPath: string): Promise<boolean> => {
    if (!targetPath.trim()) {
      return false;
    }
    const errorMessage = await shell.openPath(targetPath);
    return errorMessage.length === 0;
  });
  ipcMain.handle("shell:openExternal", async (_event, targetUrl: string): Promise<boolean> => {
    if (!targetUrl.trim()) {
      return false;
    }
    try {
      const parsed = new URL(targetUrl);
      if (!["http:", "https:"].includes(parsed.protocol)) {
        return false;
      }
      await shell.openExternal(parsed.toString());
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle("scraper:runs", async (): Promise<StoredRun[]> => runStore.listRuns());
  ipcMain.handle("scraper:manifest", async (_event, rootOutputDir: string): Promise<RunManifest | null> => {
    try {
      const raw = await readFile(join(rootOutputDir, "metadata", "run-manifest.json"), "utf8");
      return JSON.parse(raw) as RunManifest;
    } catch {
      return null;
    }
  });
  ipcMain.handle("scraper:export-report", async (_event, rootOutputDir: string): Promise<RunReportExportResult> =>
    exportRunReport(rootOutputDir)
  );
  ipcMain.handle("scraper:report-bundle", async (_event, rootOutputDir: string): Promise<RunReportBundle> =>
    getRunReportBundle(rootOutputDir)
  );
  ipcMain.handle("docs:release-notes", async (): Promise<ReleaseNotesDocument> => {
    const releaseNotesPath = resolveOptionalAppDocumentPath("RELEASE_NOTES.md");
    if (!releaseNotesPath) {
      return { path: null, content: null };
    }
    try {
      const raw = await readFile(releaseNotesPath, "utf8");
      return { path: releaseNotesPath, content: raw };
    } catch {
      return { path: releaseNotesPath, content: null };
    }
  });
  ipcMain.handle("fs:read-text-snippet", async (_event, targetPath: string, maxChars = 1400): Promise<string | null> => {
    if (!targetPath.trim()) {
      return null;
    }
    try {
      const raw = await readFile(targetPath, "utf8");
      const normalized = raw.replace(/\r\n/g, "\n").trim();
      if (!normalized) {
        return null;
      }
      const limit = Math.max(200, Math.min(6000, Number(maxChars) || 1400));
      return normalized.length > limit ? `${normalized.slice(0, limit).trimEnd()}...` : normalized;
    } catch {
      return null;
    }
  });
  ipcMain.handle("scraper:start", async (_event, config: ScrapeJobConfig) => startManagedRun(config, "manual"));
  ipcMain.handle("scraper:stop", async () => {
    if (!activeStopper) {
      return false;
    }
    const stopper = activeStopper;
    activeStopper = null;
    await stopper.stop();
    return true;
  });

  ipcMain.handle("sessions:list", async (): Promise<SessionProfile[]> => sessionManager.listProfiles());
  ipcMain.handle("sessions:open", async (_event, request: LoginSessionRequest): Promise<SessionProfile> =>
    sessionManager.openLoginSession(request)
  );
  ipcMain.handle("sessions:close", async (): Promise<boolean> => sessionManager.closeLoginSession());
  ipcMain.handle("sessions:delete", async (_event, profileId: string): Promise<boolean> => sessionManager.deleteProfile(profileId));
  ipcMain.handle("sessions:state", async (): Promise<SessionWindowState> => sessionManager.getWindowState());

  ipcMain.handle("schedules:list", async (): Promise<ScheduledJob[]> => scheduler.listSchedules());
  ipcMain.handle(
    "schedules:save",
    async (_event, schedule: Omit<ScheduledJob, "createdAt" | "updatedAt" | "lastRunAt" | "nextRunAt"> & { id?: string }) => {
      const saved = await scheduler.saveSchedule({
        ...schedule,
        runConfig: normalizeScrapeConfig(schedule.runConfig)
      });
      await windowsTaskScheduler.syncSchedule(saved);
      return saved;
    }
  );
  ipcMain.handle("schedules:delete", async (_event, scheduleId: string): Promise<boolean> => {
    const deleted = await scheduler.deleteSchedule(scheduleId);
    if (deleted) {
      await windowsTaskScheduler.deleteSchedule(scheduleId);
    }
    return deleted;
  });
  ipcMain.handle("schedules:run-now", async (_event, scheduleId: string) => {
    const savedSchedule = await scheduleStore.getSchedule(scheduleId);
    const started = await runSavedSchedule(scheduleId, {
      advanceNextRun: savedSchedule ? withScheduleDefaults(savedSchedule).executionMode !== "windows-task" : true
    });
    if (!started.ok) {
      return { ok: false, error: started.error };
    }
    return { ok: true };
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("before-quit", () => {
  void sessionManager?.closeLoginSession();
  void scheduler?.stop();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
