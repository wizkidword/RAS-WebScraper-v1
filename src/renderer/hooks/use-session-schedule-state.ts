import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type {
  ScheduledJob,
  ScheduleHealthReport,
  ScrapeJobConfig,
  ScraperAPI,
  SessionProfile,
  SessionWindowState
} from "../../shared/types";
import { withScheduleDefaults } from "../../shared/schedules";
import {
  createDefaultScheduleDraft,
  defaultConfig,
  formatScheduleExecutionMode,
  normalizeScrapeConfig,
  toScheduleSavePayload,
  type SaveSchedulePayload
} from "../app-shell-support";

interface SessionScheduleStateOptions {
  scraperAPI: ScraperAPI;
  hasDesktopAPI: boolean;
  config: ScrapeJobConfig;
  setConfig: Dispatch<SetStateAction<ScrapeJobConfig>>;
  setStatusMessage: Dispatch<SetStateAction<string>>;
}

export function normalizeSavedSchedules(schedules: ScheduledJob[]): ScheduledJob[] {
  return schedules.map((schedule) => withScheduleDefaults(schedule));
}

export function toggleScheduleWeekday(draft: SaveSchedulePayload, value: number): SaveSchedulePayload {
  const currentDays = draft.weekdays ?? [];
  return {
    ...draft,
    weekdays: currentDays.includes(value)
      ? currentDays.filter((day) => day !== value)
      : [...currentDays, value].sort((left, right) => left - right)
  };
}

