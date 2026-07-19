import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import type {
  RunHistoryCleanupResult,
  RunHistoryDeleteMode,
  RunHistoryRetentionSettings,
  ScraperAPI,
  StoredRun
} from "../../shared/types";
import { upsertRecentRun } from "../app-shell-support";

export const RUN_HISTORY_PAGE_SIZE = 25;

interface RunHistoryStateOptions {
  scraperAPI: ScraperAPI;
  hasDesktopAPI: boolean;
  setStatusMessage: Dispatch<SetStateAction<string>>;
}

export function describeRunHistoryCleanup(result: RunHistoryCleanupResult): string {
  if (result.historyDeleted === 0) {
    return result.protectedRuns > 0 ? "The active run was kept safe; no history was removed." : "No run history matched that cleanup.";
  }
  const parts = [`Removed ${result.historyDeleted} ${result.historyDeleted === 1 ? "run" : "runs"} from history.`];
  if (result.outputFoldersDeleted > 0) {
    parts.push(`Deleted ${result.outputFoldersDeleted} unshared output ${result.outputFoldersDeleted === 1 ? "folder" : "folders"}.`);
  }
  if (result.outputFoldersSkipped > 0) {
    parts.push(`Kept ${result.outputFoldersSkipped} shared or unverified output ${result.outputFoldersSkipped === 1 ? "folder" : "folders"} safe.`);
  }
  if (result.databaseVacuumed) {
    parts.push("Compacted the local history database.");
  }
  return parts.join(" ");
}

export function getRunHistoryTargetPage(currentPage: number, remainingTotal: number): number {
  const remainingPageCount = Math.max(1, Math.ceil(Math.max(0, remainingTotal) / RUN_HISTORY_PAGE_SIZE));
  return Math.max(1, Math.min(currentPage, remainingPageCount));
}

export function useRunHistoryState({ scraperAPI, hasDesktopAPI, setStatusMessage }: RunHistoryStateOptions) {
  const [recentRuns, setRecentRuns] = useState<StoredRun[]>([]);
  const [runHistoryPage, setRunHistoryPage] = useState(1);
  const [runHistoryTotal, setRunHistoryTotal] = useState(0);
  const [isRunHistoryLoading, setIsRunHistoryLoading] = useState(false);
  const [isRunHistoryCleanupRunning, setIsRunHistoryCleanupRunning] = useState(false);
  const [runHistoryRetention, setRunHistoryRetention] = useState<RunHistoryRetentionSettings>({
    deleteMode: "history-only",
    vacuumAfterCleanup: false
  });
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const selectRun = useCallback((run: StoredRun) => {
    setRecentRuns((current) => {
      if (!current.some((candidate) => candidate.id === run.id)) {
        setRunHistoryTotal((total) => total + 1);
      }
      return upsertRecentRun(current, run);
    });
    setRunHistoryPage(1);
    setSelectedRunId(run.id);
  }, []);

  const loadRunHistory = useCallback(async (page = 1) => {
    if (!hasDesktopAPI) {
      return;
    }
    setIsRunHistoryLoading(true);
    try {
      const history = await scraperAPI.getRunHistory({ page, pageSize: RUN_HISTORY_PAGE_SIZE });
      setRecentRuns(history.items);
      setRunHistoryPage(history.page);
      setRunHistoryTotal(history.total);
      setSelectedRunId((current) => history.items.some((run) => run.id === current) ? current : history.items[0]?.id ?? null);
    } catch {
      setStatusMessage("Run history could not be loaded. Your saved runs were not changed.");
    } finally {
      setIsRunHistoryLoading(false);
    }
  }, [hasDesktopAPI, scraperAPI, setStatusMessage]);

  useEffect(() => {
    if (!hasDesktopAPI) {
      return;
    }

    let cancelled = false;
    void Promise.all([
      scraperAPI.getRunHistory({ page: 1, pageSize: RUN_HISTORY_PAGE_SIZE }),
      scraperAPI.getRunHistoryRetention()
    ]).then(([history, retention]) => {
      if (cancelled) {
        return;
      }
      setRecentRuns(history.items);
      setRunHistoryPage(history.page);
      setRunHistoryTotal(history.total);
      setRunHistoryRetention(retention);
      setSelectedRunId((current) => current ?? history.items[0]?.id ?? null);
    });

    return () => {
      cancelled = true;
    };
  }, [hasDesktopAPI, scraperAPI]);

  const saveRunHistoryRetention = useCallback(async () => {
    try {
      const saved = await scraperAPI.saveRunHistoryRetention(runHistoryRetention);
      setRunHistoryRetention(saved);
      setStatusMessage("Saved local run-history retention settings. Use Apply cleanup now when you are ready to remove matching history.");
    } catch (error) {
      setStatusMessage(error instanceof Error ? `Run-history settings could not be saved: ${error.message}` : "Run-history settings could not be saved.");
    }
  }, [runHistoryRetention, scraperAPI, setStatusMessage]);

  const applyRunHistoryRetention = useCallback(async () => {
    setIsRunHistoryCleanupRunning(true);
    try {
      const saved = await scraperAPI.saveRunHistoryRetention(runHistoryRetention);
      setRunHistoryRetention(saved);
      const result = await scraperAPI.applyRunHistoryRetention();
      setStatusMessage(describeRunHistoryCleanup(result));
      await loadRunHistory(getRunHistoryTargetPage(runHistoryPage, runHistoryTotal - result.historyDeleted));
    } catch (error) {
      setStatusMessage(error instanceof Error ? `Run-history cleanup could not finish: ${error.message}` : "Run-history cleanup could not finish.");
    } finally {
      setIsRunHistoryCleanupRunning(false);
    }
  }, [loadRunHistory, runHistoryPage, runHistoryRetention, runHistoryTotal, scraperAPI, setStatusMessage]);

  const deleteRunHistory = useCallback(async (run: StoredRun, mode: RunHistoryDeleteMode) => {
    setIsRunHistoryCleanupRunning(true);
    try {
      const result = await scraperAPI.deleteRunHistory(run.id, mode, runHistoryRetention.vacuumAfterCleanup);
      setStatusMessage(describeRunHistoryCleanup(result));
      await loadRunHistory(getRunHistoryTargetPage(runHistoryPage, runHistoryTotal - result.historyDeleted));
    } catch (error) {
      setStatusMessage(error instanceof Error ? `Run history could not be removed: ${error.message}` : "Run history could not be removed.");
    } finally {
      setIsRunHistoryCleanupRunning(false);
    }
  }, [loadRunHistory, runHistoryPage, runHistoryRetention.vacuumAfterCleanup, runHistoryTotal, scraperAPI, setStatusMessage]);

  const selectedRun = useMemo(
    () => recentRuns.find((run) => run.id === selectedRunId) ?? recentRuns[0] ?? null,
    [recentRuns, selectedRunId]
  );

  return {
    recentRuns,
    runHistoryPage,
    runHistoryTotal,
    runHistoryPageCount: Math.max(1, Math.ceil(runHistoryTotal / RUN_HISTORY_PAGE_SIZE)),
    isRunHistoryLoading,
    isRunHistoryCleanupRunning,
    runHistoryRetention,
    setRunHistoryRetention,
    selectedRunId,
    setSelectedRunId,
    selectedRun,
    hasSavedRuns: recentRuns.length > 0,
    selectRun,
    loadRunHistory,
    saveRunHistoryRetention,
    applyRunHistoryRetention,
    deleteRunHistory
  };
}
