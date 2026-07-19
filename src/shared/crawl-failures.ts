import type { RunManifest, ScrapedAssetRecord, StoredRun } from "./types";

/** The small, user-facing set of reasons a crawl target can need attention. */
export type CrawlFailureCategory =
  | "navigation"
  | "url-network-policy"
  | "robots"
  | "authentication"
  | "asset-download"
  | "size-resource-limit"
  | "extraction"
  | "enrichment"
  | "persistence"
  | "cancellation"
  | "unknown";

export type CrawlFailureTargetType = "page" | "asset" | "run";

export interface CrawlFailureRecord {
  id: string;
  runId: string;
  targetType: CrawlFailureTargetType;
  targetUrl?: string;
  sourcePageUrl?: string;
  category: CrawlFailureCategory;
  message: string;
  occurredAt: string;
  /** Only page and asset failures can be retried without restarting the whole crawl. */
  retryable: boolean;
}

export interface CrawlFailureGroup {
  category: CrawlFailureCategory;
  label: string;
  count: number;
  retryableCount: number;
}

export interface CrawlFailureSummary {
  total: number;
  retryable: number;
  groups: CrawlFailureGroup[];
}

export interface TargetedRetryPlan {
  sourceRunId: string;
  pageUrls: string[];
  /** Source pages that should retry every discovered asset because the page itself failed. */
  pageUrlsWithFailedPageCapture: string[];
  /** Individual assets to retry when their containing page otherwise completed. */
  assetUrls: string[];
}

const CATEGORY_LABELS: Record<CrawlFailureCategory, string> = {
  navigation: "Navigation",
  "url-network-policy": "URL or network policy",
  robots: "Robots",
  authentication: "Authentication",
  "asset-download": "Asset download",
  "size-resource-limit": "Size or resource limit",
  extraction: "Extraction",
  enrichment: "Enrichment",
  persistence: "Persistence",
  cancellation: "Cancellation",
  unknown: "Other"
};

const CATEGORY_ORDER: CrawlFailureCategory[] = [
  "navigation",
  "url-network-policy",
  "robots",
  "authentication",
  "asset-download",
  "size-resource-limit",
  "extraction",
  "enrichment",
  "persistence",
  "cancellation",
  "unknown"
];

function normalizedMessage(value: unknown): string {
  if (typeof value !== "string") {
    return "The crawl target could not be completed.";
  }
  const compact = value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return compact ? compact.slice(0, 600) : "The crawl target could not be completed.";
}

/** Classifies safe, human-readable errors without tying UI behavior to browser-specific messages. */
export function classifyCrawlFailure(
  message: unknown,
  targetType: CrawlFailureTargetType
): CrawlFailureCategory {
  const lower = normalizedMessage(message).toLowerCase();
  if (/cancel(?:led|ed)|aborted|aborterror/.test(lower)) {
    return "cancellation";
  }
  if (/robots\.txt|blocked by robots|robots policy/.test(lower)) {
    return "robots";
  }
  if (/sign[ -]?in|login page|unauthori[sz]ed|forbidden|authentication|session (?:expired|invalid)|access denied/.test(lower)) {
    return "authentication";
  }
  if (/private (?:network|address)|loopback|allowed[- ]domain|url (?:is )?invalid|unsupported (?:url|protocol)|redirect.*(?:blocked|denied)|dns|hostname|network policy/.test(lower)) {
    return "url-network-policy";
  }
  if (/max(?:imum)?[ -]?(?:page|queue|run|asset|output|screenshot|dom|child)|resource limit|output-size|exceeds the|too large|content-length|byte limit|run-duration/.test(lower)) {
    return "size-resource-limit";
  }
  if (/enrich|openai|ffmpeg|python|transcri(?:be|ption)|ocr|thumbnail|model/.test(lower)) {
    return "enrichment";
  }
  if (/extract|dom|parse (?:the )?(?:page|document)|selector/.test(lower)) {
    return "extraction";
  }
  if (/sqlite|database|checkpoint|persist|write(?:file)?|rename|disk|eacces|enospc/.test(lower)) {
    return "persistence";
  }
  return targetType === "asset" ? "asset-download" : targetType === "page" ? "navigation" : "unknown";
}

