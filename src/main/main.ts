import { app, BrowserWindow, dialog, ipcMain, Notification, protocol, shell } from "electron";
import type { OpenDialogOptions } from "electron";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { config as loadEnv } from "dotenv";
import { withScheduleDefaults } from "../shared/schedules";
import { RUN_ARTIFACT_PROTOCOL } from "../shared/run-artifacts";
import { getEnvCandidatePaths, resolveOptionalAppDocumentPath } from "./runtime-paths";
import {
  getAllowedDevelopmentRendererUrl,
  getBundledRendererUrl,
  isApprovedRendererNavigation,
  isApprovedIpcSender,
  isSafeExternalHttpUrl,
  MAIN_WINDOW_WEB_PREFERENCES
} from "./security/renderer-security";
import { isTcdbHostname } from "./security/input-policy";
import { readForwardedScheduleId, readRequestedScheduleId } from "./single-instance";
import { AppDatabase } from "./services/app-database";
import { CrawlIndexStore } from "./services/crawl-index-store";
import { CrawlCheckpointStore } from "./services/crawl-checkpoint-store";
import { RunHistoryService } from "./services/run-history";
import { RunStore } from "./services/run-store";
import { RunArtifactService } from "./services/run-artifacts";
import { registerRunArtifactProtocol } from "./services/run-artifact-protocol";
import { RunCoordinator } from "./services/run-coordinator";
import { startScrapeRun } from "./services/scraper";
import { ScheduleStore } from "./services/schedule-store";
import { exportRunReport, getRunReportBundle } from "./services/run-report";
import { SchedulerService } from "./services/scheduler";
import { SessionManager } from "./services/session-manager";
import { SessionStore } from "./services/session-store";
import { WindowsTaskScheduler } from "./services/windows-task-scheduler";
import { shutdownLocalEnrichmentWorker } from "./services/enrichment";
import { runScrapePreflight } from "./services/preflight";
import { capturedOnlyConfiguredLoginPage } from "./services/session-health";
import { LocalNotificationService } from "./services/local-notifications";
import { createTargetedRetryPlan, type TargetedRetryPlan } from "../shared/crawl-failures";
import {
  IpcValidationError,
  requireIdentifier,
  requireRunArtifactId,
  requireSafeExternalUrl,
  requireSnippetLength,
  validateLoginSessionRequest,
  validateOptionalBoolean,
  validateRunHistoryDeleteMode,
  validateRunHistoryPage,
  validateRunHistoryRetention,
  validateSchedule,
  validateScrapeJobConfig
} from "./ipc/validators";
import type { ReleaseNotesDocument, RunReportBundle, RunReportExportResult, RunTrigger, ScrapeJobConfig, ScrapeEvent, ScheduleAttempt, ScheduleAttemptSource, ScheduleHealthReport, ScheduledJob, SessionProfile, SessionWindowState, StoredRun } from "../shared/types";
import type { CrawlRunCheckpointRecord } from "./services/app-database";

let mainWindow: BrowserWindow | null = null;
let runStore: RunStore;
let runHistoryService: RunHistoryService;
let crawlIndexStore: CrawlIndexStore;
let crawlCheckpointStore: CrawlCheckpointStore;
let runArtifacts: RunArtifactService;
let sessionStore: SessionStore;
let scheduleStore: ScheduleStore;
let sessionManager: SessionManager;
let scheduler: SchedulerService;
let windowsTaskScheduler: WindowsTaskScheduler;
let runCoordinator: RunCoordinator;
let localNotifications: LocalNotificationService | undefined;
let stdoutAvailable = true;
let stderrAvailable = true;
let approvedRendererUrl: string | null = null;

protocol.registerSchemesAsPrivileged([
  {
    scheme: RUN_ARTIFACT_PROTOCOL,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: false,
      corsEnabled: false
    }
  }
]);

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

