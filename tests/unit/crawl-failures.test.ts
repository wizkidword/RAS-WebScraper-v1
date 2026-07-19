import { describe, expect, it } from "vitest";
import {
  classifyCrawlFailure,
  createCrawlFailure,
  createTargetedRetryPlan,
  getManifestFailures,
  summarizeCrawlFailures
} from "../../src/shared/crawl-failures";
import type { RunManifest } from "../../src/shared/types";

function manifest(overrides: Partial<RunManifest> = {}): RunManifest {
  return {
    run: {
      id: "run-1",
      siteLabel: "Example",
      startUrl: "https://example.test/start",
      rootOutputDir: "C:\\scrapes\\example",
      trigger: "manual",
      startedAt: "2026-07-18T12:00:00.000Z",
      endedAt: "2026-07-18T12:01:00.000Z",
      status: "completed",
      counts: { pages: 1, assets: 1, images: 1, documents: 0, audio: 0, video: 0 }
    },
    config: {} as RunManifest["config"],
    pages: [],
    assets: [],
    ...overrides
  };
}

describe("crawl failure summaries", () => {
  it("classifies actionable causes without marking policy or limit failures retryable", () => {
    expect(classifyCrawlFailure("Blocked by robots.txt.", "page")).toBe("robots");
    expect(classifyCrawlFailure("The streamed asset exceeds the 10 MB limit.", "asset")).toBe("size-resource-limit");
    expect(classifyCrawlFailure("Chrome could not load the page.", "page")).toBe("navigation");

    const robotsFailure = createCrawlFailure({
      id: "robots-1",
      runId: "run-1",
      targetType: "page",
      targetUrl: "https://example.test/private",
      message: "Blocked by robots.txt.",
      occurredAt: "2026-07-18T12:00:00.000Z"
    });
    const downloadFailure = createCrawlFailure({
      id: "asset-1",
      runId: "run-1",
      targetType: "asset",
      targetUrl: "https://example.test/image.jpg",
      sourcePageUrl: "https://example.test/page",
      message: "Request timed out.",
      occurredAt: "2026-07-18T12:00:01.000Z"
    });

    expect(robotsFailure.retryable).toBe(false);
    expect(downloadFailure).toMatchObject({ category: "asset-download", retryable: true });
    expect(summarizeCrawlFailures([robotsFailure, downloadFailure])).toMatchObject({ total: 2, retryable: 1 });
  });

  it("builds a retry plan from only durable retryable page and asset targets", () => {
    const pageFailure = createCrawlFailure({
      id: "page-1",
      runId: "run-1",
      targetType: "page",
      targetUrl: "https://example.test/page-a",
      message: "Navigation timed out.",
      occurredAt: "2026-07-18T12:00:00.000Z"
    });
    const assetFailure = createCrawlFailure({
      id: "asset-1",
      runId: "run-1",
      targetType: "asset",
      targetUrl: "https://example.test/image.jpg",
      sourcePageUrl: "https://example.test/page-b",
      message: "Connection reset.",
      occurredAt: "2026-07-18T12:00:01.000Z"
    });
    const blockedFailure = createCrawlFailure({
      id: "blocked-1",
      runId: "run-1",
      targetType: "page",
      targetUrl: "https://example.test/robots",
      message: "Blocked by robots.txt.",
      occurredAt: "2026-07-18T12:00:02.000Z"
    });

    const retryPlan = createTargetedRetryPlan(manifest({ failures: [pageFailure, assetFailure, blockedFailure] }));
    expect(retryPlan).toEqual({
      sourceRunId: "run-1",
      pageUrls: ["https://example.test/page-a", "https://example.test/page-b"],
      pageUrlsWithFailedPageCapture: ["https://example.test/page-a"],
      assetUrls: ["https://example.test/image.jpg"]
    });
  });

  it("derives asset failures from legacy manifests that predate failure records", () => {
    const failures = getManifestFailures(
      manifest({
        assets: [
          {
            id: "asset-legacy",
            runId: "run-1",
            type: "images",
            url: "https://example.test/missing.jpg",
            sourcePageUrl: "https://example.test/page",
            status: "failed",
            reason: "HTTP 503",
            discoveredAt: "2026-07-18T12:00:00.000Z"
          }
        ]
      })
    );

    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ targetType: "asset", category: "asset-download", retryable: true });
  });
});
