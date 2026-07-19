import { createHash, randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, unlink } from "node:fs/promises";
import { extname, join } from "node:path";
import { tmpdir } from "node:os";
import { URL } from "node:url";
import { promisify } from "node:util";
import { By, WebDriver } from "selenium-webdriver";
import { extension as mimeExtension } from "mime-types";
import robotsParser from "robots-parser";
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
  RunResourceLimitSummary,
  RunTrigger,
  RunManifest,
  StoredRun
} from "../../shared/types";
import { neutralizeSpreadsheetFormula } from "../../shared/csv-safety";
import { createCrawlChangeSummary, detectCrawlChanges, formatCrawlChangeSummary } from "../../shared/change-detection";
import {
  classifyCrawlFailure,
  createCrawlFailure,
  failureSummaryForManifest,
  type CrawlFailureRecord,
  type TargetedRetryPlan
} from "../../shared/crawl-failures";
import { createUrlRuleEvaluator, type UrlRuleEvaluator, type UrlRuleSkipDecision } from "../../shared/url-rules";
import { resolveTcdbFamilyExpansion } from "../../shared/tcdb-family-policy";
import { canonicalizeHttpUrl, validateDeclaredCanonicalUrl } from "../../shared/url-canonicalization";
import { createEnrichmentBudget, enrichAsset, enrichPage, terminateProcessTree } from "./enrichment";
import { createPageIdentity } from "./page-identity";
import { isTcdbHostname } from "../security/input-policy";
import { RunStore } from "./run-store";
import { buildCardsCsv, buildCardsExport } from "./run-report";
import { recordSavedAssetCount } from "./run-counts";
import { capCollection, readBoundedStream, resolveRunLimits, type RunLimits } from "./run-limits";
import type { ChildProcessControl } from "./run-coordinator";
import { CrawlIndexStore, getEphemeralCrawlIndex, type CrawlIndex } from "./crawl-index-store";
import {
  buildCrawlMarkdown,
  canReuseCrawlOutputPath,
  createCrawlOutputDirectories,
  deriveCrawlOutputLabel,
  getNextOutputOrdinal,
  readOrdinalFromOutputPath,
  resolveCrawlOutputDir,
  sanitizeOutputSegment,
  type CrawlOutputDirectories,
  writeCrawlFileAtomically,
  writeCrawlJsonAtomically
} from "./crawl-output";
import {
  createCrawlBrowserDriver,
  isRecoverableCrawlDriverDisconnect,
  waitForCrawlPageReady
} from "./crawl-browser";
import {
  loadCrawlPageWithRecovery,
  readCrawlPageSnapshot,
  settleCrawlPage,
  waitForCrawlSelector
} from "./crawl-navigation";
import { extractCrawlPageData } from "./crawl-extraction";
import {
  CrawlCheckpointStore,
  EphemeralCrawlCheckpointStore,
  type CrawlCheckpointHandle,
  type CrawlCheckpointSnapshot
} from "./crawl-checkpoint-store";
import type { CrawlRunCheckpointRecord } from "./app-database";

type EventSink = (event: ScrapeEvent) => void;

interface StartRunOptions {
  runId?: string;
  sessionProfileDir?: string;
  sessionProfileName?: string;
  runIdPrefix?: string;
  runTrigger?: RunTrigger;
  scheduleId?: string;
  scheduleName?: string;
  abortSignal?: AbortSignal;
  onSeleniumDriverCreated?: (driver: WebDriver) => void;
  onChildProcessCreated?: (childProcess: ChildProcessControl) => void;
  /** The desktop app provides a SQLite-backed index; stand-alone QA uses a nonpersistent fallback. */
  crawlIndex?: CrawlIndexStore;
  /** The desktop app provides durable per-run checkpoints; stand-alone QA remains ephemeral. */
  crawlCheckpoints?: CrawlCheckpointStore;
  resumeCheckpoint?: CrawlRunCheckpointRecord;
  /** A retry is seeded only with known failed targets from a trusted prior manifest. */
  retryPlan?: TargetedRetryPlan;
}

export interface RunnerControl {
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
  declaredCanonicalUrl?: string;
  navigation?: {
    httpStatus?: number;
    redirectCount?: number;
  };
  title: string;
  text: string;
  headings: string[];
  metadata: Record<string, string>;
  structuredData?: Record<string, StructuredFieldValue>;
  tcdbDiscoveredSets?: TcdbDiscoveredSet[];
  links: string[];
  paginationCandidates: string[];
  images: string[];
  documents: string[];
  audio: string[];
  video: string[];
  limitHits?: Array<{ limit: string; action: "truncated" }>;
}

