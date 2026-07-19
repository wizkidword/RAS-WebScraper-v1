import type {
  CloudEnrichmentSettings,
  CloudRedactionPattern,
  LoginSessionRequest,
  RunHistoryDeleteMode,
  RunHistoryRetentionSettings,
  ScheduledJob,
  ScrapeJobConfig
} from "../../shared/types";
import { isRunArtifactId } from "../../shared/run-artifacts";
import { MAX_TCDB_FAMILY_HARD_PAGE_LIMIT } from "../../shared/tcdb-family-policy";
import { CLOUD_REDACTION_PATTERN_OPTIONS, normalizeCloudEnrichmentOrigin } from "../../shared/cloud-enrichment-privacy";
import { validateUrlRuleSettings } from "../../shared/url-rules";
import { isHttpUrl, normalizeHostname } from "../security/input-policy";
import { validateRunLimitOverrides } from "../services/run-limits";

const MAX_ID_LENGTH = 128;
const MAX_TEXT_LENGTH = 6000;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;

export class IpcValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IpcValidationError";
  }
}

function fail(message: string): never {
  throw new IpcValidationError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  return isRecord(value) ? value : fail(`${label} is invalid.`);
}

function requireBoolean(value: unknown, label: string): boolean {
  return typeof value === "boolean" ? value : fail(`${label} is invalid.`);
}

function requireString(value: unknown, label: string, maxLength = MAX_TEXT_LENGTH): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || value.includes("\0")) {
    fail(`${label} is invalid.`);
  }
  return value.trim();
}

function optionalString(value: unknown, label: string, maxLength = MAX_TEXT_LENGTH): string | undefined {
  if (value == null || value === "") {
    return undefined;
  }
  return requireString(value, label, maxLength);
}

function requireInteger(value: unknown, label: string, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || !Number.isFinite(value) || value < minimum || value > maximum) {
    fail(`${label} is invalid.`);
  }
  return value;
}

function requireEnum<const T extends string>(value: unknown, label: string, values: readonly T[]): T {
  return typeof value === "string" && values.includes(value as T) ? (value as T) : fail(`${label} is invalid.`);
}

export function requireIdentifier(value: unknown, label = "Identifier"): string {
  if (typeof value !== "string" || value.length > MAX_ID_LENGTH || !ID_PATTERN.test(value)) {
    fail(`${label} is invalid.`);
  }
  return value;
}

export function requireRunArtifactId(value: unknown): string {
  if (typeof value !== "string" || value.length > 300 || !isRunArtifactId(value)) {
    fail("Artifact identifier is invalid.");
  }
  return value;
}

export function requireSnippetLength(value: unknown): number {
  return value == null ? 1400 : requireInteger(value, "Snippet length", 200, 6000);
}

export function validateRunHistoryPage(value: unknown): { page: number; pageSize: number } {
  const request = requireRecord(value, "Run history page");
  return {
    page: requireInteger(request.page, "Run history page", 1, 100_000),
    pageSize: requireInteger(request.pageSize, "Run history page size", 5, 100)
  };
}

export function validateRunHistoryRetention(value: unknown): RunHistoryRetentionSettings {
  const settings = requireRecord(value, "Run history retention settings");
  const optionalPositiveInteger = (entry: unknown, label: string, maximum: number): number | undefined =>
    entry == null ? undefined : requireInteger(entry, label, 1, maximum);
  return {
    maxRunCount: optionalPositiveInteger(settings.maxRunCount, "Run history count", 100_000),
    maxAgeDays: optionalPositiveInteger(settings.maxAgeDays, "Run history age", 36_500),
    deleteMode: requireEnum<RunHistoryDeleteMode>(settings.deleteMode, "Run history delete mode", ["history-only", "history-and-output"]),
    vacuumAfterCleanup: requireBoolean(settings.vacuumAfterCleanup, "Run history vacuum setting")
  };
}

export function validateRunHistoryDeleteMode(value: unknown): RunHistoryDeleteMode {
  return requireEnum<RunHistoryDeleteMode>(value, "Run history delete mode", ["history-only", "history-and-output"]);
}

export function validateOptionalBoolean(value: unknown, label: string): boolean {
  return value == null ? false : requireBoolean(value, label);
}

export function requireSafeExternalUrl(value: unknown): string {
  const url = requireString(value, "URL", 2048);
  return isHttpUrl(url) ? new URL(url).toString() : fail("URL is invalid.");
}

function parseDomainList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 100) {
    fail("Allowed domains are invalid.");
  }
  return value.map((domain) => {
    const normalized = normalizeHostname(requireString(domain, "Allowed domain", 253));
    return normalized ?? fail("Allowed domains are invalid.");
  });
}

function parseFlags(value: unknown, label: string, keys: readonly string[]): Record<string, boolean> {
  const record = requireRecord(value, label);
  const actualKeys = Object.keys(record);
  if (actualKeys.length !== keys.length || actualKeys.some((key) => !keys.includes(key))) {
    fail(`${label} is invalid.`);
  }
  return Object.fromEntries(keys.map((key) => [key, requireBoolean(record[key], label)]));
}

