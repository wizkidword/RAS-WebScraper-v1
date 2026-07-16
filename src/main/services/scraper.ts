import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { URL } from "node:url";
import { promisify } from "node:util";
import { Builder, By, WebDriver, until } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { extension as mimeExtension } from "mime-types";
import robotsParser from "robots-parser";
import sanitizeFilename from "sanitize-filename";
import type {
  AssetDeduplicationMode,
  ContentType,
  PageRescrapeMode,
  RunCounts,
  ScrapeEvent,
  ScrapeJobConfig,
  ScrapedAssetRecord,
  ScrapedPageRecord,
  StructuredFieldValue,
  TcdbLiveProgress,
  TcdbSetProgressEntry,
  TcdbRunSummary,
  RunTrigger,
  StoredRun
} from "../../shared/types";
import { createEnrichmentBudget, enrichAsset, enrichPage } from "./enrichment";
import { resolveSeleniumManagerPath } from "../runtime-paths";
import { RunStore } from "./run-store";
import { buildCardsCsv, buildCardsExport } from "./run-report";

type EventSink = (event: ScrapeEvent) => void;

interface StartRunOptions {
  sessionProfileDir?: string;
  sessionProfileName?: string;
  runIdPrefix?: string;
  runTrigger?: RunTrigger;
  scheduleId?: string;
  scheduleName?: string;
}

interface RunnerControl {
  stop: () => Promise<void>;
  finished: Promise<void>;
}

interface AssetCandidate {
  type: Exclude<ContentType, "text">;
  url: string;
}

type TcdbSetBucket = "base" | "inserts" | "parallels" | "related";

interface TcdbDiscoveredSet {
  sid: string;
  url: string;
  label?: string;
  bucket: TcdbSetBucket;
}

interface TcdbSetContext {
  sid: string;
  label: string;
  bucket: TcdbSetBucket;
}

type TcdbChildBucket = Exclude<TcdbSetBucket, "base">;

interface ExtractedPageData {
  currentUrl: string;
  title: string;
  text: string;
  metadata: Record<string, string>;
  structuredData?: Record<string, StructuredFieldValue>;
  tcdbDiscoveredSets?: TcdbDiscoveredSet[];
  links: string[];
  paginationCandidates: string[];
  images: string[];
  documents: string[];
  audio: string[];
  video: string[];
}

interface SitePageIndexEntry {
  url: string;
  title: string;
  textFilePath?: string;
  metadataFilePath?: string;
  screenshotPath?: string;
  lastRunId: string;
  lastScrapedAt: string;
}

interface SiteAssetIndexEntry {
  url: string;
  type: Exclude<ContentType, "text">;
  sha256?: string;
  filePath?: string;
  lastRunId: string;
  lastSeenAt: string;
}

interface SiteIndex {
  version: 1;
  siteLabel: string;
  updatedAt: string;
  pageUrls: Record<string, SitePageIndexEntry>;
  assetUrls: Record<string, SiteAssetIndexEntry>;
  assetHashes: Record<string, SiteAssetIndexEntry>;
}

const TRACKER_PATTERNS = [
  "doubleclick",
  "googletagmanager",
  "google-analytics",
  "facebook.net",
  "scorecardresearch",
  "hotjar",
  "adservice",
  "analytics",
  "tracker"
];

