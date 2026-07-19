import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import initSqlJs, { type Database, type QueryExecResult, type SqlValue } from "sql.js";
import type {
  ContentType,
  ScheduledJob,
  ScrapeJobConfig,
  ScrapedAssetRecord,
  ScrapedPageRecord,
  RunHistoryPage,
  RunHistoryRetentionSettings,
  SessionProfile,
  StoredRun
} from "../../shared/types";
import type { CrawlFailureCategory, CrawlFailureRecord, CrawlFailureTargetType } from "../../shared/crawl-failures";
import { resolveSqlJsFilePath } from "../runtime-paths";
import {
  decodeScheduledJob,
  decodeSessionProfile,
  decodeStoredRun,
  encodePersistedPayload,
  type DecodedPayload
} from "./persisted-payloads";

interface LegacyStorePaths {
  runsPath: string;
  sessionsPath: string;
  schedulesPath: string;
}

export interface DatabasePersistenceHooks {
  beforeReplace?: (temporaryPath: string, databasePath: string) => Promise<void> | void;
}

export interface AppDatabaseOptions {
  persistenceHooks?: DatabasePersistenceHooks;
}

export interface MalformedRecordDiagnostic {
  sourceTable: "runs" | "sessions" | "schedules";
  recordId: string;
  payloadSha256: string;
  reason: string;
  detectedAt: string;
}

export interface CrawlPageIndexRecord {
  siteKey: string;
  normalizedUrl: string;
  finalUrl: string;
  finalUrlKey: string;
  contentSha256?: string;
  normalizedTextSha256?: string;
  status: string;
  outputPath?: string;
  metadataPath?: string;
  screenshotPath?: string;
  title: string;
  lastRunId: string;
  lastScrapedAt: string;
}

export interface CrawlAssetIndexRecord {
  siteKey: string;
  normalizedUrl: string;
  sha256?: string;
  type: Exclude<ContentType, "text">;
  status: string;
  outputPath?: string;
  lastRunId: string;
  lastSeenAt: string;
}

export type CrawlCheckpointStatus = "running" | "interrupted" | "completed" | "failed" | "stopped";
export type CrawlQueueState = "queued" | "in-progress" | "completed" | "skipped" | "failed";

export interface CrawlRunCheckpointRecord {
  runId: string;
  siteKey: string;
  rootOutputDir: string;
  status: CrawlCheckpointStatus;
  config: ScrapeJobConfig;
  run: StoredRun;
  failures: CrawlFailureRecord[];
  createdAt: string;
  updatedAt: string;
  manifestUpdatedAt?: string;
}

export interface CrawlQueueRecord {
  runId: string;
  normalizedUrl: string;
  requestedUrl: string;
  state: CrawlQueueState;
  priority: number;
  discoveredFrom?: string;
  updatedAt: string;
}

interface DatabaseLoadResult {
  database: Database;
  recoveryMessage?: string;
}

interface SchemaMigration {
  version: number;
  apply: (database: Database) => void;
}

export const CURRENT_SCHEMA_VERSION = 6;

const DEFAULT_RUN_HISTORY_RETENTION: RunHistoryRetentionSettings = {
  deleteMode: "history-only",
  vacuumAfterCleanup: false
};

const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [
  {
    version: 1,
    apply: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS runs (
          id TEXT PRIMARY KEY,
          started_at TEXT NOT NULL,
          payload TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          updated_at TEXT NOT NULL,
          payload TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS schedules (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          payload TEXT NOT NULL
        );
      `);
    }
  },
  {
    version: 2,
    apply: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS malformed_records (
          source_table TEXT NOT NULL,
          record_id TEXT NOT NULL,
          payload_sha256 TEXT NOT NULL,
          reason TEXT NOT NULL,
          detected_at TEXT NOT NULL,
          PRIMARY KEY (source_table, record_id)
        );
      `);
    }
  },
  {
    version: 3,
    apply: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS crawl_pages (
          site_key TEXT NOT NULL,
          normalized_url TEXT NOT NULL,
          final_url TEXT NOT NULL,
          final_url_key TEXT NOT NULL,
          content_sha256 TEXT,
          normalized_text_sha256 TEXT,
          status TEXT NOT NULL,
          output_path TEXT,
          metadata_path TEXT,
          screenshot_path TEXT,
          title TEXT NOT NULL,
          last_run_id TEXT NOT NULL,
          last_scraped_at TEXT NOT NULL,
          PRIMARY KEY (site_key, normalized_url)
        );

        CREATE INDEX IF NOT EXISTS crawl_pages_by_final_url
          ON crawl_pages (site_key, final_url_key);

        CREATE TABLE IF NOT EXISTS crawl_assets (
          site_key TEXT NOT NULL,
          normalized_url TEXT NOT NULL,
          sha256 TEXT,
          content_type TEXT NOT NULL,
          status TEXT NOT NULL,
          output_path TEXT,
          last_run_id TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          PRIMARY KEY (site_key, normalized_url)
        );

        CREATE INDEX IF NOT EXISTS crawl_assets_by_sha256
          ON crawl_assets (site_key, sha256);

        CREATE TABLE IF NOT EXISTS crawl_queue (
          run_id TEXT NOT NULL,
          normalized_url TEXT NOT NULL,
          requested_url TEXT NOT NULL,
          state TEXT NOT NULL,
          priority INTEGER NOT NULL DEFAULT 0,
          discovered_from TEXT,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (run_id, normalized_url)
        );

        CREATE INDEX IF NOT EXISTS crawl_queue_by_state
          ON crawl_queue (run_id, state, priority DESC);
      `);
    }
  },
  {
    version: 4,
    apply: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS crawl_checkpoints (
          run_id TEXT PRIMARY KEY,
          site_key TEXT NOT NULL,
          root_output_dir TEXT NOT NULL,
          status TEXT NOT NULL,
          config_payload TEXT NOT NULL,
          run_payload TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          manifest_updated_at TEXT
        );

        CREATE INDEX IF NOT EXISTS crawl_checkpoints_by_status
          ON crawl_checkpoints (status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS crawl_run_pages (
          run_id TEXT NOT NULL,
          normalized_url TEXT NOT NULL,
          page_id TEXT NOT NULL,
          payload TEXT NOT NULL,
          saved_at TEXT NOT NULL,
          PRIMARY KEY (run_id, normalized_url)
        );

        CREATE TABLE IF NOT EXISTS crawl_run_assets (
          run_id TEXT NOT NULL,
          asset_id TEXT NOT NULL,
          payload TEXT NOT NULL,
          saved_at TEXT NOT NULL,
          PRIMARY KEY (run_id, asset_id)
        );
      `);
    }
  },
  {
    version: 5,
    apply: (database) => {
      database.exec("ALTER TABLE crawl_checkpoints ADD COLUMN failures_payload TEXT NOT NULL DEFAULT '[]';");
    }
  },
  {
    version: 6,
    apply: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS run_history_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          payload TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    }
  }
];