function parseCloudEnrichmentSettings(value: unknown): CloudEnrichmentSettings {
  const settings = requireRecord(value, "Cloud enrichment privacy settings");
  if (!Array.isArray(settings.allowedOrigins) || settings.allowedOrigins.length > 50) {
    fail("Cloud enrichment origins are invalid.");
  }
  const allowedOrigins = [...new Set(settings.allowedOrigins.map((entry) => {
    const origin = typeof entry === "string" ? normalizeCloudEnrichmentOrigin(entry) : undefined;
    return origin ?? fail("Cloud enrichment origins are invalid.");
  }))];
  if (!Array.isArray(settings.redactionPatterns) || settings.redactionPatterns.length > CLOUD_REDACTION_PATTERN_OPTIONS.length) {
    fail("Cloud enrichment redaction patterns are invalid.");
  }
  const supportedPatterns = CLOUD_REDACTION_PATTERN_OPTIONS.map((pattern) => pattern.value);
  const redactionPatterns = settings.redactionPatterns.map((pattern) =>
    requireEnum(pattern, "Cloud enrichment redaction patterns", supportedPatterns)
  ) as CloudRedactionPattern[];
  if (new Set(redactionPatterns).size !== redactionPatterns.length) {
    fail("Cloud enrichment redaction patterns are invalid.");
  }
  return {
    allowCloudEnrichment: requireBoolean(settings.allowCloudEnrichment, "Cloud enrichment consent"),
    allowedOrigins,
    redactAllQueryParameters: requireBoolean(settings.redactAllQueryParameters, "Cloud query redaction setting"),
    redactionPatterns
  };
}

export function validateScrapeJobConfig(value: unknown): ScrapeJobConfig {
  const config = requireRecord(value, "Scrape configuration");
  const startUrl = requireSafeExternalUrl(config.startUrl);
  const allowedDomains = parseDomainList(config.allowedDomains);
  const contentTypes = parseFlags(config.contentTypes, "Content selection", ["text", "images", "documents", "audio", "video"]);
  const enrichment = parseFlags(config.enrichment, "Enrichment selection", ["ocrImages", "transcribeAudio", "transcribeVideo", "generateVideoThumbnails", "tagImages", "summarizePages"]);
  const openAiBudget = requireRecord(config.openAiBudget, "OpenAI budget");
  const cloudEnrichment = parseCloudEnrichmentSettings(config.cloudEnrichment);
  let urlRules;
  try {
    urlRules = validateUrlRuleSettings(config.urlRules);
  } catch (error) {
    fail(error instanceof Error ? error.message : "URL rules are invalid.");
  }
  let runLimits;
  try {
    runLimits = validateRunLimitOverrides(config.runLimits);
  } catch (error) {
    fail(error instanceof Error ? error.message : "Run limits are invalid.");
  }

  const maxPages = requireInteger(config.maxPages, "Max pages", 1, 10000);
  const finishTcdbFamily = requireBoolean(config.finishTcdbFamily, "TCDB family completion");
  const tcdbFamilyHardPageLimit = requireInteger(
    config.tcdbFamilyHardPageLimit,
    "TCDB family hard cap",
    1,
    MAX_TCDB_FAMILY_HARD_PAGE_LIMIT
  );
  if (finishTcdbFamily && tcdbFamilyHardPageLimit < maxPages) {
    fail("TCDB family hard cap must not be below the normal page limit.");
  }

  return {
    scrapeMode: requireEnum(config.scrapeMode, "Scrape mode", ["generic-web", "tcdb-data-lake"]),
    startUrl,
    allowedDomains,
    maxPages,
    saveDirectory: requireString(config.saveDirectory, "Save directory", 4096),
    contentTypes: contentTypes as unknown as ScrapeJobConfig["contentTypes"],
    respectRobots: requireBoolean(config.respectRobots, "Robots setting"),
    avoidTrackers: requireBoolean(config.avoidTrackers, "Tracker setting"),
    captureScreenshots: requireBoolean(config.captureScreenshots, "Screenshot setting"),
    crawlDelayMs: requireInteger(config.crawlDelayMs, "Crawl delay", 0, 60000),
    paginationMode: requireEnum(config.paginationMode, "Pagination mode", ["auto", "links-only", "load-more-first"]),
    pageRescrapeMode: requireEnum(config.pageRescrapeMode, "Page rescrape mode", ["revisit-known-pages", "skip-known-pages"]),
    assetDeduplicationMode: requireEnum(config.assetDeduplicationMode, "Asset deduplication mode", ["skip-seen-assets", "skip-same-content", "save-all"]),
    urlRules,
    maxScrollRounds: requireInteger(config.maxScrollRounds, "Scroll rounds", 0, 100),
    maxLoadMoreClicks: requireInteger(config.maxLoadMoreClicks, "Load-more clicks", 0, 100),
    finishTcdbFamily,
    tcdbFamilyHardPageLimit,
    loadMoreSelector: optionalString(config.loadMoreSelector, "Load-more selector", 500),
    waitForSelector: optionalString(config.waitForSelector, "Wait selector", 500),
    apiProvider: requireEnum(config.apiProvider, "API provider", ["openai", "local", "none"]),
    useLocalFallbacks: requireBoolean(config.useLocalFallbacks, "Local fallback setting"),
    cloudEnrichment,
    enrichment: enrichment as unknown as ScrapeJobConfig["enrichment"],
    openAiBudget: {
      enabled: requireBoolean(openAiBudget.enabled, "OpenAI budget"),
      maxOcrCallsPerRun: requireInteger(openAiBudget.maxOcrCallsPerRun, "OpenAI OCR budget", 0, 10000),
      maxTagCallsPerRun: requireInteger(openAiBudget.maxTagCallsPerRun, "OpenAI tag budget", 0, 10000),
      maxSummaryCallsPerRun: requireInteger(openAiBudget.maxSummaryCallsPerRun, "OpenAI summary budget", 0, 10000),
      maxTranscriptionsPerRun: requireInteger(openAiBudget.maxTranscriptionsPerRun, "OpenAI transcription budget", 0, 10000),
      maxSummaryChars: requireInteger(openAiBudget.maxSummaryChars, "OpenAI summary size", 100, 100000),
      maxImageBytesMB: requireInteger(openAiBudget.maxImageBytesMB, "OpenAI image size", 1, 1000),
      maxAudioBytesMB: requireInteger(openAiBudget.maxAudioBytesMB, "OpenAI audio size", 1, 1000),
      maxVideoAudioBytesMB: requireInteger(openAiBudget.maxVideoAudioBytesMB, "OpenAI video-audio size", 1, 1000)
    },
    runLimits,
    sessionProfileId: optionalString(config.sessionProfileId, "Session profile", MAX_ID_LENGTH)
  };
}

