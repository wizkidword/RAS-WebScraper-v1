import { readFile, realpath, rm, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type {
  RunHistoryCleanupResult,
  RunHistoryDeleteMode,
  RunHistoryRetentionSettings,
  StoredRun
} from "../../shared/types";

export const DEFAULT_RUN_HISTORY_RETENTION: RunHistoryRetentionSettings = {
  deleteMode: "history-only",
  vacuumAfterCleanup: false
};

interface RunHistoryRepository {
  listRuns: () => Promise<StoredRun[]>;
  deleteRuns: (runIds: readonly string[]) => Promise<string[]>;
}

interface RunHistoryDatabase {
  getRunHistoryRetentionSettings: () => Promise<RunHistoryRetentionSettings>;
  saveRunHistoryRetentionSettings: (settings: RunHistoryRetentionSettings) => Promise<RunHistoryRetentionSettings>;
  vacuum: () => Promise<void>;
}

interface OutputFolderCandidate {
  rootOutputDir: string;
  runs: StoredRun[];
}

function emptyResult(): RunHistoryCleanupResult {
  return {
    historyDeleted: 0,
    outputFoldersDeleted: 0,
    outputFoldersSkipped: 0,
    protectedRuns: 0,
    databaseVacuumed: false
  };
}

function compareRunsNewestFirst(left: StoredRun, right: StoredRun): number {
  return right.startedAt.localeCompare(left.startedAt);
}

function normalizeOutputRoot(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isPathWithinRoot(rootPath: string, candidatePath: string): boolean {
  const relativePath = relative(rootPath, candidatePath);
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function isSafeRootPath(rootPath: string): boolean {
  const resolved = resolve(rootPath);
  return isAbsolute(rootPath) && relative(resolved, resolve(resolved, "..")) !== "";
}

async function hasOwnedRunMarker(rootOutputDir: string, runs: readonly StoredRun[]): Promise<string | undefined> {
  let rootPath: string;
  try {
    rootPath = await realpath(rootOutputDir);
    if (!(await stat(rootPath)).isDirectory()) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  for (const run of runs) {
    const candidatePaths = [
      join(rootPath, "metadata", "run-manifests", `${run.id}.json`),
      join(rootPath, "metadata", "run-manifest.json")
    ];
    for (const candidatePath of candidatePaths) {
      try {
        const resolvedManifestPath = await realpath(candidatePath);
        if (!isPathWithinRoot(rootPath, resolvedManifestPath)) {
          continue;
        }
        const manifest = JSON.parse(await readFile(resolvedManifestPath, "utf8")) as { run?: { id?: unknown } };
        if (manifest.run?.id === run.id) {
          return rootPath;
        }
      } catch {
        // A missing or malformed marker must never authorize output deletion.
      }
    }
  }
  return undefined;
}

function normalizeSettings(settings: RunHistoryRetentionSettings): RunHistoryRetentionSettings {
  const positiveInteger = (value: number | undefined, maximum: number): number | undefined =>
    Number.isInteger(value) && (value ?? 0) > 0 && (value ?? 0) <= maximum ? value : undefined;
  return {
    maxRunCount: positiveInteger(settings.maxRunCount, 100_000),
    maxAgeDays: positiveInteger(settings.maxAgeDays, 36_500),
    deleteMode: settings.deleteMode === "history-and-output" ? "history-and-output" : "history-only",
    vacuumAfterCleanup: settings.vacuumAfterCleanup === true
  };
}

/**
 * Coordinates durable run-history removal with guarded output-folder cleanup.
 * Page, asset, and index files are shared between runs, so a root is removed
 * only when every retained run has moved away from that exact root.
 */
export class RunHistoryService {
  constructor(
    private readonly runs: RunHistoryRepository,
    private readonly database: RunHistoryDatabase,
    private readonly now: () => Date = () => new Date()
  ) {}

  async getRetentionSettings(): Promise<RunHistoryRetentionSettings> {
    return normalizeSettings(await this.database.getRunHistoryRetentionSettings());
  }

  async saveRetentionSettings(settings: RunHistoryRetentionSettings): Promise<RunHistoryRetentionSettings> {
    return this.database.saveRunHistoryRetentionSettings(normalizeSettings(settings));
  }

  async applyRetention(protectedRunId?: string): Promise<RunHistoryCleanupResult> {
    const settings = await this.getRetentionSettings();
    if (!settings.maxRunCount && !settings.maxAgeDays) {
      return emptyResult();
    }
    const allRuns = (await this.runs.listRuns()).sort(compareRunsNewestFirst);
    const retainedByCount = settings.maxRunCount ? allRuns.slice(settings.maxRunCount) : [];
    const cutoff = settings.maxAgeDays ? this.now().getTime() - settings.maxAgeDays * 24 * 60 * 60 * 1000 : undefined;
    const retainedByAge = cutoff == null
      ? []
      : allRuns.filter((run) => {
          const startedAt = new Date(run.startedAt).getTime();
          return Number.isFinite(startedAt) && startedAt < cutoff;
        });
    return this.deleteRuns([...new Map([...retainedByCount, ...retainedByAge].map((run) => [run.id, run])).values()], settings.deleteMode, {
      protectedRunId,
      vacuumAfterCleanup: settings.vacuumAfterCleanup,
      allRuns
    });
  }

  async deleteRun(runId: string, mode: RunHistoryDeleteMode, options: { protectedRunId?: string; vacuumAfterCleanup?: boolean } = {}): Promise<RunHistoryCleanupResult> {
    const allRuns = await this.runs.listRuns();
    const run = allRuns.find((candidate) => candidate.id === runId);
    return this.deleteRuns(run ? [run] : [], mode, { ...options, allRuns });
  }

  private async deleteRuns(
    requestedRuns: readonly StoredRun[],
    mode: RunHistoryDeleteMode,
    options: { protectedRunId?: string; vacuumAfterCleanup?: boolean; allRuns?: readonly StoredRun[] } = {}
  ): Promise<RunHistoryCleanupResult> {
    const result = emptyResult();
    const allRuns = [...(options.allRuns ?? await this.runs.listRuns())];
    const requestedIds = new Set(requestedRuns.map((run) => run.id));
    const deletableRuns = allRuns.filter((run) => {
      if (!requestedIds.has(run.id)) {
        return false;
      }
      if (run.id === options.protectedRunId) {
        result.protectedRuns += 1;
        return false;
      }
      return true;
    });
    if (deletableRuns.length === 0) {
      return result;
    }

    const deletedIds = new Set(await this.runs.deleteRuns(deletableRuns.map((run) => run.id)));
    result.historyDeleted = deletedIds.size;
    if (deletedIds.size === 0) {
      return result;
    }

    if (mode === "history-and-output") {
      const remainingRuns = allRuns.filter((run) => !deletedIds.has(run.id));
      const byRoot = new Map<string, OutputFolderCandidate>();
      for (const run of deletableRuns.filter((candidate) => deletedIds.has(candidate.id))) {
        const rootKey = normalizeOutputRoot(run.rootOutputDir);
        const existing = byRoot.get(rootKey);
        if (existing) {
          existing.runs.push(run);
        } else {
          byRoot.set(rootKey, { rootOutputDir: run.rootOutputDir, runs: [run] });
        }
      }
      for (const candidate of byRoot.values()) {
        const rootKey = normalizeOutputRoot(candidate.rootOutputDir);
        if (remainingRuns.some((run) => normalizeOutputRoot(run.rootOutputDir) === rootKey) || !isSafeRootPath(candidate.rootOutputDir)) {
          result.outputFoldersSkipped += 1;
          continue;
        }
        const verifiedRoot = await hasOwnedRunMarker(candidate.rootOutputDir, candidate.runs);
        if (!verifiedRoot) {
          result.outputFoldersSkipped += 1;
          continue;
        }
        try {
          await rm(verifiedRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
          result.outputFoldersDeleted += 1;
        } catch {
          result.outputFoldersSkipped += 1;
        }
      }
    }

    if (options.vacuumAfterCleanup) {
      try {
        await this.database.vacuum();
        result.databaseVacuumed = true;
      } catch {
        // The history deletion is already durable; a failed optional compaction is non-fatal.
      }
    }
    return result;
  }
}