const DOCUMENT_RE = /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|csv|txt|rtf)(\?|#|$)/i;
const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|svg|avif)(\?|#|$)/i;
const AUDIO_RE = /\.(mp3|wav|m4a|aac|ogg|flac)(\?|#|$)/i;
const VIDEO_RE = /\.(mp4|mov|m4v|webm|avi|mkv)(\?|#|$)/i;
const SITE_INDEX_FILENAME = "site-index.json";
const execFileAsync = promisify(execFile);
let ffmpegPathPromise: Promise<string | null> | null = null;

function emptyCounts(): RunCounts {
  return {
    pages: 0,
    assets: 0,
    images: 0,
    documents: 0,
    audio: 0,
    video: 0
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatElapsedMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return "--";
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  const seconds = ms / 1000;
  return `${seconds >= 10 ? seconds.toFixed(1) : seconds.toFixed(2)}s`;
}

function isRecoverableDriverDisconnect(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /econnrefused/i.test(message) ||
    /invalid session id/i.test(message) ||
    /session deleted because of page crash/i.test(message) ||
    /chrome not reachable/i.test(message) ||
    /disconnected: not connected to devtools/i.test(message) ||
    /target window already closed/i.test(message)
  );
}

function tcdbBucketFolderName(bucket: TcdbSetBucket): string | null {
  switch (bucket) {
    case "inserts":
      return "Inserts";
    case "parallels":
      return "Parallels";
    case "related":
      return "Related Sets";
    default:
      return null;
  }
}

function siteLabelFromUrl(input: string): string {
  try {
    return sanitizeFilename(new URL(input).hostname.replace(/^www\./, ""));
  } catch {
    return "scrape-run";
  }
}

function sanitizeSegment(value: string, fallback: string): string {
  const sanitized = sanitizeFilename(value).trim();
  return sanitized.length > 0 ? sanitized : fallback;
}

function normalizeIdentity(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function deriveScrapeLabelFromUrl(input: string): string {
  try {
    const parsed = new URL(input);
    if (isTcdbUrl(input)) {
      const parts = parsed.pathname.split("/").filter(Boolean);
      const slug = parts.at(-1)?.trim();
      if (slug) {
        return sanitizeSegment(slug.replace(/[-_]+/g, " "), siteLabelFromUrl(input));
      }
    }
  } catch {
    // Fall back to hostname label below.
  }

  return siteLabelFromUrl(input);
}

function saveDirectoryMatchesLabel(saveDirectory: string, label: string): boolean {
  const baseName = basename(saveDirectory);
  if (normalizeIdentity(baseName) === normalizeIdentity(label)) {
    return true;
  }

  const yearMatch = label.match(/^(\d{4})\s+(.+)$/);
  if (!yearMatch) {
    return false;
  }

  return (
    normalizeIdentity(basename(dirname(saveDirectory))) === normalizeIdentity(yearMatch[1]) &&
    normalizeIdentity(baseName) === normalizeIdentity(yearMatch[2])
  );
}

function resolveRunOutputDir(saveDirectory: string, startUrl: string): string {
  const scrapeLabel = deriveScrapeLabelFromUrl(startUrl);
  if (saveDirectoryMatchesLabel(saveDirectory, scrapeLabel)) {
    return saveDirectory;
  }
  return join(saveDirectory, scrapeLabel);
}

async function resolveFfmpegPath(): Promise<string | null> {
  if (!ffmpegPathPromise) {
    ffmpegPathPromise = (async () => {
      const explicitPath = process.env.FFMPEG_PATH?.trim();
      if (explicitPath) {
        return explicitPath;
      }

      try {
        const { stdout } = await execFileAsync("where.exe", ["ffmpeg"], { windowsHide: true });
        const firstPath = stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean);
        return firstPath ?? null;
      } catch {
        return null;
      }
    })();
  }

  return ffmpegPathPromise;
}

async function getNextOrdinalForDirectory(directory: string): Promise<number> {
  try {
    const names = await readdir(directory);
    const highestOrdinal = names.reduce((highest, name) => {
      const match = name.match(/^(\d{3,})-/);
      if (!match) {
        return highest;
      }
      const ordinal = Number.parseInt(match[1], 10);
      return Number.isFinite(ordinal) ? Math.max(highest, ordinal) : highest;
    }, 0);
    return highestOrdinal + 1;
  } catch {
    return 1;
  }
}

function buildRunDirectories(rootOutputDir: string) {
  return {
    root: rootOutputDir,
    text: join(rootOutputDir, "text"),
    images: join(rootOutputDir, "images"),
    documents: join(rootOutputDir, "documents"),
    audio: join(rootOutputDir, "audio"),
    video: join(rootOutputDir, "video"),
    screenshots: join(rootOutputDir, "screenshots"),
    metadata: join(rootOutputDir, "metadata"),
    pageEnrichment: join(rootOutputDir, "metadata", "page-enrichment"),
    assetEnrichment: join(rootOutputDir, "metadata", "asset-enrichment"),
    exports: join(rootOutputDir, "exports")
  };
}

function createInitialRun(
  runId: string,
  config: ScrapeJobConfig,
  rootOutputDir: string,
  options: StartRunOptions
): StoredRun {
  return {
    id: runId,
    siteLabel: deriveScrapeLabelFromUrl(config.startUrl),
    startUrl: config.startUrl,
    rootOutputDir,
    trigger: options.runTrigger ?? "manual",
    scheduleId: options.scheduleId,
    scheduleName: options.scheduleName,
    startedAt: nowIso(),
    status: "running",
    counts: emptyCounts()
  };
}

function normalizeDomains(config: ScrapeJobConfig): string[] {
  const domains = [...config.allowedDomains];
  try {
    domains.push(new URL(config.startUrl).hostname);
  } catch {
    // Validated earlier.
  }
  return [...new Set(domains.map((domain) => domain.trim().toLowerCase()).filter(Boolean))];
}

function normalizeTcdbQueueUrl(parsed: URL): string | null {
  if (!/\.?tcdb\.com$/i.test(parsed.hostname)) {
    return null;
  }

  return parsed.href;
}

function normalizeForQueue(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return normalizeTcdbQueueUrl(parsed) ?? parsed.href;
  } catch {
    return url;
  }
}

function isTcdbUrl(url: string): boolean {
  try {
    return /\.?tcdb\.com$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function isTcdbSetDiscoveryPage(url: string): boolean {
  if (!isTcdbUrl(url)) {
    return false;
  }

  try {
    const path = new URL(url).pathname.toLowerCase();
    return path.includes("/viewset.cfm") || path.includes("/checklist.cfm") || path.includes("/inserts.cfm");
  } catch {
    return false;
  }
}

function isTcdbDataLakeMode(config: ScrapeJobConfig): boolean {
  if (config.scrapeMode === "tcdb-data-lake") {
    return true;
  }
  return !config.scrapeMode && isTcdbSetDiscoveryPage(config.startUrl);
}

function shouldAutoExpandTcdbFamilyRun(config: ScrapeJobConfig): boolean {
  return isTcdbDataLakeMode(config) && isTcdbSetDiscoveryPage(config.startUrl) && config.maxPages >= 100;
}

function parseTcdbRouteParts(input: string): { sid?: string; cid?: string } | null {
  try {
    const parsed = new URL(input);
    if (!/\.?tcdb\.com$/i.test(parsed.hostname)) {
      return null;
    }

    const parts = parsed.pathname.split("/").filter(Boolean);
    const sidIndex = parts.findIndex((part) => part.toLowerCase() === "sid");
    const cidIndex = parts.findIndex((part) => part.toLowerCase() === "cid");
    const querySid = parsed.searchParams.get("sid")?.trim() || undefined;
    const queryCid = parsed.searchParams.get("cid")?.trim() || undefined;

    return {
      sid: parts[sidIndex + 1]?.trim() || querySid,
      cid: parts[cidIndex + 1]?.trim() || queryCid
    };
  } catch {
    return null;
  }
}

function isTcdbRelevantLink(candidateUrl: string, allowedTcdbSetSids: Set<string>): boolean {
  if (!isTcdbUrl(candidateUrl)) {
    return true;
  }

  const candidateParts = parseTcdbRouteParts(candidateUrl);
  if (!candidateParts?.sid || !allowedTcdbSetSids.has(candidateParts.sid)) {
    return false;
  }

  try {
    const path = new URL(candidateUrl).pathname.toLowerCase();
    return (
      path.includes("/viewset.cfm") ||
      path.includes("/checklist.cfm") ||
      path.includes("/inserts.cfm") ||
      path.includes("/viewcard.cfm")
    );
  } catch {
    return false;
  }
}

function getStructuredFieldArray(
  structuredData: Record<string, StructuredFieldValue> | undefined,
  key: string
): string[] {
  const value = structuredData?.[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
}

function getTcdbDiscoveredSets(extracted: ExtractedPageData): TcdbDiscoveredSet[] {
  const direct = extracted.tcdbDiscoveredSets ?? [];
  const encoded = getStructuredFieldArray(extracted.structuredData, "discovered_set_entries")
    .map((item) => {
      try {
        const parsed = JSON.parse(item) as TcdbDiscoveredSet;
        return parsed?.sid && parsed?.url && parsed?.bucket ? parsed : null;
      } catch {
        return null;
      }
    })
    .filter((item): item is TcdbDiscoveredSet => Boolean(item));

  const bySid = new Map<string, TcdbDiscoveredSet>();
  for (const item of [...direct, ...encoded]) {
    bySid.set(item.sid, item);
  }
  return [...bySid.values()];
}

function parseIntegerField(value: string | undefined): number | null {
  if (!value) {
    return null;
  }

  const digits = value.replace(/[^0-9]+/g, "");
  if (!digits) {
    return null;
  }

  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function isTcdbCardUrl(url: string): boolean {
  if (!isTcdbUrl(url)) {
    return false;
  }

  try {
    return new URL(url).pathname.toLowerCase().includes("/viewcard.cfm");
  } catch {
    return false;
  }
}

interface TcdbCollectedRunState {
  summary: TcdbRunSummary;
  childSetsBySid: Map<string, TcdbDiscoveredSet>;
  visitedSetLabels: Map<string, string>;
  perSetCardsBySid: Map<
    string,
    {
      cardsCompleted: number;
      cardsSkippedKnown: number;
      cardsCovered: number;
      expectedCards: number | null;
      cardsOutstanding: number | null;
    }
  >;
}

function collectTcdbRunState(
  config: ScrapeJobConfig,
  pages: ScrapedPageRecord[],
  skippedKnownCardUrls: Set<string>
): TcdbCollectedRunState | undefined {
  const tcdbPages = pages.filter((page) => page.structuredData?.source === "tcdb");
  if (tcdbPages.length === 0) {
    return undefined;
  }

  const startSid = parseTcdbRouteParts(config.startUrl)?.sid;
  const discoveredChildSets = new Map<string, TcdbDiscoveredSet>();
  const visitedSetLabels = new Map<string, string>();
  const expectedCardsBySid = new Map<string, number>();
  const completedCards = new Set<string>();
  const completedCardIdsBySid = new Map<string, Set<string>>();
  let parentSetLabel = deriveScrapeLabelFromUrl(config.startUrl);

  for (const page of tcdbPages) {
    const structuredData = page.structuredData;
    const sid = getStructuredFieldText(structuredData, "tcdb_sid");
    const setLabel =
      getStructuredFieldText(structuredData, "set_full_name") ??
      getStructuredFieldText(structuredData, "set_name");
    if (sid && setLabel) {
      visitedSetLabels.set(sid, setLabel);
      if (!startSid || sid === startSid) {
        parentSetLabel = setLabel;
      }
    }

    const pageType = getStructuredFieldText(structuredData, "page_type");
    if ((pageType === "set-checklist" || pageType === "set-overview") && sid) {
      const expectedCount =
        parseIntegerField(getStructuredFieldText(structuredData, "checklist_count")) ??
        parseIntegerField(getStructuredFieldText(structuredData, "total_cards"));
      if (expectedCount && expectedCount > 0) {
        expectedCardsBySid.set(sid, Math.max(expectedCardsBySid.get(sid) ?? 0, expectedCount));
      }
    }

    if (pageType === "card") {
      const cid = getStructuredFieldText(structuredData, "tcdb_cid");
      if (cid) {
        completedCards.add(cid);
        if (sid) {
          const perSet = completedCardIdsBySid.get(sid) ?? new Set<string>();
          perSet.add(cid);
          completedCardIdsBySid.set(sid, perSet);
        }
      }
    }

    for (const discoveredSet of getTcdbDiscoveredSets({
      currentUrl: page.url,
      title: page.title,
      text: "",
      metadata: {},
      structuredData,
      links: [],
      paginationCandidates: [],
      images: [],
      documents: [],
      audio: [],
      video: []
    })) {
      discoveredChildSets.set(discoveredSet.sid, discoveredSet);
    }
  }

  const foundByBucket = {
    inserts: 0,
    parallels: 0,
    related: 0
  };
  const completedByBucket = {
    inserts: 0,
    parallels: 0,
    related: 0
  };
  const pendingSetLabels: string[] = [];
  let childSetsCompleted = 0;

  const childBucketOf = (bucket: TcdbSetBucket): TcdbChildBucket => {
    if (bucket === "parallels" || bucket === "related") {
      return bucket;
    }
    return "inserts";
  };

  for (const [sid, discoveredSet] of discoveredChildSets.entries()) {
    const childBucket = childBucketOf(discoveredSet.bucket);
    foundByBucket[childBucket] += 1;
    const wasVisited = visitedSetLabels.has(sid);
    if (wasVisited) {
      childSetsCompleted += 1;
      completedByBucket[childBucket] += 1;
    } else {
      pendingSetLabels.push(discoveredSet.label?.trim() || `TCDB Set ${sid}`);
    }
  }

  const childSetsFound = discoveredChildSets.size;
  const childSetsPending = Math.max(childSetsFound - childSetsCompleted, 0);
  const expectedCards =
    expectedCardsBySid.size > 0
      ? [...expectedCardsBySid.values()].reduce((total, value) => total + value, 0)
      : null;
  const cardsCompletedCount = completedCards.size;
  const skippedKnownCardIdsBySid = new Map<string, Set<string>>();
  for (const skippedUrl of skippedKnownCardUrls) {
    const parts = parseTcdbRouteParts(skippedUrl);
    if (!parts?.sid || !parts.cid) {
      continue;
    }
    const perSet = skippedKnownCardIdsBySid.get(parts.sid) ?? new Set<string>();
    perSet.add(parts.cid);
    skippedKnownCardIdsBySid.set(parts.sid, perSet);
  }
  const cardsSkippedKnown = [...skippedKnownCardIdsBySid.values()].reduce((total, ids) => total + ids.size, 0);
  const cardsCovered = cardsCompletedCount + cardsSkippedKnown;
  const cardsOutstanding = expectedCards == null ? null : Math.max(expectedCards - cardsCovered, 0);
  const perSetCardsBySid = new Map<
    string,
    {
      cardsCompleted: number;
      cardsSkippedKnown: number;
      cardsCovered: number;
      expectedCards: number | null;
      cardsOutstanding: number | null;
    }
  >();
  const allKnownSetSids = new Set<string>([
    ...expectedCardsBySid.keys(),
    ...completedCardIdsBySid.keys(),
    ...skippedKnownCardIdsBySid.keys()
  ]);
  for (const sid of allKnownSetSids) {
    const setCompleted = completedCardIdsBySid.get(sid)?.size ?? 0;
    const setSkipped = skippedKnownCardIdsBySid.get(sid)?.size ?? 0;
    const setExpected = expectedCardsBySid.get(sid) ?? null;
    const setCovered = setCompleted + setSkipped;
    perSetCardsBySid.set(sid, {
      cardsCompleted: setCompleted,
      cardsSkippedKnown: setSkipped,
      cardsCovered: setCovered,
      expectedCards: setExpected,
      cardsOutstanding: setExpected == null ? null : Math.max(setExpected - setCovered, 0)
    });
  }

  return {
    summary: {
      parentSetLabel,
      parentSetSid: startSid,
      childSetsFound,
      childSetsCompleted,
      childSetsPending,
      cardsCompleted: cardsCompletedCount,
      cardsSkippedKnown,
      cardsCovered,
      expectedCards,
      cardsOutstanding,
      foundByBucket,
      completedByBucket,
      pendingSetLabels: pendingSetLabels.sort((left, right) => left.localeCompare(right))
    },
    childSetsBySid: discoveredChildSets,
    visitedSetLabels,
    perSetCardsBySid
  };
}

function buildTcdbRunSummary(
  config: ScrapeJobConfig,
  pages: ScrapedPageRecord[],
  skippedKnownCardUrls: Set<string>
): TcdbRunSummary | undefined {
  return collectTcdbRunState(config, pages, skippedKnownCardUrls)?.summary;
}

function buildTcdbLiveProgress(
  config: ScrapeJobConfig,
  currentUrl: string,
  queue: string[],
  pages: ScrapedPageRecord[],
  skippedKnownCardUrls: Set<string>,
  tcdbSetContexts: Map<string, TcdbSetContext>
): TcdbLiveProgress | undefined {
  const collected = collectTcdbRunState(config, pages, skippedKnownCardUrls);
  if (!collected) {
    return undefined;
  }

  const currentSid = parseTcdbRouteParts(currentUrl)?.sid;
  const queuedSids = new Set<string>();
  for (const queuedUrl of queue) {
    const sid = parseTcdbRouteParts(queuedUrl)?.sid;
    if (sid) {
      queuedSids.add(sid);
    }
  }

  const childSets: TcdbSetProgressEntry[] = [...collected.childSetsBySid.values()]
    .map((setInfo) => {
      const bucket: TcdbChildBucket = setInfo.bucket === "parallels" || setInfo.bucket === "related" ? setInfo.bucket : "inserts";
      const hasVisited = collected.visitedSetLabels.has(setInfo.sid);
      const isActive = currentSid === setInfo.sid;
      const hasQueued = queuedSids.has(setInfo.sid);
      const status: TcdbSetProgressEntry["status"] =
        isActive || (hasVisited && hasQueued) ? "in-progress" : hasVisited ? "complete" : "pending";
      return {
        sid: setInfo.sid,
        label: setInfo.label?.trim() || collected.visitedSetLabels.get(setInfo.sid) || `TCDB Set ${setInfo.sid}`,
        bucket,
        status,
        cardsCompleted: collected.perSetCardsBySid.get(setInfo.sid)?.cardsCompleted ?? 0,
        cardsSkippedKnown: collected.perSetCardsBySid.get(setInfo.sid)?.cardsSkippedKnown ?? 0,
        cardsCovered: collected.perSetCardsBySid.get(setInfo.sid)?.cardsCovered ?? 0,
        expectedCards: collected.perSetCardsBySid.get(setInfo.sid)?.expectedCards ?? null,
        cardsOutstanding: collected.perSetCardsBySid.get(setInfo.sid)?.cardsOutstanding ?? null
      };
    })
    .sort((left, right) => {
      const statusOrder = { "in-progress": 0, pending: 1, complete: 2 };
      const statusDelta = statusOrder[left.status] - statusOrder[right.status];
      if (statusDelta !== 0) {
        return statusDelta;
      }
      const bucketOrder = { inserts: 0, parallels: 1, related: 2 };
      const bucketDelta = bucketOrder[left.bucket] - bucketOrder[right.bucket];
      if (bucketDelta !== 0) {
        return bucketDelta;
      }
      return left.label.localeCompare(right.label);
    });

  const currentContext = currentSid ? tcdbSetContexts.get(currentSid) : null;
  return {
    activeSetLabel: currentContext?.label,
    activeBucket: currentContext?.bucket,
    queueSize: queue.length,
    summary: collected.summary,
    childSets
  };
}

function getTcdbPageContext(
  extracted: ExtractedPageData,
  tcdbSetContexts: Map<string, TcdbSetContext>,
  startTcdbSid?: string
): TcdbSetContext | null {
  const structuredData = extracted.structuredData;
  if (structuredData?.source !== "tcdb") {
    return null;
  }

  const sid = getStructuredFieldText(structuredData, "tcdb_sid");
  if (!sid) {
    return null;
  }

  const existing = tcdbSetContexts.get(sid);
  if (existing) {
    return existing;
  }

  const setLabel =
    getStructuredFieldText(structuredData, "set_full_name") ??
    getStructuredFieldText(structuredData, "set_name") ??
    `TCDB Set ${sid}`;
  const context: TcdbSetContext = {
    sid,
    label: setLabel,
    bucket: sid === startTcdbSid ? "base" : "related"
  };
  tcdbSetContexts.set(sid, context);
  return context;
}

async function getDirectoriesForPage(
  rootOutputDir: string,
  extracted: ExtractedPageData,
  tcdbSetContexts: Map<string, TcdbSetContext>,
  startTcdbSid: string | undefined,
  directoryCache: Map<string, ReturnType<typeof buildRunDirectories>>
): Promise<ReturnType<typeof buildRunDirectories>> {
  const tcdbContext = getTcdbPageContext(extracted, tcdbSetContexts, startTcdbSid);
  if (!tcdbContext || tcdbContext.bucket === "base") {
    const existing = directoryCache.get(rootOutputDir);
    if (existing) {
      return existing;
    }
    const created = await createDirectories(rootOutputDir);
    directoryCache.set(rootOutputDir, created);
    return created;
  }

  const bucketFolder = tcdbBucketFolderName(tcdbContext.bucket);
  const scopedRoot = bucketFolder
    ? join(rootOutputDir, bucketFolder, sanitizeSegment(tcdbContext.label, `tcdb-set-${tcdbContext.sid}`))
    : rootOutputDir;
  const existing = directoryCache.get(scopedRoot);
  if (existing) {
    return existing;
  }
  const created = await createDirectories(scopedRoot);
  directoryCache.set(scopedRoot, created);
  return created;
}

function isUrlAllowed(url: string, allowedDomains: string[]): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return allowedDomains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

function looksLikeTracker(url: string): boolean {
  const lower = url.toLowerCase();
  return TRACKER_PATTERNS.some((pattern) => lower.includes(pattern));
}

function toCsv<T extends Record<string, unknown>>(rows: T[]): string {
  if (rows.length === 0) {
    return "";
  }

  const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const lines = [headers.join(",")];

  for (const row of rows) {
    const values = headers.map((header) => {
      const value = row[header];
      const stringValue = value == null ? "" : String(value);
      return `"${stringValue.replace(/"/g, "\"\"")}"`;
    });
    lines.push(values.join(","));
  }

  return lines.join("\n");
}

async function createDirectories(rootOutputDir: string): Promise<ReturnType<typeof buildRunDirectories>> {
  const dirs = buildRunDirectories(rootOutputDir);
  await Promise.all(Object.values(dirs).map((directory) => mkdir(directory, { recursive: true })));
  return dirs;
}

function createEmptySiteIndex(siteLabel: string): SiteIndex {
  return {
    version: 1,
    siteLabel,
    updatedAt: nowIso(),
    pageUrls: {},
    assetUrls: {},
    assetHashes: {}
  };
}

async function loadSiteIndex(siteRootDir: string, siteLabel: string): Promise<SiteIndex> {
  const indexPath = join(siteRootDir, SITE_INDEX_FILENAME);
  try {
    const raw = await readFile(indexPath, "utf8");
    const parsed = JSON.parse(raw) as SiteIndex;
    return {
      version: 1,
      siteLabel,
      updatedAt: parsed.updatedAt ?? nowIso(),
      pageUrls: parsed.pageUrls ?? {},
      assetUrls: parsed.assetUrls ?? {},
      assetHashes: parsed.assetHashes ?? {}
    };
  } catch {
    return createEmptySiteIndex(siteLabel);
  }
}

async function saveSiteIndex(siteRootDir: string, index: SiteIndex): Promise<void> {
  await writeJson(join(siteRootDir, SITE_INDEX_FILENAME), {
    ...index,
    updatedAt: nowIso()
  });
}

function shouldSkipKnownPage(
  pageUrl: string,
  config: ScrapeJobConfig,
  mode: PageRescrapeMode,
  siteIndex: SiteIndex
): boolean {
  if (mode !== "skip-known-pages") {
    return false;
  }
  const normalizedPageUrl = normalizeForQueue(pageUrl);
  const normalizedStartUrl = normalizeForQueue(config.startUrl);
  if (normalizedPageUrl === normalizedStartUrl) {
    return false;
  }
  if (isTcdbDataLakeMode(config) && isTcdbSetDiscoveryPage(normalizedPageUrl)) {
    return false;
  }
  return Boolean(siteIndex.pageUrls[normalizedPageUrl]);
}

function shouldSkipAssetUrlBeforeDownload(
  assetUrl: string,
  mode: AssetDeduplicationMode,
  siteIndex: SiteIndex
): SiteAssetIndexEntry | null {
  if (mode !== "skip-seen-assets") {
    return null;
  }
  return siteIndex.assetUrls[normalizeForQueue(assetUrl)] ?? null;
}

async function applyAssetDeduplicationAfterDownload(
  assetRecord: ScrapedAssetRecord,
  mode: AssetDeduplicationMode,
  siteIndex: SiteIndex
): Promise<ScrapedAssetRecord> {
  if (mode !== "skip-same-content" || assetRecord.status !== "saved") {
    return assetRecord;
  }

  const byHash = assetRecord.sha256 ? siteIndex.assetHashes[assetRecord.sha256] : undefined;
  if (!byHash) {
    return assetRecord;
  }

  if (assetRecord.filePath) {
    await unlink(assetRecord.filePath).catch(() => undefined);
  }
  return {
    ...assetRecord,
    filePath: undefined,
    status: "skipped",
    reason: `Same file content already saved on ${byHash.lastSeenAt}.`
  };
}

function updateSiteIndexWithPage(siteIndex: SiteIndex, page: ScrapedPageRecord): void {
  siteIndex.pageUrls[normalizeForQueue(page.url)] = {
    url: page.url,
    title: page.title,
    textFilePath: page.textFilePath,
    metadataFilePath: page.metadataFilePath,
    screenshotPath: page.screenshotPath,
    lastRunId: page.runId,
    lastScrapedAt: page.extractedAt
  };
  siteIndex.updatedAt = nowIso();
}

function updateSiteIndexWithAsset(siteIndex: SiteIndex, asset: ScrapedAssetRecord): void {
  if (asset.status !== "saved") {
    return;
  }

  const entry: SiteAssetIndexEntry = {
    url: asset.url,
    type: asset.type,
    sha256: asset.sha256,
    filePath: asset.filePath,
    lastRunId: asset.runId,
    lastSeenAt: asset.discoveredAt
  };

  siteIndex.assetUrls[normalizeForQueue(asset.url)] = entry;
  if (asset.sha256) {
    siteIndex.assetHashes[asset.sha256] = entry;
  }
  siteIndex.updatedAt = nowIso();
}

function enqueuePageUrl(
  queue: string[],
  queued: Set<string>,
  visited: Set<string>,
  url: string,
  config: ScrapeJobConfig,
  siteIndex: SiteIndex,
  log: (level: "info" | "warn" | "error", message: string) => void,
  position: "front" | "back",
  onSkipKnownPage?: (normalizedUrl: string) => void
): void {
  const normalized = normalizeForQueue(url);
  if (!normalized || queued.has(normalized) || visited.has(normalized)) {
    return;
  }
  if (shouldSkipKnownPage(normalized, config, config.pageRescrapeMode, siteIndex)) {
    onSkipKnownPage?.(normalized);
    log("info", `Skipped previously scraped page: ${normalized}`);
    return;
  }
  queued.add(normalized);
  if (position === "front") {
    queue.unshift(normalized);
    return;
  }
  queue.push(normalized);
}

function readOrdinalFromIndexedPath(filePath?: string): number | null {
  if (!filePath) {
    return null;
  }
  const match = basename(filePath).match(/^(\d{3,})-/);
  if (!match) {
    return null;
  }
  const ordinal = Number.parseInt(match[1], 10);
  return Number.isFinite(ordinal) ? ordinal : null;
}

function canReuseIndexedPath(rootOutputDir: string, indexedPath?: string): indexedPath is string {
  if (!indexedPath) {
    return false;
  }

  try {
    const absoluteRoot = resolve(rootOutputDir);
    const absoluteIndexedPath = isAbsolute(indexedPath) ? resolve(indexedPath) : resolve(rootOutputDir, indexedPath);
    const relativePath = relative(absoluteRoot, absoluteIndexedPath);
    return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
  } catch {
    return false;
  }
}

async function writeJson(filePath: string, payload: unknown): Promise<void> {
  await writeFile(filePath, JSON.stringify(payload, null, 2), "utf8");
}

async function writeMarkdown(filePath: string, title: string, url: string, text: string): Promise<void> {
  const body = [`# ${title || "Untitled page"}`, "", `Source: ${url}`, "", text.trim()].join("\n");
  await writeFile(filePath, body, "utf8");
}

async function fetchRobots(url: string): Promise<ReturnType<typeof robotsParser> | null> {
  try {
    const root = new URL(url);
    const robotsUrl = `${root.protocol}//${root.host}/robots.txt`;
    const response = await fetch(robotsUrl, { signal: AbortSignal.timeout(12000) });
    if (!response.ok) {
      return null;
    }
    return robotsParser(robotsUrl, await response.text());
  } catch {
    return null;
  }
}

async function createDriver(downloadDirectory: string, sessionProfileDir?: string): Promise<WebDriver> {
  const buildOptions = () => {
    const options = new chrome.Options();
    options.addArguments("--disable-blink-features=AutomationControlled");
    options.addArguments("--window-size=1440,960");
    options.addArguments("--no-first-run");
    options.addArguments("--no-default-browser-check");
    options.addArguments("--disable-default-apps");
    options.addArguments("--disable-search-engine-choice-screen");
    if (sessionProfileDir) {
      options.addArguments(`--user-data-dir=${sessionProfileDir}`);
    }
    options.setUserPreferences({
      "download.default_directory": downloadDirectory,
      "download.prompt_for_download": false,
      "profile.default_content_setting_values.automatic_downloads": 1
    });
    options.setPageLoadStrategy("eager");
    return options;
  };

  const buildWithManager = async (seleniumManagerPath?: string): Promise<WebDriver> => {
    const previousManagerPath = process.env.SE_MANAGER_PATH;
    if (seleniumManagerPath) {
      process.env.SE_MANAGER_PATH = seleniumManagerPath;
    } else {
      delete process.env.SE_MANAGER_PATH;
    }

    try {
      return await new Builder().forBrowser("chrome").setChromeOptions(buildOptions()).build();
    } finally {
      if (previousManagerPath) {
        process.env.SE_MANAGER_PATH = previousManagerPath;
      } else {
        delete process.env.SE_MANAGER_PATH;
      }
    }
  };

  const bundledManagerPath = resolveSeleniumManagerPath();
  try {
    const driver = await buildWithManager(bundledManagerPath);
    await driver.manage().setTimeouts({
      pageLoad: 45000,
      script: 45000,
      implicit: 0
    });
    return driver;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const looksLikeChromeStartupFailure =
      /session not created/i.test(message) ||
      /chrome instance exited/i.test(message) ||
      /devtoolsactiveport/i.test(message);

    if (!bundledManagerPath || !looksLikeChromeStartupFailure) {
      throw error;
    }

    const driver = await buildWithManager(undefined);
    await driver.manage().setTimeouts({
      pageLoad: 45000,
      script: 45000,
      implicit: 0
    });
    return driver;
  }
}

async function waitForPageReady(driver: WebDriver): Promise<void> {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const state = await driver.executeScript("return document.readyState");
    if (state === "complete" || state === "interactive") {
      return;
    }
    await sleep(250);
  }
}

function isTcdbCardPage(data: ExtractedPageData): boolean {
  return data.structuredData?.source === "tcdb" && data.structuredData?.page_type === "card";
}

function getStructuredFieldText(
  structuredData: Record<string, StructuredFieldValue> | undefined,
  key: string
): string | undefined {
  const value = structuredData?.[key];
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function isTcdbChallengeSnapshot(snapshot: { url: string; title: string; bodyText: string }): boolean {
  if (!isTcdbUrl(snapshot.url)) {
    return false;
  }

  const title = snapshot.title.toLowerCase();
  const bodyText = snapshot.bodyText.toLowerCase();
  return (
    title.includes("just a moment") ||
    bodyText.includes("enable javascript and cookies to continue") ||
    bodyText.includes("verify you are human") ||
    bodyText.includes("challenge-error-text") ||
    bodyText.includes("_cf_chl_opt")
  );
}

function isTcdbDefaultErrorSnapshot(snapshot: { url: string; title: string; bodyText: string }): boolean {
  if (!isTcdbUrl(snapshot.url)) {
    return false;
  }

  const url = snapshot.url.toLowerCase();
  const title = snapshot.title.toLowerCase();
  const bodyText = snapshot.bodyText.toLowerCase();
  return (
    url.includes("/defaulterror404.html") ||
    title === "error" ||
    bodyText.includes("the page you attempted to view does not exist")
  );
}

async function readPageSnapshot(
  driver: WebDriver
): Promise<{ url: string; title: string; bodyText: string }> {
  return driver.executeScript<{ url: string; title: string; bodyText: string }>(`
    return {
      url: window.location.href,
      title: document.title || "",
      bodyText: (document.body ? document.body.innerText : "").slice(0, 4000)
    };
  `);
}

async function waitForTcdbInterstitial(
  driver: WebDriver,
  requestedUrl: string,
  log: (level: "info" | "warn" | "error", message: string) => void
): Promise<void> {
  let warned = false;
  let retriedFromDefaultError = false;

  for (let attempt = 0; attempt < 12; attempt += 1) {
    const snapshot = await readPageSnapshot(driver);
    if (!isTcdbChallengeSnapshot(snapshot)) {
      if (
        !retriedFromDefaultError &&
        isTcdbDefaultErrorSnapshot(snapshot) &&
        isTcdbUrl(requestedUrl) &&
        !requestedUrl.toLowerCase().includes("/defaulterror404.html")
      ) {
        retriedFromDefaultError = true;
        log("warn", `TCDB landed on its default error page after verification. Retrying the requested page: ${requestedUrl}`);
        await sleep(1200);
        await driver.get(requestedUrl);
        await waitForPageReady(driver);
        continue;
      }
      return;
    }

    if (!warned) {
      warned = true;
      log("warn", `TCDB challenge detected for ${snapshot.url}. Waiting for it to clear.`);
    }

    await sleep(1500);
    await waitForPageReady(driver);

    if (attempt === 4 || attempt === 8) {
      await driver.navigate().refresh().catch(() => undefined);
      await waitForPageReady(driver);
    }
  }
}

async function captureRenderedTcdbCardImages(
  driver: WebDriver,
  extracted: ExtractedPageData,
  scrapeLabel: string,
  outputDirectory: string,
  runId: string,
  log: (level: "info" | "warn" | "error", message: string) => void
): Promise<ScrapedAssetRecord[]> {
  const cardNumber = sanitizeSegment(
    getStructuredFieldText(extracted.structuredData, "card_number") ?? "card",
    "card"
  );
  const player = sanitizeSegment(
    getStructuredFieldText(extracted.structuredData, "player") ?? "card",
    "card"
  );
  const cardId = sanitizeSegment(
    getStructuredFieldText(extracted.structuredData, "tcdb_cid") ?? randomUUID().slice(0, 8),
    "tcdb-card"
  );
  const setLabel = sanitizeSegment(scrapeLabel, "set");
  const renderedAssets: ScrapedAssetRecord[] = [];
  const seenKeys = new Set<string>();
  const imageElements = await driver.findElements(By.css("img[alt], img[src]"));

  for (const [index, element] of imageElements.entries()) {
    try {
      const details = await driver.executeScript<{
        alt: string;
        src: string;
        href: string;
        width: number;
        height: number;
      }>(
        `
          const image = arguments[0];
          const anchor = image.closest("a");
          return {
            alt: image.getAttribute("alt") || "",
            src: image.currentSrc || image.getAttribute("src") || "",
            href: anchor ? anchor.href || "" : "",
            width: Number(image.naturalWidth || image.width || 0),
            height: Number(image.naturalHeight || image.height || 0)
          };
        `,
        element
      );

      const alt = details.alt.trim();
      const src = details.src.trim();
      if (
        !src ||
        !isTcdbUrl(src) ||
        !IMAGE_RE.test(src) ||
        !/\/Images\/(Cards|Large)\//i.test(src) ||
        details.width < 120 ||
        details.height < 120
      ) {
        continue;
      }

      const lowerAlt = alt.toLowerCase();
      if (!lowerAlt.includes("front") && !lowerAlt.includes("back")) {
        continue;
      }

      const side = lowerAlt.includes("back") ? "back" : "front";
      const uniqueKey = `${side}:${normalizeForQueue(src)}`;
      if (seenKeys.has(uniqueKey)) {
        continue;
      }
      seenKeys.add(uniqueKey);

      await driver.executeScript(
        "arguments[0].scrollIntoView({ block: 'center', inline: 'center' });",
        element
      );
      await sleep(250);

      const largeUrl = details.href.trim();
      const preferredUrl = /\/images\/large\//i.test(largeUrl) ? largeUrl : "";
      const directCapture =
        (preferredUrl ? await tryCaptureImageDataUrl(driver, preferredUrl) : null) ??
        (src ? await tryCaptureImageDataUrl(driver, src) : null);
      const screenshotBase64 = directCapture?.base64 ?? (await element.takeScreenshot(true));
      const normalizedCapture =
        (await upscalePngBase64(driver, screenshotBase64, 1200)) ?? {
          base64: screenshotBase64,
          width: details.width,
          height: details.height
        };
      const baseBuffer = Buffer.from(normalizedCapture.base64, "base64");
      if (baseBuffer.byteLength === 0) {
        continue;
      }
      const compressed = await compressLosslessImageBuffer(baseBuffer, log);
      const finalBuffer = compressed?.buffer ?? baseBuffer;
      const fileExtension = compressed?.extension ?? ".png";
      const mimeType = compressed?.mimeType ?? "image/png";

      const assetId = randomUUID();
      const fileBase = sanitizeSegment(
        `${setLabel}-${cardNumber}-${player}-${side}-${cardId}`,
        `tcdb-card-${index + 1}`
      );
      const filePath = join(outputDirectory, `${fileBase}${fileExtension}`);
      const sha256 = createHash("sha256").update(finalBuffer).digest("hex");
      await writeFile(filePath, finalBuffer);

      renderedAssets.push({
        id: assetId,
        runId,
        type: "images",
        url: src,
        sourcePageUrl: extracted.currentUrl,
        filePath,
        mimeType,
        sizeBytes: finalBuffer.byteLength,
        sha256,
        status: "saved",
        discoveredAt: nowIso()
      });
    } catch (error) {
      log(
        "warn",
        `Could not capture a rendered TCDB card image on ${extracted.currentUrl}: ${
          error instanceof Error ? error.message : "Unknown image capture error"
        }`
      );
    }
  }

  return renderedAssets;
}

async function tryCaptureImageDataUrl(
  driver: WebDriver,
  imageUrl: string
): Promise<{ base64: string; width: number; height: number } | null> {
  const result = await driver.executeAsyncScript<{
    ok: boolean;
    base64?: string;
    width?: number;
    height?: number;
  }>(
    `
      const imageUrl = arguments[0];
      const done = arguments[arguments.length - 1];
      const image = new Image();

      image.onload = () => {
        try {
          const width = Math.max(1, image.naturalWidth || image.width || 1);
          const height = Math.max(1, image.naturalHeight || image.height || 1);
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext("2d");
          context.drawImage(image, 0, 0, width, height);
          const dataUrl = canvas.toDataURL("image/png");
          done({
            ok: true,
            base64: dataUrl.replace(/^data:image\\/png;base64,/, ""),
            width,
            height
          });
        } catch (error) {
          done({ ok: false });
        }
      };

      image.onerror = () => done({ ok: false });
      image.src = imageUrl;

      setTimeout(() => done({ ok: false }), 12000);
    `,
    imageUrl
  );

  if (!result.ok || !result.base64 || !result.width || !result.height) {
    return null;
  }

  return {
    base64: result.base64,
    width: result.width,
    height: result.height
  };
}

async function upscalePngBase64(
  driver: WebDriver,
  pngBase64: string,
  minimumLongEdge: number
): Promise<{ base64: string; width: number; height: number } | null> {
  const result = await driver.executeAsyncScript<{
    ok: boolean;
    base64?: string;
    width?: number;
    height?: number;
  }>(
    `
      const pngBase64 = arguments[0];
      const minimumLongEdge = arguments[1];
      const done = arguments[arguments.length - 1];
      const image = new Image();

      image.onload = () => {
        try {
          const sourceWidth = Math.max(1, image.naturalWidth || image.width || 1);
          const sourceHeight = Math.max(1, image.naturalHeight || image.height || 1);
          const longEdge = Math.max(sourceWidth, sourceHeight);
          const scale = longEdge >= minimumLongEdge
            ? 1
            : Math.min(4, Math.max(2, Math.ceil(minimumLongEdge / longEdge)));
          const width = Math.max(1, Math.round(sourceWidth * scale));
          const height = Math.max(1, Math.round(sourceHeight * scale));
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext("2d");
          context.imageSmoothingEnabled = true;
          context.imageSmoothingQuality = "high";
          context.drawImage(image, 0, 0, width, height);
          const dataUrl = canvas.toDataURL("image/png");
          done({
            ok: true,
            base64: dataUrl.replace(/^data:image\\/png;base64,/, ""),
            width,
            height
          });
        } catch (error) {
          done({ ok: false });
        }
      };

      image.onerror = () => done({ ok: false });
      image.src = "data:image/png;base64," + pngBase64;
    `,
    pngBase64,
    minimumLongEdge
  );

  if (!result.ok || !result.base64 || !result.width || !result.height) {
    return null;
  }

  return {
    base64: result.base64,
    width: result.width,
    height: result.height
  };
}

async function compressLosslessImageBuffer(
  buffer: Buffer,
  log: (level: "info" | "warn" | "error", message: string) => void
): Promise<{ buffer: Buffer; extension: ".webp"; mimeType: "image/webp" } | null> {
  const ffmpegPath = await resolveFfmpegPath();
  if (!ffmpegPath) {
    return null;
  }

  const tempDir = await mkdtemp(join(tmpdir(), "ras-webscraper-img-"));
  const inputPath = join(tempDir, "capture.png");
  const outputPath = join(tempDir, "capture.webp");

  try {
    await writeFile(inputPath, buffer);
    await execFileAsync(
      ffmpegPath,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        inputPath,
        "-c:v",
        "libwebp",
        "-lossless",
        "1",
        "-compression_level",
        "6",
        "-q:v",
        "100",
        outputPath
      ],
      { windowsHide: true }
    );

    const compressedBuffer = await readFile(outputPath);
    if (compressedBuffer.byteLength === 0 || compressedBuffer.byteLength >= buffer.byteLength) {
      return null;
    }

    return {
      buffer: compressedBuffer,
      extension: ".webp",
      mimeType: "image/webp"
    };
  } catch (error) {
    log(
      "warn",
      `Lossless image compression skipped: ${error instanceof Error ? error.message : "Unknown ffmpeg error"}`
    );
    return null;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function maybeWaitForSelector(driver: WebDriver, selector?: string): Promise<void> {
  if (!selector?.trim()) {
    return;
  }
  try {
    await driver.wait(until.elementLocated(By.css(selector.trim())), 5000);
  } catch {
    // Let scraping continue even when the selector never appears.
  }
}

async function loadPageWithRecovery(
  driver: WebDriver,
  url: string,
  log: (level: "info" | "warn" | "error", message: string) => void
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await driver.get(url);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const looksLikeNavigationTimeout =
        /timed out receiving message from renderer/i.test(message) ||
        /timeout/i.test(message) ||
        /page load timeout/i.test(message);

      if (!looksLikeNavigationTimeout || attempt === 1) {
        throw error;
      }

      log("warn", `Navigation to ${url} timed out. Stopping the page and retrying once.`);
      await driver.executeScript("window.stop();").catch(() => undefined);
      await sleep(1200);
    }
  }
}

async function settleDynamicPage(
  driver: WebDriver,
  config: ScrapeJobConfig,
  log: (message: string) => void
): Promise<void> {
  let lastHeight = -1;
  const maxScrollRounds =
    config.paginationMode === "links-only" ? Math.min(config.maxScrollRounds, 2) : config.maxScrollRounds;
  const settleDelayMs =
    config.paginationMode === "links-only"
      ? Math.max(150, Math.min(config.crawlDelayMs, 600))
      : Math.max(300, Math.min(config.crawlDelayMs, 1200));

  for (let round = 0; round < maxScrollRounds; round += 1) {
    const pageHeight = Number(
      await driver.executeScript(
        "return Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, window.innerHeight);"
      )
    );

    if (pageHeight === lastHeight) {
      break;
    }
    lastHeight = pageHeight;

    await driver.executeScript(
      `
        const totalHeight = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, window.innerHeight);
        const viewport = window.innerHeight || 900;
        const steps = Math.max(4, Math.ceil(totalHeight / Math.max(1, viewport * 0.75)));
        let i = 0;
        const tick = () => {
          const y = Math.min(totalHeight, Math.round((totalHeight / steps) * i));
          window.scrollTo({ top: y, behavior: "instant" });
          i += 1;
          if (i <= steps) {
            requestAnimationFrame(tick);
          }
        };
        tick();
      `
    );
    await sleep(settleDelayMs);
  }

  if (config.paginationMode !== "links-only") {
    for (let click = 0; click < config.maxLoadMoreClicks; click += 1) {
      const clicked = await driver.executeScript<boolean>(
        `
          const candidates = Array.from(document.querySelectorAll("button, a, [role='button'], input[type='button'], input[type='submit']"));
          const target = candidates.find((node) => {
            const text = (node.innerText || node.value || node.getAttribute("aria-label") || "").trim();
            if (!text) return false;
            if (node.disabled) return false;
            return /\\b(load more|show more|see more|more results|view more|next|continue)\\b/i.test(text);
          });
          if (!target) return false;
          target.scrollIntoView({ block: "center" });
          target.click();
          return true;
        `
      );

      if (!clicked) {
        break;
      }
      log(`Triggered load-more behavior (${click + 1}/${config.maxLoadMoreClicks}).`);
      await sleep(Math.max(900, config.crawlDelayMs));
      await waitForPageReady(driver);
    }
  }

  await driver.executeScript("window.scrollTo({ top: 0, behavior: 'instant' });");
  await sleep(Math.min(300, settleDelayMs));
}

async function extractPageData(driver: WebDriver): Promise<ExtractedPageData> {
  return driver.executeScript<ExtractedPageData>(`
    const unique = (values) => Array.from(new Set(values.filter(Boolean)));
    const absolute = (value) => {
      try {
        return new URL(value, window.location.href).href;
      } catch (error) {
        return null;
      }
    };
    const parseSrcset = (value) => {
      if (!value) return [];
      return value
        .split(",")
        .map((part) => part.trim().split(/\\s+/)[0])
        .map(absolute)
        .filter(Boolean);
    };
    const pullAttrUrls = (node, attrs) => attrs
      .map((attr) => node.getAttribute(attr))
      .filter(Boolean)
      .flatMap((value) => [absolute(value), ...parseSrcset(value)])
      .filter(Boolean);
    const backgroundUrls = Array.from(document.querySelectorAll("[style]"))
      .flatMap((node) => {
        const style = node.getAttribute("style") || "";
        return Array.from(style.matchAll(/url\\((['"]?)(.*?)\\1\\)/g)).map((match) => absolute(match[2]));
      })
      .filter(Boolean);
    const domainMatches = (hostname, expected) => hostname === expected || hostname.endsWith("." + expected);
    const routeIdFromUrl = (value, label) => {
      try {
        const parsed = new URL(value, window.location.href);
        const parts = parsed.pathname.split("/").filter(Boolean);
        const index = parts.findIndex((part) => part.toLowerCase() === label);
        const fromPath = index >= 0 ? parts[index + 1] : "";
        const fromQuery = parsed.searchParams.get(label) || "";
        return (fromPath || fromQuery || "").trim() || null;
      } catch (error) {
        return null;
      }
    };
    const extractLabelValue = (label) => {
      const lines = (document.body ? document.body.innerText : "")
        .split("\\n")
        .map((line) => line.trim())
        .filter(Boolean);
      const prefix = label.toLowerCase() + ":";
      const match = lines.find((line) => line.toLowerCase().startsWith(prefix));
      if (!match) return null;
      return match.slice(prefix.length).trim() || null;
    };
    const extractSectionCopy = (headingText) => {
      const headings = Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6"));
      const heading = headings.find((node) => (node.textContent || "").trim().toLowerCase() === headingText.toLowerCase());
      if (!heading) return null;
      const chunks = [];
      let cursor = heading.nextElementSibling;
      while (cursor) {
        if (/^H[1-6]$/.test(cursor.tagName)) break;
        const text = (cursor.textContent || "").trim();
        if (text) chunks.push(text);
        cursor = cursor.nextElementSibling;
      }
      return chunks.join("\\n").trim() || null;
    };
    const extractBodyLines = () =>
      (document.body ? document.body.innerText : "")
        .split("\\n")
        .map((line) => line.trim())
        .filter(Boolean);
    const detectSport = () => {
      const bodyText = extractBodyLines().join("\\n");
      const match = bodyText.match(
        /(?:^|\\n)(Baseball|Basketball|Boxing|Cricket|Football|Gaming|Golf|Hockey|Misc Sports|MMA|Multi-Sport|Non-Sport|Racing|Soccer|Tennis|Wrestling)(?:\\n)+Sets(?:\\n)+\\d{4}(?:\\n)+Overview/i
      );
      return match ? match[1] : null;
    };
    const detectManufacturer = () =>
      extractLabelValue("Card Manufacturer") ||
      extractLabelValue("Manufacturer") ||
      extractLabelValue("Publisher");
    const isTcdbCardImageUrl = (value) => /\\/Images\\/(Cards|Large)\\//i.test(value || "");
    const splitSetLabel = (value) => {
      const full = (value || "").trim();
      if (!full) {
        return {
          setYear: null,
          setName: null,
          setFullName: null
        };
      }

      const match = full.match(/^(\\d{4})\\s+(.+)$/);
      if (!match) {
        return {
          setYear: null,
          setName: full,
          setFullName: full
        };
      }

      return {
        setYear: Number(match[1]),
        setName: match[2].trim() || full,
        setFullName: full
      };
    };
    const getTcdbData = () => {
      if (!domainMatches(window.location.hostname.toLowerCase(), "tcdb.com")) {
        return null;
      }

      const sid = routeIdFromUrl(window.location.href, "sid");
      const cid = routeIdFromUrl(window.location.href, "cid");
      const path = window.location.pathname.toLowerCase();
      const setHeading =
        Array.from(document.querySelectorAll("h1, h2"))
          .map((node) => (node.textContent || "").trim())
          .find((value) => /^\\d{4}\\s+/.test(value)) ||
        document.title.replace(/\\s*[-|].*$/, "").trim();

      if (path.includes("/viewcard.cfm")) {
        const headingText =
          Array.from(document.querySelectorAll("h1, h2, h3, h4"))
            .map((node) => (node.textContent || "").trim())
            .find((value) => /^#/.test(value)) || "";
        const headingMatch = headingText.match(/^#\\s*([^\\s-]+)\\s*-\\s*(.+?)(?:\\s+-\\s+(.+))?$/);
        const titleCore = document.title.replace(/\\s*[-|].*$/, "").trim();
        const setLabelFromCardTitle = titleCore.split(/\\s+#/)[0].trim();
        const setInfo = splitSetLabel(setLabelFromCardTitle || setHeading);
        const titleMatch = titleCore.match(/#\\s*([A-Za-z0-9-]+)\\s+(.+)$/);
        const cardNumber = headingMatch ? headingMatch[1].trim() : titleMatch ? titleMatch[1].trim() : null;
        const player = headingMatch ? headingMatch[2].trim() : titleMatch ? titleMatch[2].trim() : null;
        const team = headingMatch ? headingMatch[3].trim() : null;
        const sport = detectSport();
        const manufacturer = detectManufacturer();
        const bodyLines = extractBodyLines();
        const headingIndex = bodyLines.findIndex((line) => line === headingText);
        const cardContext = (headingIndex >= 0 ? bodyLines.slice(headingIndex, headingIndex + 20) : bodyLines.slice(0, 20)).join(" ");
        const explicitFlags = {
          rookie: /(?:^|\\W)(RC|Rookie(?: Card)?)(?:$|\\W)/i.test(cardContext),
          variation: /\\bvariation\\b/i.test(cardContext),
          error_card: /\\berror\\b/i.test(cardContext),
          insert: /\\binsert\\b/i.test(cardContext),
          autograph: /\\bautograph\\b|\\bauto\\b/i.test(cardContext),
          memorabilia: /\\bmemorabilia\\b|\\brelic\\b|\\bpatch\\b|\\bjersey\\b|\\bswatch\\b/i.test(cardContext),
          parallel: /\\bparallel\\b/i.test(cardContext)
        };
        const frontBackImages = unique(
          Array.from(document.querySelectorAll("img"))
            .filter((node) => /\\b(front|back)\\b/i.test(node.getAttribute("alt") || ""))
            .flatMap((node) => pullAttrUrls(node, ["src", "currentSrc", "data-src", "data-lazy-src", "data-original", "srcset", "data-srcset"]))
            .filter((url) => isTcdbCardImageUrl(url))
        );
        const nextCardLinks = unique(
          Array.from(document.querySelectorAll("a[href]"))
            .filter((anchor) => /\\bnext\\b/i.test((anchor.textContent || "").trim()))
            .map((anchor) => absolute(anchor.getAttribute("href")))
            .filter((href) => href && /\\/viewcard\\.cfm/i.test(href))
        );
        const mediumPriceRaw = extractLabelValue("Med. Price");

        return {
          images: frontBackImages,
          links: nextCardLinks,
          structuredData: {
            source: "tcdb",
            page_type: "card",
            tcdb_sid: sid,
            tcdb_cid: cid,
            set_year: setInfo.setYear,
            set_name: setInfo.setName,
            set_full_name: setInfo.setFullName,
            sport,
            brand: setInfo.setName,
            manufacturer,
            card_number: cardNumber,
            player,
            team,
            medium_price: mediumPriceRaw,
            rookie: explicitFlags.rookie,
            variation: explicitFlags.variation,
            error_card: explicitFlags.error_card,
            insert: explicitFlags.insert,
            autograph: explicitFlags.autograph,
            memorabilia: explicitFlags.memorabilia,
            parallel: explicitFlags.parallel
          }
        };
      }

      if (path.includes("/inserts.cfm")) {
        const setInfo = splitSetLabel(setHeading);
        const sport = detectSport();
        const manufacturer = detectManufacturer();
        const classifyBucket = (node) => {
          let cursor = node;
          while (cursor) {
            const idText = ((cursor.getAttribute && (cursor.getAttribute("id") || cursor.getAttribute("name"))) || "").toLowerCase();
            const text = (cursor.textContent || "").replace(/\\s+/g, " ").trim().toLowerCase();
            if (idText.includes("parallel") || /\\bparallel sets?\\b/.test(text)) return "parallels";
            if (idText.includes("related") || /\\brelated sets?\\b/.test(text)) return "related";
            if (idText.includes("insert") || /\\binserts?\\b/.test(text)) return "inserts";
            cursor = cursor.previousElementSibling;
          }
          return "inserts";
        };
        const discoveredSetMap = {};
        Array.from(document.querySelectorAll("a[href*='ViewSet.cfm'], a[href*='viewset.cfm'], a[href*='Checklist.cfm'], a[href*='checklist.cfm']"))
          .forEach((anchor) => {
            const href = absolute(anchor.getAttribute("href"));
            if (!href) return;
            const nextSid = routeIdFromUrl(href, "sid");
            if (!nextSid || nextSid === sid) return;
            const row = anchor.closest("tr, li, p, div");
            const anchorText = (anchor.textContent || "").replace(/\\s+/g, " ").trim();
            const rowText = (row ? row.textContent || "" : "").replace(/\\s+/g, " ").trim();
            const label = (anchorText && !/^checklist$/i.test(anchorText) ? anchorText : rowText) || ("TCDB Set " + nextSid);
            const bucket = classifyBucket(anchor);
            if (!discoveredSetMap[nextSid] || /\\/checklist\\.cfm/i.test(href)) {
              discoveredSetMap[nextSid] = {
                sid: nextSid,
                url: href,
                label,
                bucket
              };
            }
          });
        const discoveredSets = Object.values(discoveredSetMap);

        return {
          images: [],
          links: discoveredSets.map((item) => item.url),
          structuredData: {
            source: "tcdb",
            page_type: "set-inserts",
            tcdb_sid: sid,
            set_year: setInfo.setYear,
            set_name: setInfo.setName,
            set_full_name: setInfo.setFullName,
            sport,
            brand: setInfo.setName,
            manufacturer,
            discovered_set_count: discoveredSets.length,
            discovered_set_sids: discoveredSets.map((item) => item.sid),
            discovered_set_entries: discoveredSets.map((item) => JSON.stringify(item))
          }
        };
      }

      if (path.includes("/viewset.cfm") || path.includes("/checklist.cfm")) {
        const setInfo = splitSetLabel(setHeading);
        const sport = detectSport();
        const manufacturer = detectManufacturer();
        const insertsPageLinks = unique(
          Array.from(document.querySelectorAll("a[href]"))
            .filter((anchor) => /\\binserts?\\s+and\\s+related\\s+sets\\b/i.test((anchor.textContent || "").replace(/\\s+/g, " ").trim()))
            .map((anchor) => absolute(anchor.getAttribute("href")))
            .filter(Boolean)
        );
        const cardLinks = unique(
          Array.from(document.querySelectorAll("a[href*='ViewCard.cfm'], a[href*='viewcard.cfm']"))
            .map((anchor) => absolute(anchor.getAttribute("href")))
        );
        const checklistRows = Array.from(document.querySelectorAll("tr"))
          .map((row) => {
            const cardAnchors = Array.from(row.querySelectorAll("a[href*='ViewCard.cfm'], a[href*='viewcard.cfm']"));
            if (cardAnchors.length === 0) {
              return null;
            }
            const href = absolute(cardAnchors[0].getAttribute("href"));
            const texts = unique(cardAnchors.map((anchor) => (anchor.textContent || "").trim()).filter(Boolean));
            const cardNumber = texts.find((value) => /^#?[A-Za-z0-9-]+$/.test(value)) || null;
            const player = texts.find((value) => value !== cardNumber) || null;
            const allAnchorTexts = unique(Array.from(row.querySelectorAll("a[href]")).map((anchor) => (anchor.textContent || "").trim()).filter(Boolean));
            const team = allAnchorTexts.find((value) => value && value !== cardNumber && value !== player) || null;
            const rowText = (row.textContent || "").replace(/\\s+/g, " ").trim();
            return href
              ? {
                  card_url: href,
                  card_number: cardNumber ? cardNumber.replace(/^#/, "") : null,
                  player,
                  team,
                  rookie: /\\bRC\\b/.test(rowText)
                }
              : null;
          })
          .filter(Boolean);

        return {
          images: [],
          links: [...cardLinks, ...insertsPageLinks],
          structuredData: {
            source: "tcdb",
            page_type: path.includes("/checklist.cfm") ? "set-checklist" : "set-overview",
            tcdb_sid: sid,
            set_year: setInfo.setYear,
            set_name: setInfo.setName,
            set_full_name: setInfo.setFullName,
            sport,
            brand: setInfo.setName,
            manufacturer,
            total_cards: extractLabelValue("Total Cards"),
            release_date: extractLabelValue("Release Date"),
            notes: extractSectionCopy("Notes"),
            checklist_count: checklistRows.length,
            checklist_preview: checklistRows.slice(0, 25).map((row) =>
              [row.card_number, row.player, row.team].filter(Boolean).join(" | ")
            )
          }
        };
      }

      const setInfo = splitSetLabel(setHeading);
      const sport = detectSport();
      const manufacturer = detectManufacturer();
      return {
        images: [],
        links: [],
        structuredData: {
          source: "tcdb",
          page_type: "other",
          tcdb_sid: sid,
          tcdb_cid: cid,
          set_year: setInfo.setYear,
          set_name: setInfo.setName,
          set_full_name: setInfo.setFullName,
          sport,
          brand: setInfo.setName,
          manufacturer
        }
      };
    };

    const metadata = {};
    for (const node of Array.from(document.querySelectorAll("meta[name], meta[property]"))) {
      const key = node.getAttribute("name") || node.getAttribute("property");
      const value = node.getAttribute("content");
      if (key && value) metadata[key] = value;
    }

    const anchors = Array.from(document.querySelectorAll("a[href]"));
    const links = unique(anchors.map((anchor) => absolute(anchor.getAttribute("href"))));
    const paginationCandidates = unique(
      anchors
        .filter((anchor) => {
          const text = (anchor.innerText || anchor.getAttribute("aria-label") || anchor.getAttribute("rel") || "").trim();
          const rel = (anchor.getAttribute("rel") || "").trim();
          return /\\bnext\\b/i.test(rel) || /\\b(next|more|older|continue|see more|load more|show more|view more|more results)\\b/i.test(text);
        })
        .map((anchor) => absolute(anchor.getAttribute("href")))
    );

    const imageLike = unique([
      ...Array.from(document.querySelectorAll("img")).flatMap((node) => pullAttrUrls(node, ["src", "currentSrc", "data-src", "data-lazy-src", "data-original", "srcset", "data-srcset"])),
      ...Array.from(document.querySelectorAll("video[poster]")).map((node) => absolute(node.getAttribute("poster"))),
      ...backgroundUrls,
      ...anchors.map((anchor) => absolute(anchor.getAttribute("href"))).filter((href) => /\\.(png|jpe?g|gif|webp|bmp|svg|avif)(\\?|#|$)/i.test(href))
    ]);

    const audioLike = unique([
      ...Array.from(document.querySelectorAll("audio, source")).flatMap((node) => pullAttrUrls(node, ["src", "data-src"])),
      ...anchors.map((anchor) => absolute(anchor.getAttribute("href"))).filter((href) => /\\.(mp3|wav|m4a|aac|ogg|flac)(\\?|#|$)/i.test(href))
    ]);

    const videoLike = unique([
      ...Array.from(document.querySelectorAll("video, source")).flatMap((node) => pullAttrUrls(node, ["src", "data-src"])),
      ...anchors.map((anchor) => absolute(anchor.getAttribute("href"))).filter((href) => /\\.(mp4|mov|m4v|webm|avi|mkv)(\\?|#|$)/i.test(href))
    ]);
    const tcdbData = getTcdbData();

    return {
      currentUrl: window.location.href,
      title: document.title || "",
      text: document.body ? (document.body.innerText || "") : "",
      metadata,
      structuredData: tcdbData ? tcdbData.structuredData : undefined,
      links: tcdbData ? unique(tcdbData.links) : links,
      paginationCandidates,
      images: tcdbData ? unique(tcdbData.images) : imageLike,
      documents: tcdbData ? [] : unique(links.filter((href) => /\\.(pdf|doc|docx|xls|xlsx|ppt|pptx|csv|txt|rtf)(\\?|#|$)/i.test(href))),
      audio: tcdbData ? [] : audioLike,
      video: tcdbData ? [] : videoLike
    };
  `);
}

function createAssetCandidates(data: ExtractedPageData): AssetCandidate[] {
  return [
    ...data.images.map((url) => ({ type: "images" as const, url })),
    ...data.documents.map((url) => ({ type: "documents" as const, url })),
    ...data.audio.map((url) => ({ type: "audio" as const, url })),
    ...data.video.map((url) => ({ type: "video" as const, url }))
  ];
}

function extensionFromUrl(url: string, fallbackExtension: string): string {
  try {
    const pathname = new URL(url).pathname;
    const existing = extname(pathname);
    if (existing) {
      return existing.toLowerCase();
    }
  } catch {
    // Ignore malformed URL.
  }
  return fallbackExtension;
}

function inferTypeFromResponse(url: string, contentType: string | null): Exclude<ContentType, "text"> | null {
  const lowerType = (contentType ?? "").toLowerCase();
  if (lowerType.startsWith("image/") || IMAGE_RE.test(url)) {
    return "images";
  }
  if (
    lowerType.includes("pdf") ||
    lowerType.includes("msword") ||
    lowerType.includes("spreadsheet") ||
    lowerType.includes("presentation") ||
    DOCUMENT_RE.test(url)
  ) {
    return "documents";
  }
  if (lowerType.startsWith("audio/") || AUDIO_RE.test(url)) {
    return "audio";
  }
  if (lowerType.startsWith("video/") || VIDEO_RE.test(url)) {
    return "video";
  }
  return null;
}

async function downloadAsset(
  asset: AssetCandidate,
  sourcePageUrl: string,
  outputDirectory: string,
  runId: string
): Promise<ScrapedAssetRecord> {
  const discoveredAt = nowIso();
  const candidateId = randomUUID();

  try {
    const response = await fetch(asset.url, {
      signal: AbortSignal.timeout(30000),
      redirect: "follow",
      headers: {
        Referer: sourcePageUrl,
        "User-Agent": "RAS-WebScraper/0.1"
      }
    });

    if (!response.ok) {
      return {
        id: candidateId,
        runId,
        type: asset.type,
        url: asset.url,
        sourcePageUrl,
        status: "failed",
        reason: `HTTP ${response.status}`,
        discoveredAt
      };
    }

    const contentType = response.headers.get("content-type");
    const resolvedType = inferTypeFromResponse(asset.url, contentType) ?? asset.type;
    if (contentType?.includes("text/html")) {
      return {
        id: candidateId,
        runId,
        type: resolvedType,
        url: asset.url,
        sourcePageUrl,
        status: "skipped",
        reason: "Resolved to HTML instead of a downloadable file.",
        discoveredAt
      };
    }

    const mimeExt = contentType ? mimeExtension(contentType) : false;
    const fallbackExtension = mimeExt && typeof mimeExt === "string" ? `.${mimeExt}` : ".dat";
    const fileBase = sanitizeSegment(
      new URL(asset.url).pathname.split("/").pop() || `${resolvedType}-${candidateId}`,
      `${resolvedType}-${candidateId}`
    );
    const filePath = join(outputDirectory, `${fileBase}-${candidateId.slice(0, 8)}${extensionFromUrl(asset.url, fallbackExtension)}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    const sha256 = createHash("sha256").update(buffer).digest("hex");

    await writeFile(filePath, buffer);

    return {
      id: candidateId,
      runId,
      type: resolvedType,
      url: asset.url,
      sourcePageUrl,
      filePath,
      mimeType: contentType ?? undefined,
      sizeBytes: buffer.byteLength,
      sha256,
      status: "saved",
      discoveredAt
    };
  } catch (error) {
    return {
      id: candidateId,
      runId,
      type: asset.type,
      url: asset.url,
      sourcePageUrl,
      status: "failed",
      reason: error instanceof Error ? error.message : "Unknown asset download error",
      discoveredAt
    };
  }
}

export async function startScrapeRun(
  config: ScrapeJobConfig,
  runStore: RunStore,
  emit: EventSink,
  options: StartRunOptions = {}
): Promise<RunnerControl> {
  const runId = options.runIdPrefix ? `${options.runIdPrefix}-${randomUUID()}` : randomUUID();
  const siteLabel = deriveScrapeLabelFromUrl(config.startUrl);
  const rootOutputDir = resolveRunOutputDir(config.saveDirectory, config.startUrl);
  const directories = await createDirectories(rootOutputDir);
  const directoryCache = new Map<string, ReturnType<typeof buildRunDirectories>>([[rootOutputDir, directories]]);
  const siteIndex = await loadSiteIndex(rootOutputDir, siteLabel);
  const enrichmentBudget = createEnrichmentBudget();
  const run = createInitialRun(runId, config, rootOutputDir, options);
  const pages: ScrapedPageRecord[] = [];
  const assets: ScrapedAssetRecord[] = [];
  const allowedDomains = normalizeDomains(config);
  const robots = config.respectRobots ? await fetchRobots(config.startUrl) : null;
  const seenAssetUrls = new Set<string>();
  const visited = new Set<string>();
  const queued = new Set<string>();
  const queue = [normalizeForQueue(config.startUrl)];
  const tcdbSkippedKnownCardUrls = new Set<string>();
  const tcdbChallengeRetries = new Map<string, number>();
  const driverRecoveryRetries = new Map<string, number>();
  const startTcdbSid = parseTcdbRouteParts(config.startUrl)?.sid;
  const allowedTcdbSetSids = new Set<string>(startTcdbSid ? [startTcdbSid] : []);
  const autoExpandTcdbFamilyRun = shouldAutoExpandTcdbFamilyRun(config);
  const tcdbFamilyHardPageLimit = autoExpandTcdbFamilyRun ? Math.max(config.maxPages, 5000) : config.maxPages;
  const tcdbSetContexts = new Map<string, TcdbSetContext>();
  if (startTcdbSid) {
    tcdbSetContexts.set(startTcdbSid, {
      sid: startTcdbSid,
      label: siteLabel,
      bucket: "base"
    });
  }
  queued.add(normalizeForQueue(config.startUrl));
  const nextPageOrdinalByTextDir = new Map<string, number>([
    [directories.text, await getNextOrdinalForDirectory(directories.text)]
  ]);

  let stopped = false;
  let driver: WebDriver | null = null;
  let effectivePageTarget = config.maxPages;

  const log = (level: "info" | "warn" | "error", message: string) => {
    emit({ type: "log", runId, level, message, timestamp: nowIso() });
  };

  const rememberSkippedKnownPage = (normalizedUrl: string): void => {
    if (isTcdbDataLakeMode(config) && isTcdbCardUrl(normalizedUrl)) {
      tcdbSkippedKnownCardUrls.add(normalizedUrl);
    }
  };

  const syncEffectivePageTarget = (): void => {
    if (!autoExpandTcdbFamilyRun) {
      return;
    }

    const candidateTarget = Math.min(
      tcdbFamilyHardPageLimit,
      Math.max(config.maxPages, visited.size + queue.length)
    );
    if (candidateTarget > effectivePageTarget) {
      effectivePageTarget = candidateTarget;
      log(
        "info",
        `TCDB set-family mode expanded the page target to ${effectivePageTarget} so discovered child sets can finish in this run.`
      );
    }
  };

  const updateRun = async (nextStatus: StoredRun["status"], errorMessage?: string): Promise<StoredRun> => {
    const stored: StoredRun = {
      ...run,
      status: nextStatus,
      endedAt: nextStatus === "running" ? undefined : nowIso(),
      errorMessage,
      counts: { ...run.counts }
    };
    await runStore.upsertRun(stored);
    return stored;
  };

  emit({ type: "run-started", run });
  await runStore.upsertRun(run);

  const runner = (async () => {
    try {
      driver = await createDriver(rootOutputDir, options.sessionProfileDir);
      log("info", "Chrome launched for live scrape monitoring.");
      log(
        "info",
        `Using ${config.crawlDelayMs}ms crawl delay. Total page time also includes navigation, challenge waits, page settling, and asset work.`
      );
      if (autoExpandTcdbFamilyRun) {
        log(
          "info",
          `TCDB set-family mode is active. Known checklist and inserts pages will be revisited, and the page target can expand up to ${tcdbFamilyHardPageLimit} pages when new child sets are discovered.`
        );
      }
      if (options.sessionProfileName) {
        log("info", `Using saved session profile: ${options.sessionProfileName}`);
      }

      while (queue.length > 0 && visited.size < effectivePageTarget && !stopped) {
        const nextUrl = queue.shift();
        if (!nextUrl || visited.has(nextUrl) || !isUrlAllowed(nextUrl, allowedDomains)) {
          continue;
        }
        if (config.avoidTrackers && looksLikeTracker(nextUrl)) {
          log("warn", `Skipped tracker-like URL: ${nextUrl}`);
          continue;
        }
        if (robots && config.respectRobots && robots.isAllowed(nextUrl, "RAS-WebScraper") === false) {
          log("warn", `Blocked by robots.txt: ${nextUrl}`);
          continue;
        }

        emit({
          type: "progress",
          progress: {
            runId,
            currentUrl: nextUrl,
            queued: queue.length,
            visited: visited.size,
            pageTarget: effectivePageTarget,
            counts: { ...run.counts },
            tcdb: buildTcdbLiveProgress(config, nextUrl, queue, pages, tcdbSkippedKnownCardUrls, tcdbSetContexts)
          }
        });

        try {
          const pageStartedAtMs = Date.now();
          const navigationStartedAtMs = Date.now();
          await loadPageWithRecovery(driver, nextUrl, log);
          await waitForPageReady(driver);
          await maybeWaitForSelector(driver, config.waitForSelector);
          await waitForTcdbInterstitial(driver, nextUrl, log);
          const navigationElapsedMs = Date.now() - navigationStartedAtMs;

          const settleStartedAtMs = Date.now();
          await settleDynamicPage(driver, config, (message) => log("info", message));
          await sleep(Math.max(250, config.crawlDelayMs));
          const settleElapsedMs = Date.now() - settleStartedAtMs;

          const extractStartedAtMs = Date.now();
          const extracted = await extractPageData(driver);
          const extractElapsedMs = Date.now() - extractStartedAtMs;
          const tcdbDiscoveredSets = getTcdbDiscoveredSets(extracted);
          if (extracted.structuredData?.source === "tcdb") {
            log(
              "info",
              `TCDB ${getStructuredFieldText(extracted.structuredData, "page_type") ?? "page"} found ${extracted.links.length} links and ${tcdbDiscoveredSets.length} discovered child sets.`
            );
          }
          if (isTcdbChallengeSnapshot({ url: extracted.currentUrl, title: extracted.title, bodyText: extracted.text })) {
            const attempts = tcdbChallengeRetries.get(nextUrl) ?? 0;
            if (attempts < 4) {
              tcdbChallengeRetries.set(nextUrl, attempts + 1);
              queued.delete(nextUrl);
              enqueuePageUrl(queue, queued, visited, nextUrl, config, siteIndex, log, "back", rememberSkippedKnownPage);
              log("warn", `TCDB challenge page is still active for ${nextUrl}. Requeueing attempt ${attempts + 1}/4.`);
              continue;
            }

            log("warn", `TCDB challenge persisted for ${nextUrl} after multiple retries. Saving the challenge snapshot and moving on.`);
          } else {
            tcdbChallengeRetries.delete(nextUrl);
          }

          const existingPageEntry = siteIndex.pageUrls[normalizeForQueue(extracted.currentUrl)];
          const pageDirectories = await getDirectoriesForPage(
            rootOutputDir,
            extracted,
            tcdbSetContexts,
            startTcdbSid,
            directoryCache
          );
          if (extracted.structuredData?.source === "tcdb") {
            const currentSid = getStructuredFieldText(extracted.structuredData, "tcdb_sid");
            const currentLabel =
              getStructuredFieldText(extracted.structuredData, "set_full_name") ??
              getStructuredFieldText(extracted.structuredData, "set_name");
            if (currentSid) {
              const existingContext = tcdbSetContexts.get(currentSid);
              tcdbSetContexts.set(currentSid, {
                sid: currentSid,
                label: currentLabel ?? existingContext?.label ?? `TCDB Set ${currentSid}`,
                bucket: existingContext?.bucket ?? (currentSid === startTcdbSid ? "base" : "related")
              });
              allowedTcdbSetSids.add(currentSid);
            }
            for (const discoveredSet of tcdbDiscoveredSets) {
              allowedTcdbSetSids.add(discoveredSet.sid);
              tcdbSetContexts.set(discoveredSet.sid, {
                sid: discoveredSet.sid,
                label: discoveredSet.label?.trim() || `TCDB Set ${discoveredSet.sid}`,
                bucket: discoveredSet.bucket
              });
            }
          }

          let nextPageOrdinal = nextPageOrdinalByTextDir.get(pageDirectories.text);
          if (nextPageOrdinal == null) {
            nextPageOrdinal = await getNextOrdinalForDirectory(pageDirectories.text);
            nextPageOrdinalByTextDir.set(pageDirectories.text, nextPageOrdinal);
          }
          const reusableTextFilePath = canReuseIndexedPath(rootOutputDir, existingPageEntry?.textFilePath)
            ? existingPageEntry.textFilePath
            : undefined;
          const reusableMetadataFilePath = canReuseIndexedPath(rootOutputDir, existingPageEntry?.metadataFilePath)
            ? existingPageEntry.metadataFilePath
            : undefined;
          const reusableScreenshotPath = canReuseIndexedPath(rootOutputDir, existingPageEntry?.screenshotPath)
            ? existingPageEntry.screenshotPath
            : undefined;
          if (
            existingPageEntry &&
            (existingPageEntry.textFilePath !== reusableTextFilePath ||
              existingPageEntry.metadataFilePath !== reusableMetadataFilePath ||
              existingPageEntry.screenshotPath !== reusableScreenshotPath)
          ) {
            log(
              "info",
              `Rebased saved page paths for ${extracted.currentUrl} because the previous output paths belonged to a different drive or folder.`
            );
          }

          const existingOrdinal =
            readOrdinalFromIndexedPath(existingPageEntry?.textFilePath) ??
            readOrdinalFromIndexedPath(existingPageEntry?.metadataFilePath);
          const pageIndex = existingOrdinal ?? nextPageOrdinal;
          if (existingOrdinal == null) {
            nextPageOrdinalByTextDir.set(pageDirectories.text, pageIndex + 1);
          }
          const pageSlug = sanitizeSegment(extracted.title || `page-${pageIndex}`, `page-${pageIndex}`);
          const textFilePath =
            reusableTextFilePath ??
            join(pageDirectories.text, `${String(pageIndex).padStart(3, "0")}-${pageSlug}.md`);
          const metadataFilePath =
            reusableMetadataFilePath ??
            join(pageDirectories.metadata, `${String(pageIndex).padStart(3, "0")}-${pageSlug}.json`);
          let screenshotPath: string | undefined;

          if (config.captureScreenshots) {
            screenshotPath =
              reusableScreenshotPath ??
              join(pageDirectories.screenshots, `${String(pageIndex).padStart(3, "0")}-${pageSlug}.png`);
            await writeFile(screenshotPath, await driver.takeScreenshot(), "base64");
          }

          const counts = {
            text: extracted.text.trim().length > 0 ? 1 : 0,
            images: extracted.images.length,
            documents: extracted.documents.length,
            audio: extracted.audio.length,
            video: extracted.video.length
          };

          await writeMarkdown(textFilePath, extracted.title, extracted.currentUrl, extracted.text);
          await writeJson(metadataFilePath, {
            id: pageIndex,
            extractedAt: nowIso(),
            url: extracted.currentUrl,
            title: extracted.title,
            metadata: extracted.metadata,
            structuredData: extracted.structuredData,
            counts,
            paginationCandidates: extracted.paginationCandidates
          });

          visited.add(extracted.currentUrl);
          driverRecoveryRetries.delete(nextUrl);
          run.counts.pages = visited.size;

          let pageRecord: ScrapedPageRecord = {
            id: randomUUID(),
            runId,
            url: extracted.currentUrl,
            title: extracted.title || extracted.currentUrl,
            textFilePath,
            metadataFilePath,
            screenshotPath,
            textLength: extracted.text.length,
            extractedAt: nowIso(),
            counts,
            structuredData: extracted.structuredData
          };

          pageRecord = await enrichPage(pageRecord, {
            config,
            metadataDirectory: pageDirectories.pageEnrichment,
            log,
            budget: enrichmentBudget
          });
          updateSiteIndexWithPage(siteIndex, pageRecord);
          pages.push(pageRecord);
          emit({ type: "page-scraped", page: pageRecord });
          const assetsStartedAtMs = Date.now();

          const finalizeAssetRecord = async (assetRecord: ScrapedAssetRecord): Promise<void> => {
            let nextAssetRecord = await applyAssetDeduplicationAfterDownload(
              assetRecord,
              config.assetDeduplicationMode,
              siteIndex
            );
            nextAssetRecord = await enrichAsset(nextAssetRecord, {
              config,
              metadataDirectory: pageDirectories.assetEnrichment,
              log,
              budget: enrichmentBudget
            });
            assets.push(nextAssetRecord);

            run.counts.assets = assets.filter((asset) => asset.status === "saved").length;
            if (nextAssetRecord.status === "saved") {
              run.counts[nextAssetRecord.type] += 1;
              updateSiteIndexWithAsset(siteIndex, nextAssetRecord);
            }
            emit({ type: "asset-saved", asset: nextAssetRecord });
          };

          if (config.paginationMode !== "links-only") {
          for (const link of extracted.paginationCandidates) {
            if (isUrlAllowed(link, allowedDomains) && isTcdbRelevantLink(link, allowedTcdbSetSids)) {
                enqueuePageUrl(queue, queued, visited, link, config, siteIndex, log, "front", rememberSkippedKnownPage);
            }
          }
          }

          for (const link of extracted.links) {
            if (isUrlAllowed(link, allowedDomains) && isTcdbRelevantLink(link, allowedTcdbSetSids)) {
              enqueuePageUrl(queue, queued, visited, link, config, siteIndex, log, "back", rememberSkippedKnownPage);
            }
          }

          syncEffectivePageTarget();

          if (config.contentTypes.images && isTcdbCardPage(extracted)) {
            const renderedTcdbAssets = await captureRenderedTcdbCardImages(
              driver,
              extracted,
              siteLabel,
              pageDirectories.images,
              runId,
              log
            );

            for (const assetRecord of renderedTcdbAssets) {
              const normalizedAssetUrl = normalizeForQueue(assetRecord.url);
              if (!normalizedAssetUrl || seenAssetUrls.has(normalizedAssetUrl)) {
                continue;
              }
              seenAssetUrls.add(normalizedAssetUrl);
              await finalizeAssetRecord(assetRecord);
            }
          }

          const candidates = createAssetCandidates(extracted)
            .filter((asset) => config.contentTypes[asset.type])
            .filter((asset) => !(isTcdbCardPage(extracted) && asset.type === "images"));
          for (const candidate of candidates) {
            const normalizedAssetUrl = normalizeForQueue(candidate.url);
            if (!normalizedAssetUrl || seenAssetUrls.has(normalizedAssetUrl)) {
              continue;
            }
            if (config.avoidTrackers && looksLikeTracker(normalizedAssetUrl)) {
              continue;
            }

            seenAssetUrls.add(normalizedAssetUrl);
            const previousAsset = shouldSkipAssetUrlBeforeDownload(
              normalizedAssetUrl,
              config.assetDeduplicationMode,
              siteIndex
            );
            if (previousAsset) {
              const skippedAsset: ScrapedAssetRecord = {
                id: randomUUID(),
                runId,
                type: candidate.type,
                url: candidate.url,
                sourcePageUrl: extracted.currentUrl,
                status: "skipped",
                reason: `Already saved in an earlier run on ${previousAsset.lastSeenAt}.`,
                discoveredAt: nowIso()
              };
              await finalizeAssetRecord(skippedAsset);
              continue;
            }

            const assetRecord = await downloadAsset(candidate, extracted.currentUrl, pageDirectories[candidate.type], runId);
            await finalizeAssetRecord(assetRecord);
          }

          const assetsElapsedMs = Date.now() - assetsStartedAtMs;
          const totalElapsedMs = Date.now() - pageStartedAtMs;
          log(
            "info",
            `Page ${visited.size}/${effectivePageTarget} saved in ${formatElapsedMs(totalElapsedMs)} (${formatElapsedMs(navigationElapsedMs)} load, ${formatElapsedMs(settleElapsedMs)} settle, ${formatElapsedMs(extractElapsedMs)} extract, ${formatElapsedMs(assetsElapsedMs)} assets).`
          );

          emit({
            type: "progress",
            progress: {
              runId,
              currentUrl: extracted.currentUrl,
              queued: queue.length,
              visited: visited.size,
              pageTarget: effectivePageTarget,
              counts: { ...run.counts },
              tcdb: buildTcdbLiveProgress(config, extracted.currentUrl, queue, pages, tcdbSkippedKnownCardUrls, tcdbSetContexts)
            }
          });
        } catch (error) {
          if (isRecoverableDriverDisconnect(error) && !stopped) {
            const attempts = driverRecoveryRetries.get(nextUrl) ?? 0;
            if (attempts < 2) {
              driverRecoveryRetries.set(nextUrl, attempts + 1);
              log(
                "warn",
                `Chrome session dropped while scraping ${nextUrl}. Relaunching the browser and retrying (${attempts + 1}/2).`
              );
              await driver.quit().catch(() => undefined);
              driver = await createDriver(rootOutputDir, options.sessionProfileDir);
              log("info", "Chrome relaunched after a dropped local session.");
              queued.delete(nextUrl);
              enqueuePageUrl(queue, queued, visited, nextUrl, config, siteIndex, log, "front", rememberSkippedKnownPage);
              continue;
            }
          }
          throw error;
        }
      }

      if (autoExpandTcdbFamilyRun && queue.length > 0 && visited.size >= tcdbFamilyHardPageLimit && !stopped) {
        log(
          "warn",
          `TCDB set-family mode hit its safety limit of ${tcdbFamilyHardPageLimit} pages with ${queue.length} pages still queued. Raise the page limit if you want the crawl to keep going in one run.`
        );
      }

      await writeJson(join(directories.exports, "pages.json"), pages);
      await writeJson(join(directories.exports, "assets.json"), assets);
      await writeFile(
        join(directories.exports, "pages.csv"),
        toCsv(
          pages.map((page) => ({
            url: page.url,
            title: page.title,
            textFilePath: page.textFilePath,
            screenshotPath: page.screenshotPath ?? "",
            summaryFilePath: page.summaryFilePath ?? "",
            textLength: page.textLength,
            extractedAt: page.extractedAt
          }))
        ),
        "utf8"
      );
      await writeFile(
        join(directories.exports, "assets.csv"),
        toCsv(
          assets.map((asset) => ({
            type: asset.type,
            url: asset.url,
            sourcePageUrl: asset.sourcePageUrl,
            filePath: asset.filePath ?? "",
            mimeType: asset.mimeType ?? "",
            sizeBytes: asset.sizeBytes ?? "",
            status: asset.status,
            transcriptPath: asset.enrichment?.transcriptPath ?? "",
            thumbnailPaths: asset.enrichment?.thumbnailPaths?.join("|") ?? "",
            ocrPath: asset.enrichment?.ocrPath ?? "",
            tagsPath: asset.enrichment?.tagsPath ?? "",
            reason: asset.reason ?? ""
          }))
        ),
        "utf8"
      );
      await writeFile(join(directories.exports, "cards.csv"), buildCardsCsv({ run, config, pages, assets }), "utf8");
      await writeJson(join(directories.exports, "cards.json"), buildCardsExport({ run, config, pages, assets }));
      await saveSiteIndex(rootOutputDir, siteIndex);

      const completedRun = await updateRun(stopped ? "stopped" : "completed");
      const tcdbSummary = buildTcdbRunSummary(config, pages, tcdbSkippedKnownCardUrls);
      await writeJson(join(directories.metadata, "run-manifest.json"), { run: completedRun, config, pages, assets, tcdbSummary });
      emit(stopped ? { type: "run-stopped", run: completedRun } : { type: "run-complete", run: completedRun });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unexpected scrape failure";
      const failedRun = await updateRun(stopped ? "stopped" : "failed", stopped ? undefined : message);
      const tcdbSummary = buildTcdbRunSummary(config, pages, tcdbSkippedKnownCardUrls);
      await writeJson(join(directories.metadata, "run-manifest.json"), { run: failedRun, config, pages, assets, tcdbSummary }).catch(() => undefined);
      emit({
        type: "run-error",
        runId,
        message
      });
      if (failedRun.status !== "stopped") {
        emit({ type: "run-complete", run: failedRun });
      }
    } finally {
      await saveSiteIndex(rootOutputDir, siteIndex).catch(() => undefined);
      if (driver) {
        await driver.quit().catch(() => undefined);
      }
    }
  })();

  return {
    stop: async () => {
      stopped = true;
      await runner;
    },
    finished: runner
  };
}
