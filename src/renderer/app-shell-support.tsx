import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import type {
  ContentSelection,
  EnrichmentSelection,
  OpenAIBudgetSettings,
  RunCounts,
  RunHistoryCleanupResult,
  RunHistoryRetentionSettings,
  ScheduledJob,
  ScrapeJobConfig,
  ScrapeMode,
  ScrapedAssetRecord,
  ScrapedPageRecord,
  ScraperAPI,
  StoredRun,
  ScheduleExecutionMode
} from "../shared/types";
import type { RunArtifactId } from "../shared/run-artifacts";
import { withScheduleDefaults } from "../shared/schedules";
import { DEFAULT_TCDB_FAMILY_HARD_PAGE_LIMIT } from "../shared/tcdb-family-policy";
import { DEFAULT_CLOUD_ENRICHMENT_SETTINGS } from "../shared/cloud-enrichment-privacy";
import { DEFAULT_URL_RULE_SETTINGS } from "../shared/url-rules";

export type SaveSchedulePayload = Omit<ScheduledJob, "id" | "createdAt" | "updatedAt" | "lastRunAt" | "lastSuccessfulRunAt" | "lastFailureAt" | "lastFailureReason" | "nextRunAt" | "lastAttempt" | "retryState"> & {
  id?: string;
};
export type CostRange = { low: number; high: number };
export type ArtifactSelection = { kind: "page" | "asset"; id: string } | null;
export type ManifestInspectorMode = "config" | "json";
export type CompareDeltaItem = { label: string; value: number };
export type TimelineFilter = "all" | "failed" | "new-media" | "big-change";
export type TimelineSort = "newest" | "oldest" | "largest-shift";
export type TimelinePreset = {
  id: string;
  name: string;
  filter: TimelineFilter;
  sort: TimelineSort;
  createdAt: string;
};
export type TimelineEntry = {
  run: StoredRun;
  previousRun: StoredRun | null;
  pageDelta: number;
  assetDelta: number;
  imageDelta: number;
  audioDelta: number;
  videoDelta: number;
  hasNewMedia: boolean;
  hasBigChange: boolean;
};
export type PageArtifactFilter = "all" | "with-summary" | "with-screenshot";
export type AssetArtifactFilter = "all" | "images" | "documents" | "audio" | "video" | "enriched" | "saved-only" | "failed-only";
export type AssetDisplayMode = "list" | "gallery";
export type ArtifactPreview = {
  title: string;
  primaryLabel: string;
  primaryText: string;
  secondaryLabel?: string;
  secondaryText?: string;
  visualArtifactId?: RunArtifactId;
};
export type ReleaseNotesDigest = {
  latestDate: string | null;
  highlights: string[];
  remainingWork: string[];
};
export type StarterPreset = {
  id: string;
  label: string;
  description: string;
  config: Partial<ScrapeJobConfig> & {
    contentTypes?: Partial<ContentSelection>;
  };
};

export const weekdayOptions = [
  { label: "Sun", value: 0 },
  { label: "Mon", value: 1 },
  { label: "Tue", value: 2 },
  { label: "Wed", value: 3 },
  { label: "Thu", value: 4 },
  { label: "Fri", value: 5 },
  { label: "Sat", value: 6 }
];

export const contentOptions: Array<{ key: keyof ContentSelection; label: string }> = [
  { key: "text", label: "Page text" },
  { key: "images", label: "Images" },
  { key: "documents", label: "Documents" },
  { key: "audio", label: "Audio" },
  { key: "video", label: "Video" }
];

export const enrichmentOptions: Array<{ key: keyof EnrichmentSelection; label: string }> = [
  { key: "ocrImages", label: "Read text in images" },
  { key: "tagImages", label: "Describe and tag images" },
  { key: "summarizePages", label: "Summarize pages" },
  { key: "transcribeAudio", label: "Transcribe audio" },
  { key: "transcribeVideo", label: "Transcribe video" },
  { key: "generateVideoThumbnails", label: "Create video thumbnails" }
];