export function isCrawlFailureRetryable(category: CrawlFailureCategory, targetType: CrawlFailureTargetType): boolean {
  if (targetType === "run") {
    return false;
  }
  return !["robots", "url-network-policy", "size-resource-limit", "cancellation", "persistence"].includes(category);
}

export function createCrawlFailure(
  input: Omit<CrawlFailureRecord, "category" | "message" | "retryable"> & { message: unknown }
): CrawlFailureRecord {
  const message = normalizedMessage(input.message);
  const category = classifyCrawlFailure(message, input.targetType);
  return {
    ...input,
    message,
    category,
    retryable: isCrawlFailureRetryable(category, input.targetType)
  };
}

export function formatCrawlFailureCategory(category: CrawlFailureCategory): string {
  return CATEGORY_LABELS[category];
}

export function summarizeCrawlFailures(failures: readonly CrawlFailureRecord[] | undefined): CrawlFailureSummary {
  const entries = failures ?? [];
  const groups = CATEGORY_ORDER.flatMap((category) => {
    const members = entries.filter((failure) => failure.category === category);
    return members.length > 0
      ? [{ category, label: CATEGORY_LABELS[category], count: members.length, retryableCount: members.filter((failure) => failure.retryable).length }]
      : [];
  });
  return {
    total: entries.length,
    retryable: entries.filter((failure) => failure.retryable).length,
    groups
  };
}

function legacyAssetFailure(asset: ScrapedAssetRecord): CrawlFailureRecord | undefined {
  if (asset.status !== "failed") {
    return undefined;
  }
  return createCrawlFailure({
    id: `legacy-asset-${asset.id}`,
    runId: asset.runId,
    targetType: "asset",
    targetUrl: asset.url,
    sourcePageUrl: asset.sourcePageUrl,
    message: asset.reason ?? "The asset could not be downloaded.",
    occurredAt: asset.discoveredAt
  });
}

/** Makes legacy manifests useful without changing their stored immutable contents. */
export function getManifestFailures(manifest: Pick<RunManifest, "run" | "assets" | "failures">): CrawlFailureRecord[] {
  if (manifest.failures && manifest.failures.length > 0) {
    return manifest.failures;
  }
  const failures = manifest.assets
    .map(legacyAssetFailure)
    .filter((failure): failure is CrawlFailureRecord => Boolean(failure));
  if (failures.length > 0 || !manifest.run.errorMessage) {
    return failures;
  }
  return [
    createCrawlFailure({
      id: `legacy-run-${manifest.run.id}`,
      runId: manifest.run.id,
      targetType: "run",
      message: manifest.run.errorMessage,
      occurredAt: manifest.run.endedAt ?? manifest.run.startedAt
    })
  ];
}

function safeRetryUrl(value: string | undefined): string | undefined {
  if (!value || value.length > 4096) {
    return undefined;
  }
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

/** Converts durable failure records into a narrow retry request; no renderer-supplied URLs are trusted. */
export function createTargetedRetryPlan(manifest: Pick<RunManifest, "run" | "assets" | "failures">): TargetedRetryPlan | null {
  const retryable = getManifestFailures(manifest).filter(
    (failure) => failure.retryable && (failure.targetType === "page" || failure.targetType === "asset") && Boolean(failure.targetUrl)
  );
  const pageFailures = retryable.filter((failure) => failure.targetType === "page");
  const assetFailures = retryable.filter((failure) => failure.targetType === "asset");
  const pageUrls = [...new Set([
    ...pageFailures.map((failure) => safeRetryUrl(failure.targetUrl)),
    ...assetFailures.map((failure) => safeRetryUrl(failure.sourcePageUrl))
  ].filter((url): url is string => Boolean(url)))];
  if (pageUrls.length === 0) {
    return null;
  }
  return {
    sourceRunId: manifest.run.id,
    pageUrls,
    pageUrlsWithFailedPageCapture: [...new Set(pageFailures.map((failure) => safeRetryUrl(failure.targetUrl)).filter((url): url is string => Boolean(url)))],
    assetUrls: [...new Set(assetFailures.map((failure) => safeRetryUrl(failure.targetUrl)).filter((url): url is string => Boolean(url)))]
  };
}

export function failureSummaryForManifest(manifest: Pick<RunManifest, "run" | "assets" | "failures">): CrawlFailureSummary {
  return summarizeCrawlFailures(getManifestFailures(manifest));
}
