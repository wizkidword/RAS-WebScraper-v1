export type ContentType = "text" | "images" | "documents" | "audio" | "video";
export type PaginationMode = "auto" | "links-only" | "load-more-first";
export type ApiProvider = "openai" | "local" | "none";
export type ScheduleFrequency = "hourly" | "daily" | "weekly";
export type ScheduleExecutionMode = "app-open" | "windows-task";
export type PageRescrapeMode = "revisit-known-pages" | "skip-known-pages";
export type AssetDeduplicationMode = "skip-seen-assets" | "skip-same-content" | "save-all";
export type BrowserDisplayMode = "separate-window" | "embedded-preview";
export type ScrapeMode = "generic-web" | "tcdb-data-lake";
export type TcdbChildSetBucket = "inserts" | "parallels" | "related";
export type TcdbSetProgressStatus = "pending" | "in-progress" | "complete";

export type RunStatus = "idle" | "running" | "completed" | "failed" | "stopped";
export type RunTrigger = "manual" | "scheduled" | "schedule-run-now";

export type LogLevel = "info" | "warn" | "error";
export type StructuredFieldValue = string | number | boolean | null | string[];

export interface ContentSelection {
  text: boolean;
  images: boolean;
  documents: boolean;
  audio: boolean;
  video: boolean;
}

export interface EnrichmentSelection {
  ocrImages: boolean;
  transcribeAudio: boolean;
  transcribeVideo: boolean;
  generateVideoThumbnails: boolean;
  tagImages: boolean;
  summarizePages: boolean;
}

export interface OpenAIBudgetSettings {
  enabled: boolean;
  maxOcrCallsPerRun: number;
  maxTagCallsPerRun: number;
  maxSummaryCallsPerRun: number;
  maxTranscriptionsPerRun: number;
  maxSummaryChars: number;
  maxImageBytesMB: number;
  maxAudioBytesMB: number;
  maxVideoAudioBytesMB: number;
}

export interface ScrapeJobConfig {
  scrapeMode: ScrapeMode;
  startUrl: string;
  allowedDomains: string[];
  maxPages: number;
  saveDirectory: string;
  contentTypes: ContentSelection;
  respectRobots: boolean;
  avoidTrackers: boolean;
  captureScreenshots: boolean;
  browserDisplayMode: BrowserDisplayMode;
  crawlDelayMs: number;
  paginationMode: PaginationMode;
  pageRescrapeMode: PageRescrapeMode;
  assetDeduplicationMode: AssetDeduplicationMode;
  maxScrollRounds: number;
  maxLoadMoreClicks: number;
  waitForSelector?: string;
  apiProvider: ApiProvider;
  useLocalFallbacks: boolean;
  enrichment: EnrichmentSelection;
  openAiBudget: OpenAIBudgetSettings;
  sessionProfileId?: string;
}

