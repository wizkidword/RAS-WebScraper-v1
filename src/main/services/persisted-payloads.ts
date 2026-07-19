import type {
  ContentSelection,
  CloudEnrichmentSettings,
  CloudRedactionPattern,
  EnrichmentSelection,
  OpenAIBudgetSettings,
  RunCounts,
  ScheduleAttempt,
  ScheduleRetryState,
  ScheduledJob,
  ScrapeJobConfig,
  SessionHealthCheck,
  SessionHealthState,
  SessionProfile,
  StoredRun
} from "../../shared/types";
import { isHttpUrl, normalizeHostname } from "../security/input-policy";
import { validateScrapeJobConfig } from "../ipc/validators";
import { validateRunLimitOverrides } from "./run-limits";
import { DEFAULT_TCDB_FAMILY_HARD_PAGE_LIMIT, MAX_TCDB_FAMILY_HARD_PAGE_LIMIT } from "../../shared/tcdb-family-policy";
import { validateUrlRuleSettings } from "../../shared/url-rules";
import {
  CLOUD_REDACTION_PATTERN_OPTIONS,
  DEFAULT_CLOUD_ENRICHMENT_SETTINGS,
  normalizeCloudEnrichmentOrigin
} from "../../shared/cloud-enrichment-privacy";

export const CURRENT_PERSISTED_PAYLOAD_VERSION = 1;

export type DecodedPayload<T> =
  | { ok: true; value: T; sourceVersion: number }
  | { ok: false; reason: string };

type RecordValue = Record<string, unknown>;

const DEFAULT_CONTENT_TYPES: ContentSelection = {
  text: true,
  images: true,
  documents: true,
  audio: true,
  video: true
};

const DEFAULT_ENRICHMENT: EnrichmentSelection = {
  ocrImages: false,
  transcribeAudio: false,
  transcribeVideo: false,
  generateVideoThumbnails: false,
  tagImages: false,
  summarizePages: false
};

const DEFAULT_OPENAI_BUDGET: OpenAIBudgetSettings = {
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

function normalizeCloudEnrichmentSettings(value: unknown): CloudEnrichmentSettings {
  const settings = asRecord(value);
  const allowedOrigins = Array.isArray(settings?.allowedOrigins)
    ? [...new Set(settings.allowedOrigins.map((entry) => typeof entry === "string" ? normalizeCloudEnrichmentOrigin(entry) : undefined).filter((entry): entry is string => Boolean(entry)))].slice(0, 50)
    : [];
  const supportedPatterns = new Set(CLOUD_REDACTION_PATTERN_OPTIONS.map((pattern) => pattern.value));
  const redactionPatterns = Array.isArray(settings?.redactionPatterns)
    ? [...new Set(settings.redactionPatterns.filter((pattern): pattern is CloudRedactionPattern => typeof pattern === "string" && supportedPatterns.has(pattern as CloudRedactionPattern)))].slice(0, CLOUD_REDACTION_PATTERN_OPTIONS.length)
    : [];
  return {
    allowCloudEnrichment: booleanValue(settings?.allowCloudEnrichment, DEFAULT_CLOUD_ENRICHMENT_SETTINGS.allowCloudEnrichment),
    allowedOrigins,
    redactAllQueryParameters: booleanValue(settings?.redactAllQueryParameters, DEFAULT_CLOUD_ENRICHMENT_SETTINGS.redactAllQueryParameters),
    redactionPatterns
  };
}

function asRecord(value: unknown): RecordValue | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as RecordValue) : undefined;
}

function requiredString(value: unknown, maximum = 4096): string | undefined {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum && !value.includes("\0")
    ? value.trim()
    : undefined;
}

function optionalString(value: unknown, maximum = 4096): string | undefined {
  return value == null || value === "" ? undefined : requiredString(value, maximum);
}

function sessionProfileId(value: unknown): string | undefined {
  const id = requiredString(value, 128);
  return id && /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/.test(id) ? id : undefined;
}

function optionalTimestamp(value: unknown): string | undefined {
  const timestamp = optionalString(value, 64);
  return timestamp && Number.isFinite(new Date(timestamp).getTime()) ? timestamp : undefined;
}

function decodeSessionHealthCheck(value: unknown): SessionHealthCheck | undefined {
  const healthCheck = asRecord(value);
  const url = optionalString(healthCheck?.url, 2048);
  if (!url || !isHttpUrl(url)) {
    return undefined;
  }
  const expectedUrl = optionalString(healthCheck?.expectedUrl, 2048);
  return {
    url,
    expectedUrl: expectedUrl && isHttpUrl(expectedUrl) ? expectedUrl : undefined,
    expectedSelector: optionalString(healthCheck?.expectedSelector, 500)
  };
}