function getRowValue(result: QueryExecResult | undefined, column: string): SqlValue | undefined {
  if (!result || result.values.length === 0) {
    return undefined;
  }
  const columnIndex = result.columns.indexOf(column);
  return columnIndex === -1 ? undefined : result.values[0]?.[columnIndex];
}

function getColumnValue(columns: readonly string[], row: readonly SqlValue[], column: string): SqlValue | undefined {
  const columnIndex = columns.indexOf(column);
  return columnIndex === -1 ? undefined : row[columnIndex];
}

function optionalString(value: SqlValue | undefined): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optionalPositiveInteger(value: unknown, maximum: number): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= maximum ? value : undefined;
}

function normalizeRunHistoryRetentionSettings(value: unknown): RunHistoryRetentionSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...DEFAULT_RUN_HISTORY_RETENTION };
  }
  const settings = value as Record<string, unknown>;
  return {
    maxRunCount: optionalPositiveInteger(settings.maxRunCount, 100_000),
    maxAgeDays: optionalPositiveInteger(settings.maxAgeDays, 36_500),
    deleteMode: settings.deleteMode === "history-and-output" ? "history-and-output" : "history-only",
    vacuumAfterCleanup: settings.vacuumAfterCleanup === true
  };
}

function isAssetContentType(value: string): value is Exclude<ContentType, "text"> {
  return value === "images" || value === "documents" || value === "audio" || value === "video";
}

function isCrawlCheckpointStatus(value: string): value is CrawlCheckpointStatus {
  return value === "running" || value === "interrupted" || value === "completed" || value === "failed" || value === "stopped";
}

function isCrawlQueueState(value: string): value is CrawlQueueState {
  return value === "queued" || value === "in-progress" || value === "completed" || value === "skipped" || value === "failed";
}

function parseJsonPayload<T>(value: SqlValue | undefined): T | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as T) : undefined;
  } catch {
    return undefined;
  }
}

function decodeCrawlFailures(value: unknown, runId: string): CrawlFailureRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const categories: CrawlFailureCategory[] = [
    "navigation", "url-network-policy", "robots", "authentication", "asset-download", "size-resource-limit",
    "extraction", "enrichment", "persistence", "cancellation", "unknown"
  ];
  const targetTypes: CrawlFailureTargetType[] = ["page", "asset", "run"];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return [];
    }
    const failure = entry as Record<string, unknown>;
    const id = typeof failure.id === "string" && failure.id.length > 0 && failure.id.length <= 160 ? failure.id : undefined;
    const targetType = targetTypes.includes(failure.targetType as CrawlFailureTargetType)
      ? failure.targetType as CrawlFailureTargetType
      : undefined;
    const category = categories.includes(failure.category as CrawlFailureCategory)
      ? failure.category as CrawlFailureCategory
      : undefined;
    const message = typeof failure.message === "string" && failure.message.trim().length > 0
      ? failure.message.replace(/[\r\n\t]+/g, " ").slice(0, 600)
      : undefined;
    const occurredAt = typeof failure.occurredAt === "string" && Number.isFinite(new Date(failure.occurredAt).getTime())
      ? failure.occurredAt
      : undefined;
    if (!id || !targetType || !category || !message || !occurredAt || failure.runId !== runId || typeof failure.retryable !== "boolean") {
      return [];
    }
    return [{
      id,
      runId,
      targetType,
      targetUrl: typeof failure.targetUrl === "string" && failure.targetUrl.length <= 4096 ? failure.targetUrl : undefined,
      sourcePageUrl: typeof failure.sourcePageUrl === "string" && failure.sourcePageUrl.length <= 4096 ? failure.sourcePageUrl : undefined,
      category,
      message,
      occurredAt,
      retryable: failure.retryable
    }];
  });
}

function isMissingFileError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT");
}

function describeError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Unknown filesystem error";
}

async function readLegacyArray<T>(filePath: string): Promise<T[]> {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as T[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    if (isMissingFileError(error)) {
      return false;
    }
    throw error;
  }
}