export interface SessionProfile {
  id: string;
  name: string;
  profileDir: string;
  loginUrl?: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

export interface LoginSessionRequest {
  name: string;
  loginUrl: string;
  existingProfileId?: string;
}

export interface SessionWindowState {
  active: boolean;
  profileId?: string;
}

export interface ScheduledJob {
  id: string;
  name: string;
  frequency: ScheduleFrequency;
  executionMode?: ScheduleExecutionMode;
  enabled: boolean;
  runConfig: ScrapeJobConfig;
  intervalHours?: number;
  timeOfDay?: string;
  weekdays?: number[];
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  nextRunAt?: string;
}

export interface ScrapedPageRecord {
  id: string;
  runId: string;
  url: string;
  title: string;
  textFilePath: string;
  metadataFilePath: string;
  screenshotPath?: string;
  textLength: number;
  extractedAt: string;
  counts: Record<ContentType, number>;
  summaryFilePath?: string;
  structuredData?: Record<string, StructuredFieldValue>;
}

export interface ScrapedAssetRecord {
  id: string;
  runId: string;
  type: Exclude<ContentType, "text">;
  url: string;
  sourcePageUrl: string;
  filePath?: string;
  mimeType?: string;
  sizeBytes?: number;
  sha256?: string;
  status: "saved" | "skipped" | "failed" | "discovered";
  reason?: string;
  discoveredAt: string;
  enrichment?: {
    transcriptPath?: string;
    ocrPath?: string;
    tagsPath?: string;
    thumbnailPaths?: string[];
  };
  enrichmentProvider?: "openai" | "local";
}

export interface RunCounts {
  pages: number;
  assets: number;
  images: number;
  documents: number;
  audio: number;
  video: number;
}

export interface StoredRun {
  id: string;
  siteLabel: string;
  startUrl: string;
  rootOutputDir: string;
  trigger: RunTrigger;
  scheduleId?: string;
  scheduleName?: string;
  startedAt: string;
  endedAt?: string;
  status: RunStatus;
  errorMessage?: string;
  counts: RunCounts;
}

export interface RunManifest {
  run: StoredRun;
  config: ScrapeJobConfig;
  pages: ScrapedPageRecord[];
  assets: ScrapedAssetRecord[];
  tcdbSummary?: TcdbRunSummary;
}

export interface TcdbBucketBreakdown {
  inserts: number;
  parallels: number;
  related: number;
}

export interface TcdbRunSummary {
  parentSetLabel: string;
  parentSetSid?: string;
  childSetsFound: number;
  childSetsCompleted: number;
  childSetsPending: number;
  cardsCompleted: number;
  cardsSkippedKnown: number;
  cardsCovered: number;
  expectedCards?: number | null;
  cardsOutstanding?: number | null;
  foundByBucket: TcdbBucketBreakdown;
  completedByBucket: TcdbBucketBreakdown;
  pendingSetLabels: string[];
}

export interface TcdbSetProgressEntry {
  sid: string;
  label: string;
  bucket: TcdbChildSetBucket;
  status: TcdbSetProgressStatus;
  cardsCompleted: number;
  cardsSkippedKnown: number;
  cardsCovered: number;
  expectedCards?: number | null;
  cardsOutstanding?: number | null;
}

export interface TcdbLiveProgress {
  activeSetLabel?: string;
  activeBucket?: "base" | "inserts" | "parallels" | "related";
  queueSize: number;
  summary: TcdbRunSummary;
  childSets: TcdbSetProgressEntry[];
}

export interface ScrapeProgress {
  runId: string;
  currentUrl: string;
  queued: number;
  visited: number;
  pageTarget: number;
  counts: RunCounts;
  tcdb?: TcdbLiveProgress;
}

export type ScrapeEvent =
  | { type: "run-started"; run: StoredRun }
  | { type: "log"; runId: string; level: LogLevel; message: string; timestamp: string }
  | { type: "progress"; progress: ScrapeProgress }
  | { type: "page-scraped"; page: ScrapedPageRecord }
  | { type: "asset-saved"; asset: ScrapedAssetRecord }
  | { type: "run-complete"; run: StoredRun }
  | { type: "run-error"; runId: string; message: string }
  | { type: "run-stopped"; run: StoredRun }
  | { type: "schedule-updated"; schedules: ScheduledJob[] }
  | { type: "session-updated"; sessions: SessionProfile[]; sessionWindow: SessionWindowState };

export interface StartJobResult {
  ok: boolean;
  runId?: string;
  error?: string;
}

export interface RunReportExportResult {
  ok: boolean;
  markdownPath?: string;
  htmlPath?: string;
  mediaHtmlPath?: string;
  pagesCsvPath?: string;
  assetsCsvPath?: string;
  cardsCsvPath?: string;
  cardsJsonPath?: string;
  error?: string;
}

export interface RunReportFile {
  id: "html" | "media-html" | "markdown" | "pages-csv" | "assets-csv" | "cards-csv" | "cards-json";
  label: string;
  path: string;
  exists: boolean;
  updatedAt?: string;
}

export interface RunReportBundle {
  metadataDir: string;
  files: RunReportFile[];
}

export interface ReleaseNotesDocument {
  path: string | null;
  content: string | null;
}

export interface ScraperAPI {
  pickSaveDirectory: () => Promise<string | null>;
  openPath: (targetPath: string) => Promise<boolean>;
  openExternalUrl: (targetUrl: string) => Promise<boolean>;
  getRunManifest: (rootOutputDir: string) => Promise<RunManifest | null>;
  getRunReportBundle: (rootOutputDir: string) => Promise<RunReportBundle>;
  getReleaseNotes: () => Promise<ReleaseNotesDocument>;
  readTextSnippet: (targetPath: string, maxChars?: number) => Promise<string | null>;
  exportRunReport: (rootOutputDir: string) => Promise<RunReportExportResult>;
  startJob: (config: ScrapeJobConfig) => Promise<StartJobResult>;
  stopActiveJob: () => Promise<boolean>;
  getRecentRuns: () => Promise<StoredRun[]>;
  listSessions: () => Promise<SessionProfile[]>;
  openLoginSession: (request: LoginSessionRequest) => Promise<SessionProfile>;
  closeLoginSession: () => Promise<boolean>;
  deleteSession: (profileId: string) => Promise<boolean>;
  getSessionWindowState: () => Promise<SessionWindowState>;
  listSchedules: () => Promise<ScheduledJob[]>;
  saveSchedule: (schedule: Omit<ScheduledJob, "id" | "createdAt" | "updatedAt" | "lastRunAt" | "nextRunAt"> & { id?: string }) => Promise<ScheduledJob>;
  deleteSchedule: (scheduleId: string) => Promise<boolean>;
  runScheduleNow: (scheduleId: string) => Promise<StartJobResult>;
  onScrapeEvent: (listener: (event: ScrapeEvent) => void) => () => void;
}
