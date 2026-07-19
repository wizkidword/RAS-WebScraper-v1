import { readFile } from "node:fs/promises";
import type { ContentType, ScrapedAssetRecord, ScrapedPageRecord } from "../../shared/types";
import { canonicalizeHttpUrl } from "../../shared/url-canonicalization";
import {
  AppDatabase,
  type CrawlAssetIndexRecord,
  type CrawlPageIndexRecord
} from "./app-database";

export interface CrawlIndex {
  getPage(normalizedUrl: string): CrawlPageIndexRecord | undefined;
  getAsset(normalizedUrl: string): CrawlAssetIndexRecord | undefined;
  getAssetBySha256(sha256: string): CrawlAssetIndexRecord | undefined;
  savePage(page: ScrapedPageRecord, normalizedUrl: string): Promise<void>;
  saveAsset(asset: ScrapedAssetRecord): Promise<void>;
}

interface LegacyPageIndexEntry {
  url: string;
  title?: string;
  textFilePath?: string;
  metadataFilePath?: string;
  screenshotPath?: string;
  lastRunId?: string;
  lastScrapedAt?: string;
}

interface LegacyAssetIndexEntry {
  url: string;
  type?: Exclude<ContentType, "text">;
  sha256?: string;
  filePath?: string;
  lastRunId?: string;
  lastSeenAt?: string;
}

interface LegacySiteIndex {
  pageUrls?: Record<string, LegacyPageIndexEntry>;
  assetUrls?: Record<string, LegacyAssetIndexEntry>;
  assetHashes?: Record<string, LegacyAssetIndexEntry>;
}

interface LegacyImport {
  pages: CrawlPageIndexRecord[];
  assets: CrawlAssetIndexRecord[];
}

function isAssetType(value: unknown): value is Exclude<ContentType, "text"> {
  return value === "images" || value === "documents" || value === "audio" || value === "video";
}

function asLegacyPageEntry(value: unknown): LegacyPageIndexEntry | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const entry = value as Record<string, unknown>;
  return typeof entry.url === "string"
    ? {
        url: entry.url,
        title: typeof entry.title === "string" ? entry.title : undefined,
        textFilePath: typeof entry.textFilePath === "string" ? entry.textFilePath : undefined,
        metadataFilePath: typeof entry.metadataFilePath === "string" ? entry.metadataFilePath : undefined,
        screenshotPath: typeof entry.screenshotPath === "string" ? entry.screenshotPath : undefined,
        lastRunId: typeof entry.lastRunId === "string" ? entry.lastRunId : undefined,
        lastScrapedAt: typeof entry.lastScrapedAt === "string" ? entry.lastScrapedAt : undefined
      }
    : undefined;
}

function asLegacyAssetEntry(value: unknown): LegacyAssetIndexEntry | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const entry = value as Record<string, unknown>;
  return typeof entry.url === "string" && isAssetType(entry.type)
    ? {
        url: entry.url,
        type: entry.type,
        sha256: typeof entry.sha256 === "string" ? entry.sha256 : undefined,
        filePath: typeof entry.filePath === "string" ? entry.filePath : undefined,
        lastRunId: typeof entry.lastRunId === "string" ? entry.lastRunId : undefined,
        lastSeenAt: typeof entry.lastSeenAt === "string" ? entry.lastSeenAt : undefined
      }
    : undefined;
}

function readLegacyEntries<T>(entries: unknown, decoder: (value: unknown) => T | undefined): T[] {
  if (!entries || typeof entries !== "object") {
    return [];
  }
  return Object.values(entries as Record<string, unknown>).flatMap((entry) => {
    const decoded = decoder(entry);
    return decoded ? [decoded] : [];
  });
}

async function loadLegacySiteIndex(siteKey: string, legacyIndexPath: string): Promise<LegacyImport> {
  let parsed: LegacySiteIndex;
  try {
    parsed = JSON.parse(await readFile(legacyIndexPath, "utf8")) as LegacySiteIndex;
  } catch {
    return { pages: [], assets: [] };
  }

  const pages = new Map<string, CrawlPageIndexRecord>();
  for (const entry of readLegacyEntries(parsed.pageUrls, asLegacyPageEntry)) {
    const normalizedUrl = canonicalizeHttpUrl(entry.url);
    if (!normalizedUrl) {
      continue;
    }
    pages.set(normalizedUrl, {
      siteKey,
      normalizedUrl,
      finalUrl: entry.url,
      finalUrlKey: normalizedUrl,
      status: "saved",
      outputPath: entry.textFilePath,
      metadataPath: entry.metadataFilePath,
      screenshotPath: entry.screenshotPath,
      title: entry.title?.trim() || entry.url,
      lastRunId: entry.lastRunId?.trim() || "legacy-site-index",
      lastScrapedAt: entry.lastScrapedAt?.trim() || new Date(0).toISOString()
    });
  }

  const assets = new Map<string, CrawlAssetIndexRecord>();
  const assetEntries = [
    ...readLegacyEntries(parsed.assetUrls, asLegacyAssetEntry),
    ...readLegacyEntries(parsed.assetHashes, asLegacyAssetEntry)
  ];
  for (const entry of assetEntries) {
    const normalizedUrl = canonicalizeHttpUrl(entry.url);
    if (!normalizedUrl || !entry.type) {
      continue;
    }
    assets.set(normalizedUrl, {
      siteKey,
      normalizedUrl,
      sha256: entry.sha256,
      type: entry.type,
      status: "saved",
      outputPath: entry.filePath,
      lastRunId: entry.lastRunId?.trim() || "legacy-site-index",
      lastSeenAt: entry.lastSeenAt?.trim() || new Date(0).toISOString()
    });
  }

  return { pages: [...pages.values()], assets: [...assets.values()] };
}

