import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ScrapedAssetRecord, ScrapedPageRecord } from "../../src/shared/types";
import { AppDatabase } from "../../src/main/services/app-database";
import { CrawlIndexStore } from "../../src/main/services/crawl-index-store";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })));
});

async function createDatabase() {
  const root = await mkdtemp(join(tmpdir(), "ras-crawl-index-"));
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
    database: await AppDatabase.create(databasePath, legacyPaths)
  };
}

function page(): ScrapedPageRecord {
  return {
    id: "page-1",
    runId: "run-1",
    url: "https://example.com/final",
    title: "Final page",
    textFilePath: "C:\\Scrapes\\example\\text\\001-final.md",
    metadataFilePath: "C:\\Scrapes\\example\\metadata\\001-final.json",
    textLength: 24,
    extractedAt: "2026-07-18T12:00:00.000Z",
    counts: { text: 1, images: 0, documents: 0, audio: 0, video: 0 },
    identity: {
      requestedUrl: "https://example.com/requested",
      redirectChain: ["https://example.com/requested", "https://example.com/final"],
      finalUrl: "https://example.com/final",
      normalizedUrlKey: "https://example.com/canonical",
      retrievedAt: "2026-07-18T12:00:00.000Z",
      navigationStatus: "loaded",
      contentSha256: "content-hash",
      normalizedTextSha256: "text-hash",
      outputPaths: {
        text: "C:\\Scrapes\\example\\text\\001-final.md",
        metadata: "C:\\Scrapes\\example\\metadata\\001-final.json"
      },
      robotsDecision: "allowed"
    }
  };
}

function asset(): ScrapedAssetRecord {
  return {
    id: "asset-1",
    runId: "run-1",
    type: "images",
    url: "https://example.com/image.jpg",
    sourcePageUrl: "https://example.com/final",
    filePath: "C:\\Scrapes\\example\\images\\image.jpg",
    sha256: "asset-hash",
    status: "saved",
    discoveredAt: "2026-07-18T12:00:00.000Z"
  };
}

describe("SQLite crawl index", () => {
  it("imports the legacy index once and preserves page and asset deduplication across database reopen", async () => {
    const fixture = await createDatabase();
    const legacyIndexPath = join(fixture.root, "site-index.json");
    await writeFile(
      legacyIndexPath,
      JSON.stringify({
        pageUrls: {
          "https://example.com/legacy?utm_source=newsletter": {
            url: "https://example.com/legacy?utm_source=newsletter",
            title: "Imported page",
            textFilePath: "C:\\Scrapes\\example\\text\\001-legacy.md",
            metadataFilePath: "C:\\Scrapes\\example\\metadata\\001-legacy.json",
            lastRunId: "legacy-run",
            lastScrapedAt: "2026-07-17T12:00:00.000Z"
          }
        },
        assetUrls: {
          "https://example.com/image.jpg?gclid=abc": {
            url: "https://example.com/image.jpg?gclid=abc",
            type: "images",
            sha256: "legacy-asset-hash",
            filePath: "C:\\Scrapes\\example\\images\\legacy.jpg",
            lastRunId: "legacy-run",
            lastSeenAt: "2026-07-17T12:00:00.000Z"
          }
        }
      }),
      "utf8"
    );

    const store = new CrawlIndexStore(fixture.database);
    const index = await store.openSite("https://example.com", legacyIndexPath);
    expect(index.getPage("https://example.com/legacy")?.title).toBe("Imported page");
    expect(index.getAsset("https://example.com/image.jpg")?.sha256).toBe("legacy-asset-hash");

    await index.savePage(page(), "https://example.com/canonical");
    await index.saveAsset(asset());

    await writeFile(legacyIndexPath, JSON.stringify({ pageUrls: {} }), "utf8");
    const reopenedDatabase = await AppDatabase.create(fixture.databasePath, fixture.legacyPaths);
    const reopened = await new CrawlIndexStore(reopenedDatabase).openSite("https://example.com", legacyIndexPath);
    expect(reopened.getPage("https://example.com/legacy")?.title).toBe("Imported page");
    expect(reopened.getPage("https://example.com/canonical")).toMatchObject({
      finalUrl: "https://example.com/final",
      finalUrlKey: "https://example.com/final",
      contentSha256: "content-hash",
      normalizedTextSha256: "text-hash"
    });
    expect(reopened.getPage("https://example.com/final")?.normalizedUrl).toBe("https://example.com/canonical");
    expect(reopened.getAssetBySha256("asset-hash")?.outputPath).toBe("C:\\Scrapes\\example\\images\\image.jpg");
  });
});
