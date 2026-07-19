import type { ScrapeJobConfig, ScrapedAssetRecord, ScrapedPageRecord, StoredRun } from "../../shared/types";
import type { CrawlFailureRecord } from "../../shared/crawl-failures";
import {
  AppDatabase,
  type CrawlCheckpointStatus,
  type CrawlQueueRecord,
  type CrawlQueueState,
  type CrawlRunCheckpointRecord
} from "./app-database";

export interface CrawlCheckpointSnapshot {
  run: StoredRun;
  config: ScrapeJobConfig;
  pages: ScrapedPageRecord[];
  assets: ScrapedAssetRecord[];
  failures: CrawlFailureRecord[];
  queue: CrawlQueueRecord[];
  status: CrawlCheckpointStatus;
  updatedAt: string;
}

export interface CrawlCheckpointHandle {
  enqueue(url: string, normalizedUrl: string, priority: number, discoveredFrom?: string): Promise<void>;
  setQueueState(normalizedUrl: string, state: CrawlQueueState): Promise<void>;
  recordPage(normalizedUrl: string, page: ScrapedPageRecord, run: StoredRun): Promise<void>;
  recordAsset(asset: ScrapedAssetRecord, run: StoredRun): Promise<void>;
  recordFailure(failure: CrawlFailureRecord, run: StoredRun): Promise<void>;
  snapshot(run: StoredRun, manifestUpdated?: boolean): Promise<CrawlCheckpointSnapshot>;
  finish(run: StoredRun, status: Extract<CrawlCheckpointStatus, "completed" | "failed" | "stopped">): Promise<void>;
  currentSnapshot(): CrawlCheckpointSnapshot;
}

interface CheckpointPersistence {
  saveCrawlQueueItem(record: CrawlQueueRecord): Promise<void>;
  saveCrawlCheckpointPage(
    checkpoint: CrawlRunCheckpointRecord,
    normalizedUrl: string,
    page: ScrapedPageRecord
  ): Promise<void>;
  saveCrawlCheckpointAsset(checkpoint: CrawlRunCheckpointRecord, asset: ScrapedAssetRecord): Promise<void>;
  saveCrawlCheckpoint(checkpoint: CrawlRunCheckpointRecord): Promise<void>;
}

function nowIso(): string {
  return new Date().toISOString();
}

function toRunningRun(run: StoredRun): StoredRun {
  return {
    ...run,
    status: "running",
    endedAt: undefined,
    errorMessage: undefined,
    counts: { ...run.counts }
  };
}

class DurableCrawlCheckpoint implements CrawlCheckpointHandle {
  private readonly pagesById: Map<string, ScrapedPageRecord>;
  private readonly assetsById: Map<string, ScrapedAssetRecord>;
  private readonly failuresById: Map<string, CrawlFailureRecord>;
  private readonly queueByUrl: Map<string, CrawlQueueRecord>;

  constructor(
    private readonly database: CheckpointPersistence,
    private checkpoint: CrawlRunCheckpointRecord,
    pages: readonly ScrapedPageRecord[],
    assets: readonly ScrapedAssetRecord[],
    failures: readonly CrawlFailureRecord[],
    queue: readonly CrawlQueueRecord[]
  ) {
    this.pagesById = new Map(pages.map((page) => [page.id, page]));
    this.assetsById = new Map(assets.map((asset) => [asset.id, asset]));
    this.failuresById = new Map(failures.map((failure) => [failure.id, failure]));
    this.queueByUrl = new Map(queue.map((entry) => [entry.normalizedUrl, entry]));
  }