export const providerOptions: Array<{ value: ScrapeJobConfig["apiProvider"]; label: string }> = [
  { value: "openai", label: "OpenAI" },
  { value: "local", label: "Local only" },
  { value: "none", label: "No enrichment" }
];

export const paginationOptions: Array<{ value: ScrapeJobConfig["paginationMode"]; label: string }> = [
  { value: "auto", label: "Smart auto" },
  { value: "links-only", label: "Next links only" },
  { value: "load-more-first", label: "Load more first" }
];

export const pageRescrapeOptions: Array<{ value: ScrapeJobConfig["pageRescrapeMode"]; label: string }> = [
  { value: "revisit-known-pages", label: "Revisit known pages" },
  { value: "skip-known-pages", label: "Skip known pages" }
];

export const assetDeduplicationOptions: Array<{ value: ScrapeJobConfig["assetDeduplicationMode"]; label: string }> = [
  { value: "skip-same-content", label: "Skip same file content" },
  { value: "skip-seen-assets", label: "Skip previously seen asset links" },
  { value: "save-all", label: "Save every file again" }
];

export const scrapeModeOptions: Array<{
  value: ScrapeMode;
  label: string;
  description: string;
}> = [
  {
    value: "generic-web",
    label: "Generic web crawl",
    description: "Flexible settings for a normal site scrape."
  },
  {
    value: "tcdb-data-lake",
    label: "TCDB data lake",
    description: "Trading-card set family crawl with checklist, card, insert, and parallel handling."
  }
];

export const pageArtifactFilterOptions: Array<{ value: PageArtifactFilter; label: string }> = [
  { value: "all", label: "All pages" },
  { value: "with-summary", label: "Summaries" },
  { value: "with-screenshot", label: "Screenshots" }
];

export const assetArtifactFilterOptions: Array<{ value: AssetArtifactFilter; label: string }> = [
  { value: "all", label: "All assets" },
  { value: "images", label: "Images" },
  { value: "documents", label: "Docs" },
  { value: "audio", label: "Audio" },
  { value: "video", label: "Video" },
  { value: "enriched", label: "Extras" },
  { value: "saved-only", label: "Saved only" },
  { value: "failed-only", label: "Failed only" }
];

export const assetDisplayModeOptions: Array<{ value: AssetDisplayMode; label: string }> = [
  { value: "list", label: "List" },
  { value: "gallery", label: "Gallery" }
];

export const timelineFilterOptions: Array<{ value: TimelineFilter; label: string }> = [
  { value: "all", label: "All runs" },
  { value: "failed", label: "Failures" },
  { value: "new-media", label: "New media" },
  { value: "big-change", label: "Big changes" }
];

export const timelineSortOptions: Array<{ value: TimelineSort; label: string }> = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "largest-shift", label: "Biggest shift" }
];

const TIMELINE_PRESET_STORAGE_PREFIX = "ras-webscraper.timeline-presets.v1:";

export const scheduleExecutionOptions: Array<{
  value: ScheduleExecutionMode;
  label: string;
  description: string;
}> = [
  {
    value: "app-open",
    label: "App-open timer",
    description: "Runs while this desktop app stays open."
  },
  {
    value: "windows-task",
    label: "Windows background task",
    description: "Registers in Task Scheduler and runs while you are signed into Windows."
  }
];

const defaultContent: ContentSelection = {
  text: true,
  images: true,
  documents: true,
  audio: true,
  video: true
};

const defaultEnrichment: EnrichmentSelection = {
  ocrImages: false,
  transcribeAudio: false,
  transcribeVideo: false,
  generateVideoThumbnails: true,
  tagImages: false,
  summarizePages: false
};

const defaultOpenAiBudget: OpenAIBudgetSettings = {
  enabled: true,
  maxOcrCallsPerRun: 20,
  maxTagCallsPerRun: 12,
  maxSummaryCallsPerRun: 25,
  maxTranscriptionsPerRun: 10,
  maxSummaryChars: 4000,
  maxImageBytesMB: 4,
  maxAudioBytesMB: 25,
  maxVideoAudioBytesMB: 40
};

