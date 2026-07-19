import { describe, expect, it } from "vitest";
import type { StoredRun } from "../../src/shared/types";
import {
  createTimelineEntries,
  filterTimelineEntries,
  selectComparisonRun
} from "../../src/renderer/hooks/use-run-timeline-state";

function run(
  id: string,
  startedAt: string,
  counts: { pages: number; assets: number; images?: number },
  status: "completed" | "failed" = "completed"
): StoredRun {
  return {
    id,
    siteLabel: "Example site",
    startUrl: "https://example.test",
    startedAt,
    status,
    counts: {
      pages: counts.pages,
      assets: counts.assets,
      images: counts.images ?? 0,
      documents: 0,
      audio: 0,
      video: 0
    }
  } as StoredRun;
}

describe("run timeline state", () => {
  const runs = [
    run("newest", "2026-07-18T10:00:00.000Z", { pages: 15, assets: 20, images: 1 }),
    run("failed", "2026-07-17T10:00:00.000Z", { pages: 6, assets: 8 }, "failed"),
    run("oldest", "2026-07-16T10:00:00.000Z", { pages: 4, assets: 8 })
  ];

  it("uses adjacent runs to calculate timeline changes", () => {
    const entries = createTimelineEntries(runs);

    expect(entries[0]).toMatchObject({
      run: { id: "newest" },
      previousRun: { id: "failed" },
      pageDelta: 9,
      assetDelta: 12,
      imageDelta: 1,
      hasNewMedia: true,
      hasBigChange: true
    });
    expect(entries[2]).toMatchObject({
      run: { id: "oldest" },
      previousRun: null,
      pageDelta: 0,
      assetDelta: 0
    });
  });

  it("filters and orders timeline entries without mutating the input", () => {
    const entries = createTimelineEntries(runs);

    expect(filterTimelineEntries(entries, "failed", "newest").map((entry) => entry.run.id)).toEqual(["failed"]);
    expect(filterTimelineEntries(entries, "new-media", "newest").map((entry) => entry.run.id)).toEqual(["newest"]);
    expect(filterTimelineEntries(entries, "all", "oldest").map((entry) => entry.run.id)).toEqual([
      "oldest",
      "failed",
      "newest"
    ]);
    expect(filterTimelineEntries(entries, "all", "largest-shift").map((entry) => entry.run.id)).toEqual([
      "newest",
      "failed",
      "oldest"
    ]);
    expect(entries.map((entry) => entry.run.id)).toEqual(["newest", "failed", "oldest"]);
  });

  it("uses the selected comparison run or falls back to the newest available one", () => {
    expect(selectComparisonRun(runs, "failed")?.id).toBe("failed");
    expect(selectComparisonRun(runs, "missing")?.id).toBe("newest");
    expect(selectComparisonRun([], "missing")).toBeNull();
  });
});
