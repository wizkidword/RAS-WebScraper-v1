import type { RunCounts, ScrapedAssetRecord } from "../../shared/types";

/** Records a newly finalized asset in constant time. */
export function recordSavedAssetCount(counts: RunCounts, asset: ScrapedAssetRecord): boolean {
  if (asset.status !== "saved") {
    return false;
  }
  counts.assets += 1;
  counts[asset.type] += 1;
  return true;
}