export const openAiBudgetPresets: Array<{
  id: "cheap" | "balanced" | "full-send";
  label: string;
  description: string;
  budget: OpenAIBudgetSettings;
}> = [
  {
    id: "cheap",
    label: "Cheap",
    description: "Small sample with tighter limits.",
    budget: {
      enabled: true,
      maxOcrCallsPerRun: 5,
      maxTagCallsPerRun: 3,
      maxSummaryCallsPerRun: 8,
      maxTranscriptionsPerRun: 2,
      maxSummaryChars: 2000,
      maxImageBytesMB: 2,
      maxAudioBytesMB: 10,
      maxVideoAudioBytesMB: 15
    }
  },
  {
    id: "balanced",
    label: "Balanced",
    description: "Good coverage without runaway spend.",
    budget: {
      enabled: true,
      maxOcrCallsPerRun: 20,
      maxTagCallsPerRun: 12,
      maxSummaryCallsPerRun: 25,
      maxTranscriptionsPerRun: 10,
      maxSummaryChars: 4000,
      maxImageBytesMB: 4,
      maxAudioBytesMB: 25,
      maxVideoAudioBytesMB: 40
    }
  },
  {
    id: "full-send",
    label: "Full-send",
    description: "Budget off. Process everything you selected.",
    budget: {
      enabled: false,
      maxOcrCallsPerRun: 200,
      maxTagCallsPerRun: 200,
      maxSummaryCallsPerRun: 200,
      maxTranscriptionsPerRun: 200,
      maxSummaryChars: 12000,
      maxImageBytesMB: 20,
      maxAudioBytesMB: 100,
      maxVideoAudioBytesMB: 200
    }
  }
];

export const defaultCounts: RunCounts = {
  pages: 0,
  assets: 0,
  images: 0,
  documents: 0,
  audio: 0,
  video: 0
};

export function inferScrapeMode(startUrl?: string): ScrapeMode {
  if (!startUrl?.trim()) {
    return "generic-web";
  }

  try {
    const parsed = new URL(startUrl);
    const path = parsed.pathname.toLowerCase();
    if (
      /\.?tcdb\.com$/i.test(parsed.hostname) &&
      (path.includes("/checklist.cfm") || path.includes("/viewset.cfm") || path.includes("/inserts.cfm"))
    ) {
      return "tcdb-data-lake";
    }
  } catch {
    // Ignore malformed values while typing.
  }

  return "generic-web";
}

export const defaultConfig: ScrapeJobConfig = {
  scrapeMode: "generic-web",
  startUrl: "https://example.com",
  allowedDomains: [],
  maxPages: 10,
  saveDirectory: "",
  contentTypes: defaultContent,
  respectRobots: true,
  avoidTrackers: true,
  captureScreenshots: true,
  crawlDelayMs: 1500,
  paginationMode: "auto",
  pageRescrapeMode: "skip-known-pages",
  assetDeduplicationMode: "skip-seen-assets",
  urlRules: { ...DEFAULT_URL_RULE_SETTINGS },
  maxScrollRounds: 6,
  maxLoadMoreClicks: 3,
  finishTcdbFamily: false,
  tcdbFamilyHardPageLimit: DEFAULT_TCDB_FAMILY_HARD_PAGE_LIMIT,
  loadMoreSelector: "",
  waitForSelector: "",
  apiProvider: "openai",
  useLocalFallbacks: true,
  cloudEnrichment: { ...DEFAULT_CLOUD_ENRICHMENT_SETTINGS },
  enrichment: defaultEnrichment,
  openAiBudget: defaultOpenAiBudget,
  sessionProfileId: ""
};

