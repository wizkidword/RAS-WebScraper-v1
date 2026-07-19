import type { CloudEnrichmentSettings, CloudRedactionPattern } from "./types";

export const CLOUD_REDACTION_PATTERN_OPTIONS: ReadonlyArray<{ value: CloudRedactionPattern; label: string }> = [
  { value: "email-address", label: "Email addresses" },
  { value: "phone-number", label: "Phone numbers" },
  { value: "payment-card", label: "Payment-card numbers" }
];

export const DEFAULT_CLOUD_ENRICHMENT_SETTINGS: Readonly<CloudEnrichmentSettings> = Object.freeze({
  allowCloudEnrichment: false,
  allowedOrigins: [],
  redactAllQueryParameters: false,
  redactionPatterns: []
});

const SENSITIVE_QUERY_PARAMETER_NAMES = new Set([
  "access_token",
  "api_key",
  "apikey",
  "auth",
  "authorization",
  "client_secret",
  "cookie",
  "key",
  "password",
  "session",
  "sessionid",
  "secret",
  "token"
]);

export function normalizeCloudEnrichmentOrigin(value: string): string | undefined {
  try {
    const parsed = new URL(value.trim());
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      (parsed.pathname !== "/" && parsed.pathname !== "")
    ) {
      return undefined;
    }
    return parsed.origin;
  } catch {
    return undefined;
  }
}

export function cloudEnrichmentPermission(
  settings: CloudEnrichmentSettings,
  sourceUrl: string
): { allowed: true } | { allowed: false; reason: string } {
  if (!settings.allowCloudEnrichment) {
    return {
      allowed: false,
      reason: "Cloud enrichment is disabled until you explicitly allow selected content to be sent to OpenAI."
    };
  }
  if (settings.allowedOrigins.length === 0) {
    return { allowed: true };
  }
  let sourceOrigin: string | undefined;
  try {
    const parsed = new URL(sourceUrl);
    sourceOrigin = ["http:", "https:"].includes(parsed.protocol) ? parsed.origin : undefined;
  } catch {
    sourceOrigin = undefined;
  }
  if (!sourceOrigin || !settings.allowedOrigins.includes(sourceOrigin)) {
    return {
      allowed: false,
      reason: "Cloud enrichment is blocked because this content origin is not on the approved source-origin list."
    };
  }
  return { allowed: true };
}

function redactUrlQueryValues(value: string, redactAll: boolean): string {
  return value.replace(/https?:\/\/[^\s"'<>]+/gi, (candidate) => {
    try {
      const parsed = new URL(candidate);
      let changed = false;
      if (parsed.username || parsed.password) {
        parsed.username = "";
        parsed.password = "";
        changed = true;
      }
      for (const [name] of parsed.searchParams) {
        if (redactAll || SENSITIVE_QUERY_PARAMETER_NAMES.has(name.toLowerCase())) {
          parsed.searchParams.set(name, "[REDACTED]");
          changed = true;
        }
      }
      return changed ? parsed.toString() : candidate;
    } catch {
      return candidate;
    }
  });
}

function redactBuiltInSecrets(value: string): string {
  return value
    .replace(/\b(cookie|set-cookie)\s*[:=]\s*[^\r\n]+/gi, (_match, name: string) => `${name}: [REDACTED]`)
    .replace(/\b(authorization|proxy-authorization|x-api-key|api-key)\s*[:=]\s*(?:Bearer\s+)?[^\s,;]+/gi, (_match, name: string) => `${name}: [REDACTED]`)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]")
    .replace(/([?&](?:access_token|api_key|apikey|auth|authorization|client_secret|cookie|key|password|session|sessionid|secret|token)=)[^&#\s]+/gi, "$1[REDACTED]");
}

function redactConfiguredPatterns(value: string, patterns: readonly CloudRedactionPattern[]): string {
  let redacted = value;
  if (patterns.includes("email-address")) {
    redacted = redacted.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED EMAIL]");
  }
  if (patterns.includes("phone-number")) {
    redacted = redacted.replace(/(?<!\w)(?:\+?\d[\d(). -]{6,}\d)(?!\w)/g, "[REDACTED PHONE]");
  }
  if (patterns.includes("payment-card")) {
    redacted = redacted.replace(/\b(?:\d[ -]?){13,19}\b/g, "[REDACTED CARD]");
  }
  return redacted;
}

/** Removes common credential material and optional personal-data patterns from text before cloud transmission or enrichment logs. */
export function redactTextForCloudEnrichment(value: string, settings: CloudEnrichmentSettings): string {
  return redactConfiguredPatterns(
    redactBuiltInSecrets(redactUrlQueryValues(value, settings.redactAllQueryParameters)),
    settings.redactionPatterns
  );
}
