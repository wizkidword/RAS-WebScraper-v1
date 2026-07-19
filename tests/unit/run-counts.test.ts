import { describe, expect, it } from "vitest";
import { recordSavedAssetCount } from "../../src/main/services/run-counts";
import type { RunCounts, ScrapedAssetRecord } from "../../src/shared/types";

function counts(): RunCounts {
  return { pages: 0, assets: 0, images: 0, documents: 0, audio: 0, video: 0 };
}

function asset(type: ScrapedAssetRecord["type"], status: ScrapedAssetRecord["status"]): ScrapedAssetRecord {
  return {
    id: "asset-1",
    runId: "run-1",
    type,
    url: "https://example.com/asset",
    sourcePageUrl: "https://example.com",
    status,
    discoveredAt: "2026-07-18T00:00:00.000Z"
  };
}

describe("incremental run asset counts", () => {
  it("increments total and type counts only for newly saved assets", () => {
    const runCounts = counts();

    expect(recordSavedAssetCount(runCounts, asset("images", "saved"))).toBe(true);
    expect(recordSavedAssetCount(runCounts, asset("documents", "skipped"))).toBe(false);
    expect(recordSavedAssetCount(runCounts, asset("audio", "saved"))).toBe(true);

    expect(runCounts).toEqual({ pages: 0, assets: 2, images: 1, documents: 0, audio: 1, video: 0 });
  });
});