function decodeSessionHealthState(value: unknown): SessionHealthState | undefined {
  const health = asRecord(value);
  if (!health || !["healthy", "expired", "unknown"].includes(String(health.status))) {
    return undefined;
  }
  return {
    status: health.status as SessionHealthState["status"],
    checkedAt: optionalTimestamp(health.checkedAt),
    message: optionalString(health.message, 500)
  };
}

function requiredTimestamp(value: unknown): string | undefined {
  return optionalTimestamp(value);
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  return typeof value === "number" && Number.isInteger(value) && Number.isFinite(value) && value >= minimum && value <= maximum
    ? value
    : fallback;
}

function enumValue<const T extends string>(value: unknown, values: readonly T[], fallback: T): T {
  return typeof value === "string" && values.includes(value as T) ? (value as T) : fallback;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function decodeScheduleAttempt(value: unknown): ScheduleAttempt | undefined {
  const attempt = asRecord(value);
  const startedAt = requiredTimestamp(attempt?.startedAt);
  if (
    !attempt ||
    !startedAt ||
    (attempt.source !== "ui" && attempt.source !== "windows-task") ||
    !["running", "completed", "failed", "cancelled", "rejected"].includes(String(attempt.status))
  ) {
    return undefined;
  }
  return {
    source: attempt.source,
    status: attempt.status as ScheduleAttempt["status"],
    startedAt,
    runId: optionalString(attempt.runId, 128),
    completedAt: optionalTimestamp(attempt.completedAt),
    failureReason: optionalString(attempt.failureReason, 6000)
  };
}

function decodeScheduleRetryState(value: unknown): ScheduleRetryState | undefined {
  const retryState = asRecord(value);
  const consecutiveFailures = retryState?.consecutiveFailures;
  if (
    !retryState ||
    typeof consecutiveFailures !== "number" ||
    !Number.isInteger(consecutiveFailures) ||
    consecutiveFailures < 1 ||
    consecutiveFailures > 3
  ) {
    return undefined;
  }
  return {
    consecutiveFailures,
    nextRetryAt: optionalTimestamp(retryState.nextRetryAt)
  };
}

function flagSelection(value: unknown, defaults: object): Record<string, boolean> {
  const record = asRecord(value);
  return Object.fromEntries(
    Object.entries(defaults).map(([key, fallback]) => [key, booleanValue(record?.[key], fallback)])
  );
}

function normalizeAllowedDomains(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [...new Set(value.map((entry) => typeof entry === "string" ? normalizeHostname(entry) : null).filter((entry): entry is string => Boolean(entry)))].slice(0, 100);
}

function decodeEnvelope(raw: string): DecodedPayload<unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "Payload is not valid JSON." };
  }
  const envelope = asRecord(parsed);
  if (!envelope) {
    return { ok: false, reason: "Payload must be an object." };
  }
  if ("payloadVersion" in envelope || "value" in envelope) {
    const version = envelope.payloadVersion;
    if (!Number.isInteger(version) || typeof version !== "number" || version < 1 || version > CURRENT_PERSISTED_PAYLOAD_VERSION) {
      return { ok: false, reason: "Payload uses an unsupported version." };
    }
    return { ok: true, value: envelope.value, sourceVersion: version };
  }
  return { ok: true, value: parsed, sourceVersion: 0 };
}

export function encodePersistedPayload(value: unknown): string {
  return JSON.stringify({ payloadVersion: CURRENT_PERSISTED_PAYLOAD_VERSION, value });
}