const headlessScheduleId = readRequestedScheduleId(process.argv);
const isPrimaryInstance = app.requestSingleInstanceLock({ runScheduleId: headlessScheduleId });
let applicationServicesReady = false;
let processingForwardedSchedules = false;
const pendingForwardedScheduleIds = new Set<string>();
const pendingScheduleCompletions = new Map<
  string,
  { scheduleId: string; status: "completed" | "failed" | "cancelled"; failureReason?: string }
>();

function focusPrimaryWindow(): void {
  if (!mainWindow) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function enqueueForwardedSchedule(scheduleId: string): void {
  pendingForwardedScheduleIds.add(scheduleId);
  void processForwardedSchedules();
}

async function processForwardedSchedules(): Promise<void> {
  if (!applicationServicesReady || processingForwardedSchedules) {
    return;
  }

  processingForwardedSchedules = true;
  try {
    while (pendingForwardedScheduleIds.size > 0) {
      const scheduleId = pendingForwardedScheduleIds.values().next().value;
      if (!scheduleId) {
        break;
      }
      pendingForwardedScheduleIds.delete(scheduleId);
      const started = await runSavedSchedule(scheduleId, { advanceNextRun: true, attemptSource: "windows-task" });
      logSystemMessage(
        started.ok
          ? `Forwarded Windows Task schedule accepted: ${scheduleId}`
          : `Forwarded Windows Task schedule was not started: ${started.error ?? scheduleId}`
      );
    }
  } finally {
    processingForwardedSchedules = false;
  }
}

function sendEvent(event: ScrapeEvent): void {
  if (event.type === "run-complete") {
    void runCoordinator?.markTerminal(event.run.id, event.run.status === "failed" ? "failed" : "completed");
    void completeRunWithNotifications(event.run);
  } else if (event.type === "run-stopped") {
    void runCoordinator?.markTerminal(event.run.id, "cancelled");
    void recordScheduleCompletion(event.run, "cancelled").catch(() => undefined);
  } else if (event.type === "run-error") {
    void runCoordinator?.markTerminal(event.runId, "failed");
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

async function recordScheduleCompletion(
  run: StoredRun,
  status: "completed" | "failed" | "cancelled"
): Promise<"completed" | "failed" | "cancelled"> {
  if (!run.scheduleId) {
    return status;
  }
  let completedStatus = status;
  let failureReason = status === "failed" ? run.errorMessage : undefined;
  if (status === "completed") {
    const schedule = await scheduleStore.getSchedule(run.scheduleId);
    const sessionProfileId = schedule?.runConfig.sessionProfileId;
    const profile = sessionProfileId ? await sessionManager.getProfile(sessionProfileId) : undefined;
    const manifest = profile ? await runArtifacts.getManifest(run.id) : null;
    if (profile && manifest && capturedOnlyConfiguredLoginPage(manifest, profile)) {
      completedStatus = "failed";
      failureReason = "The scheduled run captured only the configured login page, so it was not counted as a successful scrape.";
      await sessionManager.markSessionExpired(sessionProfileId!, "A scheduled run captured only the login page. Sign in again and recheck this session.");
    }
  }
  const updated = await scheduler?.completeAttempt(run.scheduleId, run.id, completedStatus, failureReason);
  if (!updated) {
    pendingScheduleCompletions.set(run.id, { scheduleId: run.scheduleId, status: completedStatus, failureReason });
  }
  return completedStatus;
}

async function completeRunWithNotifications(run: StoredRun): Promise<void> {
  let completedStatus: "completed" | "failed" | "cancelled" = run.status === "failed" ? "failed" : "completed";
  try {
    completedStatus = await recordScheduleCompletion(run, completedStatus);
  } catch {
    logSystemMessage("A completed run could not finish its schedule bookkeeping. The saved run is still available for review.");
  }
  const notifiedRun = completedStatus === "failed" && run.status !== "failed" ? { ...run, status: "failed" as const } : run;
  localNotifications?.notifyRun(notifiedRun);
  if (notifiedRun.status === "completed") {
    const manifest = await runArtifacts.getManifest(run.id).catch(() => null);
    localNotifications?.notifyChanges(manifest?.changeSummary);
  }
  try {
    const cleanup = await runHistoryService.applyRetention(runCoordinator.getSnapshot().runId);
    if (cleanup.historyDeleted > 0) {
      logSystemMessage(`Run history retention removed ${cleanup.historyDeleted} older ${cleanup.historyDeleted === 1 ? "run" : "runs"}.`);
    }
  } catch {
    logSystemMessage("Run history retention could not finish. Existing run history is still available.");
  }
}

async function applyPendingScheduleCompletion(scheduleId: string, runId: string): Promise<ScheduledJob | undefined> {
  const pending = pendingScheduleCompletions.get(runId);
  if (!pending || pending.scheduleId !== scheduleId) {
    return undefined;
  }
  pendingScheduleCompletions.delete(runId);
  return scheduler.completeAttempt(scheduleId, runId, pending.status, pending.failureReason);
}

function emitSessions(profiles: SessionProfile[], sessionWindow: SessionWindowState): void {
  localNotifications?.observeSessions(profiles);
  sendEvent({ type: "session-updated", sessions: profiles, sessionWindow });
}

function emitSchedules(schedules: ScheduledJob[]): void {
  sendEvent({ type: "schedule-updated", schedules });
}

async function getScheduleHealthReports(): Promise<ScheduleHealthReport[]> {
  const schedules = await scheduler.listSchedules();
  return Promise.all(
    schedules.map(async (schedule) => {
      const sessionProfileId = schedule.runConfig.sessionProfileId;
      const profile = sessionProfileId ? await sessionManager.getProfile(sessionProfileId) : undefined;
      const session = !sessionProfileId
        ? { status: "not-required" as const, summary: "This job does not require a saved login session." }
        : !profile
          ? { status: "missing" as const, summary: "The saved session selected by this job no longer exists." }
          : profile.health?.status === "healthy"
            ? { status: "healthy" as const, summary: profile.health.message ?? "The saved session is healthy.", profileName: profile.name }
            : profile.health?.status === "expired"
              ? { status: "expired" as const, summary: profile.health.message ?? "The saved session is expired or signed out.", profileName: profile.name }
              : { status: "unknown" as const, summary: profile.health?.message ?? "The saved session has not been confirmed healthy.", profileName: profile.name };
      return {
        scheduleId: schedule.id,
        activeRunId: schedule.lastAttempt?.status === "running" ? schedule.lastAttempt.runId : undefined,
        windowsTask: await windowsTaskScheduler.getHealth(schedule),
        session
      };
    })
  );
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
  const devUrl = app.isPackaged ? null : getAllowedDevelopmentRendererUrl(process.env.VITE_DEV_SERVER_URL);
  const rendererUrl = devUrl ?? getBundledRendererUrl(appPath);
  approvedRendererUrl = rendererUrl;
  mainWindow = new BrowserWindow({
    width: 1560,
    height: 960,
    minWidth: 1280,
    minHeight: 820,
    backgroundColor: "#12100c",
    title: "RAS WebScraper",
    webPreferences: {
      ...MAIN_WINDOW_WEB_PREFERENCES,
      preload: preloadPath
    }
  });

  mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
    if (!isApprovedRendererNavigation(targetUrl, rendererUrl)) {
      event.preventDefault();
    }
  });
  mainWindow.webContents.on("will-redirect", (event, targetUrl) => {
    if (!isApprovedRendererNavigation(targetUrl, rendererUrl)) {
      event.preventDefault();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  mainWindow.webContents.session.on("will-download", (event) => event.preventDefault());

  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(join(appPath, "dist", "index.html"));
  }
}

function registerIpcHandler(channel: string, handler: (...args: unknown[]) => unknown | Promise<unknown>): void {
  ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    const senderUrl = event.senderFrame?.url ?? event.sender.getURL();
    if (!isApprovedIpcSender(senderUrl, approvedRendererUrl, event.sender === mainWindow?.webContents)) {
      throw new Error("This request was rejected.");
    }
    try {
      return await handler(...args);
    } catch (error) {
      if (error instanceof IpcValidationError) {
        throw new Error(error.message);
      }
      console.error(`IPC request failed: ${channel}`, error);
      throw new Error("The requested operation could not be completed.");
    }
  });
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
      isTcdbHostname(parsed.hostname) &&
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

async function runManagedPreflight(config: ScrapeJobConfig, options: { forceSessionHealth?: boolean } = {}) {
  const sessionWindow = sessionManager.getWindowState();
  if (config.sessionProfileId && !(sessionWindow.active && sessionWindow.profileId === config.sessionProfileId)) {
    await sessionManager.checkSessionHealth(config.sessionProfileId, { force: options.forceSessionHealth }).catch(() => undefined);
  }
  return runScrapePreflight(config, {
    getSessionProfile: (profileId) => sessionManager.getProfile(profileId),
    getSessionWindowState: () => sessionManager.getWindowState()
  });
}

async function startManagedRun(
  config: ScrapeJobConfig,
  reason: "manual" | "scheduled",
  context: {
    runTrigger?: RunTrigger;
    scheduleId?: string;
    scheduleName?: string;
    resumeCheckpoint?: CrawlRunCheckpointRecord;
    retryPlan?: TargetedRetryPlan;
  } = {}
): Promise<{ ok: boolean; runId?: string; error?: string }> {
  const normalizedConfig = normalizeScrapeConfig(config);
  const validation = validateConfig(normalizedConfig);
  if (validation) {
    return {
      ok: false,
      error: validation
    };
  }

  const preflight = await runManagedPreflight(normalizedConfig, { forceSessionHealth: reason === "scheduled" });
  const blockingCheck = preflight.checks.find((check) => check.status === "error");
  if (blockingCheck) {
    return {
      ok: false,
      error: `Preflight blocked this run: ${blockingCheck.summary}`
    };
  }

  if (reason === "scheduled" && normalizedConfig.sessionProfileId) {
    const sessionProfile = await sessionManager.getProfile(normalizedConfig.sessionProfileId);
    if (sessionProfile?.health?.status !== "healthy") {
      return {
        ok: false,
        error: "Scheduled authenticated runs require a healthy saved session. Sign in again or configure and pass the session health check first."
      };
    }
  }

  const sessionWindow = sessionManager.getWindowState();
  if (normalizedConfig.sessionProfileId && sessionWindow.active && sessionWindow.profileId === normalizedConfig.sessionProfileId) {
    return {
      ok: false,
      error: "Close the active login session window before using that saved session in a scrape run."
    };
  }

  return runCoordinator.start(
    normalizedConfig,
    async ({ runId, config: coordinatedConfig, abortSignal, registerSeleniumDriver, registerChildProcess }) => {
      const sessionLease = coordinatedConfig.sessionProfileId
        ? sessionManager.acquireProfileLease(coordinatedConfig.sessionProfileId)
        : undefined;
      if (coordinatedConfig.sessionProfileId && !sessionLease) {
        throw new Error("The selected saved session is currently in use.");
      }
      try {
        const sessionProfile = await sessionManager.touchProfile(coordinatedConfig.sessionProfileId);
        const control = await startScrapeRun(coordinatedConfig, runStore, sendEvent, {
          runId,
          sessionProfileDir: sessionProfile?.profileDir,
          sessionProfileName: sessionProfile?.name,
          runTrigger: context.runTrigger ?? (reason === "scheduled" ? "scheduled" : "manual"),
          scheduleId: context.scheduleId,
          scheduleName: context.scheduleName,
          abortSignal,
          onSeleniumDriverCreated: registerSeleniumDriver,
          onChildProcessCreated: registerChildProcess,
          crawlIndex: crawlIndexStore,
          crawlCheckpoints: crawlCheckpointStore,
          resumeCheckpoint: context.resumeCheckpoint,
          retryPlan: context.retryPlan
        });
        return {
          stop: control.stop,
          finished: control.finished.finally(() => sessionLease?.release())
        };
      } catch (error) {
        sessionLease?.release();
        throw error;
      }
    },
    { runIdPrefix: reason === "scheduled" ? "scheduled" : undefined, runId: context.resumeCheckpoint?.runId }
  );
}

async function resumeManagedRun(runId: string): Promise<{ ok: boolean; runId?: string; error?: string }> {
  const checkpoint = await crawlCheckpointStore.getResumable(runId);
  if (!checkpoint) {
    return { ok: false, error: "This run has no resumable checkpoint." };
  }
  return startManagedRun(checkpoint.config, checkpoint.run.scheduleId ? "scheduled" : "manual", {
    runTrigger: checkpoint.run.trigger,
    scheduleId: checkpoint.run.scheduleId,
    scheduleName: checkpoint.run.scheduleName,
    resumeCheckpoint: checkpoint
  });
}

async function retryFailedManagedRun(runId: string): Promise<{ ok: boolean; runId?: string; error?: string }> {
  const sourceRun = await runStore.getRun(runId);
  if (!sourceRun) {
    return { ok: false, error: "Run not found." };
  }
  const manifest = await runArtifacts.getManifest(runId);
  if (!manifest) {
    return { ok: false, error: "This run no longer has a readable manifest to retry." };
  }
  const retryPlan = createTargetedRetryPlan(manifest);
  if (!retryPlan) {
    return { ok: false, error: "This run has no retryable failed pages or assets." };
  }
  return startManagedRun(manifest.config, "manual", { runTrigger: "retry", retryPlan });
}

async function markScheduleTriggered(
  schedule: ScheduledJob,
  attempt: ScheduleAttempt,
  options: { advanceNextRun?: boolean; retryOnFailure?: boolean } = {}
): Promise<ScheduledJob> {
  const updatedSchedule = await scheduler.markTriggered(schedule.id, attempt, options);
  if (!updatedSchedule) {
    throw new Error(`Unable to update schedule state for ${schedule.id}`);
  }
  return updatedSchedule;
}

async function runSavedSchedule(
  scheduleId: string,
  options: { advanceNextRun?: boolean; attemptSource?: ScheduleAttemptSource; retryOnFailure?: boolean } = {}
): Promise<{ ok: boolean; runId?: string; error?: string; schedule?: ScheduledJob }> {
  const savedSchedule = await scheduleStore.getSchedule(scheduleId);
  if (!savedSchedule) {
    return {
      ok: false,
      error: `Schedule not found: ${scheduleId}`
    };
  }

  const schedule = withScheduleDefaults(savedSchedule);
  const attemptStartedAt = new Date();
  const attemptSource = options.attemptSource ?? "ui";
  const started = await startManagedRun(schedule.runConfig, "scheduled", {
    runTrigger: options.advanceNextRun ?? true ? "scheduled" : "schedule-run-now",
    scheduleId: schedule.id,
    scheduleName: schedule.name
  });
  if (!started.ok) {
    const rejectedSchedule = await scheduler.recordRejectedAttempt(
      schedule.id,
      attemptSource,
      started.error ?? "The run coordinator did not accept this schedule.",
      attemptStartedAt,
      options.retryOnFailure ?? false
    );
    if (options.retryOnFailure || attemptSource === "windows-task") {
      localNotifications?.notifyScheduledRunBlocked();
    }
    return { ...started, schedule: rejectedSchedule };
  }

  const updatedSchedule = await markScheduleTriggered(
    schedule,
    {
      source: attemptSource,
      status: "running",
      startedAt: attemptStartedAt.toISOString(),
      runId: started.runId
    },
    {
      advanceNextRun: options.advanceNextRun,
      retryOnFailure: options.retryOnFailure
    }
  );
  const completedSchedule = await applyPendingScheduleCompletion(schedule.id, started.runId!);
  return { ok: true, runId: started.runId, schedule: completedSchedule ?? updatedSchedule };
}

if (!isPrimaryInstance) {
  app.exit(0);
} else {
  app.on("second-instance", (_event, commandLine, _workingDirectory, additionalData) => {
    const scheduleId = readForwardedScheduleId(commandLine, additionalData);
    if (scheduleId) {
      enqueueForwardedSchedule(scheduleId);
      return;
    }
    focusPrimaryWindow();
  });

  app.whenReady().then(async () => {
  const userDataPath = app.getPath("userData");
  const appPath = app.getAppPath();
  for (const envPath of getEnvCandidatePaths(appPath, userDataPath, app.isPackaged)) {
    loadEnv({ path: envPath, override: false });
  }
  const database = await AppDatabase.create(join(userDataPath, "app.sqlite"), {
    runsPath: join(userDataPath, "runs.json"),
    sessionsPath: join(userDataPath, "sessions.json"),
    schedulesPath: join(userDataPath, "schedules.json")
  });
  const databaseRecoveryMessage = database.getRecoveryMessage();
  runStore = new RunStore(database);
  runHistoryService = new RunHistoryService(runStore, database);
  crawlIndexStore = new CrawlIndexStore(database);
  crawlCheckpointStore = new CrawlCheckpointStore(database);
  const recoveredRuns = await crawlCheckpointStore.recoverInterruptedRuns();
  runCoordinator = new RunCoordinator();
  runArtifacts = new RunArtifactService((runId) => runStore.getRun(runId));
  registerRunArtifactProtocol(runArtifacts);
  sessionStore = new SessionStore(database);
  scheduleStore = new ScheduleStore(database);
  sessionManager = new SessionManager(
    sessionStore,
    join(userDataPath, "session-profiles"),
    emitSessions
  );
  localNotifications = new LocalNotificationService(
    {
      isSupported: () => Notification.isSupported(),
      show: ({ title, body }) => new Notification({ title, body, silent: false }).show()
    },
    logSystemMessage
  );
  scheduler = new SchedulerService(
    scheduleStore,
    emitSchedules,
    async (schedule) => (await runSavedSchedule(schedule.id, { attemptSource: "ui", retryOnFailure: true })).ok,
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
  if (recoveredRuns.length > 0) {
    logSystemMessage(`${recoveredRuns.length} interrupted crawl ${recoveredRuns.length === 1 ? "was" : "were"} restored and can be resumed from Run details.`);
  }

  if (!headlessScheduleId) {
    createWindow();
    await scheduler.start();
    await windowsTaskScheduler.syncAll(await scheduler.listSchedules());
  } else {
    await scheduler.loadSchedules();
  }
  if (databaseRecoveryMessage) {
    logSystemMessage(databaseRecoveryMessage);
  }
  emitSessions(await sessionStore.listProfiles(), sessionManager.getWindowState());
  const headlessSchedule = headlessScheduleId ? await scheduleStore.getSchedule(headlessScheduleId) : undefined;
  const initialSchedules = headlessSchedule ? [withScheduleDefaults(headlessSchedule)] : await scheduler.listSchedules();
  emitSchedules(initialSchedules);

  if (headlessScheduleId) {
    const started = await runSavedSchedule(headlessScheduleId, {
      advanceNextRun: true,
      attemptSource: "windows-task"
    });
    applicationServicesReady = true;
    void processForwardedSchedules();
    if (!started.ok || !started.runId) {
      console.error(started.error ?? "Unable to start scheduled run.");
      app.exit(1);
      return;
    }

    await runCoordinator.waitForCompletion(started.runId);
    await shutdownLocalEnrichmentWorker();
    app.exit(0);
    return;
  }

  applicationServicesReady = true;
  void processForwardedSchedules();

  registerIpcHandler("dialog:pickSaveDirectory", async () => {
    const dialogOptions: OpenDialogOptions = {
      title: "Choose save folder for this scrape run",
      properties: ["openDirectory", "createDirectory"]
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  registerIpcHandler("shell:openExternal", async (targetUrl): Promise<boolean> => {
    try {
      const safeUrl = requireSafeExternalUrl(targetUrl);
      if (!isSafeExternalHttpUrl(safeUrl)) {
        return false;
      }
      await shell.openExternal(safeUrl);
      return true;
    } catch {
      return false;
    }
  });

  registerIpcHandler("scraper:runs", async (): Promise<StoredRun[]> => (await runStore.listRunsPage(1, 25)).items);
  registerIpcHandler("run-history:page", async (request) => {
    const { page, pageSize } = validateRunHistoryPage(request);
    return runStore.listRunsPage(page, pageSize);
  });
  registerIpcHandler("run-history:retention", async () => runHistoryService.getRetentionSettings());
  registerIpcHandler("run-history:save-retention", async (settings) => runHistoryService.saveRetentionSettings(validateRunHistoryRetention(settings)));
  registerIpcHandler("run-history:apply-retention", async () => runHistoryService.applyRetention(runCoordinator.getSnapshot().runId));
  registerIpcHandler("run-history:delete", async (runId, mode, vacuumAfterCleanup) =>
    runHistoryService.deleteRun(requireIdentifier(runId, "Run"), validateRunHistoryDeleteMode(mode), {
      protectedRunId: runCoordinator.getSnapshot().runId,
      vacuumAfterCleanup: validateOptionalBoolean(vacuumAfterCleanup, "Run history vacuum setting")
    })
  );
  registerIpcHandler("scraper:manifest", async (runId) => runArtifacts.getManifest(requireIdentifier(runId, "Run")));
  registerIpcHandler("scraper:export-report", async (runId): Promise<RunReportExportResult> => {
    const run = await runStore.getRun(requireIdentifier(runId, "Run"));
    if (!run) {
      return { ok: false, error: "Run not found." };
    }
    const result = await exportRunReport(run.rootOutputDir);
    return result.ok
      ? { ok: true, generatedArtifactIds: ["html", "media-html", "markdown", "pages-csv", "assets-csv", "cards-csv", "cards-json"] }
      : { ok: false, error: "Unable to export the report bundle." };
  });
  registerIpcHandler("scraper:report-bundle", async (runId): Promise<RunReportBundle> => {
    const run = await runStore.getRun(requireIdentifier(runId, "Run"));
    return run ? getRunReportBundle(run.rootOutputDir) : { files: [] };
  });
  registerIpcHandler("run-artifact:read-text", async (runId, artifactId, maxChars) =>
    runArtifacts.readTextSnippet(
      requireIdentifier(runId, "Run"),
      requireRunArtifactId(artifactId) as import("../shared/run-artifacts").RunArtifactId,
      requireSnippetLength(maxChars)
    )
  );
  registerIpcHandler("run-artifact:reveal", async (runId, artifactId): Promise<boolean> => {
    const artifact = await runArtifacts.resolve(
      requireIdentifier(runId, "Run"),
      requireRunArtifactId(artifactId) as import("../shared/run-artifacts").RunArtifactId
    );
    if (!artifact) {
      return false;
    }
    try {
      if (artifact.isDirectory) {
        return (await shell.openPath(artifact.path)).length === 0;
      }
      shell.showItemInFolder(artifact.path);
      return true;
    } catch {
      return false;
    }
  });
  registerIpcHandler("run-artifact:open", async (runId, artifactId): Promise<boolean> => {
    const artifact = await runArtifacts.resolve(
      requireIdentifier(runId, "Run"),
      requireRunArtifactId(artifactId) as import("../shared/run-artifacts").RunArtifactId
    );
    if (!artifact || !artifact.canOpen) {
      return false;
    }
    try {
      return (await shell.openPath(artifact.path)).length === 0;
    } catch {
      return false;
    }
  });
  registerIpcHandler("docs:release-notes", async (): Promise<ReleaseNotesDocument> => {
    const releaseNotesPath = resolveOptionalAppDocumentPath("RELEASE_NOTES.md");
    if (!releaseNotesPath) {
      return { content: null };
    }
    try {
      const raw = await readFile(releaseNotesPath, "utf8");
      return { content: raw };
    } catch {
      return { content: null };
    }
  });
  registerIpcHandler("docs:open-release-notes", async (): Promise<boolean> => {
    const releaseNotesPath = resolveOptionalAppDocumentPath("RELEASE_NOTES.md");
    if (!releaseNotesPath) {
      return false;
    }
    return (await shell.openPath(releaseNotesPath)).length === 0;
  });
  registerIpcHandler("scraper:start", async (config) => startManagedRun(validateScrapeJobConfig(config), "manual"));
  registerIpcHandler("scraper:preflight", async (config) => runManagedPreflight(normalizeScrapeConfig(validateScrapeJobConfig(config))));
  registerIpcHandler("scraper:resume", async (runId) => resumeManagedRun(requireIdentifier(runId, "Run")));
  registerIpcHandler("scraper:retry-failed", async (runId) => retryFailedManagedRun(requireIdentifier(runId, "Run")));
  registerIpcHandler("scraper:stop", async () => {
    return runCoordinator.stop();
  });

  registerIpcHandler("sessions:list", async (): Promise<SessionProfile[]> => sessionManager.listProfiles());
  registerIpcHandler("sessions:open", async (request): Promise<SessionProfile> =>
    sessionManager.openLoginSession(validateLoginSessionRequest(request))
  );
  registerIpcHandler("sessions:health", async (profileId): Promise<SessionProfile> =>
    sessionManager.checkSessionHealth(requireIdentifier(profileId, "Session profile"), { force: true })
  );
  registerIpcHandler("sessions:close", async (): Promise<boolean> => sessionManager.closeLoginSession());
  registerIpcHandler("sessions:delete", async (profileId): Promise<boolean> => sessionManager.deleteProfile(requireIdentifier(profileId, "Session profile")));
  registerIpcHandler("sessions:state", async (): Promise<SessionWindowState> => sessionManager.getWindowState());

  registerIpcHandler("schedules:list", async (): Promise<ScheduledJob[]> => scheduler.listSchedules());
  registerIpcHandler("schedules:health", async (): Promise<ScheduleHealthReport[]> => getScheduleHealthReports());
  registerIpcHandler(
    "schedules:save",
    async (schedule) => {
      const validatedSchedule = validateSchedule(schedule);
      const saved = await scheduler.saveSchedule({
        ...validatedSchedule,
        runConfig: normalizeScrapeConfig(validatedSchedule.runConfig)
      });
      await windowsTaskScheduler.syncSchedule(saved);
      return saved;
    }
  );
  registerIpcHandler("schedules:delete", async (scheduleId): Promise<boolean> => {
    const validScheduleId = requireIdentifier(scheduleId, "Schedule");
    const deleted = await scheduler.deleteSchedule(validScheduleId);
    if (deleted) {
      await windowsTaskScheduler.deleteSchedule(validScheduleId);
    }
    return deleted;
  });
  registerIpcHandler("schedules:run-now", async (scheduleId) => {
    const validScheduleId = requireIdentifier(scheduleId, "Schedule");
    const savedSchedule = await scheduleStore.getSchedule(validScheduleId);
    const started = await runSavedSchedule(validScheduleId, {
      advanceNextRun: savedSchedule ? withScheduleDefaults(savedSchedule).executionMode !== "windows-task" : true,
      attemptSource: "ui"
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
  }).catch((error) => {
    console.error(`RAS WebScraper could not start safely: ${error instanceof Error ? error.message : "Unknown startup error"}`);
    app.exit(1);
  });

  app.on("before-quit", () => {
    void runCoordinator?.stop();
    void sessionManager?.closeLoginSession();
    void scheduler?.stop();
    void shutdownLocalEnrichmentWorker();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}