  async enqueue(url: string, normalizedUrl: string, priority: number, discoveredFrom?: string): Promise<void> {
    const existing = this.queueByUrl.get(normalizedUrl);
    if (existing?.state === "queued") {
      return;
    }
    if (existing) {
      const retried = {
        ...existing,
        requestedUrl: url,
        state: "queued" as const,
        priority,
        discoveredFrom: discoveredFrom ?? existing.discoveredFrom,
        updatedAt: nowIso()
      };
      await this.database.saveCrawlQueueItem(retried);
      this.queueByUrl.set(normalizedUrl, retried);
      return;
    }
    const record: CrawlQueueRecord = {
      runId: this.checkpoint.runId,
      normalizedUrl,
      requestedUrl: url,
      state: "queued",
      priority,
      discoveredFrom,
      updatedAt: nowIso()
    };
    await this.database.saveCrawlQueueItem(record);
    this.queueByUrl.set(normalizedUrl, record);
  }

  async setQueueState(normalizedUrl: string, state: CrawlQueueState): Promise<void> {
    const existing = this.queueByUrl.get(normalizedUrl);
    if (!existing || existing.state === state) {
      return;
    }
    const record = { ...existing, state, updatedAt: nowIso() };
    await this.database.saveCrawlQueueItem(record);
    this.queueByUrl.set(normalizedUrl, record);
  }

  async recordPage(normalizedUrl: string, page: ScrapedPageRecord, run: StoredRun): Promise<void> {
    this.updateCheckpoint(run, "running");
    await this.database.saveCrawlCheckpointPage(this.checkpoint, normalizedUrl, page);
    this.pagesById.set(page.id, page);
  }

  async recordAsset(asset: ScrapedAssetRecord, run: StoredRun): Promise<void> {
    this.updateCheckpoint(run, "running");
    await this.database.saveCrawlCheckpointAsset(this.checkpoint, asset);
    this.assetsById.set(asset.id, asset);
  }

  async recordFailure(failure: CrawlFailureRecord, run: StoredRun): Promise<void> {
    this.failuresById.set(failure.id, failure);
    this.updateCheckpoint(run, "running");
    this.checkpoint = {
      ...this.checkpoint,
      failures: [...this.failuresById.values()]
    };
    await this.database.saveCrawlCheckpoint(this.checkpoint);
  }

  async snapshot(run: StoredRun, manifestUpdated = false): Promise<CrawlCheckpointSnapshot> {
    this.updateCheckpoint(run, "running", manifestUpdated);
    await this.database.saveCrawlCheckpoint(this.checkpoint);
    return this.currentSnapshot();
  }

  async finish(run: StoredRun, status: Extract<CrawlCheckpointStatus, "completed" | "failed" | "stopped">): Promise<void> {
    this.updateCheckpoint(run, status, true);
    await this.database.saveCrawlCheckpoint(this.checkpoint);
  }

  currentSnapshot(): CrawlCheckpointSnapshot {
    return {
      run: { ...this.checkpoint.run, counts: { ...this.checkpoint.run.counts } },
      config: this.checkpoint.config,
      pages: [...this.pagesById.values()],
      assets: [...this.assetsById.values()],
      failures: [...this.failuresById.values()],
      queue: [...this.queueByUrl.values()],
      status: this.checkpoint.status,
      updatedAt: this.checkpoint.updatedAt
    };
  }

  private updateCheckpoint(run: StoredRun, status: CrawlCheckpointStatus, manifestUpdated = false): void {
    const updatedAt = nowIso();
    this.checkpoint = {
      ...this.checkpoint,
      status,
      run: { ...run, counts: { ...run.counts } },
      updatedAt,
      manifestUpdatedAt: manifestUpdated ? updatedAt : this.checkpoint.manifestUpdatedAt
    };
  }
}

export class CrawlCheckpointStore {
  constructor(private readonly database: AppDatabase) {}

  async create(run: StoredRun, config: ScrapeJobConfig, siteKey: string): Promise<CrawlCheckpointHandle> {
    const timestamp = nowIso();
    const checkpoint: CrawlRunCheckpointRecord = {
      runId: run.id,
      siteKey,
      rootOutputDir: run.rootOutputDir,
      status: "running",
      config,
      run: toRunningRun(run),
      failures: [],
      createdAt: timestamp,
      updatedAt: timestamp
    };
    await this.database.saveCrawlCheckpoint(checkpoint);
    return new DurableCrawlCheckpoint(this.database, checkpoint, [], [], [], []);
  }

