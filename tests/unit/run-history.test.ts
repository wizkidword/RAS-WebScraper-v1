import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RunHistoryRetentionSettings, StoredRun } from "../../src/shared/types";
import { RunHistoryService } from "../../src/main/services/run-history";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })));
});

function run(id: string, rootOutputDir: string, startedAt = "2026-07-18T12:00:00.000Z"): StoredRun {
  return {
    id,
    siteLabel: "Example",
    startUrl: "https://example.com",
    rootOutputDir,
    trigger: "manual",
    startedAt,
    status: "completed",
    counts: { pages: 0, assets: 0, images: 0, documents: 0, audio: 0, video: 0 }
  };
}

class FakeRunRepository {
  constructor(public entries: StoredRun[]) {}

  async listRuns(): Promise<StoredRun[]> {
    return [...this.entries];
  }

  async deleteRuns(runIds: readonly string[]): Promise<string[]> {
    const ids = new Set(runIds);
    const deleted = this.entries.filter((entry) => ids.has(entry.id)).map((entry) => entry.id);
    this.entries = this.entries.filter((entry) => !ids.has(entry.id));
    return deleted;
  }
}

class FakeHistoryDatabase {
  public vacuumCalls = 0;

  constructor(public settings: RunHistoryRetentionSettings) {}

  async getRunHistoryRetentionSettings(): Promise<RunHistoryRetentionSettings> {
    return this.settings;
  }

  async saveRunHistoryRetentionSettings(settings: RunHistoryRetentionSettings): Promise<RunHistoryRetentionSettings> {
    this.settings = settings;
    return settings;
  }

  async vacuum(): Promise<void> {
    this.vacuumCalls += 1;
  }
}

async function makeOwnedOutputRoot(runId: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ras-run-history-"));
  temporaryRoots.push(root);
  const manifestDir = join(root, "metadata", "run-manifests");
  await mkdir(manifestDir, { recursive: true });
  await writeFile(join(manifestDir, `${runId}.json`), JSON.stringify({ run: { id: runId }, pages: [], assets: [] }));
  return root;
}

describe("run history cleanup", () => {
  it("applies count and age retention while never removing the active run", async () => {
    const root = await makeOwnedOutputRoot("old-run");
    const repository = new FakeRunRepository([
      run("new-run", root, "2026-07-18T12:00:00.000Z"),
      run("protected-run", root, "2026-07-17T12:00:00.000Z"),
      run("old-run", root, "2026-06-01T12:00:00.000Z")
    ]);
    const database = new FakeHistoryDatabase({ maxRunCount: 1, maxAgeDays: 7, deleteMode: "history-only", vacuumAfterCleanup: true });
    const service = new RunHistoryService(repository, database, () => new Date("2026-07-18T13:00:00.000Z"));

    const result = await service.applyRetention("protected-run");

    expect(result).toMatchObject({ historyDeleted: 1, protectedRuns: 1, databaseVacuumed: true });
    expect(repository.entries.map((entry) => entry.id)).toEqual(["new-run", "protected-run"]);
    expect(database.vacuumCalls).toBe(1);
  });

  it("keeps output files when deleting history only", async () => {
    const root = await makeOwnedOutputRoot("run-1");
    const repository = new FakeRunRepository([run("run-1", root)]);
    const service = new RunHistoryService(repository, new FakeHistoryDatabase({ deleteMode: "history-only", vacuumAfterCleanup: false }));

    const result = await service.deleteRun("run-1", "history-only");

    expect(result).toMatchObject({ historyDeleted: 1, outputFoldersDeleted: 0, outputFoldersSkipped: 0 });
    expect((await stat(root)).isDirectory()).toBe(true);
  });

  it("does not remove a shared output folder when one run remains in history", async () => {
    const root = await makeOwnedOutputRoot("run-1");
    const repository = new FakeRunRepository([run("run-1", root), run("run-2", root)]);
    const service = new RunHistoryService(repository, new FakeHistoryDatabase({ deleteMode: "history-and-output", vacuumAfterCleanup: false }));

    const result = await service.deleteRun("run-1", "history-and-output");

    expect(result).toMatchObject({ historyDeleted: 1, outputFoldersDeleted: 0, outputFoldersSkipped: 1 });
    await expect(stat(root)).resolves.toBeDefined();
    expect(repository.entries.map((entry) => entry.id)).toEqual(["run-2"]);
  });

  it("removes an unshared output folder only when it contains an owned run marker", async () => {
    const root = await makeOwnedOutputRoot("run-1");
    const repository = new FakeRunRepository([run("run-1", root)]);
    const service = new RunHistoryService(repository, new FakeHistoryDatabase({ deleteMode: "history-and-output", vacuumAfterCleanup: false }));

    const result = await service.deleteRun("run-1", "history-and-output");

    expect(result).toMatchObject({ historyDeleted: 1, outputFoldersDeleted: 1, outputFoldersSkipped: 0 });
    await expect(stat(root)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