export function useSessionScheduleState({
  scraperAPI,
  hasDesktopAPI,
  config,
  setConfig,
  setStatusMessage
}: SessionScheduleStateOptions) {
  const [sessions, setSessions] = useState<SessionProfile[]>([]);
  const [sessionWindow, setSessionWindow] = useState<SessionWindowState>({ active: false });
  const [schedules, setSchedules] = useState<ScheduledJob[]>([]);
  const [scheduleHealth, setScheduleHealth] = useState<ScheduleHealthReport[]>([]);
  const [isScheduleHealthLoading, setIsScheduleHealthLoading] = useState(false);
  const [loginSessionName, setLoginSessionName] = useState("Default login");
  const [loginUrl, setLoginUrl] = useState("https://example.com/login");
  const [healthCheckUrl, setHealthCheckUrl] = useState("https://example.com/account");
  const [expectedHealthUrl, setExpectedHealthUrl] = useState("");
  const [expectedHealthSelector, setExpectedHealthSelector] = useState("");
  const [checkingSessionId, setCheckingSessionId] = useState<string | null>(null);
  const [scheduleDraft, setScheduleDraft] = useState<SaveSchedulePayload>(() => createDefaultScheduleDraft(defaultConfig));

  const refreshScheduleHealth = useCallback(async () => {
    if (!hasDesktopAPI) {
      setScheduleHealth([]);
      return;
    }
    setIsScheduleHealthLoading(true);
    try {
      setScheduleHealth(await scraperAPI.getScheduleHealth());
    } catch {
      // Keep the most recent successful health snapshot visible.
    } finally {
      setIsScheduleHealthLoading(false);
    }
  }, [hasDesktopAPI, scraperAPI]);

  const applySessionUpdate = useCallback(
    (nextSessions: SessionProfile[], nextSessionWindow: SessionWindowState) => {
      setSessions(nextSessions);
      setSessionWindow(nextSessionWindow);
      void refreshScheduleHealth();
    },
    [refreshScheduleHealth]
  );

  const applyScheduleUpdate = useCallback(
    (nextSchedules: ScheduledJob[]) => {
      setSchedules(normalizeSavedSchedules(nextSchedules));
      void refreshScheduleHealth();
    },
    [refreshScheduleHealth]
  );

  useEffect(() => {
    if (!hasDesktopAPI) {
      return;
    }

    let cancelled = false;
    void Promise.all([
      scraperAPI.listSessions(),
      scraperAPI.getSessionWindowState(),
      scraperAPI.listSchedules(),
      scraperAPI.getScheduleHealth()
    ]).then(([sessionProfiles, sessionState, savedSchedules, healthReports]) => {
      if (cancelled) {
        return;
      }
      setSessions(sessionProfiles);
      setSessionWindow(sessionState);
      setSchedules(normalizeSavedSchedules(savedSchedules));
      setScheduleHealth(healthReports);
    });

    return () => {
      cancelled = true;
    };
  }, [hasDesktopAPI, scraperAPI]);

  const openLoginSession = useCallback(async () => {
    const profile = await scraperAPI.openLoginSession({
      name: loginSessionName,
      loginUrl,
      healthCheckUrl: healthCheckUrl || undefined,
      expectedHealthUrl: expectedHealthUrl || undefined,
      expectedHealthSelector: expectedHealthSelector || undefined,
      existingProfileId: config.sessionProfileId || undefined
    });
    setConfig((current) => ({
      ...current,
      sessionProfileId: profile.id
    }));
    setStatusMessage(`Login session opened for ${profile.name}. Sign in in the Chrome window, then close it here.`);
  }, [config.sessionProfileId, expectedHealthSelector, expectedHealthUrl, healthCheckUrl, loginSessionName, loginUrl, scraperAPI, setConfig, setStatusMessage]);

  const checkSessionHealth = useCallback(async (profileId: string) => {
    setCheckingSessionId(profileId);
    try {
      const profile = await scraperAPI.checkSessionHealth(profileId);
      setSessions((current) => current.map((session) => session.id === profile.id ? profile : session));
      setStatusMessage(
        profile.health?.status === "healthy"
          ? `${profile.name} passed its session health check.`
          : profile.health?.status === "expired"
            ? `${profile.name} looks signed out or expired. Open its login window and sign in again.`
            : `${profile.name} could not be confirmed. Configure an expected URL or selector, then check again.`
      );
    } catch (error) {
      setStatusMessage(error instanceof Error ? `Session health check could not run: ${error.message}` : "Session health check could not run.");
    } finally {
      setCheckingSessionId(null);
    }
  }, [scraperAPI, setStatusMessage]);

  const editSessionHealth = useCallback((session: SessionProfile) => {
    setConfig((current) => ({ ...current, sessionProfileId: session.id }));
    setLoginSessionName(session.name);
    setLoginUrl(session.loginUrl || "");
    setHealthCheckUrl(session.healthCheck?.url || session.loginUrl || "");
    setExpectedHealthUrl(session.healthCheck?.expectedUrl || "");
    setExpectedHealthSelector(session.healthCheck?.expectedSelector || "");
    setStatusMessage(`Loaded ${session.name}. Update its health-check details, then open the login window to save them.`);
  }, [setConfig, setStatusMessage]);

  const closeLoginSession = useCallback(async () => {
    await scraperAPI.closeLoginSession();
    setStatusMessage("Login session window closed. The profile remains saved for future scrapes.");
  }, [scraperAPI, setStatusMessage]);

  const deleteSession = useCallback(async (profileId: string) => {
    await scraperAPI.deleteSession(profileId);
    if (config.sessionProfileId === profileId) {
      setConfig((current) => ({ ...current, sessionProfileId: "" }));
    }
  }, [config.sessionProfileId, scraperAPI, setConfig]);

  const saveSchedule = useCallback(async () => {
    const normalizedConfig = normalizeScrapeConfig(config);
    const saved = await scraperAPI.saveSchedule({
      ...scheduleDraft,
      runConfig: {
        ...normalizedConfig,
        sessionProfileId: normalizedConfig.sessionProfileId || undefined
      }
    });
    const normalized = withScheduleDefaults(saved);
    setScheduleDraft((current) => ({
      ...current,
      id: normalized.id,
      name: normalized.name,
      executionMode: normalized.executionMode
    }));
    setStatusMessage(`Saved schedule: ${normalized.name} (${formatScheduleExecutionMode(normalized.executionMode)})`);
    void refreshScheduleHealth();
  }, [config, refreshScheduleHealth, scheduleDraft, scraperAPI, setStatusMessage]);

  const resetScheduleEditor = useCallback(() => {
    setScheduleDraft(createDefaultScheduleDraft(normalizeScrapeConfig(config)));
  }, [config]);

  const editSchedule = useCallback((schedule: ScheduledJob) => {
    const payload = toScheduleSavePayload(schedule);
    setScheduleDraft(payload);
    setConfig(normalizeScrapeConfig(payload.runConfig));
    setStatusMessage(`Loaded schedule into the editor: ${schedule.name}`);
  }, [setConfig, setStatusMessage]);

  const toggleScheduleEnabled = useCallback(async (schedule: ScheduledJob) => {
    const payload = toScheduleSavePayload(schedule);
    const saved = await scraperAPI.saveSchedule({
      ...payload,
      enabled: !schedule.enabled
    });
    const normalized = withScheduleDefaults(saved);
    setStatusMessage(
      `${normalized.name} is now ${normalized.enabled ? "enabled" : "paused"} (${formatScheduleExecutionMode(normalized.executionMode)}).`
    );
    void refreshScheduleHealth();
  }, [refreshScheduleHealth, scraperAPI, setStatusMessage]);

  const runScheduleNow = useCallback(async (schedule: ScheduledJob) => {
    setStatusMessage(`Starting saved schedule: ${schedule.name}...`);
    const result = await scraperAPI.runScheduleNow(schedule.id);
    if (!result.ok) {
      setStatusMessage(result.error ?? `Unable to start schedule: ${schedule.name}`);
      return;
    }
    setStatusMessage(`Saved schedule started: ${schedule.name}`);
  }, [scraperAPI, setStatusMessage]);

  const deleteSchedule = useCallback(async (schedule: ScheduledJob) => {
    const deleted = await scraperAPI.deleteSchedule(schedule.id);
    if (!deleted) {
      setStatusMessage(`Unable to delete schedule: ${schedule.name}`);
      return;
    }
    if (scheduleDraft.id === schedule.id) {
      setScheduleDraft(createDefaultScheduleDraft(config));
    }
    setStatusMessage(`Deleted schedule: ${schedule.name}`);
    void refreshScheduleHealth();
  }, [config, refreshScheduleHealth, scheduleDraft.id, scraperAPI, setStatusMessage]);

  const toggleWeekday = useCallback((value: number) => {
    setScheduleDraft((current) => toggleScheduleWeekday(current, value));
  }, []);

  return {
    sessions,
    sessionWindow,
    schedules,
    scheduleHealth,
    isScheduleHealthLoading,
    loginSessionName,
    setLoginSessionName,
    loginUrl,
    setLoginUrl,
    healthCheckUrl,
    setHealthCheckUrl,
    expectedHealthUrl,
    setExpectedHealthUrl,
    expectedHealthSelector,
    setExpectedHealthSelector,
    checkingSessionId,
    scheduleDraft,
    setScheduleDraft,
    refreshScheduleHealth,
    applySessionUpdate,
    applyScheduleUpdate,
    openLoginSession,
    checkSessionHealth,
    editSessionHealth,
    closeLoginSession,
    deleteSession,
    saveSchedule,
    resetScheduleEditor,
    editSchedule,
    toggleScheduleEnabled,
    runScheduleNow,
    deleteSchedule,
    toggleWeekday
  };
}