export function normalizeScrapeConfig(config: Partial<ScrapeJobConfig>): ScrapeJobConfig {
  const startUrl = config.startUrl ?? defaultConfig.startUrl;
  const scrapeMode = config.scrapeMode ?? inferScrapeMode(startUrl);
  return {
    ...defaultConfig,
    ...config,
    scrapeMode,
    allowedDomains: config.allowedDomains ?? defaultConfig.allowedDomains,
    urlRules: {
      ...DEFAULT_URL_RULE_SETTINGS,
      ...(config.urlRules ?? {})
    },
    contentTypes: {
      ...defaultConfig.contentTypes,
      ...(config.contentTypes ?? {})
    },
    enrichment: {
      ...defaultConfig.enrichment,
      ...(config.enrichment ?? {})
    },
    openAiBudget: {
      ...defaultConfig.openAiBudget,
      ...(config.openAiBudget ?? {})
    },
    cloudEnrichment: {
      ...defaultConfig.cloudEnrichment,
      ...(config.cloudEnrichment ?? {})
    },
    sessionProfileId: config.sessionProfileId ?? ""
  };
}

export function applyScrapeModeDefaults(mode: ScrapeMode, currentConfig: Partial<ScrapeJobConfig>): ScrapeJobConfig {
  const current = normalizeScrapeConfig(currentConfig);
  if (mode !== "tcdb-data-lake") {
    return {
      ...current,
      scrapeMode: mode
    };
  }

  return normalizeScrapeConfig({
    ...current,
    scrapeMode: "tcdb-data-lake",
    allowedDomains: current.allowedDomains.length > 0 ? current.allowedDomains : ["tcdb.com"],
    maxPages: Math.max(current.maxPages, 140),
    crawlDelayMs: Math.max(current.crawlDelayMs, 1400),
    paginationMode: "links-only",
    pageRescrapeMode: "skip-known-pages",
    assetDeduplicationMode: "skip-seen-assets",
    captureScreenshots: false,
    respectRobots: true,
    avoidTrackers: true,
    maxScrollRounds: Math.min(current.maxScrollRounds, 4),
    maxLoadMoreClicks: Math.min(current.maxLoadMoreClicks, 1),
    finishTcdbFamily: false,
    tcdbFamilyHardPageLimit: Math.max(current.maxPages, current.tcdbFamilyHardPageLimit),
    contentTypes: {
      text: true,
      images: true,
      documents: false,
      audio: false,
      video: false
    }
  });
}

export const starterPresets: StarterPreset[] = [
  {
    id: "books-smoke",
    label: "Books smoke",
    description: "Safe first pass for a public storefront with images and pagination.",
    config: {
      startUrl: "https://books.toscrape.com/",
      allowedDomains: ["books.toscrape.com"],
      maxPages: 3,
      crawlDelayMs: 1000,
      paginationMode: "auto",
      contentTypes: {
        text: true,
        images: true,
        documents: false,
        audio: false,
        video: false
      }
    }
  },
  {
    id: "news-smoke",
    label: "News feed",
    description: "Light text-first crawl for a link-heavy news or forum homepage.",
    config: {
      startUrl: "https://news.ycombinator.com/",
      allowedDomains: ["news.ycombinator.com"],
      maxPages: 2,
      crawlDelayMs: 1000,
      paginationMode: "links-only",
      contentTypes: {
        text: true,
        images: false,
        documents: false,
        audio: false,
        video: false
      }
    }
  },
  {
    id: "tcdb-cards",
    label: "TCDB cards",
    description: "Follow one TCDB set or checklist page into same-set card pages and card images.",
    config: {
      scrapeMode: "tcdb-data-lake",
      startUrl: "https://www.tcdb.com/Checklist.cfm/sid/506623/2025-Bowman",
      allowedDomains: ["tcdb.com"],
      maxPages: 140,
      crawlDelayMs: 1400,
      paginationMode: "links-only",
      pageRescrapeMode: "skip-known-pages",
      assetDeduplicationMode: "skip-seen-assets",
      captureScreenshots: false,
      contentTypes: {
        text: true,
        images: true,
        documents: false,
        audio: false,
        video: false
      }
    }
  },
  {
    id: "docs-smoke",
    label: "Docs and PDFs",
    description: "Small crawl tuned for a docs site or PDF repository.",
    config: {
      startUrl: "https://www.irs.gov/forms-instructions",
      allowedDomains: ["irs.gov"],
      maxPages: 2,
      crawlDelayMs: 1250,
      paginationMode: "links-only",
      contentTypes: {
        text: true,
        images: false,
        documents: true,
        audio: false,
        video: false
      }
    }
  }
];