  async getResumable(runId: string): Promise<CrawlRunCheckpointRecord | undefined> {
    const checkpoint = await this.database.getCrawlCheckpoint(runId);
    return checkpoint && checkpoint.status !== "completed" ? checkpoint : undefined;
  }

  /** Reads any persisted crawl snapshot, including completed runs used as change-detection baselines. */
  async getSnapshot(runId: string): Promise<CrawlCheckpointSnapshot | undefined> {
    const checkpoint = await this.database.getCrawlCheckpoint(runId);
    if (!checkpoint) {
      return undefined;
    }
    const [pages, assets, queue] = await Promise.all([
      this.database.listCrawlCheckpointPages(runId),
      this.database.listCrawlCheckpointAssets(runId),
      this.database.listCrawlQueue(runId)
    ]);
    return {
      run: { ...checkpoint.run, counts: { ...checkpoint.run.counts } },
      config: checkpoint.config,
      pages,
      assets,
      failures: checkpoint.failures,
      queue,
      status: checkpoint.status,
      updatedAt: checkpoint.updatedAt
    };
  }

  async resume(runId: string): Promise<CrawlCheckpointHandle | undefined> {
    const checkpoint = await this.getResumable(runId);
    if (!checkpoint) {
      return undefined;
    }
    await this.database.resetInProgressCrawlQueue(runId, nowIso());
    const [pages, assets, queue] = await Promise.all([
      this.database.listCrawlCheckpointPages(runId),
      this.database.listCrawlCheckpointAssets(runId),
      this.database.listCrawlQueue(runId)
    ]);
    const runningCheckpoint: CrawlRunCheckpointRecord = {
      ...checkpoint,
      status: "running",
      run: toRunningRun(checkpoint.run),
      updatedAt: nowIso()
    };
    await this.database.saveCrawlCheckpoint(runningCheckpoint);
    return new DurableCrawlCheckpoint(this.database, runningCheckpoint, pages, assets, checkpoint.failures, queue);
  }

  async recoverInterruptedRuns(): Promise<StoredRun[]> {
    const active = (await this.database.listCrawlCheckpoints()).filter((checkpoint) => checkpoint.status === "running");
    const recovered: StoredRun[] = [];
    for (const checkpoint of active) {
      const timestamp = nowIso();
      const run: StoredRun = {
        ...checkpoint.run,
        status: "stopped",
        endedAt: timestamp,
        errorMessage: "Interrupted before the previous crawl finished. It can be resumed from its saved checkpoint.",
        counts: { ...checkpoint.run.counts }
      };
      await this.database.resetInProgressCrawlQueue(checkpoint.runId, timestamp);
      await this.database.saveCrawlCheckpoint({
        ...checkpoint,
        status: "interrupted",
        run,
        updatedAt: timestamp
      });
      await this.database.upsertRun(run);
      recovered.push(run);
    }
    return recovered;
  }
}

/** A no-op persistence fallback for the external QA harnesses. */
export class EphemeralCrawlCheckpointStore {
  async create(run: StoredRun, config: ScrapeJobConfig, siteKey: string): Promise<CrawlCheckpointHandle> {
    const timestamp = nowIso();
    return new DurableCrawlCheckpoint(
      {
        saveCrawlQueueItem: async () => undefined,
        saveCrawlCheckpointPage: async () => undefined,
        saveCrawlCheckpointAsset: async () => undefined,
        saveCrawlCheckpoint: async () => undefined
      },
      {
        runId: run.id,
        siteKey,
        rootOutputDir: run.rootOutputDir,
        status: "running",
        config,
        run,
        failures: [],
        createdAt: timestamp,
        updatedAt: timestamp
      },
      [],
      [],
      [],
      []
    );
  }
}