function normalizeConfig(value: unknown): ScrapeJobConfig | undefined {
  const config = asRecord(value);
  if (!config) {
    return undefined;
  }
  const startUrl = requiredString(config.startUrl, 2048);
  const saveDirectory = requiredString(config.saveDirectory, 4096);
  if (!startUrl || !isHttpUrl(startUrl) || !saveDirectory) {
    return undefined;
  }
  try {
    let runLimits;
    try {
      runLimits = validateRunLimitOverrides(config.runLimits);
    } catch {
      runLimits = undefined;
    }
    const maxPages = boundedInteger(config.maxPages, 10, 1, 10000);
    const finishTcdbFamily = booleanValue(config.finishTcdbFamily, false);
    const tcdbFamilyHardPageLimit = Math.max(
      finishTcdbFamily ? maxPages : 1,
      boundedInteger(
        config.tcdbFamilyHardPageLimit,
        DEFAULT_TCDB_FAMILY_HARD_PAGE_LIMIT,
        1,
        MAX_TCDB_FAMILY_HARD_PAGE_LIMIT
      )
    );
    return validateScrapeJobConfig({
      scrapeMode: enumValue(config.scrapeMode, ["generic-web", "tcdb-data-lake"], "generic-web"),
      startUrl,
      allowedDomains: normalizeAllowedDomains(config.allowedDomains),
      maxPages,
      saveDirectory,
      contentTypes: flagSelection(config.contentTypes, DEFAULT_CONTENT_TYPES),
      respectRobots: booleanValue(config.respectRobots, true),
      avoidTrackers: booleanValue(config.avoidTrackers, true),
      captureScreenshots: booleanValue(config.captureScreenshots, true),
      crawlDelayMs: boundedInteger(config.crawlDelayMs, 1500, 0, 60000),
      paginationMode: enumValue(config.paginationMode, ["auto", "links-only", "load-more-first"], "auto"),
      pageRescrapeMode: enumValue(config.pageRescrapeMode, ["revisit-known-pages", "skip-known-pages"], "skip-known-pages"),
      assetDeduplicationMode: enumValue(config.assetDeduplicationMode, ["skip-seen-assets", "skip-same-content", "save-all"], "skip-seen-assets"),
      urlRules: validateUrlRuleSettings(config.urlRules),
      maxScrollRounds: boundedInteger(config.maxScrollRounds, 6, 0, 100),
      maxLoadMoreClicks: boundedInteger(config.maxLoadMoreClicks, 3, 0, 100),
      finishTcdbFamily,
      tcdbFamilyHardPageLimit,
      loadMoreSelector: optionalString(config.loadMoreSelector, 500),
      waitForSelector: optionalString(config.waitForSelector, 500),
      apiProvider: enumValue(config.apiProvider, ["openai", "local", "none"], "none"),
      useLocalFallbacks: booleanValue(config.useLocalFallbacks, true),
      cloudEnrichment: normalizeCloudEnrichmentSettings(config.cloudEnrichment),
      enrichment: flagSelection(config.enrichment, DEFAULT_ENRICHMENT),
      openAiBudget: {
        enabled: booleanValue(asRecord(config.openAiBudget)?.enabled, DEFAULT_OPENAI_BUDGET.enabled),
        maxOcrCallsPerRun: boundedInteger(asRecord(config.openAiBudget)?.maxOcrCallsPerRun, DEFAULT_OPENAI_BUDGET.maxOcrCallsPerRun, 0, 10000),
        maxTagCallsPerRun: boundedInteger(asRecord(config.openAiBudget)?.maxTagCallsPerRun, DEFAULT_OPENAI_BUDGET.maxTagCallsPerRun, 0, 10000),
        maxSummaryCallsPerRun: boundedInteger(asRecord(config.openAiBudget)?.maxSummaryCallsPerRun, DEFAULT_OPENAI_BUDGET.maxSummaryCallsPerRun, 0, 10000),
        maxTranscriptionsPerRun: boundedInteger(asRecord(config.openAiBudget)?.maxTranscriptionsPerRun, DEFAULT_OPENAI_BUDGET.maxTranscriptionsPerRun, 0, 10000),
        maxSummaryChars: boundedInteger(asRecord(config.openAiBudget)?.maxSummaryChars, DEFAULT_OPENAI_BUDGET.maxSummaryChars, 100, 100000),
        maxImageBytesMB: boundedInteger(asRecord(config.openAiBudget)?.maxImageBytesMB, DEFAULT_OPENAI_BUDGET.maxImageBytesMB, 1, 1000),
        maxAudioBytesMB: boundedInteger(asRecord(config.openAiBudget)?.maxAudioBytesMB, DEFAULT_OPENAI_BUDGET.maxAudioBytesMB, 1, 1000),
        maxVideoAudioBytesMB: boundedInteger(asRecord(config.openAiBudget)?.maxVideoAudioBytesMB, DEFAULT_OPENAI_BUDGET.maxVideoAudioBytesMB, 1, 1000)
      },
      runLimits,
      sessionProfileId: optionalString(config.sessionProfileId, 128)
    });
  } catch {
    return undefined;
  }
}

export function decodeSessionProfile(raw: string): DecodedPayload<SessionProfile> {
  const decoded = decodeEnvelope(raw);
  if (!decoded.ok) {
    return decoded;
  }
  const value = asRecord(decoded.value);
  const id = sessionProfileId(value?.id);
  const name = requiredString(value?.name, 128);
  const profileDir = optionalString(value?.profileDir, 4096) ?? "";
  const createdAt = requiredTimestamp(value?.createdAt);
  const updatedAt = requiredTimestamp(value?.updatedAt) ?? createdAt;
  const loginUrl = optionalString(value?.loginUrl, 2048);
  if (!id || !name || !createdAt || !updatedAt) {
    return { ok: false, reason: "Session profile is missing required fields." };
  }
  return {
    ok: true,
    sourceVersion: decoded.sourceVersion,
    value: {
      id,
      name,
      profileDir,
      loginUrl: loginUrl && isHttpUrl(loginUrl) ? loginUrl : undefined,
      healthCheck: decodeSessionHealthCheck(value?.healthCheck),
      health: decodeSessionHealthState(value?.health),
      createdAt,
      updatedAt,
      lastUsedAt: optionalTimestamp(value?.lastUsedAt)
    }
  };
}

