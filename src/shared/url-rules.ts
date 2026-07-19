import type { UrlRuleSettings } from "./types";
import { canonicalizeHttpUrl } from "./url-canonicalization";

const MAX_RULES_PER_KIND = 25;
const MAX_PATH_PREFIX_LENGTH = 512;
const MAX_REGEX_LENGTH = 256;
const MAX_PARAMETER_PATTERN_LENGTH = 128;

export const DEFAULT_URL_RULE_SETTINGS: UrlRuleSettings = {
  includePathPrefixes: [],
  excludePathPrefixes: [],
  includeRegex: [],
  excludeRegex: [],
  retainQueryParameters: [],
  removeQueryParameters: []
};

export class UrlRuleValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UrlRuleValidationError";
  }
}

export interface UrlRuleSkipDecision {
  rule: string;
  label: string;
}

export interface UrlRuleEvaluation {
  accepted: boolean;
  normalizedUrl?: string;
  skip?: UrlRuleSkipDecision;
}

export interface UrlRuleEvaluator {
  normalize(url: string): string | null;
  evaluate(url: string): UrlRuleEvaluation;
}

function fail(message: string): never {
  throw new UrlRuleValidationError(message);
}

function requireRuleList(value: unknown, label: string, normalizer: (entry: string) => string): string[] {
  if (value == null) {
    return [];
  }
  if (!Array.isArray(value) || value.length > MAX_RULES_PER_KIND) {
    fail(`${label} rules are invalid.`);
  }
  const normalized = value.map((entry) => {
    if (typeof entry !== "string") {
      fail(`${label} rules are invalid.`);
    }
    return normalizer(entry);
  });
  return [...new Set(normalized)];
}

function normalizePathPrefix(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_PATH_PREFIX_LENGTH || !trimmed.startsWith("/") || trimmed.startsWith("//") || /[?#\\]/.test(trimmed)) {
    fail("Path-prefix rules are invalid.");
  }
  try {
    const parsed = new URL(trimmed, "https://rules.invalid");
    const normalized = parsed.pathname.replace(/\/+$/, "") || "/";
    return normalized;
  } catch {
    fail("Path-prefix rules are invalid.");
  }
}

function normalizeRegex(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_REGEX_LENGTH || trimmed.includes("\0")) {
    fail("Regular-expression rules are invalid.");
  }
  try {
    // Compile during validation so a malformed expression cannot reach a crawl run.
    new RegExp(trimmed, "u");
    return trimmed;
  } catch {
    fail("Regular-expression rules are invalid.");
  }
}

function normalizeParameterPattern(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (
    !trimmed ||
    trimmed.length > MAX_PARAMETER_PATTERN_LENGTH ||
    !/^[a-z0-9][a-z0-9._-]*(?:\*)?$/.test(trimmed) ||
    trimmed.slice(0, -1).includes("*")
  ) {
    fail("Query-parameter rules are invalid.");
  }
  return trimmed;
}

/** Validates and normalizes untrusted persisted or renderer-supplied URL rules. */
export function validateUrlRuleSettings(value: unknown): UrlRuleSettings {
  if (value == null) {
    return { ...DEFAULT_URL_RULE_SETTINGS };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("URL rules are invalid.");
  }
  const rules = value as Record<string, unknown>;
  const keys = Object.keys(rules);
  const supportedKeys = Object.keys(DEFAULT_URL_RULE_SETTINGS);
  if (keys.some((key) => !supportedKeys.includes(key))) {
    fail("URL rules are invalid.");
  }
  return {
    includePathPrefixes: requireRuleList(rules.includePathPrefixes, "Path-prefix", normalizePathPrefix),
    excludePathPrefixes: requireRuleList(rules.excludePathPrefixes, "Path-prefix", normalizePathPrefix),
    includeRegex: requireRuleList(rules.includeRegex, "Regular-expression", normalizeRegex),
    excludeRegex: requireRuleList(rules.excludeRegex, "Regular-expression", normalizeRegex),
    retainQueryParameters: requireRuleList(rules.retainQueryParameters, "Query-parameter", normalizeParameterPattern),
    removeQueryParameters: requireRuleList(rules.removeQueryParameters, "Query-parameter", normalizeParameterPattern)
  };
}

function matchesParameterPattern(name: string, patterns: readonly string[]): boolean {
  const normalized = name.toLowerCase();
  return patterns.some((pattern) =>
    pattern.endsWith("*") ? normalized.startsWith(pattern.slice(0, -1)) : normalized === pattern
  );
}

function matchesPathPrefix(pathname: string, prefix: string): boolean {
  return prefix === "/" || pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function normalizeUrl(url: string, rules: UrlRuleSettings): string | null {
  try {
    const parsed = new URL(url);
    if (!parsed.protocol.match(/^https?:$/i) || !parsed.hostname || parsed.username || parsed.password) {
      return null;
    }
    const retainOnly = rules.retainQueryParameters.length > 0;
    const retained = [...parsed.searchParams.entries()].filter(([name]) =>
      (!retainOnly || matchesParameterPattern(name, rules.retainQueryParameters)) &&
      !matchesParameterPattern(name, rules.removeQueryParameters)
    );
    parsed.search = "";
    for (const [name, value] of retained) {
      parsed.searchParams.append(name, value);
    }
    // When a retention allowlist is present it is authoritative, including for a named tracking parameter.
    return canonicalizeHttpUrl(parsed.toString(), { dropTrackingParameters: !retainOnly });
  } catch {
    return null;
  }
}

/**
 * Creates a page-URL evaluator. Exclusions win; if any inclusion rule exists,
 * a URL must match at least one inclusion rule. Query rules run before regexes.
 */
export function createUrlRuleEvaluator(settings: UrlRuleSettings | undefined): UrlRuleEvaluator {
  const rules = validateUrlRuleSettings(settings);
  const includePatterns = rules.includeRegex.map((pattern) => new RegExp(pattern, "u"));
  const excludePatterns = rules.excludeRegex.map((pattern) => new RegExp(pattern, "u"));
  const hasIncludeRules = rules.includePathPrefixes.length > 0 || includePatterns.length > 0;

  return {
    normalize: (url) => normalizeUrl(url, rules),
    evaluate: (url) => {
      const normalizedUrl = normalizeUrl(url, rules);
      if (!normalizedUrl) {
        return { accepted: false };
      }
      const parsed = new URL(normalizedUrl);
      const excludedPath = rules.excludePathPrefixes.find((prefix) => matchesPathPrefix(parsed.pathname, prefix));
      if (excludedPath) {
        return {
          accepted: false,
          skip: { rule: `exclude-path:${excludedPath}`, label: `Excluded path prefix ${excludedPath}` }
        };
      }
      const excludedRegexIndex = excludePatterns.findIndex((pattern) => pattern.test(normalizedUrl));
      if (excludedRegexIndex >= 0) {
        const pattern = rules.excludeRegex[excludedRegexIndex] ?? "";
        return {
          accepted: false,
          skip: { rule: `exclude-regex:${pattern}`, label: `Excluded regular expression ${pattern}` }
        };
      }
      const includedByPath = rules.includePathPrefixes.some((prefix) => matchesPathPrefix(parsed.pathname, prefix));
      const includedByRegex = includePatterns.some((pattern) => pattern.test(normalizedUrl));
      if (hasIncludeRules && !includedByPath && !includedByRegex) {
        return {
          accepted: false,
          skip: { rule: "include-rule-miss", label: "Did not match an include rule" }
        };
      }
      return { accepted: true, normalizedUrl };
    }
  };
}
