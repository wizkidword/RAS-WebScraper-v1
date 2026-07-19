export type ContentType = "text" | "images" | "documents" | "audio" | "video";
export type PaginationMode = "auto" | "links-only" | "load-more-first";
export type ApiProvider = "openai" | "local" | "none";
export type CloudRedactionPattern = "email-address" | "phone-number" | "payment-card";
export type PricingEstimateStatus = "current" | "stale" | "unavailable";
export type ScheduleFrequency = "hourly" | "daily" | "weekly";
export type ScheduleExecutionMode = "app-open" | "windows-task";
export type ScheduleAttemptSource = "ui" | "windows-task";
export type ScheduleAttemptStatus = "running" | "completed" | "failed" | "cancelled" | "rejected";
export type PageRescrapeMode = "revisit-known-pages" | "skip-known-pages";
export type AssetDeduplicationMode = "skip-seen-assets" | "skip-same-content" | "save-all";
export type ScrapeMode = "generic-web" | "tcdb-data-lake";
export type TcdbChildSetBucket = "inserts" | "parallels" | "related";
export type TcdbSetProgressStatus = "pending" | "in-progress" | "complete";

export type RunStatus = "idle" | "running" | "completed" | "failed" | "stopped";
export type RunTrigger = "manual" | "scheduled" | "schedule-run-now" | "retry";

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

/** Controls the limited circumstances in which saved content may be sent to a cloud enrichment provider. */
export interface CloudEnrichmentSettings {
  /** Explicit user acknowledgement that selected content may leave this device. */
  allowCloudEnrichment: boolean;
  /** Optional exact source-origin restriction, such as https://portal.example.com. */
  allowedOrigins: string[];
  /** Redact every URL query-value in textual cloud payloads; sensitive names are always redacted. */
  redactAllQueryParameters: boolean;
  /** Optional built-in patterns applied to textual cloud payloads. */
  redactionPatterns: CloudRedactionPattern[];
}

/**
 * Optional user-raised ceilings. Values are still bounded by the main-process
 * hard limits in `run-limits.ts`; disabling a cost budget never disables them.
 */
export interface RunLimitOverrides {
  maxQueueSize?: number;
  maxRunDurationMs?: number;
  maxRedirects?: number;
  maxExtractedTextCharsPerPage?: number;
  maxLinksPerPage?: number;
  maxAssetCandidatesPerPage?: number;
  maxAssetsSavedPerRun?: number;
  maxBytesPerAsset?: number;
  maxTotalOutputBytes?: number;
  maxScreenshotPixels?: number;
  maxScreenshotBytes?: number;
  maxDomExtractionDurationMs?: number;
  maxEnrichmentCalls?: number;
  maxEnrichmentInputBytes?: number;
  maxEnrichmentRequestBytes?: number;
  maxEnrichmentResponseBytes?: number;
  maxEnrichmentRequestDurationMs?: number;
  maxChildProcessRuntimeMs?: number;
  maxChildProcessOutputBytes?: number;
}

/** Advanced, page-only URL selection and query-normalization rules. */
export interface UrlRuleSettings {
  includePathPrefixes: string[];
  excludePathPrefixes: string[];
  includeRegex: string[];
  excludeRegex: string[];
  /** When present, only matching parameter names are kept. Supports exact names and a terminal `*` wildcard. */
  retainQueryParameters: string[];
  /** Matching parameter names are removed after retention is applied. Supports exact names and a terminal `*` wildcard. */
  removeQueryParameters: string[];
}

export interface UrlRuleSkipSummary {
  rule: string;
  count: number;
  samples: string[];
}

