import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import initSqlJs from "sql.js";
import { afterEach, describe, expect, it } from "vitest";
import type { ScheduledJob, SessionProfile, StoredRun } from "../../src/shared/types";
import { resolveSqlJsFilePath } from "../../src/main/runtime-paths";
import { AppDatabase, CURRENT_SCHEMA_VERSION, type AppDatabaseOptions } from "../../src/main/services/app-database";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })));
});

async function createDatabase(options?: AppDatabaseOptions) {
  const root = await mkdtemp(join(tmpdir(), "ras-app-database-"));
  temporaryRoots.push(root);
  const databasePath = join(root, "app.sqlite");
  const legacyPaths = {
    runsPath: join(root, "runs.json"),
    sessionsPath: join(root, "sessions.json"),
    schedulesPath: join(root, "schedules.json")
  };
  return {
    root,
    databasePath,
    legacyPaths,
    database: await AppDatabase.create(databasePath, legacyPaths, options)
  };
}

function profile(id: string): SessionProfile {
  const timestamp = "2026-07-18T12:00:00.000Z";
  return {
    id,
    name: `Profile ${id}`,
    profileDir: `C:\\Profiles\\${id}`,
    createdAt: timestamp,
    updatedAt: timestamp
  };
}

function schedule(id: string): ScheduledJob {
  const timestamp = "2026-07-18T12:00:00.000Z";
  return {
    id,
    name: `Schedule ${id}`,
    frequency: "daily",
    enabled: true,
    timeOfDay: "09:00",
    createdAt: timestamp,
    updatedAt: timestamp,
    runConfig: {
      scrapeMode: "generic-web",
      startUrl: "https://example.com",
      allowedDomains: ["example.com"],
      maxPages: 1,
      saveDirectory: "C:\\Scrapes",
      contentTypes: { text: true, images: false, documents: false, audio: false, video: false },
      respectRobots: true,
      avoidTrackers: true,
      captureScreenshots: false,
      crawlDelayMs: 0,
      paginationMode: "auto",
      pageRescrapeMode: "skip-known-pages",
      assetDeduplicationMode: "skip-seen-assets",
      maxScrollRounds: 0,
      maxLoadMoreClicks: 0,
      apiProvider: "none",
      useLocalFallbacks: true,
      cloudEnrichment: {
        allowCloudEnrichment: false,
        allowedOrigins: [],
        redactAllQueryParameters: false,
        redactionPatterns: []
      },
      enrichment: {
        ocrImages: false,
        transcribeAudio: false,
        transcribeVideo: false,
        generateVideoThumbnails: false,
        tagImages: false,
        summarizePages: false
      },
      openAiBudget: {
        enabled: false,
        maxOcrCallsPerRun: 0,
        maxTagCallsPerRun: 0,
        maxSummaryCallsPerRun: 0,
        maxTranscriptionsPerRun: 0,
        maxSummaryChars: 100,
        maxImageBytesMB: 1,
        maxAudioBytesMB: 1,
        maxVideoAudioBytesMB: 1
      }
    }
  };
}

function run(id: string): StoredRun {
  return {
    id,
    siteLabel: "Example",
    startUrl: "https://example.com",
    rootOutputDir: "C:\\Scrapes\\example",
    trigger: "manual",
    startedAt: "2026-07-18T12:00:00.000Z",
    status: "completed",
    counts: { pages: 0, assets: 0, images: 0, documents: 0, audio: 0, video: 0 }
  };
}

async function writeOldestSupportedDatabase(filePath: string): Promise<void> {
  const sql = await initSqlJs({ locateFile: (file) => resolveSqlJsFilePath(file) });
  const legacyDatabase = new sql.Database();
  legacyDatabase.exec(`
    CREATE TABLE runs (id TEXT PRIMARY KEY, started_at TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE schedules (id TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at TEXT NOT NULL, payload TEXT NOT NULL);
  `);
  const savedProfile = profile("legacy-profile");
  legacyDatabase.run("INSERT INTO sessions (id, updated_at, payload) VALUES (?, ?, ?)", [
    savedProfile.id,
    savedProfile.updatedAt,
    JSON.stringify(savedProfile)
  ]);
  await writeFile(filePath, Buffer.from(legacyDatabase.export()));
  legacyDatabase.close();
}