interface OutputBudget {
  remainingBytes: () => number;
  canCommit: (byteLength: number, sample: string) => boolean;
  commit: (byteLength: number) => void;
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
const execFileAsync = promisify(execFile);
const CHECKPOINT_MANIFEST_INTERVAL_MS = 5_000;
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

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error("The scrape run was cancelled."));
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const timeout = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timeout);
      cleanup();
      reject(new Error("The scrape run was cancelled."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

function cancellationError(): Error {
  return new Error("The scrape run was cancelled.");
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw cancellationError();
  }
}

async function runFfmpegCommand(
  command: string,
  args: string[],
  limits: Readonly<RunLimits>,
  abortSignal?: AbortSignal,
  onChildProcessCreated?: (childProcess: ChildProcessControl) => void
): Promise<void> {
  throwIfCancelled(abortSignal);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", windowsHide: true });
    const control: ChildProcessControl = { terminate: () => terminateProcessTree(child) };
    onChildProcessCreated?.(control);
    let settled = false;
    const settle = (error?: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      abortSignal?.removeEventListener("abort", onAbort);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    const terminateAndReject = (error: Error) => {
      void Promise.resolve(control.terminate()).finally(() => settle(error));
    };
    const onAbort = () => terminateAndReject(cancellationError());
    const timeout = setTimeout(
      () => terminateAndReject(new Error(`${command} exceeded the child-process runtime limit.`)),
      limits.maxChildProcessRuntimeMs
    );
    child.once("error", (error) => settle(abortSignal?.aborted ? cancellationError() : error));
    child.once("exit", (code) => {
      if (abortSignal?.aborted) {
        settle(cancellationError());
      } else if (code === 0) {
        settle();
      } else {
        settle(new Error(`${command} exited with code ${code ?? -1}`));
      }
    });
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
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

function createInitialRun(
  runId: string,
  config: ScrapeJobConfig,
  rootOutputDir: string,
  options: StartRunOptions
): StoredRun {
  return {
    id: runId,
    siteLabel: deriveCrawlOutputLabel(config.startUrl),
    startUrl: config.startUrl,
    rootOutputDir,
    trigger: options.runTrigger ?? "manual",
    scheduleId: options.scheduleId,
    scheduleName: options.scheduleName,
    retryOfRunId: options.retryPlan?.sourceRunId,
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

function normalizeForQueue(url: string): string {
  return canonicalizeHttpUrl(url) ?? "";
}

function deriveCrawlSiteKey(startUrl: string): string {
  const normalized = canonicalizeHttpUrl(startUrl) ?? startUrl;
  try {
    return new URL(normalized).origin.toLowerCase();
  } catch {
    return normalized.toLowerCase();
  }
}

function isTcdbUrl(url: string): boolean {
  try {
    return isTcdbHostname(new URL(url).hostname);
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
  let parentSetLabel = deriveCrawlOutputLabel(config.startUrl);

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
      headings: [],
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
  directoryCache: Map<string, CrawlOutputDirectories>
): Promise<CrawlOutputDirectories> {
  const tcdbContext = getTcdbPageContext(extracted, tcdbSetContexts, startTcdbSid);
  if (!tcdbContext || tcdbContext.bucket === "base") {
    const existing = directoryCache.get(rootOutputDir);
    if (existing) {
      return existing;
    }
    const created = await createCrawlOutputDirectories(rootOutputDir);
    directoryCache.set(rootOutputDir, created);
    return created;
  }

  const bucketFolder = tcdbBucketFolderName(tcdbContext.bucket);
  const scopedRoot = bucketFolder
    ? join(rootOutputDir, bucketFolder, sanitizeOutputSegment(tcdbContext.label, `tcdb-set-${tcdbContext.sid}`))
    : rootOutputDir;
  const existing = directoryCache.get(scopedRoot);
  if (existing) {
    return existing;
  }
  const created = await createCrawlOutputDirectories(scopedRoot);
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
      const stringValue = neutralizeSpreadsheetFormula(value == null ? "" : String(value));
      return `"${stringValue.replace(/"/g, "\"\"")}"`;
    });
    lines.push(values.join(","));
  }

  return lines.join("\n");
}

function shouldSkipKnownPage(
  pageUrl: string,
  config: ScrapeJobConfig,
  mode: PageRescrapeMode,
  crawlIndex: CrawlIndex,
  normalizedStartUrl: string
): boolean {
  if (mode !== "skip-known-pages") {
    return false;
  }
  const normalizedPageUrl = pageUrl;
  if (!normalizedPageUrl) {
    return false;
  }
  if (normalizedPageUrl === normalizedStartUrl) {
    return false;
  }
  if (isTcdbDataLakeMode(config) && isTcdbSetDiscoveryPage(normalizedPageUrl)) {
    return false;
  }
  return Boolean(crawlIndex.getPage(normalizedPageUrl));
}

function shouldSkipAssetUrlBeforeDownload(
  assetUrl: string,
  mode: AssetDeduplicationMode,
  crawlIndex: CrawlIndex
) {
  if (mode !== "skip-seen-assets") {
    return null;
  }
  const normalizedAssetUrl = normalizeForQueue(assetUrl);
  return normalizedAssetUrl ? crawlIndex.getAsset(normalizedAssetUrl) ?? null : null;
}

async function applyAssetDeduplicationAfterDownload(
  assetRecord: ScrapedAssetRecord,
  mode: AssetDeduplicationMode,
  crawlIndex: CrawlIndex
): Promise<ScrapedAssetRecord> {
  if (mode !== "skip-same-content" || assetRecord.status !== "saved") {
    return assetRecord;
  }

  const byHash = assetRecord.sha256 ? crawlIndex.getAssetBySha256(assetRecord.sha256) : undefined;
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

async function updateCrawlIndexWithPage(crawlIndex: CrawlIndex, page: ScrapedPageRecord, normalizedUrlKey: string): Promise<void> {
  if (!normalizedUrlKey) {
    return;
  }
  await crawlIndex.savePage(page, normalizedUrlKey);
}

async function updateCrawlIndexWithAsset(crawlIndex: CrawlIndex, asset: ScrapedAssetRecord): Promise<void> {
  await crawlIndex.saveAsset(asset);
}

async function enqueuePageUrl(
  queue: string[],
  queued: Set<string>,
  visited: Set<string>,
  url: string,
  limits: Readonly<RunLimits>,
  config: ScrapeJobConfig,
  urlRuleEvaluator: UrlRuleEvaluator,
  normalizedStartUrl: string,
  crawlIndex: CrawlIndex,
  checkpoint: CrawlCheckpointHandle,
  discoveredFrom: string | undefined,
  log: (level: "info" | "warn" | "error", message: string) => void,
  position: "front" | "back",
  onSkipKnownPage?: (normalizedUrl: string) => void,
  onQueueLimit?: (normalizedUrl: string) => void,
  onUrlRuleSkipped?: (rule: UrlRuleSkipDecision, url: string) => void
): Promise<void> {
  const evaluation = urlRuleEvaluator.evaluate(url);
  if (!evaluation.accepted || !evaluation.normalizedUrl) {
    if (evaluation.skip) {
      onUrlRuleSkipped?.(evaluation.skip, url);
    }
    return;
  }
  const normalized = evaluation.normalizedUrl;
  if (!normalized || queued.has(normalized) || visited.has(normalized)) {
    return;
  }
  if (shouldSkipKnownPage(normalized, config, config.pageRescrapeMode, crawlIndex, normalizedStartUrl)) {
    onSkipKnownPage?.(normalized);
    log("info", `Skipped previously scraped page: ${normalized}`);
    return;
  }
  if (queue.length >= limits.maxQueueSize) {
    onQueueLimit?.(normalized);
    return;
  }
  await checkpoint.enqueue(normalized, normalized, position === "front" ? 1 : 0, discoveredFrom);
  queued.add(normalized);
  if (position === "front") {
    queue.unshift(normalized);
    return;
  }
  queue.push(normalized);
}

function getPngDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  if (
    buffer.byteLength < 24 ||
    buffer[0] !== 0x89 ||
    buffer[1] !== 0x50 ||
    buffer[2] !== 0x4e ||
    buffer[3] !== 0x47 ||
    buffer.toString("ascii", 12, 16) !== "IHDR"
  ) {
    return undefined;
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

async function fetchRobots(url: string, abortSignal?: AbortSignal): Promise<ReturnType<typeof robotsParser> | null> {
  try {
    const root = new URL(url);
    const robotsUrl = `${root.protocol}//${root.host}/robots.txt`;
    const response = await fetch(robotsUrl, { signal: withTimeout(abortSignal, 12000) });
    if (!response.ok) {
      return null;
    }
    return robotsParser(robotsUrl, await response.text());
  } catch {
    return null;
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

async function waitForTcdbInterstitial(
  driver: WebDriver,
  requestedUrl: string,
  log: (level: "info" | "warn" | "error", message: string) => void,
  abortSignal?: AbortSignal
): Promise<void> {
  let warned = false;
  let retriedFromDefaultError = false;

  for (let attempt = 0; attempt < 12; attempt += 1) {
    const snapshot = await readCrawlPageSnapshot(driver);
    if (!isTcdbChallengeSnapshot(snapshot)) {
      if (
        !retriedFromDefaultError &&
        isTcdbDefaultErrorSnapshot(snapshot) &&
        isTcdbUrl(requestedUrl) &&
        !requestedUrl.toLowerCase().includes("/defaulterror404.html")
      ) {
        retriedFromDefaultError = true;
        log("warn", `TCDB landed on its default error page after verification. Retrying the requested page: ${requestedUrl}`);
        await sleep(1200, abortSignal);
        await driver.get(requestedUrl);
        await waitForCrawlPageReady(driver);
        continue;
      }
      return;
    }

    if (!warned) {
      warned = true;
      log("warn", `TCDB challenge detected for ${snapshot.url}. Waiting for it to clear.`);
    }

    await sleep(1500, abortSignal);
    await waitForCrawlPageReady(driver, abortSignal);

    if (attempt === 4 || attempt === 8) {
      await driver.navigate().refresh().catch(() => undefined);
      await waitForCrawlPageReady(driver, abortSignal);
    }
  }
}

async function captureRenderedTcdbCardImages(
  driver: WebDriver,
  extracted: ExtractedPageData,
  scrapeLabel: string,
  outputDirectory: string,
  runId: string,
  log: (level: "info" | "warn" | "error", message: string) => void,
  limits: Readonly<RunLimits>,
  outputBudget: OutputBudget,
  maximumAssets: number,
  recordLimit: (limit: string, action: "truncated" | "skipped" | "stopped", sample: string) => void,
  abortSignal?: AbortSignal,
  onChildProcessCreated?: (childProcess: ChildProcessControl) => void
): Promise<ScrapedAssetRecord[]> {
  const cardNumber = sanitizeOutputSegment(
    getStructuredFieldText(extracted.structuredData, "card_number") ?? "card",
    "card"
  );
  const player = sanitizeOutputSegment(
    getStructuredFieldText(extracted.structuredData, "player") ?? "card",
    "card"
  );
  const cardId = sanitizeOutputSegment(
    getStructuredFieldText(extracted.structuredData, "tcdb_cid") ?? randomUUID().slice(0, 8),
    "tcdb-card"
  );
  const setLabel = sanitizeOutputSegment(scrapeLabel, "set");
  const renderedAssets: ScrapedAssetRecord[] = [];
  const seenKeys = new Set<string>();
  const imageElements = await driver.findElements(By.css("img[alt], img[src]"));

  for (const [index, element] of imageElements.entries()) {
    throwIfCancelled(abortSignal);
    if (renderedAssets.length >= maximumAssets) {
      recordLimit("maxAssetsSavedPerRun", "skipped", extracted.currentUrl);
      break;
    }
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
      await sleep(250, abortSignal);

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
      if (normalizedCapture.width * normalizedCapture.height > limits.maxScreenshotPixels) {
        recordLimit("maxScreenshotPixels", "skipped", src);
        continue;
      }
      const encodedBytes = Buffer.byteLength(normalizedCapture.base64, "base64");
      if (encodedBytes > limits.maxBytesPerAsset) {
        recordLimit("maxBytesPerAsset", "skipped", src);
        continue;
      }
      const baseBuffer = Buffer.from(normalizedCapture.base64, "base64");
      if (baseBuffer.byteLength === 0) {
        continue;
      }
      const compressed = await compressLosslessImageBuffer(baseBuffer, log, limits, abortSignal, onChildProcessCreated);
      const finalBuffer = compressed?.buffer ?? baseBuffer;
      if (finalBuffer.byteLength > limits.maxBytesPerAsset) {
        recordLimit("maxBytesPerAsset", "skipped", src);
        continue;
      }
      if (!outputBudget.canCommit(finalBuffer.byteLength, src)) {
        continue;
      }
      const fileExtension = compressed?.extension ?? ".png";
      const mimeType = compressed?.mimeType ?? "image/png";

      const assetId = randomUUID();
      const fileBase = sanitizeOutputSegment(
        `${setLabel}-${cardNumber}-${player}-${side}-${cardId}`,
        `tcdb-card-${index + 1}`
      );
      const filePath = join(outputDirectory, `${fileBase}${fileExtension}`);
      const sha256 = createHash("sha256").update(finalBuffer).digest("hex");
      throwIfCancelled(abortSignal);
      await writeCrawlFileAtomically(filePath, finalBuffer);
      outputBudget.commit(finalBuffer.byteLength);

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
      if (abortSignal?.aborted) {
        throw error;
      }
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
  log: (level: "info" | "warn" | "error", message: string) => void,
  limits: Readonly<RunLimits>,
  abortSignal?: AbortSignal,
  onChildProcessCreated?: (childProcess: ChildProcessControl) => void
): Promise<{ buffer: Buffer; extension: ".webp"; mimeType: "image/webp" } | null> {
  throwIfCancelled(abortSignal);
  const ffmpegPath = await resolveFfmpegPath();
  if (!ffmpegPath) {
    return null;
  }

  const tempDir = await mkdtemp(join(tmpdir(), "ras-webscraper-img-"));
  const inputPath = join(tempDir, "capture.png");
  const outputPath = join(tempDir, "capture.webp");

  try {
    await writeCrawlFileAtomically(inputPath, buffer);
    await runFfmpegCommand(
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
      limits,
      abortSignal,
      onChildProcessCreated
    );

    throwIfCancelled(abortSignal);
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
    if (abortSignal?.aborted) {
      throw error;
    }
    log(
      "warn",
      `Lossless image compression skipped: ${error instanceof Error ? error.message : "Unknown ffmpeg error"}`
    );
    return null;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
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
  runId: string,
  limits: Readonly<RunLimits>,
  outputBudget: OutputBudget,
  recordLimit: (limit: string, action: "truncated" | "skipped" | "stopped", sample: string) => void,
  abortSignal?: AbortSignal
): Promise<ScrapedAssetRecord> {
  const discoveredAt = nowIso();
  const candidateId = randomUUID();

  try {
    throwIfCancelled(abortSignal);
    const response = await fetch(asset.url, {
      signal: withTimeout(abortSignal, 30000),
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

    const maximumBytes = Math.min(limits.maxBytesPerAsset, outputBudget.remainingBytes());
    if (maximumBytes <= 0) {
      recordLimit("maxTotalOutputBytes", "skipped", asset.url);
      return {
        id: candidateId,
        runId,
        type: asset.type,
        url: asset.url,
        sourcePageUrl,
        status: "skipped",
        reason: "Skipped because the run output-size limit was reached.",
        discoveredAt
      };
    }
    const advertisedBytes = Number(response.headers.get("content-length"));
    if (Number.isFinite(advertisedBytes) && advertisedBytes > maximumBytes) {
      const limit = advertisedBytes > limits.maxBytesPerAsset ? "maxBytesPerAsset" : "maxTotalOutputBytes";
      recordLimit(limit, "skipped", asset.url);
      return {
        id: candidateId,
        runId,
        type: asset.type,
        url: asset.url,
        sourcePageUrl,
        status: "skipped",
        reason: `Skipped because the asset exceeds the ${limit} limit.`,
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
    const fileBase = sanitizeOutputSegment(
      new URL(asset.url).pathname.split("/").pop() || `${resolvedType}-${candidateId}`,
      `${resolvedType}-${candidateId}`
    );
    const filePath = join(outputDirectory, `${fileBase}-${candidateId.slice(0, 8)}${extensionFromUrl(asset.url, fallbackExtension)}`);
    const streamed = await readBoundedStream(response.body, maximumBytes);
    throwIfCancelled(abortSignal);
    if (streamed.exceeded) {
      const limit = maximumBytes === limits.maxBytesPerAsset ? "maxBytesPerAsset" : "maxTotalOutputBytes";
      recordLimit(limit, "skipped", asset.url);
      return {
        id: candidateId,
        runId,
        type: resolvedType,
        url: asset.url,
        sourcePageUrl,
        status: "skipped",
        reason: `Skipped because the streamed asset exceeds the ${limit} limit.`,
        discoveredAt
      };
    }
    const buffer = Buffer.concat(streamed.chunks, streamed.bytesRead);
    if (!outputBudget.canCommit(buffer.byteLength, asset.url)) {
      return {
        id: candidateId,
        runId,
        type: resolvedType,
        url: asset.url,
        sourcePageUrl,
        status: "skipped",
        reason: "Skipped because the run output-size limit was reached.",
        discoveredAt
      };
    }
    const sha256 = createHash("sha256").update(buffer).digest("hex");

    throwIfCancelled(abortSignal);
    await writeCrawlFileAtomically(filePath, buffer);
    outputBudget.commit(buffer.byteLength);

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
    if (abortSignal?.aborted) {
      throw error;
    }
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
  const localAbortController = new AbortController();
  const abortSignal = options.abortSignal
    ? AbortSignal.any([options.abortSignal, localAbortController.signal])
    : localAbortController.signal;
  const runId = options.runId ?? (options.runIdPrefix ? `${options.runIdPrefix}-${randomUUID()}` : randomUUID());
  const limits = resolveRunLimits(config);
  const siteLabel = deriveCrawlOutputLabel(config.startUrl);
  const rootOutputDir = resolveCrawlOutputDir(config.saveDirectory, config.startUrl);
  const directories = await createCrawlOutputDirectories(rootOutputDir);
  const directoryCache = new Map<string, CrawlOutputDirectories>([[rootOutputDir, directories]]);
  const crawlSiteKey = deriveCrawlSiteKey(config.startUrl);
  const crawlIndex = options.crawlIndex
    ? await options.crawlIndex.openSite(crawlSiteKey, join(rootOutputDir, "site-index.json"))
    : getEphemeralCrawlIndex(rootOutputDir);
  const enrichmentBudget = createEnrichmentBudget();
  const initialRun = options.resumeCheckpoint
    ? {
        ...options.resumeCheckpoint.run,
        id: runId,
        status: "running" as const,
        endedAt: undefined,
        errorMessage: undefined,
        counts: { ...options.resumeCheckpoint.run.counts }
      }
    : createInitialRun(runId, config, rootOutputDir, options);
  const checkpoint = options.resumeCheckpoint
    ? await options.crawlCheckpoints?.resume(runId)
    : await (options.crawlCheckpoints ?? new EphemeralCrawlCheckpointStore()).create(initialRun, config, crawlSiteKey);
  if (!checkpoint) {
    throw new Error("This crawl no longer has a resumable checkpoint.");
  }
  const restoredCheckpoint = checkpoint.currentSnapshot();
  const run = restoredCheckpoint.run;
  const pages: ScrapedPageRecord[] = [...restoredCheckpoint.pages];
  const assets: ScrapedAssetRecord[] = [...restoredCheckpoint.assets];
  const failures: CrawlFailureRecord[] = [...restoredCheckpoint.failures];
  const allowedDomains = normalizeDomains(config);
  const pageUrlRules = createUrlRuleEvaluator(config.urlRules);
  const normalizedStartUrl = pageUrlRules.normalize(config.startUrl) ?? normalizeForQueue(config.startUrl);
  const retrySeedUrls = options.retryPlan
    ? [...new Set(options.retryPlan.pageUrls.map((url) => pageUrlRules.normalize(url) ?? normalizeForQueue(url)).filter(Boolean))]
    : [normalizedStartUrl];
  if (options.retryPlan && retrySeedUrls.length === 0) {
    throw new Error("This retry no longer has a valid page or asset source URL.");
  }
  const retryPageCaptureUrls = new Set(
    options.retryPlan?.pageUrlsWithFailedPageCapture
      .map((url) => pageUrlRules.normalize(url) ?? normalizeForQueue(url))
      .filter(Boolean) ?? []
  );
  const retryAssetUrls = new Set(
    options.retryPlan?.assetUrls.map((url) => normalizeForQueue(url)).filter(Boolean) ?? []
  );
  const targetedRetry = Boolean(options.retryPlan);
  const urlRuleSkipMap = new Map<string, { rule: string; count: number; samples: string[] }>();
  const urlRuleSummary = () => ({
    skipped: [...urlRuleSkipMap.values()].sort((left, right) => left.rule.localeCompare(right.rule))
  });
  let robots: ReturnType<typeof robotsParser> | null = null;
  const seenAssetUrls = new Set(assets.map((asset) => normalizeForQueue(asset.url)).filter(Boolean));
  const visited = new Set(
    pages
      .map((page) => page.identity?.normalizedUrlKey ?? normalizeForQueue(page.url))
      .filter(Boolean)
  );
  const resumedQueue = restoredCheckpoint.queue.filter((entry) => entry.state === "queued" || entry.state === "in-progress");
  const queued = new Set(
    (options.resumeCheckpoint ? restoredCheckpoint.queue : [])
      .map((entry) => entry.normalizedUrl)
      .filter(Boolean)
  );
  const queue = options.resumeCheckpoint ? resumedQueue.map((entry) => entry.requestedUrl) : [...retrySeedUrls];
  const tcdbSkippedKnownCardUrls = new Set<string>();
  const tcdbChallengeRetries = new Map<string, number>();
  const driverRecoveryRetries = new Map<string, number>();
  const startTcdbSid = parseTcdbRouteParts(config.startUrl)?.sid;
  const allowedTcdbSetSids = new Set<string>(startTcdbSid ? [startTcdbSid] : []);
  const tcdbFamilyExpansion = resolveTcdbFamilyExpansion(
    config,
    isTcdbDataLakeMode(config) && isTcdbSetDiscoveryPage(config.startUrl)
  );
  const finishTcdbFamilyRun = !targetedRetry && tcdbFamilyExpansion.enabled;
  const tcdbFamilyHardPageLimit = tcdbFamilyExpansion.effectivePageLimit;
  const tcdbSetContexts = new Map<string, TcdbSetContext>();
  if (startTcdbSid) {
    tcdbSetContexts.set(startTcdbSid, {
      sid: startTcdbSid,
      label: siteLabel,
      bucket: "base"
    });
  }
  const resumeSummary = options.resumeCheckpoint
    ? { persistedQueue: restoredCheckpoint.queue.length, queued: queue.length, pages: pages.length, assets: assets.length }
    : undefined;
  if (!options.resumeCheckpoint) {
    for (const retrySeedUrl of retrySeedUrls) {
      const normalizedUrl = normalizeForQueue(retrySeedUrl);
      if (!normalizedUrl) {
        continue;
      }
      await checkpoint.enqueue(retrySeedUrl, normalizedUrl, 0);
      queued.add(normalizedUrl);
    }
  }
  const nextPageOrdinalByTextDir = new Map<string, number>([
    [directories.text, await getNextOutputOrdinal(directories.text)]
  ]);

  const resourceLimitHitMap = new Map<string, { limit: string; action: "truncated" | "skipped" | "stopped"; count: number; samples: string[] }>();
  let outputBytes = 0;
  const recordLimit = (
    limit: string,
    action: "truncated" | "skipped" | "stopped",
    sample: string
  ): void => {
    const key = `${limit}:${action}`;
    const existing = resourceLimitHitMap.get(key) ?? { limit, action, count: 0, samples: [] };
    existing.count += 1;
    if (sample && existing.samples.length < 10 && !existing.samples.includes(sample)) {
      existing.samples.push(sample);
    }
    resourceLimitHitMap.set(key, existing);
  };
  const resourceLimitSummary = (): RunResourceLimitSummary => ({
    outputBytes,
    maxOutputBytes: limits.maxTotalOutputBytes,
    hits: [...resourceLimitHitMap.values()]
  });
  const outputBudget: OutputBudget = {
    remainingBytes: () => Math.max(0, limits.maxTotalOutputBytes - outputBytes),
    canCommit: (byteLength, sample) => {
      if (byteLength <= outputBudget.remainingBytes()) {
        return true;
      }
      recordLimit("maxTotalOutputBytes", "skipped", sample);
      return false;
    },
    commit: (byteLength) => {
      outputBytes += byteLength;
    }
  };
  let lastCheckpointManifestAt = 0;
  const writeCheckpointManifest = async (force = false): Promise<void> => {
    if (!force && Date.now() - lastCheckpointManifestAt < CHECKPOINT_MANIFEST_INTERVAL_MS) {
      return;
    }
    const snapshot = await checkpoint.snapshot(run, true);
    await writeCrawlJsonAtomically(join(directories.metadata, "run-manifest.json"), {
      run: snapshot.run,
      config,
      pages: snapshot.pages,
      assets: snapshot.assets,
      failures: snapshot.failures,
      failureSummary: failureSummaryForManifest({ run: snapshot.run, assets: snapshot.assets, failures: snapshot.failures }),
      tcdbSummary: buildTcdbRunSummary(config, snapshot.pages, tcdbSkippedKnownCardUrls),
      urlRuleSummary: urlRuleSummary(),
      resourceLimits: resourceLimitSummary()
    });
    lastCheckpointManifestAt = Date.now();
  };
  const writeFinalRunManifest = async (manifest: RunManifest): Promise<void> => {
    await Promise.all([
      writeCrawlJsonAtomically(join(directories.metadata, "run-manifest.json"), manifest),
      writeCrawlJsonAtomically(join(directories.runManifests, `${manifest.run.id}.json`), manifest)
    ]);
  };
  const findPreviousCompletedSnapshot = async (): Promise<CrawlCheckpointSnapshot | undefined> => {
    if (options.resumeCheckpoint || !options.crawlCheckpoints) {
      return undefined;
    }
    const candidates = (await runStore.listRuns())
      .filter((candidate) => candidate.id !== runId && candidate.status === "completed" && candidate.rootOutputDir === rootOutputDir)
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt));
    for (const candidate of candidates) {
      const snapshot = await options.crawlCheckpoints.getSnapshot(candidate.id);
      if (snapshot?.status === "completed") {
        return snapshot;
      }
    }
    return undefined;
  };

  let stopped = abortSignal.aborted;
  let driver: WebDriver | null = null;
  const stopForAbort = () => {
    stopped = true;
    queue.length = 0;
    void driver?.quit().catch(() => undefined);
  };
  abortSignal.addEventListener("abort", stopForAbort, { once: true });
  let effectivePageTarget = targetedRetry ? Math.max(1, retrySeedUrls.length) : limits.maxPages;
  const runDeadlineMs = Date.now() + limits.maxRunDurationMs;

  const log = (level: "info" | "warn" | "error", message: string) => {
    emit({ type: "log", runId, level, message, timestamp: nowIso() });
  };
  const recordFailure = async (
    targetType: CrawlFailureRecord["targetType"],
    message: unknown,
    targetUrl?: string,
    sourcePageUrl?: string
  ): Promise<CrawlFailureRecord> => {
    const failure = createCrawlFailure({
      id: randomUUID(),
      runId,
      targetType,
      targetUrl,
      sourcePageUrl,
      message,
      occurredAt: nowIso()
    });
    failures.push(failure);
    await checkpoint.recordFailure(failure, run);
    return failure;
  };
  const recordUrlRuleSkip = (rule: UrlRuleSkipDecision, url: string): void => {
    const existing = urlRuleSkipMap.get(rule.rule) ?? { rule: rule.label, count: 0, samples: [] };
    existing.count += 1;
    if (existing.samples.length < 5 && !existing.samples.includes(url)) {
      existing.samples.push(url);
    }
    urlRuleSkipMap.set(rule.rule, existing);
  };

  if (resumeSummary) {
    log(
      "info",
      `Resuming from checkpoint: ${resumeSummary.queued} queued URLs (${resumeSummary.persistedQueue} persisted), ${resumeSummary.pages} saved pages, and ${resumeSummary.assets} saved assets.`
    );
  }
  if (targetedRetry) {
    log(
      "info",
      `Targeted retry started from ${options.retryPlan!.sourceRunId}: ${retrySeedUrls.length} page source${retrySeedUrls.length === 1 ? "" : "s"}, without rediscovering the completed crawl.`
    );
  }

  const rememberSkippedKnownPage = (normalizedUrl: string): void => {
    if (isTcdbDataLakeMode(config) && isTcdbCardUrl(normalizedUrl)) {
      tcdbSkippedKnownCardUrls.add(normalizedUrl);
    }
  };

  const syncEffectivePageTarget = (): void => {
    if (!finishTcdbFamilyRun) {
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
        `TCDB family completion raised the current page target to ${effectivePageTarget}, within the explicit hard cap of ${tcdbFamilyHardPageLimit}.`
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
  await writeCheckpointManifest(true);

  const runner = (async () => {
    try {
      robots = config.respectRobots ? await fetchRobots(config.startUrl, abortSignal) : null;
      if (stopped) {
        throw new Error("The scrape run was cancelled.");
      }
      driver = await createCrawlBrowserDriver(rootOutputDir, options.sessionProfileDir);
      options.onSeleniumDriverCreated?.(driver);
      log("info", "Chrome launched for live scrape monitoring.");
      log(
        "info",
        `Using ${config.crawlDelayMs}ms crawl delay. Total page time also includes navigation, challenge waits, page settling, and asset work.`
      );
      if (finishTcdbFamilyRun) {
        log(
          "info",
          `TCDB family completion is active. Normal limit: ${tcdbFamilyExpansion.normalPageLimit}; explicit family hard cap: ${tcdbFamilyHardPageLimit}.`
        );
      }
      if (options.sessionProfileName) {
        log("info", `Using saved session profile: ${options.sessionProfileName}`);
      }

      while (queue.length > 0 && visited.size < effectivePageTarget && !stopped) {
        if (Date.now() >= runDeadlineMs) {
          recordLimit("maxRunDurationMs", "stopped", queue[0] ?? config.startUrl);
          log("warn", `Stopped accepting new pages after reaching the ${limits.maxRunDurationMs}ms run-duration limit.`);
          break;
        }
        const nextUrl = queue.shift();
        const requestedUrlKey = nextUrl ? normalizeForQueue(nextUrl) : "";
        if (!nextUrl || !requestedUrlKey) {
          continue;
        }
        await checkpoint.setQueueState(requestedUrlKey, "in-progress");
        if (visited.has(requestedUrlKey)) {
          await checkpoint.setQueueState(requestedUrlKey, "skipped");
          continue;
        }
        if (!isUrlAllowed(nextUrl, allowedDomains)) {
          await recordFailure("page", "The requested URL does not satisfy the allowed-domain policy.", nextUrl);
          await checkpoint.setQueueState(requestedUrlKey, "skipped");
          continue;
        }
        if (config.avoidTrackers && looksLikeTracker(nextUrl)) {
          log("warn", `Skipped tracker-like URL: ${nextUrl}`);
          await checkpoint.setQueueState(requestedUrlKey, "skipped");
          continue;
        }
        if (robots && config.respectRobots && robots.isAllowed(nextUrl, "RAS-WebScraper") === false) {
          log("warn", `Blocked by robots.txt: ${nextUrl}`);
          await recordFailure("page", "Blocked by robots.txt.", nextUrl);
          await checkpoint.setQueueState(requestedUrlKey, "skipped");
          continue;
        }
        const robotsDecision = config.respectRobots ? (robots ? "allowed" : "unavailable") : "not-checked";

        emit({
          type: "progress",
          progress: {
            runId,
            currentUrl: nextUrl,
            queued: queue.length,
            visited: visited.size,
            pageTarget: effectivePageTarget,
            counts: { ...run.counts },
            urlRuleSummary: urlRuleSummary(),
            tcdb: buildTcdbLiveProgress(config, nextUrl, queue, pages, tcdbSkippedKnownCardUrls, tcdbSetContexts)
          }
        });

        try {
          const pageStartedAtMs = Date.now();
          const navigationStartedAtMs = Date.now();
          await loadCrawlPageWithRecovery(driver, nextUrl, log, abortSignal);
          await waitForCrawlPageReady(driver, abortSignal);
          await waitForCrawlSelector(driver, config.waitForSelector);
          await waitForTcdbInterstitial(driver, nextUrl, log, abortSignal);
          const navigationElapsedMs = Date.now() - navigationStartedAtMs;

          const settleStartedAtMs = Date.now();
          await settleCrawlPage(driver, config, (message) => log("info", message), abortSignal);
          await sleep(Math.max(250, config.crawlDelayMs), abortSignal);
          const settleElapsedMs = Date.now() - settleStartedAtMs;

          const extractStartedAtMs = Date.now();
          const extracted = await extractCrawlPageData(driver, limits);
          const extractElapsedMs = Date.now() - extractStartedAtMs;
          if (extractElapsedMs > limits.maxDomExtractionDurationMs) {
            recordLimit("maxDomExtractionDurationMs", "truncated", nextUrl);
            log("warn", `DOM extraction for ${nextUrl} exceeded the ${limits.maxDomExtractionDurationMs}ms limit.`);
          }
          for (const hit of extracted.limitHits ?? []) {
            recordLimit(hit.limit, hit.action, nextUrl);
          }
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
              queued.delete(requestedUrlKey);
              await enqueuePageUrl(queue, queued, visited, nextUrl, limits, config, pageUrlRules, normalizedStartUrl, crawlIndex, checkpoint, nextUrl, log, "back", rememberSkippedKnownPage, (url) => recordLimit("maxQueueSize", "skipped", url), recordUrlRuleSkip);
              log("warn", `TCDB challenge page is still active for ${nextUrl}. Requeueing attempt ${attempts + 1}/4.`);
              continue;
            }

            log("warn", `TCDB challenge persisted for ${nextUrl} after multiple retries. Saving the challenge snapshot and moving on.`);
          } else {
            tcdbChallengeRetries.delete(nextUrl);
          }

          const finalUrlEvaluation = pageUrlRules.evaluate(extracted.currentUrl);
          if (!finalUrlEvaluation.accepted || !finalUrlEvaluation.normalizedUrl) {
            if (finalUrlEvaluation.skip) {
              recordUrlRuleSkip(finalUrlEvaluation.skip, extracted.currentUrl);
              log("info", `${finalUrlEvaluation.skip.label}: ${extracted.currentUrl}`);
            }
            log("warn", `Skipped a page whose final URL did not satisfy the configured URL rules: ${extracted.currentUrl}`);
            await recordFailure("page", "The final URL did not satisfy the configured URL rules.", extracted.currentUrl);
            await checkpoint.setQueueState(requestedUrlKey, "skipped");
            continue;
          }
          const finalUrlKey = finalUrlEvaluation.normalizedUrl;
          if (!finalUrlKey) {
            log("warn", `Skipped a page with an invalid final URL: ${extracted.currentUrl}`);
            await recordFailure("page", "The final URL was invalid after navigation.", extracted.currentUrl);
            await checkpoint.setQueueState(requestedUrlKey, "skipped");
            continue;
          }
          const declaredCanonicalCandidate = validateDeclaredCanonicalUrl(extracted.declaredCanonicalUrl, extracted.currentUrl);
          const declaredCanonicalEvaluation = declaredCanonicalCandidate
            ? pageUrlRules.evaluate(declaredCanonicalCandidate)
            : undefined;
          const declaredCanonicalUrl = declaredCanonicalEvaluation?.accepted
            ? declaredCanonicalEvaluation.normalizedUrl
            : undefined;
          if (extracted.declaredCanonicalUrl && !declaredCanonicalUrl) {
            log("warn", `Ignored an invalid or cross-host canonical declaration on ${extracted.currentUrl}.`);
          }
          const normalizedUrlKey = declaredCanonicalUrl ?? finalUrlKey;
          if (visited.has(normalizedUrlKey)) {
            log("info", `Skipped a duplicate page after canonicalization: ${extracted.currentUrl}`);
            await checkpoint.setQueueState(requestedUrlKey, "skipped");
            continue;
          }

          const existingPageEntry = crawlIndex.getPage(normalizedUrlKey) ?? crawlIndex.getPage(finalUrlKey);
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
            nextPageOrdinal = await getNextOutputOrdinal(pageDirectories.text);
            nextPageOrdinalByTextDir.set(pageDirectories.text, nextPageOrdinal);
          }
          const reusableTextFilePath = canReuseCrawlOutputPath(rootOutputDir, existingPageEntry?.outputPath)
            ? existingPageEntry.outputPath
            : undefined;
          const reusableMetadataFilePath = canReuseCrawlOutputPath(rootOutputDir, existingPageEntry?.metadataPath)
            ? existingPageEntry.metadataPath
            : undefined;
          const reusableScreenshotPath = canReuseCrawlOutputPath(rootOutputDir, existingPageEntry?.screenshotPath)
            ? existingPageEntry.screenshotPath
            : undefined;
          if (
            existingPageEntry &&
            (existingPageEntry.outputPath !== reusableTextFilePath ||
              existingPageEntry.metadataPath !== reusableMetadataFilePath ||
              existingPageEntry.screenshotPath !== reusableScreenshotPath)
          ) {
            log(
              "info",
              `Rebased saved page paths for ${extracted.currentUrl} because the previous output paths belonged to a different drive or folder.`
            );
          }

          const existingOrdinal =
            readOrdinalFromOutputPath(existingPageEntry?.outputPath) ??
            readOrdinalFromOutputPath(existingPageEntry?.metadataPath);
          const pageIndex = existingOrdinal ?? nextPageOrdinal;
          if (existingOrdinal == null) {
            nextPageOrdinalByTextDir.set(pageDirectories.text, pageIndex + 1);
          }
          const pageSlug = sanitizeOutputSegment(extracted.title || `page-${pageIndex}`, `page-${pageIndex}`);
          const textFilePath =
            reusableTextFilePath ??
            join(pageDirectories.text, `${String(pageIndex).padStart(3, "0")}-${pageSlug}.md`);
          const metadataFilePath =
            reusableMetadataFilePath ??
            join(pageDirectories.metadata, `${String(pageIndex).padStart(3, "0")}-${pageSlug}.json`);
          let screenshotPath: string | undefined;

          if (config.captureScreenshots) {
            const screenshot = Buffer.from(await driver.takeScreenshot(), "base64");
            const screenshotDimensions = getPngDimensions(screenshot);
            if (screenshot.byteLength > limits.maxScreenshotBytes) {
              recordLimit("maxScreenshotBytes", "skipped", extracted.currentUrl);
            } else if (
              screenshotDimensions &&
              screenshotDimensions.width * screenshotDimensions.height > limits.maxScreenshotPixels
            ) {
              recordLimit("maxScreenshotPixels", "skipped", extracted.currentUrl);
            } else if (outputBudget.canCommit(screenshot.byteLength, extracted.currentUrl)) {
              screenshotPath =
                reusableScreenshotPath ??
                join(pageDirectories.screenshots, `${String(pageIndex).padStart(3, "0")}-${pageSlug}.png`);
              await writeCrawlFileAtomically(screenshotPath, screenshot);
              outputBudget.commit(screenshot.byteLength);
            }
          }

          const counts = {
            text: extracted.text.trim().length > 0 ? 1 : 0,
            images: extracted.images.length,
            documents: extracted.documents.length,
            audio: extracted.audio.length,
            video: extracted.video.length
          };

          const markdownContents = buildCrawlMarkdown(extracted.title, extracted.currentUrl, extracted.text);
          const retrievedAt = nowIso();
          const identity = createPageIdentity({
            requestedUrl: nextUrl,
            finalUrl: extracted.currentUrl,
            declaredCanonicalUrl: declaredCanonicalUrl ?? undefined,
            normalizedUrlKey,
            retrievedAt,
            httpStatus: extracted.navigation?.httpStatus,
            redirectCount: extracted.navigation?.redirectCount,
            title: extracted.title,
            text: extracted.text,
            headings: extracted.headings,
            metadata: extracted.metadata,
            structuredData: extracted.structuredData,
            textFilePath,
            metadataFilePath,
            screenshotPath,
            robotsDecision,
            sessionProfileId: config.sessionProfileId
          });
          const metadataContents = JSON.stringify({
            id: pageIndex,
            extractedAt: retrievedAt,
            requestedUrl: identity.requestedUrl,
            finalUrl: identity.finalUrl,
            declaredCanonicalUrl: identity.declaredCanonicalUrl ?? null,
            normalizedUrlKey: identity.normalizedUrlKey,
            identity,
            url: extracted.currentUrl,
            title: extracted.title,
            metadata: extracted.metadata,
            structuredData: extracted.structuredData,
            counts,
            paginationCandidates: extracted.paginationCandidates
          }, null, 2);
          const pageOutputBytes = Buffer.byteLength(markdownContents, "utf8") + Buffer.byteLength(metadataContents, "utf8");
          if (!outputBudget.canCommit(pageOutputBytes, extracted.currentUrl)) {
            recordLimit("maxTotalOutputBytes", "stopped", extracted.currentUrl);
            log("warn", "Stopped accepting pages because the run output-size limit was reached.");
            break;
          }
          await writeCrawlFileAtomically(textFilePath, markdownContents);
          await writeCrawlFileAtomically(metadataFilePath, metadataContents);
          outputBudget.commit(pageOutputBytes);

          visited.add(normalizedUrlKey);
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
            extractedAt: retrievedAt,
            counts,
            structuredData: extracted.structuredData,
            identity
          };

          pageRecord = await enrichPage(pageRecord, {
            config,
            metadataDirectory: pageDirectories.pageEnrichment,
            log,
            budget: enrichmentBudget,
            abortSignal,
            runDeadlineMs,
            onChildProcessCreated: options.onChildProcessCreated
          });
          throwIfCancelled(abortSignal);
          for (const provenance of pageRecord.enrichmentProvenance ?? []) {
            if (provenance.outcome === "failed") {
              await recordFailure("page", provenance.failureReason ?? `Page ${provenance.operation} enrichment failed.`, pageRecord.url);
            }
          }
          await updateCrawlIndexWithPage(crawlIndex, pageRecord, normalizedUrlKey);
          pages.push(pageRecord);
          await checkpoint.recordPage(normalizedUrlKey, pageRecord, run);
          await checkpoint.setQueueState(requestedUrlKey, "completed");
          await writeCheckpointManifest();
          emit({ type: "page-scraped", page: pageRecord });
          const assetsStartedAtMs = Date.now();

          const finalizeAssetRecord = async (assetRecord: ScrapedAssetRecord): Promise<void> => {
            throwIfCancelled(abortSignal);
            let nextAssetRecord = await applyAssetDeduplicationAfterDownload(
              assetRecord,
              config.assetDeduplicationMode,
              crawlIndex
            );
            nextAssetRecord = await enrichAsset(nextAssetRecord, {
              config,
              metadataDirectory: pageDirectories.assetEnrichment,
              log,
              budget: enrichmentBudget,
              abortSignal,
              runDeadlineMs,
              onChildProcessCreated: options.onChildProcessCreated
            });
            throwIfCancelled(abortSignal);
            assets.push(nextAssetRecord);

            if (nextAssetRecord.status === "failed") {
              await recordFailure("asset", nextAssetRecord.reason ?? "The asset could not be downloaded.", nextAssetRecord.url, nextAssetRecord.sourcePageUrl);
            } else if (nextAssetRecord.status === "skipped" && nextAssetRecord.reason) {
              const category = classifyCrawlFailure(nextAssetRecord.reason, "asset");
              if (category === "size-resource-limit" || category === "url-network-policy") {
                await recordFailure("asset", nextAssetRecord.reason, nextAssetRecord.url, nextAssetRecord.sourcePageUrl);
              }
            }
            for (const provenance of nextAssetRecord.enrichment?.provenance ?? []) {
              if (provenance.outcome === "failed") {
                await recordFailure(
                  "asset",
                  provenance.failureReason ?? `Asset ${provenance.operation} enrichment failed.`,
                  nextAssetRecord.url,
                  nextAssetRecord.sourcePageUrl
                );
              }
            }

            if (recordSavedAssetCount(run.counts, nextAssetRecord)) {
              await updateCrawlIndexWithAsset(crawlIndex, nextAssetRecord);
            }
            await checkpoint.recordAsset(nextAssetRecord, run);
            await writeCheckpointManifest();
            emit({ type: "asset-saved", asset: nextAssetRecord });
          };

          if (!targetedRetry) {
            if (config.paginationMode !== "links-only") {
              for (const link of extracted.paginationCandidates) {
                if (isUrlAllowed(link, allowedDomains) && isTcdbRelevantLink(link, allowedTcdbSetSids)) {
                  await enqueuePageUrl(queue, queued, visited, link, limits, config, pageUrlRules, normalizedStartUrl, crawlIndex, checkpoint, extracted.currentUrl, log, "front", rememberSkippedKnownPage, (url) => recordLimit("maxQueueSize", "skipped", url), recordUrlRuleSkip);
                }
              }
            }

            for (const link of extracted.links) {
              if (isUrlAllowed(link, allowedDomains) && isTcdbRelevantLink(link, allowedTcdbSetSids)) {
                await enqueuePageUrl(queue, queued, visited, link, limits, config, pageUrlRules, normalizedStartUrl, crawlIndex, checkpoint, extracted.currentUrl, log, "back", rememberSkippedKnownPage, (url) => recordLimit("maxQueueSize", "skipped", url), recordUrlRuleSkip);
              }
            }
            syncEffectivePageTarget();
          }

          const retryAllAssetsForCurrentPage = retryPageCaptureUrls.has(requestedUrlKey) || retryPageCaptureUrls.has(finalUrlKey);

          if (config.contentTypes.images && isTcdbCardPage(extracted) && (!targetedRetry || retryAllAssetsForCurrentPage || retryAssetUrls.size > 0)) {
            const remainingRenderedAssets = Math.max(0, limits.maxAssetsSavedPerRun - run.counts.assets);
            const renderedTcdbAssets = remainingRenderedAssets > 0
              ? await captureRenderedTcdbCardImages(
                driver,
                extracted,
                siteLabel,
                pageDirectories.images,
                runId,
                log,
                limits,
                outputBudget,
                remainingRenderedAssets,
                recordLimit,
                abortSignal,
                options.onChildProcessCreated
              )
              : [];
            if (remainingRenderedAssets === 0) {
              recordLimit("maxAssetsSavedPerRun", "skipped", extracted.currentUrl);
            }

            for (const assetRecord of renderedTcdbAssets) {
              throwIfCancelled(abortSignal);
              const normalizedAssetUrl = normalizeForQueue(assetRecord.url);
              if (!normalizedAssetUrl || seenAssetUrls.has(normalizedAssetUrl)) {
                continue;
              }
              seenAssetUrls.add(normalizedAssetUrl);
              await finalizeAssetRecord(assetRecord);
            }
          }

          const discoveredCandidates = createAssetCandidates(extracted)
            .filter((asset) => config.contentTypes[asset.type])
            .filter((asset) => !(isTcdbCardPage(extracted) && asset.type === "images"));
          const candidates = targetedRetry && !retryAllAssetsForCurrentPage
            ? discoveredCandidates.filter((asset) => retryAssetUrls.has(normalizeForQueue(asset.url)))
            : discoveredCandidates;
          const cappedCandidates = capCollection(candidates, limits.maxAssetCandidatesPerPage);
          if (cappedCandidates.omitted > 0) {
            recordLimit("maxAssetCandidatesPerPage", "truncated", extracted.currentUrl);
          }
          for (const candidate of cappedCandidates.items) {
            throwIfCancelled(abortSignal);
            if (run.counts.assets >= limits.maxAssetsSavedPerRun) {
              recordLimit("maxAssetsSavedPerRun", "skipped", candidate.url);
              break;
            }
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
              crawlIndex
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

            const assetRecord = await downloadAsset(
              candidate,
              extracted.currentUrl,
              pageDirectories[candidate.type],
              runId,
              limits,
              outputBudget,
              recordLimit,
              abortSignal
            );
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
          if (isRecoverableCrawlDriverDisconnect(error) && !stopped) {
            const attempts = driverRecoveryRetries.get(nextUrl) ?? 0;
            if (attempts < 2) {
              driverRecoveryRetries.set(nextUrl, attempts + 1);
              log(
                "warn",
                `Chrome session dropped while scraping ${nextUrl}. Relaunching the browser and retrying (${attempts + 1}/2).`
              );
              await driver.quit().catch(() => undefined);
              driver = await createCrawlBrowserDriver(rootOutputDir, options.sessionProfileDir);
              options.onSeleniumDriverCreated?.(driver);
              log("info", "Chrome relaunched after a dropped local session.");
              queued.delete(requestedUrlKey);
              await enqueuePageUrl(queue, queued, visited, nextUrl, limits, config, pageUrlRules, normalizedStartUrl, crawlIndex, checkpoint, nextUrl, log, "front", rememberSkippedKnownPage, (url) => recordLimit("maxQueueSize", "skipped", url), recordUrlRuleSkip);
              continue;
            }
          }
          if (stopped || abortSignal.aborted) {
            throw error;
          }
          const message = error instanceof Error ? error.message : "The page could not be processed.";
          const failure = await recordFailure("page", message, nextUrl);
          await checkpoint.setQueueState(requestedUrlKey, "failed");
          log("warn", `${failure.category === "navigation" ? "Navigation" : failure.category} failed for ${nextUrl}; recorded for targeted retry.`);
          continue;
        }
      }

      if (finishTcdbFamilyRun && queue.length > 0 && visited.size >= tcdbFamilyHardPageLimit && !stopped) {
        log(
          "warn",
          `TCDB family completion hit its explicit hard cap of ${tcdbFamilyHardPageLimit} pages with ${queue.length} pages still queued. Raise the family hard cap if you want the crawl to keep going in one run.`
        );
      }

      await writeCrawlJsonAtomically(join(directories.exports, "pages.json"), pages);
      await writeCrawlJsonAtomically(join(directories.exports, "assets.json"), assets);
      await writeCrawlFileAtomically(
        join(directories.exports, "pages.csv"),
        toCsv(
          pages.map((page) => ({
            url: page.url,
            title: page.title,
            textFilePath: page.textFilePath,
            screenshotPath: page.screenshotPath ?? "",
            summaryFilePath: page.summaryFilePath ?? "",
            enrichmentProvenance: JSON.stringify(page.enrichmentProvenance ?? []),
            textLength: page.textLength,
            extractedAt: page.extractedAt
          }))
        )
      );
      await writeCrawlFileAtomically(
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
            enrichmentProvenance: JSON.stringify(asset.enrichment?.provenance ?? []),
            reason: asset.reason ?? ""
          }))
        )
      );
      await writeCrawlFileAtomically(join(directories.exports, "cards.csv"), buildCardsCsv({ run, config, pages, assets }));
      await writeCrawlJsonAtomically(join(directories.exports, "cards.json"), buildCardsExport({ run, config, pages, assets }));
      const completedRun = await updateRun(stopped ? "stopped" : "completed");
      await checkpoint.finish(completedRun, stopped ? "stopped" : "completed");
      const tcdbSummary = buildTcdbRunSummary(config, pages, tcdbSkippedKnownCardUrls);
      const baseline = completedRun.status === "completed" ? await findPreviousCompletedSnapshot() : undefined;
      const changeSummary = baseline
        ? createCrawlChangeSummary(
            baseline.run.id,
            detectCrawlChanges(
              { pages: baseline.pages, assets: baseline.assets },
              { pages, assets },
              {
                removalsChecked:
                  config.pageRescrapeMode === "revisit-known-pages" && !stopped && queue.length === 0
              }
            )
          )
        : undefined;
      if (changeSummary) {
        log("info", `Change summary against ${baseline?.run.startedAt}: ${formatCrawlChangeSummary(changeSummary)}`);
      }
      await writeFinalRunManifest({
        run: completedRun,
        config,
        pages,
        assets,
        failures,
        failureSummary: failureSummaryForManifest({ run: completedRun, assets, failures }),
        changeSummary,
        tcdbSummary,
        urlRuleSummary: urlRuleSummary(),
        resourceLimits: resourceLimitSummary()
      });
      emit(stopped ? { type: "run-stopped", run: completedRun } : { type: "run-complete", run: completedRun });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unexpected scrape failure";
      if (!stopped) {
        await recordFailure("run", message).catch(() => undefined);
      }
      const failedRun = await updateRun(stopped ? "stopped" : "failed", stopped ? undefined : message);
      await checkpoint.finish(failedRun, stopped ? "stopped" : "failed").catch(() => undefined);
      const tcdbSummary = buildTcdbRunSummary(config, pages, tcdbSkippedKnownCardUrls);
      await writeFinalRunManifest({
        run: failedRun,
        config,
        pages,
        assets,
        failures,
        failureSummary: failureSummaryForManifest({ run: failedRun, assets, failures }),
        tcdbSummary,
        urlRuleSummary: urlRuleSummary(),
        resourceLimits: resourceLimitSummary()
      }).catch(() => undefined);
      if (failedRun.status === "stopped") {
        emit({ type: "run-stopped", run: failedRun });
      } else {
        emit({ type: "run-error", runId, message });
        emit({ type: "run-complete", run: failedRun });
      }
    } finally {
      abortSignal.removeEventListener("abort", stopForAbort);
      if (driver) {
        await driver.quit().catch(() => undefined);
      }
    }
  })();

  return {
    stop: async () => {
      localAbortController.abort();
      await runner;
    },
    finished: runner
  };
}
