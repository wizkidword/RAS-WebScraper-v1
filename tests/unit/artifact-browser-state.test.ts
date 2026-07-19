import { describe, expect, it } from "vitest";
import type { ScrapedAssetRecord, ScrapedPageRecord } from "../../src/shared/types";
import { selectArtifactForFilteredResults } from "../../src/renderer/hooks/use-artifact-browser-state";

const page = (id: string) => ({ id }) as ScrapedPageRecord;
const asset = (id: string) => ({ id }) as ScrapedAssetRecord;

describe("artifact browser state", () => {
  it("prefers the first filtered page and keeps a valid page selection", () => {
    expect(selectArtifactForFilteredResults(null, [page("page-1")], [asset("asset-1")])).toEqual({ kind: "page", id: "page-1" });
    expect(
      selectArtifactForFilteredResults({ kind: "page", id: "page-2" }, [page("page-1"), page("page-2")], [asset("asset-1")])
    ).toEqual({ kind: "page", id: "page-2" });
  });

  it("falls back to assets or clears a selection when filters remove every item", () => {
    expect(selectArtifactForFilteredResults({ kind: "page", id: "gone" }, [], [asset("asset-1")])).toEqual({ kind: "asset", id: "asset-1" });
    expect(selectArtifactForFilteredResults({ kind: "asset", id: "asset-1" }, [], [asset("asset-1")])).toEqual({ kind: "asset", id: "asset-1" });
    expect(selectArtifactForFilteredResults({ kind: "asset", id: "asset-1" }, [], [])).toBeNull();
  });
});