export interface UrlRuleRunSummary {
  skipped: UrlRuleSkipSummary[];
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
  crawlDelayMs: number;
  paginationMode: PaginationMode;
  pageRescrapeMode: PageRescrapeMode;
  assetDeduplicationMode: AssetDeduplicationMode;
  /** Omitted only by old persisted runs; an omitted value means no additional URL filtering. */
  urlRules?: UrlRuleSettings;
  maxScrollRounds: number;
  maxLoadMoreClicks: number;
  /** Continue beyond the normal page limit only to finish an eligible TCDB set family. */
  finishTcdbFamily: boolean;
  /** Absolute total-page cap when TCDB family completion is enabled. */
  tcdbFamilyHardPageLimit: number;
  /** Explicit opt-in selector for a harmless dynamic "load more" control. */
  loadMoreSelector?: string;
  waitForSelector?: string;
  apiProvider: ApiProvider;
  useLocalFallbacks: boolean;
  cloudEnrichment: CloudEnrichmentSettings;
  enrichment: EnrichmentSelection;
  openAiBudget: OpenAIBudgetSettings;
  runLimits?: RunLimitOverrides;
  sessionProfileId?: string;
}

/** A non-secret, user-facing result from checking whether a scrape can start safely. */
export type PreflightCheckStatus = "pass" | "warning" | "error";

export interface PreflightCheck {
  id: string;
  label: string;
  status: PreflightCheckStatus;
  summary: string;
  detail?: string;
}

export interface ScrapePreflightReport {
  checkedAt: string;
  /** False only when a problem would prevent the run from starting safely. */
  canStart: boolean;
  checks: PreflightCheck[];
}

