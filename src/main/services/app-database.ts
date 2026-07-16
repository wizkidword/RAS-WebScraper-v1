import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import initSqlJs, { type Database, type QueryExecResult, type SqlValue } from "sql.js";
import type { ScheduledJob, SessionProfile, StoredRun } from "../../shared/types";
import { resolveSqlJsFilePath } from "../runtime-paths";

interface LegacyStorePaths {
  runsPath: string;
  sessionsPath: string;
  schedulesPath: string;
}

function getRowValue(result: QueryExecResult | undefined, column: string): SqlValue | undefined {
  if (!result || result.values.length === 0) {
    return undefined;
  }
  const columnIndex = result.columns.indexOf(column);
  if (columnIndex === -1) {
    return undefined;
  }
  return result.values[0]?.[columnIndex];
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

export class AppDatabase {
  private constructor(
    private readonly filePath: string,
    private readonly db: Database
  ) {}

  static async create(filePath: string, legacyPaths: LegacyStorePaths): Promise<AppDatabase> {
    await mkdir(dirname(filePath), { recursive: true });
    const sql = await initSqlJs({
      locateFile: (file: string) => resolveSqlJsFilePath(file)
    });

    let db: Database;
    try {
      const existing = await readFile(filePath);
      db = new sql.Database(existing);
    } catch {
      db = new sql.Database();
    }

    const appDb = new AppDatabase(filePath, db);
    await appDb.initialize(legacyPaths);
    return appDb;
  }

  async listRuns(): Promise<StoredRun[]> {
    return this.selectPayloads<StoredRun>("SELECT payload FROM runs ORDER BY started_at DESC LIMIT 25");
  }

  async upsertRun(run: StoredRun): Promise<void> {
    this.db.run(
      `
        INSERT INTO runs (id, started_at, payload)
        VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          started_at = excluded.started_at,
          payload = excluded.payload
      `,
      [run.id, run.startedAt, JSON.stringify(run)]
    );
    await this.persist();
  }

  async listProfiles(): Promise<SessionProfile[]> {
    return this.selectPayloads<SessionProfile>("SELECT payload FROM sessions ORDER BY updated_at DESC");
  }

  async getProfile(profileId: string): Promise<SessionProfile | undefined> {
    const result = this.db.exec("SELECT payload FROM sessions WHERE id = ?", [profileId])[0];
    const payload = getRowValue(result, "payload");
    return typeof payload === "string" ? (JSON.parse(payload) as SessionProfile) : undefined;
  }

  async saveProfile(profile: SessionProfile): Promise<SessionProfile> {
    this.db.run(
      `
        INSERT INTO sessions (id, updated_at, payload)
        VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          updated_at = excluded.updated_at,
          payload = excluded.payload
      `,
      [profile.id, profile.updatedAt, JSON.stringify(profile)]
    );
    await this.persist();
    return profile;
  }

  async deleteProfile(profileId: string): Promise<boolean> {
    const before = this.getChangedRows();
    this.db.run("DELETE FROM sessions WHERE id = ?", [profileId]);
    const deleted = this.getChangedRows() > before;
    if (deleted) {
      await this.persist();
    }
    return deleted;
  }

  async listSchedules(): Promise<ScheduledJob[]> {
    return this.selectPayloads<ScheduledJob>("SELECT payload FROM schedules ORDER BY name COLLATE NOCASE ASC");
  }

  async getSchedule(scheduleId: string): Promise<ScheduledJob | undefined> {
    const result = this.db.exec("SELECT payload FROM schedules WHERE id = ?", [scheduleId])[0];
    const payload = getRowValue(result, "payload");
    return typeof payload === "string" ? (JSON.parse(payload) as ScheduledJob) : undefined;
  }

  async saveSchedule(schedule: ScheduledJob): Promise<ScheduledJob> {
    this.db.run(
      `
        INSERT INTO schedules (id, name, updated_at, payload)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          updated_at = excluded.updated_at,
          payload = excluded.payload
      `,
      [schedule.id, schedule.name, schedule.updatedAt, JSON.stringify(schedule)]
    );
    await this.persist();
    return schedule;
  }

  async deleteSchedule(scheduleId: string): Promise<boolean> {
    const before = this.getChangedRows();
    this.db.run("DELETE FROM schedules WHERE id = ?", [scheduleId]);
    const deleted = this.getChangedRows() > before;
    if (deleted) {
      await this.persist();
    }
    return deleted;
  }

  private async initialize(legacyPaths: LegacyStorePaths): Promise<void> {
    this.db.exec(`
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

    await this.migrateLegacyData(legacyPaths);
    await this.persist();
  }

  private async migrateLegacyData(legacyPaths: LegacyStorePaths): Promise<void> {
    if (this.tableCount("runs") === 0) {
      const runs = await readLegacyArray<StoredRun>(legacyPaths.runsPath);
      for (const run of runs) {
        this.db.run("INSERT OR REPLACE INTO runs (id, started_at, payload) VALUES (?, ?, ?)", [
          run.id,
          run.startedAt,
          JSON.stringify(run)
        ]);
      }
    }

    if (this.tableCount("sessions") === 0) {
      const sessions = await readLegacyArray<SessionProfile>(legacyPaths.sessionsPath);
      for (const session of sessions) {
        this.db.run("INSERT OR REPLACE INTO sessions (id, updated_at, payload) VALUES (?, ?, ?)", [
          session.id,
          session.updatedAt,
          JSON.stringify(session)
        ]);
      }
    }

    if (this.tableCount("schedules") === 0) {
      const schedules = await readLegacyArray<ScheduledJob>(legacyPaths.schedulesPath);
      for (const schedule of schedules) {
        this.db.run("INSERT OR REPLACE INTO schedules (id, name, updated_at, payload) VALUES (?, ?, ?, ?)", [
          schedule.id,
          schedule.name,
          schedule.updatedAt,
          JSON.stringify(schedule)
        ]);
      }
    }
  }

  private selectPayloads<T>(query: string): T[] {
    const result = this.db.exec(query)[0];
    if (!result) {
      return [];
    }
    const payloadIndex = result.columns.indexOf("payload");
    if (payloadIndex === -1) {
      return [];
    }
    return result.values
      .map((row: SqlValue[]) => row[payloadIndex])
      .filter((value: SqlValue): value is string => typeof value === "string")
      .map((value: string) => JSON.parse(value) as T);
  }

  private tableCount(tableName: "runs" | "sessions" | "schedules"): number {
    const result = this.db.exec(`SELECT COUNT(*) AS count FROM ${tableName}`)[0];
    const count = getRowValue(result, "count");
    return typeof count === "number" ? count : Number(count ?? 0);
  }

  private getChangedRows(): number {
    const result = this.db.exec("SELECT changes() AS count")[0];
    const count = getRowValue(result, "count");
    return typeof count === "number" ? count : Number(count ?? 0);
  }

  private async persist(): Promise<void> {
    const bytes = this.db.export();
    await writeFile(this.filePath, Buffer.from(bytes));
  }
}
