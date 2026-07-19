import type {
  CrawlAssetChangeReason,
  CrawlChangeHighlight,
  CrawlChangeSummary,
  CrawlPageChangeReason,
  ScrapedAssetRecord,
  ScrapedPageRecord
} from "./types";
import { canonicalizeHttpUrl } from "./url-canonicalization";

export interface DetectedPageChange {
  page: ScrapedPageRecord;
  reasons: CrawlPageChangeReason[];
}

export interface DetectedAssetChange {
  asset: ScrapedAssetRecord;
  reasons: CrawlAssetChangeReason[];
}

export interface CrawlChangeComparison {
  pages: {
    added: ScrapedPageRecord[];
    removed: ScrapedPageRecord[];
    changed: DetectedPageChange[];
  };
  assets: {
    added: ScrapedAssetRecord[];
    removed: ScrapedAssetRecord[];
    changed: DetectedAssetChange[];
  };
  removalsChecked: boolean;
}

export interface CrawlChangeDetectionOptions {
  /** Disable removals when a partial crawl cannot prove that an older URL disappeared. */
  removalsChecked?: boolean;
}

export interface CrawlSnapshotForComparison {
  pages: readonly ScrapedPageRecord[];
  assets: readonly ScrapedAssetRecord[];
}

function normalizedUrlKey(value: string): string {
  return canonicalizeHttpUrl(value) ?? value.trim();
}

function pageKey(page: ScrapedPageRecord): string {
  return page.identity?.normalizedUrlKey || normalizedUrlKey(page.url);
}

function pageFinalUrl(page: ScrapedPageRecord): string {
  return normalizedUrlKey(page.identity?.finalUrl ?? page.url);
}

function assetKey(asset: ScrapedAssetRecord): string {
  return `${asset.type}:${normalizedUrlKey(asset.url)}`;
}

function normalizedText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function pageStatus(page: ScrapedPageRecord): string | undefined {
  const identity = page.identity;
  if (!identity) {
    return undefined;
  }
  return `${identity.navigationStatus}:${identity.httpStatus ?? "unknown"}`;
}

function pageChangeReasons(baseline: ScrapedPageRecord, current: ScrapedPageRecord): CrawlPageChangeReason[] {
  const reasons: CrawlPageChangeReason[] = [];
  const baselineIdentity = baseline.identity;
  const currentIdentity = current.identity;

  if (
    baselineIdentity?.normalizedTextSha256 &&
    currentIdentity?.normalizedTextSha256 &&
    baselineIdentity.normalizedTextSha256 !== currentIdentity.normalizedTextSha256
  ) {
    reasons.push("text-changed");
  }
  if (normalizedText(baseline.title) !== normalizedText(current.title)) {
    reasons.push("title-changed");
  }
  if (
    baselineIdentity?.headingsSha256 &&
    currentIdentity?.headingsSha256 &&
    baselineIdentity.headingsSha256 !== currentIdentity.headingsSha256
  ) {
    reasons.push("headings-changed");
  }
  if (pageStatus(baseline) && pageStatus(current) && pageStatus(baseline) !== pageStatus(current)) {
    reasons.push("status-changed");
  }
  if (pageFinalUrl(baseline) !== pageFinalUrl(current)) {
    reasons.push("redirect-changed");
  }
  if (
    baselineIdentity?.contentSha256 &&
    currentIdentity?.contentSha256 &&
    baselineIdentity.contentSha256 !== currentIdentity.contentSha256 &&
    !reasons.includes("text-changed") &&
    !reasons.includes("title-changed") &&
    !reasons.includes("headings-changed")
  ) {
    reasons.push("content-changed");
  }
  return reasons;
}

function assetChangeReasons(baseline: ScrapedAssetRecord, current: ScrapedAssetRecord): CrawlAssetChangeReason[] {
  const reasons: CrawlAssetChangeReason[] = [];
  if (baseline.status !== current.status) {
    reasons.push("status-changed");
  }
  if (baseline.sha256 && current.sha256 && baseline.sha256 !== current.sha256) {
    reasons.push("content-changed");
  }
  return reasons;
}