export function formatTimestamp(value?: string): string {
  if (!value) {
    return "--";
  }
  return new Date(value).toLocaleString();
}

export function formatRunStatus(status: StoredRun["status"]): string {
  switch (status) {
    case "completed":
      return "Completed";
    case "failed":
      return "Needs attention";
    case "running":
      return "Running";
    case "stopped":
      return "Stopped";
    default:
      return "Idle";
  }
}

export function looksLikePlaceholderUrl(value: string): boolean {
  const trimmed = value.trim();
  return !trimmed || trimmed === defaultConfig.startUrl;
}

export function normalizePreviewableUrl(value?: string): string | null {
  if (!value?.trim()) {
    return null;
  }
  try {
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function extractMarkdownBullets(block: string): string[] {
  return block
    .split("\n")
    .map((line) => line.match(/^\s*-\s+(.*)$/)?.[1]?.trim() ?? null)
    .filter((line): line is string => Boolean(line));
}

export function buildReleaseNotesDigest(content: string | null): ReleaseNotesDigest {
  if (!content) {
    return { latestDate: null, highlights: [], remainingWork: [] };
  }

  const normalized = content.replace(/\r\n/g, "\n").trim();
  const lines = normalized.split("\n");
  const latestHeadingIndex = lines.findIndex((line) => line.startsWith("## "));
  if (latestHeadingIndex === -1) {
    return { latestDate: null, highlights: [], remainingWork: [] };
  }

  let latestSectionEnd = lines.length;
  for (let index = latestHeadingIndex + 1; index < lines.length; index += 1) {
    if (lines[index].startsWith("## ")) {
      latestSectionEnd = index;
      break;
    }
  }

  const latestDate = lines[latestHeadingIndex].replace(/^##\s+/, "").trim();
  const latestSection = lines.slice(latestHeadingIndex, latestSectionEnd).join("\n");
  const remainingWorkMatch = latestSection.match(/### Remaining work\s*([\s\S]*?)(?=\n### |\n## |$)/);
  const remainingWork = remainingWorkMatch ? extractMarkdownBullets(remainingWorkMatch[1]) : [];
  const highlightsSource = remainingWorkMatch ? latestSection.replace(remainingWorkMatch[0], "") : latestSection;
  const highlights = extractMarkdownBullets(highlightsSource).slice(0, 6);

  return { latestDate, highlights, remainingWork };
}

export function formatRunTrigger(trigger: StoredRun["trigger"]): string {
  switch (trigger) {
    case "scheduled":
      return "Scheduled";
    case "schedule-run-now":
      return "Run now";
    case "retry":
      return "Targeted retry";
    default:
      return "Manual";
  }
}

export function summarizeRunOutcome(run?: StoredRun): string {
  if (!run) {
    return "No runs yet.";
  }
  if (run.status === "failed") {
    return run.errorMessage ? `Failed: ${run.errorMessage}` : "Failed.";
  }
  if (run.status === "running") {
    return "Running now.";
  }
  if (run.status === "stopped") {
    return "Stopped.";
  }
  return `Completed with ${run.counts.pages} pages and ${run.counts.assets} assets.`;
}

export function manifestPathForRun(run: StoredRun): string {
  return `${run.rootOutputDir}\\metadata\\run-manifest.json`;
}

export function formatRunEndedAt(run: StoredRun): string {
  return run.endedAt ? formatTimestamp(run.endedAt) : "Still running";
}

export function formatRunDuration(run: StoredRun): string {
  const startedAtMs = new Date(run.startedAt).getTime();
  const endedAtMs = new Date(run.endedAt ?? Date.now()).getTime();
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs)) {
    return "--";
  }

  const totalSeconds = Math.max(0, Math.round((endedAtMs - startedAtMs) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

export function pickAssetVisualPath(asset: ScrapedAssetRecord): string | undefined {
  if (asset.type === "images" && asset.filePath) {
    return asset.filePath;
  }
  return asset.enrichment?.thumbnailPaths?.[0];
}

export function hasAssetExtras(asset: ScrapedAssetRecord): boolean {
  return Boolean(
    asset.enrichment?.transcriptPath ||
      asset.enrichment?.ocrPath ||
      asset.enrichment?.tagsPath ||
      asset.enrichment?.thumbnailPaths?.length
  );
}

export function formatFileSize(sizeBytes?: number): string {
  return sizeBytes ? `${Math.max(1, Math.round(sizeBytes / 1024))} KB` : "--";
}

export function pageMatchesQuery(page: ScrapedPageRecord, query: string): boolean {
  if (!query) {
    return true;
  }
  return `${page.title} ${page.url}`.toLowerCase().includes(query);
}

export function assetMatchesQuery(asset: ScrapedAssetRecord, query: string): boolean {
  if (!query) {
    return true;
  }
  return `${asset.url} ${asset.sourcePageUrl} ${asset.mimeType ?? ""} ${asset.reason ?? ""} ${asset.type}`
    .toLowerCase()
    .includes(query);
}

export function pageMatchesFilter(page: ScrapedPageRecord, filter: PageArtifactFilter): boolean {
  switch (filter) {
    case "with-summary":
      return Boolean(page.summaryFilePath);
    case "with-screenshot":
      return Boolean(page.screenshotPath);
    default:
      return true;
  }
}

export function assetMatchesFilter(asset: ScrapedAssetRecord, filter: AssetArtifactFilter): boolean {
  switch (filter) {
    case "images":
    case "documents":
    case "audio":
    case "video":
      return asset.type === filter;
    case "enriched":
      return hasAssetExtras(asset);
    case "saved-only":
      return asset.status === "saved";
    case "failed-only":
      return asset.status === "failed";
    default:
      return true;
  }
}

export function formatScheduleExecutionMode(mode?: ScheduleExecutionMode): string {
  return (mode ?? "app-open") === "windows-task" ? "Windows background task" : "App-open timer";
}

export function formatSignedDelta(value: number): string {
  if (value > 0) {
    return `+${value}`;
  }
  if (value < 0) {
    return `${value}`;
  }
  return "0";
}

export function formatScrapeMode(mode?: ScrapeMode): string {
  return scrapeModeOptions.find((option) => option.value === mode)?.label ?? mode ?? "Unknown";
}

export function formatApiProvider(value: ScrapeJobConfig["apiProvider"]): string {
  switch (value) {
    case "openai":
      return "OpenAI";
    case "local":
      return "Local only";
    default:
      return "No enrichment";
  }
}

export function formatEnabledItems(labels: string[]): string {
  return labels.length > 0 ? labels.join(", ") : "None selected";
}

export function formatAllowedDomains(domains: string[]): string {
  return domains.length > 0 ? domains.join(", ") : "Uses the start URL domain";
}

export function upsertRecentRun(runs: StoredRun[], nextRun: StoredRun): StoredRun[] {
  return [nextRun, ...runs.filter((run) => run.id !== nextRun.id)].slice(0, 25);
}

export function sortRunsByStartedAt(runs: StoredRun[], direction: "asc" | "desc" = "desc"): StoredRun[] {
  const multiplier = direction === "asc" ? 1 : -1;
  return [...runs].sort((a, b) => multiplier * (new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime()));
}

export function assetComparisonKey(asset: ScrapedAssetRecord): string {
  return `${asset.type}::${asset.url}`;
}

export function createTimelineSiteKey(run: StoredRun): string {
  return `${run.siteLabel}::${run.startUrl}`;
}

function timelinePresetStorageKey(siteKey: string): string {
  return `${TIMELINE_PRESET_STORAGE_PREFIX}${siteKey}`;
}

export function loadTimelinePresets(siteKey: string): TimelinePreset[] {
  if (typeof window === "undefined") {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(timelinePresetStorageKey(siteKey));
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw) as { presets?: TimelinePreset[] };
    return Array.isArray(parsed.presets) ? parsed.presets : [];
  } catch {
    return [];
  }
}

export function persistTimelinePresets(siteKey: string, presets: TimelinePreset[]): void {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.setItem(timelinePresetStorageKey(siteKey), JSON.stringify({ version: 1, presets }));
}

export function formatScheduleStatus(schedule: ScheduledJob): string {
  return schedule.enabled ? "Enabled" : "Paused";
}

export function createDefaultScheduleDraft(runConfig: ScrapeJobConfig): SaveSchedulePayload {
  return {
    name: "Morning scrape",
    enabled: true,
    frequency: "daily",
    executionMode: "app-open",
    runConfig,
    timeOfDay: "09:00",
    weekdays: [1, 2, 3, 4, 5]
  };
}

export function toScheduleSavePayload(schedule: ScheduledJob): SaveSchedulePayload {
  const normalized = withScheduleDefaults(schedule);
  return {
    id: normalized.id,
    name: normalized.name,
    enabled: normalized.enabled,
    frequency: normalized.frequency,
    executionMode: normalized.executionMode,
    runConfig: normalized.runConfig,
    intervalHours: normalized.intervalHours,
    timeOfDay: normalized.timeOfDay,
    weekdays: normalized.weekdays
  };
}

export function formatLogLevel(level: string): string {
  switch (level) {
    case "warn":
      return "Warning";
    case "error":
      return "Error";
    default:
      return "Info";
  }
}

export function formatAssetTypeLabel(type: ScrapedAssetRecord["type"]): string {
  switch (type) {
    case "images":
      return "Image";
    case "documents":
      return "Document";
    case "audio":
      return "Audio";
    case "video":
      return "Video";
    default:
      return type;
  }
}

export function tokensToUsd(tokens: number, usdPer1MTokens: number): number {
  return (tokens / 1_000_000) * usdPer1MTokens;
}

export function multiplyCostRange(range: CostRange, multiplier: number): CostRange {
  return {
    low: range.low * multiplier,
    high: range.high * multiplier
  };
}

export function sumCostRanges(...ranges: Array<CostRange | null>): CostRange {
  return ranges.reduce<CostRange>(
    (total, range) => ({
      low: total.low + (range?.low ?? 0),
      high: total.high + (range?.high ?? 0)
    }),
    { low: 0, high: 0 }
  );
}

function formatUsd(value: number): string {
  if (value <= 0) {
    return "$0.00";
  }
  if (value < 0.01) {
    return "<$0.01";
  }
  return `$${value.toFixed(2)}`;
}

export function formatUsdRange(range: CostRange | null): string {
  if (!range) {
    return "--";
  }
  if (Math.abs(range.high - range.low) < 0.005) {
    return formatUsd(range.high);
  }
  return `${formatUsd(range.low)}-${formatUsd(range.high)}`;
}

export const browserPreviewAPI: ScraperAPI = {
  pickSaveDirectory: async () => null,
  openExternalUrl: async () => false,
  getRunManifest: async () => null,
  getRunReportBundle: async () => ({
    files: [
      { id: "html", label: "Overview HTML", exists: false },
      { id: "media-html", label: "Media HTML", exists: false },
      { id: "markdown", label: "Markdown", exists: false },
      { id: "pages-csv", label: "Pages CSV", exists: false },
      { id: "assets-csv", label: "Assets CSV", exists: false },
      { id: "cards-csv", label: "Cards CSV", exists: false },
      { id: "cards-json", label: "Cards JSON", exists: false }
    ]
  }),
  openReleaseNotes: async () => false,
  readRunArtifact: async () => null,
  revealRunArtifact: async () => false,
  openRunArtifact: async () => false,
  getReleaseNotes: async () => ({
    content: "Release notes are visible in the desktop app. Open the desktop build to browse the latest progress log."
  }),
  exportRunReport: async () => ({ ok: false, error: "Browser preview only. Open the desktop app to export reports." }),
  runPreflight: async () => ({
    checkedAt: new Date().toISOString(),
    canStart: false,
    checks: [
      {
        id: "desktop-app",
        label: "Desktop app required",
        status: "error",
        summary: "Preflight checks require the desktop app because they inspect your local tools, saved session, and output folder."
      }
    ]
  }),
  startJob: async () => ({ ok: false, error: "Browser preview only. Open the desktop app to run scrapes." }),
  resumeJob: async () => ({ ok: false, error: "Browser preview only. Open the desktop app to resume scrapes." }),
  retryFailedRun: async () => ({ ok: false, error: "Browser preview only. Open the desktop app to retry failed targets." }),
  stopActiveJob: async () => false,
  getRunHistory: async ({ page, pageSize }) => ({ items: [], page, pageSize, total: 0 }),
  getRunHistoryRetention: async (): Promise<RunHistoryRetentionSettings> => ({ deleteMode: "history-only", vacuumAfterCleanup: false }),
  saveRunHistoryRetention: async (settings): Promise<RunHistoryRetentionSettings> => settings,
  applyRunHistoryRetention: async (): Promise<RunHistoryCleanupResult> => ({
    historyDeleted: 0,
    outputFoldersDeleted: 0,
    outputFoldersSkipped: 0,
    protectedRuns: 0,
    databaseVacuumed: false
  }),
  deleteRunHistory: async (): Promise<RunHistoryCleanupResult> => ({
    historyDeleted: 0,
    outputFoldersDeleted: 0,
    outputFoldersSkipped: 0,
    protectedRuns: 0,
    databaseVacuumed: false
  }),
  getRecentRuns: async () => [],
  listSessions: async () => [],
  openLoginSession: async () => {
    throw new Error("Login sessions are only available in the desktop app.");
  },
  checkSessionHealth: async () => {
    throw new Error("Session health checks are only available in the desktop app.");
  },
  closeLoginSession: async () => false,
  deleteSession: async () => false,
  getSessionWindowState: async () => ({ active: false }),
  listSchedules: async () => [],
  getScheduleHealth: async () => [],
  saveSchedule: async (schedule) => ({
    id: schedule.id ?? "preview-schedule",
    name: schedule.name,
    frequency: schedule.frequency,
    executionMode: schedule.executionMode,
    enabled: schedule.enabled,
    runConfig: schedule.runConfig,
    intervalHours: schedule.intervalHours,
    timeOfDay: schedule.timeOfDay,
    weekdays: schedule.weekdays,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }),
  deleteSchedule: async () => false,
  runScheduleNow: async () => ({ ok: false, error: "Browser preview only. Open the desktop app to run jobs." }),
  onScrapeEvent: () => () => undefined
};

export class AppErrorBoundary extends Component<{ children: ReactNode }, { errorMessage: string | null }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { errorMessage: null };
  }

  static getDerivedStateFromError(error: Error): { errorMessage: string } {
    return { errorMessage: error.message || "The renderer hit an unexpected error." };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Renderer crashed", error, errorInfo);
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <div className="fatal-error-screen">
          <section className="section-block fatal-error-card">
            <div className="section-heading">
              <h2>Renderer needs attention</h2>
              <span>Recovered</span>
            </div>
            <p className="section-note">
              The app caught a render failure before it could blank the whole window. Restart after the fix lands, or keep
              this panel open while logs are inspected.
            </p>
            <pre className="release-notes-preview">{this.state.errorMessage}</pre>
          </section>
        </div>
      );
    }

    return this.props.children;
  }
}