class CachedCrawlIndex implements CrawlIndex {
  private readonly pages = new Map<string, CrawlPageIndexRecord>();
  private readonly assets = new Map<string, CrawlAssetIndexRecord>();
  private readonly assetsBySha256 = new Map<string, CrawlAssetIndexRecord>();

  constructor(
    private readonly siteKey: string,
    pages: readonly CrawlPageIndexRecord[],
    assets: readonly CrawlAssetIndexRecord[],
    private readonly persist: {
      upsertCrawlPage: (record: CrawlPageIndexRecord) => Promise<void>;
      upsertCrawlAsset: (record: CrawlAssetIndexRecord) => Promise<void>;
    }
  ) {
    for (const page of pages) {
      this.cachePage(page);
    }
    for (const asset of assets) {
      this.cacheAsset(asset);
    }
  }

  getPage(normalizedUrl: string): CrawlPageIndexRecord | undefined {
    return this.pages.get(normalizedUrl);
  }

  getAsset(normalizedUrl: string): CrawlAssetIndexRecord | undefined {
    return this.assets.get(normalizedUrl);
  }

  getAssetBySha256(sha256: string): CrawlAssetIndexRecord | undefined {
    return this.assetsBySha256.get(sha256);
  }

  async savePage(page: ScrapedPageRecord, normalizedUrl: string): Promise<void> {
    const finalUrlKey = canonicalizeHttpUrl(page.url) ?? normalizedUrl;
    const record: CrawlPageIndexRecord = {
      siteKey: this.siteKey,
      normalizedUrl,
      finalUrl: page.url,
      finalUrlKey,
      contentSha256: page.identity?.contentSha256,
      normalizedTextSha256: page.identity?.normalizedTextSha256,
      status: "saved",
      outputPath: page.textFilePath,
      metadataPath: page.metadataFilePath,
      screenshotPath: page.screenshotPath,
      title: page.title,
      lastRunId: page.runId,
      lastScrapedAt: page.extractedAt
    };
    await this.persist.upsertCrawlPage(record);
    this.cachePage(record);
  }

  async saveAsset(asset: ScrapedAssetRecord): Promise<void> {
    if (asset.status !== "saved") {
      return;
    }
    const normalizedUrl = canonicalizeHttpUrl(asset.url);
    if (!normalizedUrl) {
      return;
    }
    const record: CrawlAssetIndexRecord = {
      siteKey: this.siteKey,
      normalizedUrl,
      sha256: asset.sha256,
      type: asset.type,
      status: "saved",
      outputPath: asset.filePath,
      lastRunId: asset.runId,
      lastSeenAt: asset.discoveredAt
    };
    await this.persist.upsertCrawlAsset(record);
    this.cacheAsset(record);
  }

  private cachePage(record: CrawlPageIndexRecord): void {
    this.pages.set(record.normalizedUrl, record);
    this.pages.set(record.finalUrlKey, record);
  }

  private cacheAsset(record: CrawlAssetIndexRecord): void {
    this.assets.set(record.normalizedUrl, record);
    if (record.sha256) {
      this.assetsBySha256.set(record.sha256, record);
    }
  }
}

export class CrawlIndexStore {
  constructor(private readonly database: AppDatabase) {}

  async openSite(siteKey: string, legacyIndexPath?: string): Promise<CrawlIndex> {
    let [pages, assets] = await Promise.all([this.database.listCrawlPages(siteKey), this.database.listCrawlAssets(siteKey)]);
    if (pages.length === 0 && assets.length === 0 && legacyIndexPath) {
      const legacy = await loadLegacySiteIndex(siteKey, legacyIndexPath);
      if (legacy.pages.length > 0 || legacy.assets.length > 0) {
        await this.database.importCrawlIndex(siteKey, legacy.pages, legacy.assets);
        [pages, assets] = await Promise.all([this.database.listCrawlPages(siteKey), this.database.listCrawlAssets(siteKey)]);
      }
    }
    return new CachedCrawlIndex(siteKey, pages, assets, this.database);
  }
}

const ephemeralIndexes = new Map<string, CrawlIndex>();

/**
 * Used only by stand-alone QA scripts that do not open the application database.
 * Desktop runs always receive a SQLite-backed index from `CrawlIndexStore`.
 */
export function getEphemeralCrawlIndex(indexKey: string): CrawlIndex {
  const existing = ephemeralIndexes.get(indexKey);
  if (existing) {
    return existing;
  }

  const ephemeral = new CachedCrawlIndex(indexKey, [], [], {
    upsertCrawlPage: async () => undefined,
    upsertCrawlAsset: async () => undefined
  });
  ephemeralIndexes.set(indexKey, ephemeral);
  return ephemeral;
}