function toPageMap(pages: readonly ScrapedPageRecord[]): Map<string, ScrapedPageRecord> {
  return new Map(pages.map((page) => [pageKey(page), page]));
}

function toAssetMap(assets: readonly ScrapedAssetRecord[]): Map<string, ScrapedAssetRecord> {
  return new Map(assets.map((asset) => [assetKey(asset), asset]));
}

function assetSetsByPage(
  pages: readonly ScrapedPageRecord[],
  assets: readonly ScrapedAssetRecord[]
): Map<string, Set<string>> {
  const sourceToPageKey = new Map(pages.map((page) => [pageFinalUrl(page), pageKey(page)]));
  const sets = new Map<string, Set<string>>();
  for (const asset of assets) {
    const sourceKey = sourceToPageKey.get(normalizedUrlKey(asset.sourcePageUrl));
    if (!sourceKey) {
      continue;
    }
    const set = sets.get(sourceKey) ?? new Set<string>();
    set.add(assetKey(asset));
    sets.set(sourceKey, set);
  }
  return sets;
}

function equalSets(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

function sortPages(pages: readonly ScrapedPageRecord[]): ScrapedPageRecord[] {
  return [...pages].sort((left, right) => left.url.localeCompare(right.url));
}

function sortAssets(assets: readonly ScrapedAssetRecord[]): ScrapedAssetRecord[] {
  return [...assets].sort((left, right) => left.url.localeCompare(right.url));
}

/**
 * Compares stable page identity and asset hashes. It deliberately never uses
 * text length or byte length as proof of a content change.
 */
export function detectCrawlChanges(
  baseline: CrawlSnapshotForComparison,
  current: CrawlSnapshotForComparison,
  options: CrawlChangeDetectionOptions = {}
): CrawlChangeComparison {
  const removalsChecked = options.removalsChecked ?? true;
  const baselinePages = toPageMap(baseline.pages);
  const currentPages = toPageMap(current.pages);
  const pageChanges = new Map<string, DetectedPageChange>();
  const addedPages: ScrapedPageRecord[] = [];
  const removedPages: ScrapedPageRecord[] = [];

  for (const [key, page] of currentPages) {
    const previous = baselinePages.get(key);
    if (!previous) {
      addedPages.push(page);
      continue;
    }
    const reasons = pageChangeReasons(previous, page);
    if (reasons.length > 0) {
      pageChanges.set(key, { page, reasons });
    }
  }
  if (removalsChecked) {
    for (const [key, page] of baselinePages) {
      if (!currentPages.has(key)) {
        removedPages.push(page);
      }
    }
  }

  const baselineAssetSets = assetSetsByPage(baseline.pages, baseline.assets);
  const currentAssetSets = assetSetsByPage(current.pages, current.assets);
  for (const [key, page] of currentPages) {
    if (!baselinePages.has(key)) {
      continue;
    }
    const baselineSet = baselineAssetSets.get(key) ?? new Set<string>();
    const currentSet = currentAssetSets.get(key) ?? new Set<string>();
    if (!equalSets(baselineSet, currentSet)) {
      const change = pageChanges.get(key) ?? { page, reasons: [] };
      if (!change.reasons.includes("asset-set-changed")) {
        change.reasons.push("asset-set-changed");
      }
      pageChanges.set(key, change);
    }
  }

  const baselineAssets = toAssetMap(baseline.assets);
  const currentAssets = toAssetMap(current.assets);
  const addedAssets: ScrapedAssetRecord[] = [];
  const removedAssets: ScrapedAssetRecord[] = [];
  const changedAssets: DetectedAssetChange[] = [];
  for (const [key, asset] of currentAssets) {
    const previous = baselineAssets.get(key);
    if (!previous) {
      addedAssets.push(asset);
      continue;
    }
    const reasons = assetChangeReasons(previous, asset);
    if (reasons.length > 0) {
      changedAssets.push({ asset, reasons });
    }
  }
  if (removalsChecked) {
    for (const [key, asset] of baselineAssets) {
      if (!currentAssets.has(key)) {
        removedAssets.push(asset);
      }
    }
  }

  return {
    pages: {
      added: sortPages(addedPages),
      removed: sortPages(removedPages),
      changed: [...pageChanges.values()].sort((left, right) => left.page.url.localeCompare(right.page.url))
    },
    assets: {
      added: sortAssets(addedAssets),
      removed: sortAssets(removedAssets),
      changed: [...changedAssets].sort((left, right) => left.asset.url.localeCompare(right.asset.url))
    },
    removalsChecked
  };
}

function pageHighlight(kind: CrawlChangeHighlight["kind"], page: ScrapedPageRecord, reasons?: CrawlPageChangeReason[]): CrawlChangeHighlight {
  return {
    category: "page",
    kind,
    url: page.url,
    label: page.title || page.url,
    reasons
  };
}

function assetHighlight(kind: CrawlChangeHighlight["kind"], asset: ScrapedAssetRecord, reasons?: CrawlAssetChangeReason[]): CrawlChangeHighlight {
  return {
    category: "asset",
    kind,
    url: asset.url,
    label: asset.type,
    reasons
  };
}

/** Converts a full comparison into the compact, portable summary stored in a completed run manifest. */
export function createCrawlChangeSummary(
  baselineRunId: string,
  comparison: CrawlChangeComparison,
  maxHighlights = 8
): CrawlChangeSummary {
  const highlights = [
    ...comparison.pages.added.map((page) => pageHighlight("added", page)),
    ...comparison.pages.changed.map((change) => pageHighlight("changed", change.page, change.reasons)),
    ...comparison.pages.removed.map((page) => pageHighlight("removed", page)),
    ...comparison.assets.added.map((asset) => assetHighlight("added", asset)),
    ...comparison.assets.changed.map((change) => assetHighlight("changed", change.asset, change.reasons)),
    ...comparison.assets.removed.map((asset) => assetHighlight("removed", asset))
  ].slice(0, Math.max(0, maxHighlights));
  return {
    baselineRunId,
    removalsChecked: comparison.removalsChecked,
    pages: {
      added: comparison.pages.added.length,
      removed: comparison.pages.removed.length,
      changed: comparison.pages.changed.length
    },
    assets: {
      added: comparison.assets.added.length,
      removed: comparison.assets.removed.length,
      changed: comparison.assets.changed.length
    },
    highlights
  };
}

export function formatCrawlChangeReason(reason: CrawlPageChangeReason | CrawlAssetChangeReason): string {
  switch (reason) {
    case "text-changed": return "Text changed";
    case "title-changed": return "Title changed";
    case "headings-changed": return "Headings changed";
    case "status-changed": return "Status changed";
    case "redirect-changed": return "Redirect destination changed";
    case "asset-set-changed": return "Asset set changed";
    case "content-changed": return "Content changed";
  }
}

export function formatCrawlChangeSummary(summary: CrawlChangeSummary): string {
  const changes = [
    summary.pages.added && `${summary.pages.added} new page${summary.pages.added === 1 ? "" : "s"}`,
    summary.pages.changed && `${summary.pages.changed} changed page${summary.pages.changed === 1 ? "" : "s"}`,
    summary.pages.removed && `${summary.pages.removed} removed page${summary.pages.removed === 1 ? "" : "s"}`,
    summary.assets.added && `${summary.assets.added} new asset${summary.assets.added === 1 ? "" : "s"}`,
    summary.assets.changed && `${summary.assets.changed} changed asset${summary.assets.changed === 1 ? "" : "s"}`,
    summary.assets.removed && `${summary.assets.removed} removed asset${summary.assets.removed === 1 ? "" : "s"}`
  ].filter(Boolean);
  return changes.length > 0 ? changes.join(", ") : "No meaningful changes detected.";
}