async function writeDurably(filePath: string, contents: Uint8Array): Promise<void> {
  const handle = await open(filePath, "wx");
  try {
    await handle.writeFile(contents);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function copyDurably(sourcePath: string, destinationPath: string): Promise<void> {
  await copyFile(sourcePath, destinationPath);
  const handle = await open(destinationPath, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function quarantineCorruptDatabase(filePath: string): Promise<string> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const quarantinePath = `${filePath}.${timestamp}.${randomUUID().slice(0, 8)}.corrupt`;
  try {
    await rename(filePath, quarantinePath);
    return quarantinePath;
  } catch (error) {
    throw new Error(`Database is corrupt, but its source file could not be preserved: ${describeError(error)}`);
  }
}

export class AppDatabase {
  private writeQueue: Promise<void> = Promise.resolve();

  private constructor(
    private readonly filePath: string,
    private readonly db: Database,
    private readonly persistenceHooks?: DatabasePersistenceHooks,
    private readonly recoveryMessage?: string
  ) {}

  static async create(filePath: string, legacyPaths: LegacyStorePaths, options: AppDatabaseOptions = {}): Promise<AppDatabase> {
    await mkdir(dirname(filePath), { recursive: true });
    const sql = await initSqlJs({
      locateFile: (file: string) => resolveSqlJsFilePath(file)
    });
    const loaded = await AppDatabase.loadDatabase(sql.Database, filePath);
    const appDb = new AppDatabase(filePath, loaded.database, options.persistenceHooks, loaded.recoveryMessage);
    await appDb.initialize(legacyPaths);
    return appDb;
  }

  getRecoveryMessage(): string | undefined {
    return this.recoveryMessage;
  }

  getSchemaVersion(): number {
    return this.readSchemaVersion();
  }

  async listRuns(): Promise<StoredRun[]> {
    return this.selectPayloads("runs", "SELECT id, payload FROM runs ORDER BY started_at DESC", decodeStoredRun);
  }

  async listRunsPage(page: number, pageSize: number): Promise<RunHistoryPage> {
    const safePage = Number.isInteger(page) && page > 0 ? page : 1;
    const safePageSize = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : 25;
    const totalResult = this.db.exec("SELECT COUNT(*) AS count FROM runs")[0];
    const totalValue = getRowValue(totalResult, "count");
    const total = typeof totalValue === "number" ? totalValue : Number(totalValue ?? 0);
    const items = await this.selectPayloads(
      "runs",
      "SELECT id, payload FROM runs ORDER BY started_at DESC LIMIT ? OFFSET ?",
      decodeStoredRun,
      [safePageSize, (safePage - 1) * safePageSize]
    );
    return { items, page: safePage, pageSize: safePageSize, total: Number.isFinite(total) ? total : 0 };
  }

  async getRun(runId: string): Promise<StoredRun | undefined> {
    return this.selectOnePayload("runs", "SELECT id, payload FROM runs WHERE id = ?", [runId], decodeStoredRun);
  }

  async upsertRun(run: StoredRun): Promise<void> {
    await this.enqueueWrite(async () => {
      this.db.run(
        `
          INSERT INTO runs (id, started_at, payload)
          VALUES (?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            started_at = excluded.started_at,
            payload = excluded.payload
        `,
        [run.id, run.startedAt, encodePersistedPayload(run)]
      );
      await this.persistSnapshot();
    });
  }

  async deleteRun(runId: string): Promise<boolean> {
    return (await this.deleteRuns([runId])).includes(runId);
  }

  /** Removes only run-owned database records. Output files are handled separately and conservatively. */
  async deleteRuns(runIds: readonly string[]): Promise<string[]> {
    const ids = [...new Set(runIds.filter((runId) => typeof runId === "string" && runId.length > 0))];
    if (ids.length === 0) {
      return [];
    }
    return this.enqueueWrite(async () => {
      const deleted: string[] = [];
      this.db.run("BEGIN");
      try {
        for (const runId of ids) {
          this.db.run("DELETE FROM crawl_queue WHERE run_id = ?", [runId]);
          this.db.run("DELETE FROM crawl_run_pages WHERE run_id = ?", [runId]);
          this.db.run("DELETE FROM crawl_run_assets WHERE run_id = ?", [runId]);
          this.db.run("DELETE FROM crawl_checkpoints WHERE run_id = ?", [runId]);
          this.db.run("DELETE FROM malformed_records WHERE source_table = 'runs' AND record_id = ?", [runId]);
          this.db.run("DELETE FROM runs WHERE id = ?", [runId]);
          if (this.db.getRowsModified() > 0) {
            deleted.push(runId);
          }
        }
        this.db.run("COMMIT");
      } catch (error) {
        this.db.run("ROLLBACK");
        throw error;
      }
      if (deleted.length > 0) {
        await this.persistSnapshot();
      }
      return deleted;
    });
  }

  async getRunHistoryRetentionSettings(): Promise<RunHistoryRetentionSettings> {
    const result = this.db.exec("SELECT payload FROM run_history_settings WHERE id = 1")[0];
    const payload = getRowValue(result, "payload");
    if (typeof payload !== "string") {
      return { ...DEFAULT_RUN_HISTORY_RETENTION };
    }
    try {
      return normalizeRunHistoryRetentionSettings(JSON.parse(payload));
    } catch {
      return { ...DEFAULT_RUN_HISTORY_RETENTION };
    }
  }

  async saveRunHistoryRetentionSettings(settings: RunHistoryRetentionSettings): Promise<RunHistoryRetentionSettings> {
    const normalized = normalizeRunHistoryRetentionSettings(settings);
    await this.enqueueWrite(async () => {
      this.db.run(
        `
          INSERT INTO run_history_settings (id, payload, updated_at)
          VALUES (1, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            payload = excluded.payload,
            updated_at = excluded.updated_at
        `,
        [JSON.stringify(normalized), new Date().toISOString()]
      );
      await this.persistSnapshot();
    });
    return normalized;
  }

  async vacuum(): Promise<void> {
    await this.enqueueWrite(async () => {
      this.db.exec("VACUUM");
      await this.persistSnapshot();
    });
  }

  async listProfiles(): Promise<SessionProfile[]> {
    return this.selectPayloads("sessions", "SELECT id, payload FROM sessions ORDER BY updated_at DESC", decodeSessionProfile);
  }

  async getProfile(profileId: string): Promise<SessionProfile | undefined> {
    return this.selectOnePayload("sessions", "SELECT id, payload FROM sessions WHERE id = ?", [profileId], decodeSessionProfile);
  }

  async saveProfile(profile: SessionProfile): Promise<SessionProfile> {
    return this.enqueueWrite(async () => {
      this.db.run(
        `
          INSERT INTO sessions (id, updated_at, payload)
          VALUES (?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            updated_at = excluded.updated_at,
            payload = excluded.payload
        `,
        [profile.id, profile.updatedAt, encodePersistedPayload(profile)]
      );
      await this.persistSnapshot();
      return profile;
    });
  }

  async deleteProfile(profileId: string): Promise<boolean> {
    return this.deleteRecord("sessions", profileId);
  }

  async listSchedules(): Promise<ScheduledJob[]> {
    return this.selectPayloads("schedules", "SELECT id, payload FROM schedules ORDER BY name COLLATE NOCASE ASC", decodeScheduledJob);
  }

  async getSchedule(scheduleId: string): Promise<ScheduledJob | undefined> {
    return this.selectOnePayload("schedules", "SELECT id, payload FROM schedules WHERE id = ?", [scheduleId], decodeScheduledJob);
  }

  async saveSchedule(schedule: ScheduledJob): Promise<ScheduledJob> {
    return this.enqueueWrite(async () => {
      this.db.run(
        `
          INSERT INTO schedules (id, name, updated_at, payload)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            updated_at = excluded.updated_at,
            payload = excluded.payload
        `,
        [schedule.id, schedule.name, schedule.updatedAt, encodePersistedPayload(schedule)]
      );
      await this.persistSnapshot();
      return schedule;
    });
  }

  async deleteSchedule(scheduleId: string): Promise<boolean> {
    return this.deleteRecord("schedules", scheduleId);
  }

  async listCrawlPages(siteKey: string): Promise<CrawlPageIndexRecord[]> {
    const result = this.db.exec(
      `
        SELECT
          site_key,
          normalized_url,
          final_url,
          final_url_key,
          content_sha256,
          normalized_text_sha256,
          status,
          output_path,
          metadata_path,
          screenshot_path,
          title,
          last_run_id,
          last_scraped_at
        FROM crawl_pages
        WHERE site_key = ?
        ORDER BY last_scraped_at ASC
      `,
      [siteKey]
    )[0];
    if (!result) {
      return [];
    }

    return result.values.flatMap((row) => this.decodeCrawlPageRow(result.columns, row));
  }

  async upsertCrawlPage(record: CrawlPageIndexRecord): Promise<void> {
    await this.enqueueWrite(async () => {
      this.upsertCrawlPageRecord(record);
      await this.persistSnapshot();
    });
  }

  async listCrawlAssets(siteKey: string): Promise<CrawlAssetIndexRecord[]> {
    const result = this.db.exec(
      `
        SELECT
          site_key,
          normalized_url,
          sha256,
          content_type,
          status,
          output_path,
          last_run_id,
          last_seen_at
        FROM crawl_assets
        WHERE site_key = ?
        ORDER BY last_seen_at ASC
      `,
      [siteKey]
    )[0];
    if (!result) {
      return [];
    }

    return result.values.flatMap((row) => this.decodeCrawlAssetRow(result.columns, row));
  }

  async upsertCrawlAsset(record: CrawlAssetIndexRecord): Promise<void> {
    await this.enqueueWrite(async () => {
      this.upsertCrawlAssetRecord(record);
      await this.persistSnapshot();
    });
  }

  async importCrawlIndex(
    siteKey: string,
    pages: readonly CrawlPageIndexRecord[],
    assets: readonly CrawlAssetIndexRecord[]
  ): Promise<void> {
    if (pages.length === 0 && assets.length === 0) {
      return;
    }

    await this.enqueueWrite(async () => {
      this.db.run("BEGIN");
      try {
        for (const page of pages) {
          this.upsertCrawlPageRecord({ ...page, siteKey });
        }
        for (const asset of assets) {
          this.upsertCrawlAssetRecord({ ...asset, siteKey });
        }
        this.db.run("COMMIT");
      } catch (error) {
        this.db.run("ROLLBACK");
        throw error;
      }
      await this.persistSnapshot();
    });
  }

  async getCrawlCheckpoint(runId: string): Promise<CrawlRunCheckpointRecord | undefined> {
    const result = this.db.exec(
      `
        SELECT run_id, site_key, root_output_dir, status, config_payload, run_payload, failures_payload, created_at, updated_at, manifest_updated_at
        FROM crawl_checkpoints
        WHERE run_id = ?
      `,
      [runId]
    )[0];
    return result ? this.decodeCrawlCheckpointRow(result.columns, result.values[0] ?? []) : undefined;
  }

  async listCrawlCheckpoints(): Promise<CrawlRunCheckpointRecord[]> {
    const result = this.db.exec(
      `
        SELECT run_id, site_key, root_output_dir, status, config_payload, run_payload, failures_payload, created_at, updated_at, manifest_updated_at
        FROM crawl_checkpoints
        ORDER BY updated_at DESC
      `
    )[0];
    return result ? result.values.flatMap((row) => {
      const decoded = this.decodeCrawlCheckpointRow(result.columns, row);
      return decoded ? [decoded] : [];
    }) : [];
  }

  async saveCrawlCheckpoint(checkpoint: CrawlRunCheckpointRecord): Promise<void> {
    await this.enqueueWrite(async () => {
      this.upsertCrawlCheckpointRecord(checkpoint);
      await this.persistSnapshot();
    });
  }

  async saveCrawlCheckpointPage(
    checkpoint: CrawlRunCheckpointRecord,
    normalizedUrl: string,
    page: ScrapedPageRecord
  ): Promise<void> {
    await this.enqueueWrite(async () => {
      this.db.run("BEGIN");
      try {
        this.db.run(
          `
            INSERT INTO crawl_run_pages (run_id, normalized_url, page_id, payload, saved_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(run_id, normalized_url) DO UPDATE SET
              page_id = excluded.page_id,
              payload = excluded.payload,
              saved_at = excluded.saved_at
          `,
          [checkpoint.runId, normalizedUrl, page.id, JSON.stringify(page), page.extractedAt]
        );
        this.upsertCrawlCheckpointRecord(checkpoint);
        this.db.run("COMMIT");
      } catch (error) {
        this.db.run("ROLLBACK");
        throw error;
      }
      await this.persistSnapshot();
    });
  }

  async saveCrawlCheckpointAsset(checkpoint: CrawlRunCheckpointRecord, asset: ScrapedAssetRecord): Promise<void> {
    await this.enqueueWrite(async () => {
      this.db.run("BEGIN");
      try {
        this.db.run(
          `
            INSERT INTO crawl_run_assets (run_id, asset_id, payload, saved_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(run_id, asset_id) DO UPDATE SET
              payload = excluded.payload,
              saved_at = excluded.saved_at
          `,
          [checkpoint.runId, asset.id, JSON.stringify(asset), asset.discoveredAt]
        );
        this.upsertCrawlCheckpointRecord(checkpoint);
        this.db.run("COMMIT");
      } catch (error) {
        this.db.run("ROLLBACK");
        throw error;
      }
      await this.persistSnapshot();
    });
  }

  async listCrawlCheckpointPages(runId: string): Promise<ScrapedPageRecord[]> {
    return this.listCheckpointPayloads(runId, "crawl_run_pages", "saved_at") as Promise<ScrapedPageRecord[]>;
  }

  async listCrawlCheckpointAssets(runId: string): Promise<ScrapedAssetRecord[]> {
    return this.listCheckpointPayloads(runId, "crawl_run_assets", "saved_at") as Promise<ScrapedAssetRecord[]>;
  }

  async listCrawlQueue(runId: string): Promise<CrawlQueueRecord[]> {
    const result = this.db.exec(
      `
        SELECT run_id, normalized_url, requested_url, state, priority, discovered_from, updated_at
        FROM crawl_queue
        WHERE run_id = ?
        ORDER BY priority DESC, updated_at ASC
      `,
      [runId]
    )[0];
    return result ? result.values.flatMap((row) => {
      const decoded = this.decodeCrawlQueueRow(result.columns, row);
      return decoded ? [decoded] : [];
    }) : [];
  }

  async saveCrawlQueueItem(record: CrawlQueueRecord): Promise<void> {
    await this.enqueueWrite(async () => {
      this.db.run(
        `
          INSERT INTO crawl_queue (run_id, normalized_url, requested_url, state, priority, discovered_from, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(run_id, normalized_url) DO UPDATE SET
            requested_url = excluded.requested_url,
            state = excluded.state,
            priority = excluded.priority,
            discovered_from = excluded.discovered_from,
            updated_at = excluded.updated_at
        `,
        [
          record.runId,
          record.normalizedUrl,
          record.requestedUrl,
          record.state,
          record.priority,
          record.discoveredFrom ?? null,
          record.updatedAt
        ]
      );
      await this.persistSnapshot();
    });
  }

  async resetInProgressCrawlQueue(runId: string, updatedAt: string): Promise<void> {
    await this.enqueueWrite(async () => {
      this.db.run(
        "UPDATE crawl_queue SET state = 'queued', updated_at = ? WHERE run_id = ? AND state = 'in-progress'",
        [updatedAt, runId]
      );
      if (this.db.getRowsModified() > 0) {
        await this.persistSnapshot();
      }
    });
  }

  async listMalformedRecords(): Promise<MalformedRecordDiagnostic[]> {
    const result = this.db.exec(
      "SELECT source_table, record_id, payload_sha256, reason, detected_at FROM malformed_records ORDER BY detected_at DESC"
    )[0];
    if (!result) {
      return [];
    }
    return result.values.flatMap((row) => {
      const sourceTable = row[result.columns.indexOf("source_table")];
      const recordId = row[result.columns.indexOf("record_id")];
      const payloadSha256 = row[result.columns.indexOf("payload_sha256")];
      const reason = row[result.columns.indexOf("reason")];
      const detectedAt = row[result.columns.indexOf("detected_at")];
      return (sourceTable === "runs" || sourceTable === "sessions" || sourceTable === "schedules") &&
        typeof recordId === "string" &&
        typeof payloadSha256 === "string" &&
        typeof reason === "string" &&
        typeof detectedAt === "string"
        ? [{ sourceTable, recordId, payloadSha256, reason, detectedAt }]
        : [];
    });
  }

  private decodeCrawlCheckpointRow(
    columns: readonly string[],
    row: readonly SqlValue[]
  ): CrawlRunCheckpointRecord | undefined {
    const runId = getColumnValue(columns, row, "run_id");
    const siteKey = getColumnValue(columns, row, "site_key");
    const rootOutputDir = getColumnValue(columns, row, "root_output_dir");
    const status = getColumnValue(columns, row, "status");
    const createdAt = getColumnValue(columns, row, "created_at");
    const updatedAt = getColumnValue(columns, row, "updated_at");
    const config = parseJsonPayload<ScrapeJobConfig>(getColumnValue(columns, row, "config_payload"));
    const runPayload = getColumnValue(columns, row, "run_payload");
    const failuresPayload = parseJsonPayload<unknown>(getColumnValue(columns, row, "failures_payload"));
    const decodedRun = typeof runPayload === "string" ? decodeStoredRun(runPayload) : undefined;
    if (
      typeof runId !== "string" ||
      typeof siteKey !== "string" ||
      typeof rootOutputDir !== "string" ||
      typeof status !== "string" ||
      !isCrawlCheckpointStatus(status) ||
      typeof createdAt !== "string" ||
      typeof updatedAt !== "string" ||
      !config ||
      !decodedRun?.ok
    ) {
      return undefined;
    }

    return {
      runId,
      siteKey,
      rootOutputDir,
      status,
      config,
      run: decodedRun.value,
      failures: decodeCrawlFailures(failuresPayload, decodedRun.value.id),
      createdAt,
      updatedAt,
      manifestUpdatedAt: optionalString(getColumnValue(columns, row, "manifest_updated_at"))
    };
  }

  private decodeCrawlQueueRow(columns: readonly string[], row: readonly SqlValue[]): CrawlQueueRecord | undefined {
    const runId = getColumnValue(columns, row, "run_id");
    const normalizedUrl = getColumnValue(columns, row, "normalized_url");
    const requestedUrl = getColumnValue(columns, row, "requested_url");
    const state = getColumnValue(columns, row, "state");
    const priority = getColumnValue(columns, row, "priority");
    const updatedAt = getColumnValue(columns, row, "updated_at");
    if (
      typeof runId !== "string" ||
      typeof normalizedUrl !== "string" ||
      typeof requestedUrl !== "string" ||
      typeof state !== "string" ||
      !isCrawlQueueState(state) ||
      typeof priority !== "number" ||
      typeof updatedAt !== "string"
    ) {
      return undefined;
    }
    return {
      runId,
      normalizedUrl,
      requestedUrl,
      state,
      priority,
      discoveredFrom: optionalString(getColumnValue(columns, row, "discovered_from")),
      updatedAt
    };
  }

  private async listCheckpointPayloads(
    runId: string,
    tableName: "crawl_run_pages" | "crawl_run_assets",
    timestampColumn: "saved_at"
  ): Promise<unknown[]> {
    const result = this.db.exec(
      `SELECT payload FROM ${tableName} WHERE run_id = ? ORDER BY ${timestampColumn} ASC`,
      [runId]
    )[0];
    if (!result) {
      return [];
    }
    const payloadIndex = result.columns.indexOf("payload");
    if (payloadIndex === -1) {
      return [];
    }
    return result.values.flatMap((row) => {
      const parsed = parseJsonPayload<unknown>(row[payloadIndex]);
      return parsed ? [parsed] : [];
    });
  }

  private upsertCrawlCheckpointRecord(checkpoint: CrawlRunCheckpointRecord): void {
    this.db.run(
      `
        INSERT INTO crawl_checkpoints (
          run_id,
          site_key,
          root_output_dir,
          status,
          config_payload,
          run_payload,
          failures_payload,
          created_at,
          updated_at,
          manifest_updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET
          site_key = excluded.site_key,
          root_output_dir = excluded.root_output_dir,
          status = excluded.status,
          config_payload = excluded.config_payload,
          run_payload = excluded.run_payload,
          failures_payload = excluded.failures_payload,
          updated_at = excluded.updated_at,
          manifest_updated_at = excluded.manifest_updated_at
      `,
      [
        checkpoint.runId,
        checkpoint.siteKey,
        checkpoint.rootOutputDir,
        checkpoint.status,
        JSON.stringify(checkpoint.config),
        encodePersistedPayload(checkpoint.run),
        JSON.stringify(checkpoint.failures),
        checkpoint.createdAt,
        checkpoint.updatedAt,
        checkpoint.manifestUpdatedAt ?? null
      ]
    );
  }

  private decodeCrawlPageRow(columns: readonly string[], row: readonly SqlValue[]): CrawlPageIndexRecord[] {
    const siteKey = getColumnValue(columns, row, "site_key");
    const normalizedUrl = getColumnValue(columns, row, "normalized_url");
    const finalUrl = getColumnValue(columns, row, "final_url");
    const finalUrlKey = getColumnValue(columns, row, "final_url_key");
    const status = getColumnValue(columns, row, "status");
    const title = getColumnValue(columns, row, "title");
    const lastRunId = getColumnValue(columns, row, "last_run_id");
    const lastScrapedAt = getColumnValue(columns, row, "last_scraped_at");
    if (
      typeof siteKey !== "string" ||
      typeof normalizedUrl !== "string" ||
      typeof finalUrl !== "string" ||
      typeof finalUrlKey !== "string" ||
      typeof status !== "string" ||
      typeof title !== "string" ||
      typeof lastRunId !== "string" ||
      typeof lastScrapedAt !== "string"
    ) {
      return [];
    }

    return [
      {
        siteKey,
        normalizedUrl,
        finalUrl,
        finalUrlKey,
        contentSha256: optionalString(getColumnValue(columns, row, "content_sha256")),
        normalizedTextSha256: optionalString(getColumnValue(columns, row, "normalized_text_sha256")),
        status,
        outputPath: optionalString(getColumnValue(columns, row, "output_path")),
        metadataPath: optionalString(getColumnValue(columns, row, "metadata_path")),
        screenshotPath: optionalString(getColumnValue(columns, row, "screenshot_path")),
        title,
        lastRunId,
        lastScrapedAt
      }
    ];
  }

  private decodeCrawlAssetRow(columns: readonly string[], row: readonly SqlValue[]): CrawlAssetIndexRecord[] {
    const siteKey = getColumnValue(columns, row, "site_key");
    const normalizedUrl = getColumnValue(columns, row, "normalized_url");
    const type = getColumnValue(columns, row, "content_type");
    const status = getColumnValue(columns, row, "status");
    const lastRunId = getColumnValue(columns, row, "last_run_id");
    const lastSeenAt = getColumnValue(columns, row, "last_seen_at");
    if (
      typeof siteKey !== "string" ||
      typeof normalizedUrl !== "string" ||
      typeof type !== "string" ||
      !isAssetContentType(type) ||
      typeof status !== "string" ||
      typeof lastRunId !== "string" ||
      typeof lastSeenAt !== "string"
    ) {
      return [];
    }

    return [
      {
        siteKey,
        normalizedUrl,
        sha256: optionalString(getColumnValue(columns, row, "sha256")),
        type,
        status,
        outputPath: optionalString(getColumnValue(columns, row, "output_path")),
        lastRunId,
        lastSeenAt
      }
    ];
  }

  private upsertCrawlPageRecord(record: CrawlPageIndexRecord): void {
    this.db.run(
      `
        INSERT INTO crawl_pages (
          site_key,
          normalized_url,
          final_url,
          final_url_key,
          content_sha256,
          normalized_text_sha256,
          status,
          output_path,
          metadata_path,
          screenshot_path,
          title,
          last_run_id,
          last_scraped_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(site_key, normalized_url) DO UPDATE SET
          final_url = excluded.final_url,
          final_url_key = excluded.final_url_key,
          content_sha256 = excluded.content_sha256,
          normalized_text_sha256 = excluded.normalized_text_sha256,
          status = excluded.status,
          output_path = excluded.output_path,
          metadata_path = excluded.metadata_path,
          screenshot_path = excluded.screenshot_path,
          title = excluded.title,
          last_run_id = excluded.last_run_id,
          last_scraped_at = excluded.last_scraped_at
      `,
      [
        record.siteKey,
        record.normalizedUrl,
        record.finalUrl,
        record.finalUrlKey,
        record.contentSha256 ?? null,
        record.normalizedTextSha256 ?? null,
        record.status,
        record.outputPath ?? null,
        record.metadataPath ?? null,
        record.screenshotPath ?? null,
        record.title,
        record.lastRunId,
        record.lastScrapedAt
      ]
    );
  }

  private upsertCrawlAssetRecord(record: CrawlAssetIndexRecord): void {
    this.db.run(
      `
        INSERT INTO crawl_assets (
          site_key,
          normalized_url,
          sha256,
          content_type,
          status,
          output_path,
          last_run_id,
          last_seen_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(site_key, normalized_url) DO UPDATE SET
          sha256 = excluded.sha256,
          content_type = excluded.content_type,
          status = excluded.status,
          output_path = excluded.output_path,
          last_run_id = excluded.last_run_id,
          last_seen_at = excluded.last_seen_at
      `,
      [
        record.siteKey,
        record.normalizedUrl,
        record.sha256 ?? null,
        record.type,
        record.status,
        record.outputPath ?? null,
        record.lastRunId,
        record.lastSeenAt
      ]
    );
  }

  private static async loadDatabase(
    SqlJsDatabase: new (data?: ArrayLike<number> | null) => Database,
    filePath: string
  ): Promise<DatabaseLoadResult> {
    let existing: Buffer;
    try {
      existing = await readFile(filePath);
    } catch (error) {
      if (isMissingFileError(error)) {
        return { database: new SqlJsDatabase() };
      }
      throw new Error(`Unable to open the application database: ${describeError(error)}`);
    }

    try {
      const database = new SqlJsDatabase(existing);
      database.exec("PRAGMA schema_version");
      return { database };
    } catch {
      await quarantineCorruptDatabase(filePath);
      return {
        database: new SqlJsDatabase(),
        recoveryMessage: "The application database was corrupt. Its original file was preserved for recovery, and a new empty database was created."
      };
    }
  }

  private async initialize(legacyPaths: LegacyStorePaths): Promise<void> {
    await this.applySchemaMigrations();
    await this.migrateLegacyData(legacyPaths);
    await this.persistSnapshot();
  }

  private async applySchemaMigrations(): Promise<void> {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_version (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        version INTEGER NOT NULL
      );
    `);
    const currentVersion = this.readSchemaVersion();
    if (currentVersion > CURRENT_SCHEMA_VERSION) {
      throw new Error(`The application database schema (${currentVersion}) is newer than this version of RAS WebScraper supports.`);
    }

    for (const migration of SCHEMA_MIGRATIONS) {
      if (migration.version <= currentVersion) {
        continue;
      }
      await this.backupBeforeMigration(migration.version);
      this.db.run("BEGIN");
      try {
        migration.apply(this.db);
        this.db.run(
          `
            INSERT INTO schema_version (id, version)
            VALUES (1, ?)
            ON CONFLICT(id) DO UPDATE SET version = excluded.version
          `,
          [migration.version]
        );
        this.db.run("COMMIT");
      } catch (error) {
        this.db.run("ROLLBACK");
        throw new Error(`Database schema migration ${migration.version} failed: ${describeError(error)}`);
      }
    }
  }

  private async migrateLegacyData(legacyPaths: LegacyStorePaths): Promise<void> {
    const [runs, sessions, schedules] = await Promise.all([
      this.tableCount("runs") === 0 ? readLegacyArray<StoredRun>(legacyPaths.runsPath) : Promise.resolve([]),
      this.tableCount("sessions") === 0 ? readLegacyArray<SessionProfile>(legacyPaths.sessionsPath) : Promise.resolve([]),
      this.tableCount("schedules") === 0 ? readLegacyArray<ScheduledJob>(legacyPaths.schedulesPath) : Promise.resolve([])
    ]);
    if (runs.length === 0 && sessions.length === 0 && schedules.length === 0) {
      return;
    }

    this.db.run("BEGIN");
    try {
      for (const run of runs) {
        this.db.run("INSERT OR REPLACE INTO runs (id, started_at, payload) VALUES (?, ?, ?)", [
          run.id,
          run.startedAt,
          encodePersistedPayload(run)
        ]);
      }
      for (const session of sessions) {
        this.db.run("INSERT OR REPLACE INTO sessions (id, updated_at, payload) VALUES (?, ?, ?)", [
          session.id,
          session.updatedAt,
          encodePersistedPayload(session)
        ]);
      }
      for (const schedule of schedules) {
        this.db.run("INSERT OR REPLACE INTO schedules (id, name, updated_at, payload) VALUES (?, ?, ?, ?)", [
          schedule.id,
          schedule.name,
          schedule.updatedAt,
          encodePersistedPayload(schedule)
        ]);
      }
      this.db.run("COMMIT");
    } catch (error) {
      this.db.run("ROLLBACK");
      throw error;
    }
  }

  private async deleteRecord(tableName: "runs" | "sessions" | "schedules", id: string): Promise<boolean> {
    return this.enqueueWrite(async () => {
      this.db.run(`DELETE FROM ${tableName} WHERE id = ?`, [id]);
      const deleted = this.db.getRowsModified() > 0;
      if (deleted) {
        await this.persistSnapshot();
      }
      return deleted;
    });
  }

  private async selectPayloads<T>(
    sourceTable: "runs" | "sessions" | "schedules",
    query: string,
    decoder: (raw: string) => DecodedPayload<T>,
    params: SqlValue[] = []
  ): Promise<T[]> {
    const result = this.db.exec(query, params)[0];
    if (!result) {
      return [];
    }
    const idIndex = result.columns.indexOf("id");
    const payloadIndex = result.columns.indexOf("payload");
    if (idIndex === -1 || payloadIndex === -1) {
      return [];
    }
    const values: T[] = [];
    for (const row of result.values) {
      const recordId = row[idIndex];
      const payload = row[payloadIndex];
      if (typeof recordId !== "string" || typeof payload !== "string") {
        continue;
      }
      const decoded = decoder(payload);
      if (decoded.ok) {
        values.push(decoded.value);
      } else {
        await this.markMalformedRecord(sourceTable, recordId, payload, decoded.reason);
      }
    }
    return values;
  }

  private async selectOnePayload<T>(
    sourceTable: "runs" | "sessions" | "schedules",
    query: string,
    params: SqlValue[],
    decoder: (raw: string) => DecodedPayload<T>
  ): Promise<T | undefined> {
    const result = this.db.exec(query, params)[0];
    const recordId = getRowValue(result, "id");
    const payload = getRowValue(result, "payload");
    if (typeof recordId !== "string" || typeof payload !== "string") {
      return undefined;
    }
    const decoded = decoder(payload);
    if (decoded.ok) {
      return decoded.value;
    }
    await this.markMalformedRecord(sourceTable, recordId, payload, decoded.reason);
    return undefined;
  }

  private async markMalformedRecord(
    sourceTable: "runs" | "sessions" | "schedules",
    recordId: string,
    payload: string,
    reason: string
  ): Promise<void> {
    const payloadSha256 = createHash("sha256").update(payload).digest("hex");
    await this.enqueueWrite(async () => {
      this.db.run(
        `
          INSERT OR IGNORE INTO malformed_records (source_table, record_id, payload_sha256, reason, detected_at)
          VALUES (?, ?, ?, ?, ?)
        `,
        [sourceTable, recordId, payloadSha256, reason, new Date().toISOString()]
      );
      if (this.db.getRowsModified() > 0) {
        await this.persistSnapshot();
      }
    });
  }

  private tableCount(tableName: "runs" | "sessions" | "schedules"): number {
    const result = this.db.exec(`SELECT COUNT(*) AS count FROM ${tableName}`)[0];
    const count = getRowValue(result, "count");
    return typeof count === "number" ? count : Number(count ?? 0);
  }

  private readSchemaVersion(): number {
    const result = this.db.exec("SELECT version FROM schema_version WHERE id = 1")[0];
    const version = getRowValue(result, "version");
    if (version == null) {
      return 0;
    }
    const parsedVersion = typeof version === "number" ? version : Number(version);
    if (!Number.isInteger(parsedVersion) || parsedVersion < 0) {
      throw new Error("The application database contains an invalid schema version.");
    }
    return parsedVersion;
  }

  private enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(operation, operation);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private async persistSnapshot(): Promise<void> {
    const bytes = this.db.export();
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    const backupPath = `${this.filePath}.bak`;
    const backupTemporaryPath = `${backupPath}.${randomUUID()}.tmp`;

    try {
      await writeDurably(temporaryPath, bytes);
      if (await pathExists(this.filePath)) {
        await copyDurably(this.filePath, backupTemporaryPath);
        await rename(backupTemporaryPath, backupPath);
      }
      await this.persistenceHooks?.beforeReplace?.(temporaryPath, this.filePath);
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await Promise.all([
        rm(temporaryPath, { force: true }).catch(() => undefined),
        rm(backupTemporaryPath, { force: true }).catch(() => undefined)
      ]);
      throw new Error(`Unable to persist the application database safely: ${describeError(error)}`);
    }
  }

  private async backupBeforeMigration(targetVersion: number): Promise<void> {
    if (!(await pathExists(this.filePath))) {
      return;
    }
    const backupPath = `${this.filePath}.pre-migration-v${targetVersion}.bak`;
    const temporaryPath = `${backupPath}.${randomUUID()}.tmp`;
    try {
      await copyDurably(this.filePath, temporaryPath);
      await rename(temporaryPath, backupPath);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw new Error(`Unable to back up the application database before migration ${targetVersion}: ${describeError(error)}`);
    }
  }
}