export interface SessionProfile {
  id: string;
  name: string;
  profileDir: string;
  loginUrl?: string;
  /** The safe, user-configured destination used to confirm this profile is still signed in. */
  healthCheck?: SessionHealthCheck;
  health?: SessionHealthState;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

export type SessionHealthStatus = "healthy" | "expired" | "unknown";

export interface SessionHealthCheck {
  url: string;
  /** A same-origin path to expect after navigation. Query values are intentionally ignored. */
  expectedUrl?: string;
  /** Optional CSS selector that must be present on the authenticated page. */
  expectedSelector?: string;
}

/** Stored without cookies, page contents, query values, or error stacks. */
export interface SessionHealthState {
  status: SessionHealthStatus;
  checkedAt?: string;
  message?: string;
}

export interface LoginSessionRequest {
  name: string;
  loginUrl: string;
  healthCheckUrl?: string;
  expectedHealthUrl?: string;
  expectedHealthSelector?: string;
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
  lastSuccessfulRunAt?: string;
  lastFailureAt?: string;
  lastFailureReason?: string;
  nextRunAt?: string;
  lastAttempt?: ScheduleAttempt;
  retryState?: ScheduleRetryState;
}

export interface ScheduleAttempt {
  source: ScheduleAttemptSource;
  status: ScheduleAttemptStatus;
  startedAt: string;
  runId?: string;
  completedAt?: string;
  failureReason?: string;
}

export interface ScheduleRetryState {
  consecutiveFailures: number;
  nextRetryAt?: string;
}

export type WindowsTaskHealthStatus = "not-required" | "registered" | "missing" | "stale-launch-path" | "unavailable" | "unknown";

export interface WindowsTaskHealth {
  status: WindowsTaskHealthStatus;
  summary: string;
  taskState?: string;
}

export type ScheduleSessionHealthStatus = "not-required" | "healthy" | "expired" | "unknown" | "missing";

export interface ScheduleHealthReport {
  scheduleId: string;
  activeRunId?: string;
  windowsTask: WindowsTaskHealth;
  session: {
    status: ScheduleSessionHealthStatus;
    summary: string;
    profileName?: string;
  };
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
  enrichmentProvenance?: EnrichmentProvenance[];
  structuredData?: Record<string, StructuredFieldValue>;
  /** Present for pages saved by the provenance-aware crawler; absent only in older manifests. */
  identity?: PageIdentityRecord;
}

export type RobotsDecision = "allowed" | "not-checked" | "unavailable";

export interface PageIdentityRecord {
  requestedUrl: string;
  /** Observed navigation endpoints. `redirectCount` records how many browser redirects occurred. */
  redirectChain: string[];
  finalUrl: string;
  declaredCanonicalUrl?: string;
  normalizedUrlKey: string;
  retrievedAt: string;
  navigationStatus: "loaded";
  httpStatus?: number;
  redirectCount?: number;
  contentSha256: string;
  normalizedTextSha256: string;
  /** SHA-256 of the ordered, whitespace-normalized document headings. */
  headingsSha256?: string;
  outputPaths: {
    text: string;
    metadata: string;
    screenshot?: string;
  };
  robotsDecision: RobotsDecision;
  sessionProfileId?: string;
}

export type EnrichmentOperation =
  | "image-ocr"
  | "image-tags"
  | "audio-transcription"
  | "video-transcription"
  | "page-summary"
  | "video-thumbnail";

export type EnrichmentOutcome = "completed" | "failed" | "cancelled" | "skipped";

export interface EnrichmentUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

/** Immutable audit data for one enrichment attempt; never includes secrets or source content. */
export interface EnrichmentProvenance {
  operation: EnrichmentOperation;
  requestedProvider: ApiProvider;
  actualProvider?: Exclude<ApiProvider, "none">;
  tool?: string;
  toolVersion?: string;
  model?: string;
  inputSha256?: string;
  startedAt: string;
  completedAt: string;
  outcome: EnrichmentOutcome;
  fallbackReason?: string;
  estimatedCostUsd?: number;
  pricingStatus?: PricingEstimateStatus;
  pricingVerifiedOn?: string;
  pricingAgeDays?: number;
  actualUsage?: EnrichmentUsage;
  actualCostUsd?: number;
  outputPath?: string;
  failureReason?: string;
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
    provenance?: EnrichmentProvenance[];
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
  /** Present when this run retries failed targets from an earlier run. */
  retryOfRunId?: string;
  startedAt: string;
  endedAt?: string;
  status: RunStatus;
  errorMessage?: string;
  counts: RunCounts;
}

/** A single page of persisted run history, ordered newest first. */
export interface RunHistoryPage {
  items: StoredRun[];
  page: number;
  pageSize: number;
  total: number;
}

export type RunHistoryDeleteMode = "history-only" | "history-and-output";

/**
 * Persisted local retention preferences. An omitted count or age means that
 * limit is disabled; both limits may be used together.
 */
export interface RunHistoryRetentionSettings {
  maxRunCount?: number;
  maxAgeDays?: number;
  deleteMode: RunHistoryDeleteMode;
  vacuumAfterCleanup: boolean;
}

/** Result details intentionally avoid exposing local filesystem paths to the renderer. */
export interface RunHistoryCleanupResult {
  historyDeleted: number;
  outputFoldersDeleted: number;
  outputFoldersSkipped: number;
  protectedRuns: number;
  databaseVacuumed: boolean;
}

export interface RunManifest {
  run: StoredRun;
  config: ScrapeJobConfig;
  pages: ScrapedPageRecord[];
  assets: ScrapedAssetRecord[];
  /** Durable, actionable failures captured while this run was processing individual targets. */
  failures?: import("./crawl-failures").CrawlFailureRecord[];
  failureSummary?: import("./crawl-failures").CrawlFailureSummary;
  /** Present when this completed run could be compared against a prior completed crawl of the same site. */
  changeSummary?: CrawlChangeSummary;
  urlRuleSummary?: UrlRuleRunSummary;
  tcdbSummary?: TcdbRunSummary;
  resourceLimits?: RunResourceLimitSummary;
}

export type CrawlPageChangeReason =
  | "text-changed"
  | "title-changed"
  | "headings-changed"
  | "status-changed"
  | "redirect-changed"
  | "asset-set-changed"
  | "content-changed";

export type CrawlAssetChangeReason = "content-changed" | "status-changed";

export interface CrawlChangeSummary {
  /** The completed run used as the comparison baseline. */
  baselineRunId: string;
  /** False when the current crawl intentionally skipped known pages or ended before the queue was drained. */
  removalsChecked: boolean;
  pages: {
    added: number;
    removed: number;
    changed: number;
  };
  assets: {
    added: number;
    removed: number;
    changed: number;
  };
  /** A compact, human-readable sample of the detected changes. */
  highlights: CrawlChangeHighlight[];
}

export interface CrawlChangeHighlight {
  category: "page" | "asset";
  kind: "added" | "removed" | "changed";
  url: string;
  label: string;
  reasons?: Array<CrawlPageChangeReason | CrawlAssetChangeReason>;
}

export interface RunResourceLimitHit {
  limit: string;
  action: "truncated" | "skipped" | "stopped";
  count: number;
  samples: string[];
}

export interface RunResourceLimitSummary {
  outputBytes: number;
  maxOutputBytes: number;
  hits: RunResourceLimitHit[];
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
  urlRuleSummary?: UrlRuleRunSummary;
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
  generatedArtifactIds?: RunReportFile["id"][];
  error?: string;
}

export interface RunReportFile {
  id: "html" | "media-html" | "markdown" | "pages-csv" | "assets-csv" | "cards-csv" | "cards-json";
  label: string;
  exists: boolean;
  updatedAt?: string;
}

export interface RunReportBundle {
  files: RunReportFile[];
}

export interface ReleaseNotesDocument {
  content: string | null;
}

export interface ScraperAPI {
  pickSaveDirectory: () => Promise<string | null>;
  openExternalUrl: (targetUrl: string) => Promise<boolean>;
  getRunManifest: (runId: string) => Promise<RunManifest | null>;
  getRunReportBundle: (runId: string) => Promise<RunReportBundle>;
  getReleaseNotes: () => Promise<ReleaseNotesDocument>;
  openReleaseNotes: () => Promise<boolean>;
  readRunArtifact: (runId: string, artifactId: string, maxChars?: number) => Promise<string | null>;
  revealRunArtifact: (runId: string, artifactId: string) => Promise<boolean>;
  openRunArtifact: (runId: string, artifactId: string) => Promise<boolean>;
  exportRunReport: (runId: string) => Promise<RunReportExportResult>;
  runPreflight: (config: ScrapeJobConfig) => Promise<ScrapePreflightReport>;
  startJob: (config: ScrapeJobConfig) => Promise<StartJobResult>;
  resumeJob: (runId: string) => Promise<StartJobResult>;
  retryFailedRun: (runId: string) => Promise<StartJobResult>;
  stopActiveJob: () => Promise<boolean>;
  getRunHistory: (request: { page: number; pageSize: number }) => Promise<RunHistoryPage>;
  getRunHistoryRetention: () => Promise<RunHistoryRetentionSettings>;
  saveRunHistoryRetention: (settings: RunHistoryRetentionSettings) => Promise<RunHistoryRetentionSettings>;
  applyRunHistoryRetention: () => Promise<RunHistoryCleanupResult>;
  deleteRunHistory: (runId: string, mode: RunHistoryDeleteMode, vacuumAfterCleanup?: boolean) => Promise<RunHistoryCleanupResult>;
  getRecentRuns: () => Promise<StoredRun[]>;
  listSessions: () => Promise<SessionProfile[]>;
  openLoginSession: (request: LoginSessionRequest) => Promise<SessionProfile>;
  checkSessionHealth: (profileId: string) => Promise<SessionProfile>;
  closeLoginSession: () => Promise<boolean>;
  deleteSession: (profileId: string) => Promise<boolean>;
  getSessionWindowState: () => Promise<SessionWindowState>;
  listSchedules: () => Promise<ScheduledJob[]>;
  getScheduleHealth: () => Promise<ScheduleHealthReport[]>;
  saveSchedule: (schedule: Omit<ScheduledJob, "id" | "createdAt" | "updatedAt" | "lastRunAt" | "lastSuccessfulRunAt" | "lastFailureAt" | "lastFailureReason" | "nextRunAt" | "lastAttempt" | "retryState"> & { id?: string }) => Promise<ScheduledJob>;
  deleteSchedule: (scheduleId: string) => Promise<boolean>;
  runScheduleNow: (scheduleId: string) => Promise<StartJobResult>;
  onScrapeEvent: (listener: (event: ScrapeEvent) => void) => () => void;
}
