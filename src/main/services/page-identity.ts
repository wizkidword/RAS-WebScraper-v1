import { createHash } from "node:crypto";
import type { PageIdentityRecord, RobotsDecision, StructuredFieldValue } from "../../shared/types";

export interface CreatePageIdentityInput {
  requestedUrl: string;
  finalUrl: string;
  declaredCanonicalUrl?: string;
  normalizedUrlKey: string;
  retrievedAt: string;
  httpStatus?: number;
  redirectCount?: number;
  title: string;
  text: string;
  headings?: string[];
  metadata: Record<string, string>;
  structuredData?: Record<string, StructuredFieldValue>;
  textFilePath: string;
  metadataFilePath: string;
  screenshotPath?: string;
  robotsDecision: RobotsDecision;
  sessionProfileId?: string;
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableSerialize(entry)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function normalizePageTextForHash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function normalizeHeadingsForHash(headings: readonly string[]): string[] {
  return headings.map(normalizePageTextForHash).filter(Boolean);
}

export function createPageIdentity(input: CreatePageIdentityInput): PageIdentityRecord {
  const normalizedText = normalizePageTextForHash(input.text);
  const normalizedHeadings = normalizeHeadingsForHash(input.headings ?? []);
  const contentFingerprint = stableSerialize({
    title: input.title,
    text: input.text,
    headings: normalizedHeadings,
    metadata: input.metadata,
    structuredData: input.structuredData ?? null
  });
  const redirectChain = input.requestedUrl === input.finalUrl
    ? [input.requestedUrl]
    : [input.requestedUrl, input.finalUrl];

  return {
    requestedUrl: input.requestedUrl,
    redirectChain,
    finalUrl: input.finalUrl,
    declaredCanonicalUrl: input.declaredCanonicalUrl,
    normalizedUrlKey: input.normalizedUrlKey,
    retrievedAt: input.retrievedAt,
    navigationStatus: "loaded",
    httpStatus: input.httpStatus,
    redirectCount: input.redirectCount,
    contentSha256: sha256(contentFingerprint),
    normalizedTextSha256: sha256(normalizedText),
    headingsSha256: sha256(stableSerialize(normalizedHeadings)),
    outputPaths: {
      text: input.textFilePath,
      metadata: input.metadataFilePath,
      screenshot: input.screenshotPath
    },
    robotsDecision: input.robotsDecision,
    sessionProfileId: input.sessionProfileId
  };
}
