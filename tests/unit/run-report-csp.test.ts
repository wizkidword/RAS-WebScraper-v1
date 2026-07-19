import { describe, expect, it } from "vitest";
import { buildHtmlReport, buildMediaHtmlReport } from "../../src/main/services/run-report";
import type { RunManifest } from "../../src/shared/types";

function fixtureManifest(): RunManifest {
  return {
    run: {
      id: "run-csp-test",
      siteLabel: "CSP fixture",
      startUrl: "https://example.test",
      rootOutputDir: "C:\\reports\\csp-fixture",
      trigger: "manual",
      startedAt: "2026-07-18T12:00:00.000Z",
      status: "completed",
      counts: { pages: 0, assets: 1, images: 1, documents: 0, audio: 0, video: 0 }
    },
    config: {
      contentTypes: {},
      enrichment: {},
      allowedDomains: [],
      apiProvider: "none",
      useLocalFallbacks: false,
      crawlDelayMs: 0,
      paginationMode: "none",
      pageRescrapeMode: "always",
      assetDeduplicationMode: "off",
      respectRobots: true,
      avoidTrackers: true,
      captureScreenshots: false
    },
    pages: [],
    assets: [
      {
        id: "asset-csp-test",
        runId: "run-csp-test",
        type: "images",
        url: "https://example.test/asset.png",
        sourcePageUrl: "https://example.test/page",
        filePath: "C:\\reports\\csp-fixture\\asset.png",
        status: "saved",
        discoveredAt: "2026-07-18T12:00:00.000Z"
      }
    ]
  } as unknown as RunManifest;
}

function getCsp(html: string): string {
  const match = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
  expect(match).not.toBeNull();
  return match![1];
}

describe("static report content security policies", () => {
  it("blocks scripts, network access, and images in the overview report", () => {
    const report = buildHtmlReport(fixtureManifest());
    const csp = getCsp(report);

    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("img-src 'none'");
    expect(csp).not.toMatch(/\bhttps?:/);
    expect(report).not.toContain("<script");
  });

  it("permits only local file images in the media report while still blocking scripts and network access", () => {
    const report = buildMediaHtmlReport(fixtureManifest());
    const csp = getCsp(report);

    expect(csp).toContain("img-src file:");
    expect(csp).toContain("script-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toMatch(/\bhttps?:/);
    expect(report).toContain('src="file:///C:/reports/csp-fixture/asset.png"');
    expect(report).not.toContain("<script");
  });
});