async function writeRawPayload(filePath: string, tableName: "sessions" | "schedules", id: string, payload: string): Promise<void> {
  const sql = await initSqlJs({ locateFile: (file) => resolveSqlJsFilePath(file) });
  const database = new sql.Database(await readFile(filePath));
  const timestamp = "2026-07-18T12:00:00.000Z";
  if (tableName === "sessions") {
    database.run("INSERT OR REPLACE INTO sessions (id, updated_at, payload) VALUES (?, ?, ?)", [id, timestamp, payload]);
  } else {
    database.run("INSERT OR REPLACE INTO schedules (id, name, updated_at, payload) VALUES (?, ?, ?, ?)", [id, `Schedule ${id}`, timestamp, payload]);
  }
  await writeFile(filePath, Buffer.from(database.export()));
  database.close();
}

describe("app database durability", () => {
  it("persists real deletions and does not report missing records as deleted", async () => {
    const fixture = await createDatabase();
    await fixture.database.saveProfile(profile("profile-1"));
    await fixture.database.saveSchedule(schedule("schedule-1"));
    await fixture.database.upsertRun(run("run-1"));

    await expect(fixture.database.deleteProfile("missing-profile")).resolves.toBe(false);
    await expect(fixture.database.deleteSchedule("missing-schedule")).resolves.toBe(false);
    await expect(fixture.database.deleteRun("missing-run")).resolves.toBe(false);
    await expect(fixture.database.deleteProfile("profile-1")).resolves.toBe(true);
    await expect(fixture.database.deleteSchedule("schedule-1")).resolves.toBe(true);
    await expect(fixture.database.deleteRun("run-1")).resolves.toBe(true);

    const reopened = await AppDatabase.create(fixture.databasePath, fixture.legacyPaths);
    await expect(reopened.listProfiles()).resolves.toEqual([]);
    await expect(reopened.listSchedules()).resolves.toEqual([]);
    await expect(reopened.getRun("run-1")).resolves.toBeUndefined();
  });

  it("pages the complete run history instead of silently limiting it to the first fixed list", async () => {
    const fixture = await createDatabase();
    await Promise.all(Array.from({ length: 31 }, (_, index) => fixture.database.upsertRun({
      ...run(`run-${index}`),
      startedAt: new Date(Date.UTC(2026, 6, 18, 12, 0, index)).toISOString()
    })));

    const firstPage = await fixture.database.listRunsPage(1, 10);
    const fourthPage = await fixture.database.listRunsPage(4, 10);
    expect(firstPage).toMatchObject({ page: 1, pageSize: 10, total: 31 });
    expect(firstPage.items).toHaveLength(10);
    expect(firstPage.items[0]?.id).toBe("run-30");
    expect(fourthPage.items).toHaveLength(1);
    expect(fourthPage.items[0]?.id).toBe("run-0");
    await expect(fixture.database.listRuns()).resolves.toHaveLength(31);
  });

  it("persists local run-history retention settings and supports database compaction", async () => {
    const fixture = await createDatabase();
    const settings = {
      maxRunCount: 40,
      maxAgeDays: 14,
      deleteMode: "history-and-output" as const,
      vacuumAfterCleanup: true
    };
    await expect(fixture.database.getRunHistoryRetentionSettings()).resolves.toEqual({
      deleteMode: "history-only",
      vacuumAfterCleanup: false
    });
    await expect(fixture.database.saveRunHistoryRetentionSettings(settings)).resolves.toEqual(settings);
    await fixture.database.vacuum();

    const reopened = await AppDatabase.create(fixture.databasePath, fixture.legacyPaths);
    await expect(reopened.getRunHistoryRetentionSettings()).resolves.toEqual(settings);
  });

  it("preserves a corrupt source database and starts with a clear recovery notice", async () => {
    const fixture = await createDatabase();
    await writeFile(fixture.databasePath, "this is not a SQLite database");

    const recovered = await AppDatabase.create(fixture.databasePath, fixture.legacyPaths);
    expect(recovered.getRecoveryMessage()).toContain("corrupt");
    await expect(recovered.listProfiles()).resolves.toEqual([]);
    const names = await readdir(fixture.root);
    expect(names.some((name) => /^app\.sqlite\..+\.corrupt$/.test(name))).toBe(true);
    await expect(readFile(fixture.databasePath)).resolves.not.toHaveLength(0);
  });

  it("leaves the previous valid database intact when a save is interrupted", async () => {
    let interruptNextReplace = false;
    const fixture = await createDatabase({
      persistenceHooks: {
        beforeReplace: () => {
          if (interruptNextReplace) {
            throw new Error("simulated interruption");
          }
        }
      }
    });
    await fixture.database.saveProfile(profile("profile-1"));
    interruptNextReplace = true;
    await expect(fixture.database.saveProfile(profile("profile-2"))).rejects.toThrow("Unable to persist");

    const reopened = await AppDatabase.create(fixture.databasePath, fixture.legacyPaths);
    await expect(reopened.listProfiles()).resolves.toEqual([profile("profile-1")]);
    await expect(readFile(`${fixture.databasePath}.bak`)).resolves.not.toHaveLength(0);
  });

  it("serializes concurrent logical mutations before exporting the database", async () => {
    const fixture = await createDatabase();
    await Promise.all(Array.from({ length: 8 }, (_, index) => fixture.database.saveProfile(profile(`profile-${index}`))));

    const reopened = await AppDatabase.create(fixture.databasePath, fixture.legacyPaths);
    await expect(reopened.listProfiles()).resolves.toHaveLength(8);
  });

  it("upgrades the oldest supported schema, preserves its data, and saves a pre-migration backup", async () => {
    const fixture = await createDatabase();
    await writeOldestSupportedDatabase(fixture.databasePath);

    const upgraded = await AppDatabase.create(fixture.databasePath, fixture.legacyPaths);
    expect(upgraded.getSchemaVersion()).toBe(CURRENT_SCHEMA_VERSION);
    await expect(upgraded.getProfile("legacy-profile")).resolves.toEqual(profile("legacy-profile"));
    await expect(readFile(`${fixture.databasePath}.pre-migration-v1.bak`)).resolves.not.toHaveLength(0);
  });

  it("skips and records one malformed row without hiding valid saved records", async () => {
    const fixture = await createDatabase();
    await fixture.database.saveProfile(profile("valid-profile"));
    await writeRawPayload(fixture.databasePath, "sessions", "broken-profile", "{not valid json");

    const reopened = await AppDatabase.create(fixture.databasePath, fixture.legacyPaths);
    await expect(reopened.listProfiles()).resolves.toEqual([profile("valid-profile")]);
    await expect(reopened.getProfile("broken-profile")).resolves.toBeUndefined();
    await expect(reopened.listMalformedRecords()).resolves.toEqual([
      expect.objectContaining({
        sourceTable: "sessions",
        recordId: "broken-profile",
        reason: "Payload is not valid JSON."
      })
    ]);
  });

  it("fills safe defaults when reading an older supported schedule payload", async () => {
    const fixture = await createDatabase();
    const legacySchedule = schedule("legacy-schedule");
    const legacyConfig = { ...legacySchedule.runConfig } as Record<string, unknown>;
    delete legacyConfig.scrapeMode;
    delete legacyConfig.maxScrollRounds;
    delete legacyConfig.openAiBudget;
    delete legacyConfig.cloudEnrichment;
    legacyConfig.apiProvider = "openai";
    legacyConfig.sessionProfileId = "legacy-profile";
    await writeRawPayload(
      fixture.databasePath,
      "schedules",
      legacySchedule.id,
      JSON.stringify({
        ...legacySchedule,
        runConfig: legacyConfig,
        executionMode: undefined
      })
    );

    const reopened = await AppDatabase.create(fixture.databasePath, fixture.legacyPaths);
    const [recovered] = await reopened.listSchedules();
    expect(recovered).toMatchObject({
      id: "legacy-schedule",
      executionMode: "app-open",
      runConfig: {
        scrapeMode: "generic-web",
        maxScrollRounds: 6,
        sessionProfileId: "legacy-profile",
        cloudEnrichment: { allowCloudEnrichment: false, allowedOrigins: [], redactAllQueryParameters: false, redactionPatterns: [] }
      }
    });
  });
});