export function validateLoginSessionRequest(value: unknown): LoginSessionRequest {
  const request = requireRecord(value, "Login session request");
  return {
    name: requireString(request.name, "Session name", 128),
    loginUrl: requireSafeExternalUrl(request.loginUrl),
    healthCheckUrl: request.healthCheckUrl == null ? undefined : requireSafeExternalUrl(request.healthCheckUrl),
    expectedHealthUrl: request.expectedHealthUrl == null ? undefined : requireSafeExternalUrl(request.expectedHealthUrl),
    expectedHealthSelector: optionalString(request.expectedHealthSelector, "Expected health selector", 500),
    existingProfileId: request.existingProfileId == null ? undefined : requireIdentifier(request.existingProfileId, "Session profile")
  };
}

type ScheduleInput = Omit<ScheduledJob, "id" | "createdAt" | "updatedAt" | "lastRunAt" | "lastSuccessfulRunAt" | "lastFailureAt" | "lastFailureReason" | "nextRunAt" | "lastAttempt" | "retryState"> & { id?: string };

export function validateSchedule(value: unknown): ScheduleInput {
  const schedule = requireRecord(value, "Schedule");
  const frequency = requireEnum(schedule.frequency, "Schedule frequency", ["hourly", "daily", "weekly"]);
  const weekdays = schedule.weekdays == null ? undefined : (() => {
    if (!Array.isArray(schedule.weekdays) || schedule.weekdays.length === 0 || schedule.weekdays.length > 7) {
      fail("Schedule weekdays are invalid.");
    }
    const values = schedule.weekdays.map((day) => requireInteger(day, "Schedule weekday", 0, 6));
    return new Set(values).size === values.length ? values : fail("Schedule weekdays are invalid.");
  })();
  const timeOfDay = schedule.timeOfDay == null ? undefined : requireString(schedule.timeOfDay, "Schedule time", 5);
  if (timeOfDay && !/^([01]\d|2[0-3]):[0-5]\d$/.test(timeOfDay)) {
    fail("Schedule time is invalid.");
  }
  if ((frequency === "daily" || frequency === "weekly") && !timeOfDay) {
    fail("Schedule time is invalid.");
  }
  if (frequency === "weekly" && !weekdays) {
    fail("Schedule weekdays are invalid.");
  }
  return {
    id: schedule.id == null ? undefined : requireIdentifier(schedule.id, "Schedule"),
    name: requireString(schedule.name, "Schedule name", 128),
    frequency,
    executionMode: schedule.executionMode == null ? undefined : requireEnum(schedule.executionMode, "Schedule execution mode", ["app-open", "windows-task"]),
    enabled: requireBoolean(schedule.enabled, "Schedule enabled setting"),
    runConfig: validateScrapeJobConfig(schedule.runConfig),
    intervalHours: schedule.intervalHours == null ? undefined : requireInteger(schedule.intervalHours, "Schedule interval", 1, 24),
    timeOfDay,
    weekdays
  };
}
