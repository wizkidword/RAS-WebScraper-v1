import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ScrapeJobConfig, ScrapedAssetRecord, ScrapedPageRecord, StoredRun } from "../../src/shared/types";
import { createCrawlFailure } from "../../src/shared/crawl-failures";
import { AppDatabase } from "../../src/main/services/app-database";
import { CrawlCheckpointStore } from "../../src/main/services/crawl-checkpoint-store";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })));
});

const timestamp = "2026-07-18T13:00:00.000Z";

function config(): ScrapeJobConfig {
  return {
    scrapeMode: "generic-web",
    startUrl: "https://example.com",
    allowedDomains: ["example.com"],
    maxPages: 10,
    saveDirectory: "C:\\Scrapes",
    contentTypes: { text: true, images: true, documents: false, audio: false, video: false },
    respectRobots: true,
    avoidTrackers: true,
    captureScreenshots: false,
    crawlDelayMs: 0,
    paginationMode: "links-only",
    pageRescrapeMode: "skip-known-pages",
    assetDeduplicationMode: "skip-seen-assets",
    maxScrollRounds: 0,
    maxLoadMoreClicks: 0,
    finishTcdbFamily: false,
    tcdbFamilyHardPageLimit: 10,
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
  };
}

function run(): StoredRun {
  return {
    id: "checkpoint-run",
    siteLabel: "Example",
    startUrl: "https://example.com",
    rootOutputDir: "C:\\Scrapes\\example",
    trigger: "manual",
    startedAt: timestamp,
    status: "running",
    counts: { pages: 0, assets: 0, images: 0, documents: 0, audio: 0, video: 0 }
  };
}

function page(): ScrapedPageRecord {
  return {
    id: "page-1",
    runId: "checkpoint-run",
    url: "https://example.com/page",
    title: "Page",
    textFilePath: "C:\\Scrapes\\example\\text\\001-page.md",
    metadataFilePath: "C:\\Scrapes\\example\\metadata\\001-page.json",
    textLength: 4,
    extractedAt: timestamp,
    counts: { text: 1, images: 0, documents: 0, audio: 0, video: 0 }
  };
}

function asset(): ScrapedAssetRecord {
  return {
    id: "asset-1",
    runId: "checkpoint-run",
    type: "images",
    url: "https://example.com/image.jpg",
    sourcePageUrl: "https://example.com/page",
    filePath: "C:\\Scrapes\\example\\images\\image.jpg",
    status: "saved",
    discoveredAt: timestamp
  };
}

async function createDatabase() {
  const root = await mkdtemp(join(tmpdir(), "ras-crawl-checkpoint-"));
  temporaryRoots.push(root);
  const databasePath = join(root, "app.sqlite");
  const legacyPaths = {
    runsPath: join(root, "runs.json"),
    sessionsPath: join(root, "sessions.json"),
    schedulesPath: join(root, "schedules.json")
  };
  return { databasePath, legacyPaths, database: await AppDatabase.create(databasePath, legacyPaths) };
}

describe("crawl checkpoints", () => {
  it("recovers queued work and saved page and asset records after an interrupted run", async () => {
    const fixture = await createDatabase();
    const checkpointStore = new CrawlCheckpointStore(fixture.database);
    const active = await checkpointStore.create(run(), config(), "https://example.com");
    await active.enqueue("https://example.com/page", "https://example.com/page", 0, "https://example.com");
    await active.enqueue("https://example.com/later", "https://example.com/later", 0, "https://example.com/page");
    await active.setQueueState("https://example.com/page", "in-progress");

    const progressedRun: StoredRun = {
      ...run(),
      counts: { pages: 1, assets: 1, images: 1, documents: 0, audio: 0, video: 0 }
    };
    await active.recordPage("https://example.com/page", page(), progressedRun);
    await active.recordAsset(asset(), progressedRun);
    await active.recordFailure(
      createCrawlFailure({
        id: "failure-1",
        runId: "checkpoint-run",
        targetType: "asset",
        targetUrl: "https://example.com/missing.jpg",
        sourcePageUrl: "https://example.com/page",
        message: "Request timed out.",
        occurredAt: timestamp
      }),
      progressedRun
    );

    const reopenedDatabase = await AppDatabase.create(fixture.databasePath, fixture.legacyPaths);
    const reopenedStore = new CrawlCheckpointStore(reopenedDatabase);
    const recoveredRuns = await reopenedStore.recoverInterruptedRuns();
    expect(recoveredRuns).toMatchObject([{ id: "checkpoint-run", status: "stopped", counts: { pages: 1, assets: 1 } }]);

    const resumed = await reopenedStore.resume("checkpoint-run");
    expect(resumed).toBeDefined();
    const snapshot = resumed?.currentSnapshot();
    expect(snapshot?.status).toBe("running");
    expect(snapshot?.pages).toMatchObject([{ id: "page-1", url: "https://example.com/page" }]);
    expect(snapshot?.assets).toMatchObject([{ id: "asset-1", status: "saved" }]);
    expect(snapshot?.failures).toMatchObject([{ id: "failure-1", category: "asset-download", retryable: true }]);
    expect(snapshot?.queue).toEqual(expect.arrayContaining([
      expect.objectContaining({ normalizedUrl: "https://example.com/page", state: "queued" }),
      expect.objectContaining({ normalizedUrl: "https://example.com/later", state: "queued" })
    ]));

    await resumed?.finish(progressedRun, "completed");
    await expect(reopenedStore.getResumable("checkpoint-run")).resolves.toBeUndefined();
    await expect(reopenedStore.getSnapshot("checkpoint-run")).resolves.toMatchObject({
      status: "completed",
      pages: [{ id: "page-1" }],
      assets: [{ id: "asset-1" }],
      failures: [{ id: "failure-1" }]
    });
  });
});