export function decodeStoredRun(raw: string): DecodedPayload<StoredRun> {
  const decoded = decodeEnvelope(raw);
  if (!decoded.ok) {
    return decoded;
  }
  const value = asRecord(decoded.value);
  const id = requiredString(value?.id, 128);
  const siteLabel = requiredString(value?.siteLabel, 256);
  const startUrl = requiredString(value?.startUrl, 2048);
  const rootOutputDir = requiredString(value?.rootOutputDir, 4096);
  const startedAt = requiredTimestamp(value?.startedAt);
  if (!id || !siteLabel || !startUrl || !isHttpUrl(startUrl) || !rootOutputDir || !startedAt) {
    return { ok: false, reason: "Run record is missing required fields." };
  }
  const counts = asRecord(value?.counts);
  const normalizeCounts = (key: keyof RunCounts) => boundedInteger(counts?.[key], 0, 0, 1_000_000);
  return {
    ok: true,
    sourceVersion: decoded.sourceVersion,
    value: {
      id,
      siteLabel,
      startUrl,
      rootOutputDir,
      trigger: enumValue(value?.trigger, ["manual", "scheduled", "schedule-run-now", "retry"], "manual"),
      scheduleId: optionalString(value?.scheduleId, 128),
      scheduleName: optionalString(value?.scheduleName, 128),
      retryOfRunId: optionalString(value?.retryOfRunId, 128),
      startedAt,
      endedAt: optionalTimestamp(value?.endedAt),
      status: enumValue(value?.status, ["idle", "running", "completed", "failed", "stopped"], "failed"),
      errorMessage: optionalString(value?.errorMessage, 6000),
      counts: {
        pages: normalizeCounts("pages"),
        assets: normalizeCounts("assets"),
        images: normalizeCounts("images"),
        documents: normalizeCounts("documents"),
        audio: normalizeCounts("audio"),
        video: normalizeCounts("video")
      }
    }
  };
}

export function decodeScheduledJob(raw: string): DecodedPayload<ScheduledJob> {
  const decoded = decodeEnvelope(raw);
  if (!decoded.ok) {
    return decoded;
  }
  const value = asRecord(decoded.value);
  const id = requiredString(value?.id, 128);
  const name = requiredString(value?.name, 128);
  const createdAt = requiredTimestamp(value?.createdAt);
  const updatedAt = requiredTimestamp(value?.updatedAt) ?? createdAt;
  const runConfig = normalizeConfig(value?.runConfig);
  if (!id || !name || !createdAt || !updatedAt || !runConfig) {
    return { ok: false, reason: "Schedule is missing required fields." };
  }
  const frequency = enumValue(value?.frequency, ["hourly", "daily", "weekly"], "daily");
  const weekdayValues = Array.isArray(value?.weekdays)
    ? [...new Set(value.weekdays.filter((day): day is number => typeof day === "number" && Number.isInteger(day) && day >= 0 && day <= 6))]
    : undefined;
  const timeOfDay = optionalString(value?.timeOfDay, 5);
  return {
    ok: true,
    sourceVersion: decoded.sourceVersion,
    value: {
      id,
      name,
      frequency,
      executionMode: enumValue(value?.executionMode, ["app-open", "windows-task"], "app-open"),
      enabled: booleanValue(value?.enabled, true),
      runConfig,
      intervalHours: frequency === "hourly" ? boundedInteger(value?.intervalHours, 4, 1, 24) : undefined,
      timeOfDay: frequency === "hourly" ? undefined : /^([01]\d|2[0-3]):[0-5]\d$/.test(timeOfDay ?? "") ? timeOfDay : "09:00",
      weekdays: frequency === "weekly" ? (weekdayValues?.length ? weekdayValues : [1]) : undefined,
      createdAt,
      updatedAt,
      lastRunAt: optionalTimestamp(value?.lastRunAt),
      lastSuccessfulRunAt: optionalTimestamp(value?.lastSuccessfulRunAt),
      lastFailureAt: optionalTimestamp(value?.lastFailureAt),
      lastFailureReason: optionalString(value?.lastFailureReason, 6000),
      nextRunAt: optionalTimestamp(value?.nextRunAt),
      lastAttempt: decodeScheduleAttempt(value?.lastAttempt),
      retryState: decodeScheduleRetryState(value?.retryState)
    }
  };
}
