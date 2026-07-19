import { describe, expect, it } from "vitest";
import { createCrawlChangeSummary, detectCrawlChanges, formatCrawlChangeSummary } from "../../src/shared/change-detection";
import type { ScrapedAssetRecord, ScrapedPageRecord } from "../../src/shared/types";

const timestamp = "2026-07-18T13:00:00.000Z";

function page(
  id: string,
  url: string,
  overrides: Partial<{
    title: string;
    textHash: string;
    contentHash: string;
    headingsHash: string;
    httpStatus: number;
    finalUrl: string;
  }> = {}
): ScrapedPageRecord {
  const normalizedUrlKey = url;
  return {
    id,
    runId: "run",
    url,
    title: overrides.title ?? "Example page",
    textFilePath: "C:\\scrapes\\page.md",
    metadataFilePath: "C:\\scrapes\\page.json",
    textLength: 100,
    extractedAt: timestamp,
    counts: { text: 1, images: 0, documents: 0, audio: 0, video: 0 },
    identity: {
      requestedUrl: url,
      redirectChain: [url],
      finalUrl: overrides.finalUrl ?? url,
      normalizedUrlKey,
      retrievedAt: timestamp,
      navigationStatus: "loaded",
      httpStatus: overrides.httpStatus ?? 200,
      contentSha256: overrides.contentHash ?? "content-one",
      normalizedTextSha256: overrides.textHash ?? "text-one",
      headingsSha256: overrides.headingsHash ?? "headings-one",
      outputPaths: { text: "C:\\scrapes\\page.md", metadata: "C:\\scrapes\\page.json" },
      robotsDecision: "allowed"
    }
  };
}

function asset(
  id: string,
  url: string,
  sourcePageUrl: string,
  overrides: Partial<Pick<ScrapedAssetRecord, "sha256" | "status">> = {}
): ScrapedAssetRecord {
  return {
    id,
    runId: "run",
    type: "images",
    url,
    sourcePageUrl,
    status: overrides.status ?? "saved",
    sha256: overrides.sha256 ?? "asset-one",
    discoveredAt: timestamp
  };
}

describe("crawl change detection", () => {
  it("uses hashes and structured provenance to find same-length page changes and asset-set changes", () => {
    const baselinePage = page("page-1", "https://example.test/page");
    const comparison = detectCrawlChanges(
      {
        pages: [baselinePage, page("page-removed", "https://example.test/removed")],
        assets: [
          asset("asset-1", "https://example.test/image.jpg", baselinePage.url),
          asset("asset-removed", "https://example.test/removed.jpg", baselinePage.url)
        ]
      },
      {
        pages: [
          page("page-1-new", "https://example.test/page", {
            title: "Renamed page",
            textHash: "text-two",
            contentHash: "content-two",
            headingsHash: "headings-two",
            httpStatus: 404,
            finalUrl: "https://example.test/moved"
          }),
          page("page-added", "https://example.test/added")
        ],
        assets: [
          asset("asset-1-new", "https://example.test/image.jpg", "https://example.test/page", {
            sha256: "asset-two",
            status: "failed"
          }),
          asset("asset-added", "https://example.test/new.jpg", "https://example.test/page")
        ]
      },
      { removalsChecked: true }
    );

    expect(comparison.pages.added.map((entry) => entry.url)).toEqual(["https://example.test/added"]);
    expect(comparison.pages.removed.map((entry) => entry.url)).toEqual(["https://example.test/removed"]);
    expect(comparison.pages.changed).toMatchObject([
      {
        page: { url: "https://example.test/page", textLength: 100 },
        reasons: ["text-changed", "title-changed", "headings-changed", "status-changed", "redirect-changed", "asset-set-changed"]
      }
    ]);
    expect(comparison.assets.added.map((entry) => entry.url)).toEqual(["https://example.test/new.jpg"]);
    expect(comparison.assets.removed.map((entry) => entry.url)).toEqual(["https://example.test/removed.jpg"]);
    expect(comparison.assets.changed).toMatchObject([
      { asset: { url: "https://example.test/image.jpg" }, reasons: ["status-changed", "content-changed"] }
    ]);

    const summary = createCrawlChangeSummary("baseline-run", comparison);
    expect(summary).toMatchObject({
      baselineRunId: "baseline-run",
      removalsChecked: true,
      pages: { added: 1, removed: 1, changed: 1 },
      assets: { added: 1, removed: 1, changed: 1 }
    });
    expect(formatCrawlChangeSummary(summary)).toContain("1 changed page");
  });

  it("does not label pages or assets as removed when coverage is partial", () => {
    const comparison = detectCrawlChanges(
      { pages: [page("page-1", "https://example.test/page")], assets: [asset("asset-1", "https://example.test/image.jpg", "https://example.test/page")] },
      { pages: [], assets: [] },
      { removalsChecked: false }
    );

    expect(comparison.removalsChecked).toBe(false);
    expect(comparison.pages.removed).toEqual([]);
    expect(comparison.assets.removed).toEqual([]);
  });
});
