import type { RunLimitOverrides, ScrapeJobConfig } from "../../shared/types";

export interface RunLimits extends Required<RunLimitOverrides> {
  maxPages: number;
}

type OverrideField = keyof RunLimitOverrides;

interface RunLimitRule {
  minimum: number;
  defaultValue: number;
  hardMaximum: number;
}

/** These defaults remain active even when cloud-enrichment budgeting is off. */
export const RUN_LIMIT_RULES: Readonly<Record<OverrideField, RunLimitRule>> = {
  maxQueueSize: { minimum: 1, defaultValue: 2_000, hardMaximum: 10_000 },
  maxRunDurationMs: { minimum: 10_000, defaultValue: 60 * 60 * 1_000, hardMaximum: 8 * 60 * 60 * 1_000 },
  maxRedirects: { minimum: 0, defaultValue: 8, hardMaximum: 20 },
  maxExtractedTextCharsPerPage: { minimum: 1_000, defaultValue: 1_000_000, hardMaximum: 5_000_000 },
  maxLinksPerPage: { minimum: 1, defaultValue: 2_000, hardMaximum: 10_000 },
  maxAssetCandidatesPerPage: { minimum: 0, defaultValue: 250, hardMaximum: 2_000 },
  maxAssetsSavedPerRun: { minimum: 0, defaultValue: 2_000, hardMaximum: 10_000 },
  maxBytesPerAsset: { minimum: 1_024, defaultValue: 50 * 1_024 * 1_024, hardMaximum: 500 * 1_024 * 1_024 },
  maxTotalOutputBytes: { minimum: 1_024 * 1_024, defaultValue: 1_024 * 1_024 * 1_024, hardMaximum: 10 * 1_024 * 1_024 * 1_024 },
  maxScreenshotPixels: { minimum: 1_000_000, defaultValue: 16_000_000, hardMaximum: 64_000_000 },
  maxScreenshotBytes: { minimum: 1_024, defaultValue: 15 * 1_024 * 1_024, hardMaximum: 100 * 1_024 * 1_024 },
  maxDomExtractionDurationMs: { minimum: 1_000, defaultValue: 30_000, hardMaximum: 120_000 },
  maxEnrichmentCalls: { minimum: 0, defaultValue: 100, hardMaximum: 1_000 },
  maxEnrichmentInputBytes: { minimum: 1_024, defaultValue: 32 * 1_024 * 1_024, hardMaximum: 250 * 1_024 * 1_024 },
  maxEnrichmentRequestBytes: { minimum: 64 * 1_024, defaultValue: 48 * 1_024 * 1_024, hardMaximum: 64 * 1_024 * 1_024 },
  maxEnrichmentResponseBytes: { minimum: 1_024, defaultValue: 1 * 1_024 * 1_024, hardMaximum: 16 * 1_024 * 1_024 },
  maxEnrichmentRequestDurationMs: { minimum: 1_000, defaultValue: 90_000, hardMaximum: 5 * 60 * 1_000 },
  maxChildProcessRuntimeMs: { minimum: 1_000, defaultValue: 120_000, hardMaximum: 15 * 60 * 1_000 },
  maxChildProcessOutputBytes: { minimum: 1_024, defaultValue: 1 * 1_024 * 1_024, hardMaximum: 16 * 1_024 * 1_024 }
};

export const HARD_MAX_PAGES = 10_000;

export interface CappedCollection<T> {
  items: T[];
  omitted: number;
}

export function capCollection<T>(items: readonly T[], maximum: number): CappedCollection<T> {
  const safeMaximum = Math.max(0, Math.floor(maximum));
  return {
    items: items.slice(0, safeMaximum),
    omitted: Math.max(0, items.length - safeMaximum)
  };
}

export interface BoundedStreamResult {
  chunks: Uint8Array[];
  bytesRead: number;
  exceeded: boolean;
}

/** Reads a web stream without retaining more than the caller-authorized size. */
export async function readBoundedStream(
  stream: ReadableStream<Uint8Array> | null,
  maximumBytes: number
): Promise<BoundedStreamResult> {
  if (!stream) {
    return { chunks: [], bytesRead: 0, exceeded: false };
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        return { chunks, bytesRead, exceeded: false };
      }
      if (!value) {
        continue;
      }
      if (bytesRead + value.byteLength > maximumBytes) {
        await reader.cancel("Resource limit exceeded").catch(() => undefined);
        return { chunks: [], bytesRead: 0, exceeded: true };
      }
      chunks.push(value);
      bytesRead += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function validateRunLimitOverrides(value: unknown): RunLimitOverrides | undefined {
  if (value == null) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error("Run limits are invalid.");
  }

  const allowedFields = Object.keys(RUN_LIMIT_RULES) as OverrideField[];
  if (Object.keys(value).some((field) => !allowedFields.includes(field as OverrideField))) {
    throw new Error("Run limits are invalid.");
  }

  const validated: RunLimitOverrides = {};
  for (const field of allowedFields) {
    const candidate = value[field];
    if (candidate == null) {
      continue;
    }
    const rule = RUN_LIMIT_RULES[field];
    if (
      typeof candidate !== "number" ||
      !Number.isFinite(candidate) ||
      !Number.isInteger(candidate) ||
      candidate < rule.minimum ||
      candidate > rule.hardMaximum
    ) {
      throw new Error(`Run limit ${field} is invalid.`);
    }
    validated[field] = candidate;
  }
  return validated;
}

/** Resolves defaults and optional overrides while retaining hard maxima. */
export function resolveRunLimits(
  config: Pick<ScrapeJobConfig, "maxPages" | "runLimits">
): Readonly<RunLimits> {
  const overrides = validateRunLimitOverrides(config.runLimits);
  const resolved = {} as RunLimits;
  for (const field of Object.keys(RUN_LIMIT_RULES) as OverrideField[]) {
    const rule = RUN_LIMIT_RULES[field];
    resolved[field] = overrides?.[field] ?? rule.defaultValue;
  }
  resolved.maxPages = Math.min(Math.max(1, config.maxPages), HARD_MAX_PAGES);
  return Object.freeze(resolved);
}
