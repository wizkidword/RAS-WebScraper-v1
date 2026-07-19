export interface UrlCanonicalizationPolicy {
  /** Sort retained query parameters so equivalent parameter orderings share one crawl key. */
  sortQueryParameters?: boolean;
  /** Remove configured tracking parameters while preserving every other query parameter. */
  dropTrackingParameters?: boolean;
  /** Case-insensitive exact names or `*` suffix wildcards, such as `utm_*`. */
  trackingParameterPatterns?: readonly string[];
}

export const DEFAULT_URL_CANONICALIZATION_POLICY: Required<UrlCanonicalizationPolicy> = {
  sortQueryParameters: true,
  dropTrackingParameters: true,
  trackingParameterPatterns: ["utm_*", "gclid", "fbclid", "msclkid", "mc_cid", "mc_eid"]
};

function isTrackingParameter(name: string, patterns: readonly string[]): boolean {
  const normalizedName = name.toLowerCase();
  return patterns.some((pattern) => {
    const normalizedPattern = pattern.trim().toLowerCase();
    if (!normalizedPattern) {
      return false;
    }
    return normalizedPattern.endsWith("*")
      ? normalizedName.startsWith(normalizedPattern.slice(0, -1))
      : normalizedName === normalizedPattern;
  });
}

function resolvePolicy(policy: UrlCanonicalizationPolicy): Required<UrlCanonicalizationPolicy> {
  return {
    sortQueryParameters: policy.sortQueryParameters ?? DEFAULT_URL_CANONICALIZATION_POLICY.sortQueryParameters,
    dropTrackingParameters: policy.dropTrackingParameters ?? DEFAULT_URL_CANONICALIZATION_POLICY.dropTrackingParameters,
    trackingParameterPatterns: policy.trackingParameterPatterns ?? DEFAULT_URL_CANONICALIZATION_POLICY.trackingParameterPatterns
  };
}

/**
 * Produces a stable HTTP(S) crawl key without discarding non-tracking query parameters.
 * Invalid, credentialed, and non-HTTP(S) inputs return `null` rather than being coerced.
 */
export function canonicalizeHttpUrl(
  value: string,
  policy: UrlCanonicalizationPolicy = {},
  baseUrl?: string
): string | null {
  if (!value || value.length > 4096) {
    return null;
  }

  try {
    const url = new URL(value, baseUrl);
    if (!(["http:", "https:"].includes(url.protocol)) || !url.hostname || url.username || url.password) {
      return null;
    }

    const effectivePolicy = resolvePolicy(policy);
    url.hostname = url.hostname.toLowerCase().replace(/\.+$/, "");
    if (!url.hostname) {
      return null;
    }
    if ((url.protocol === "http:" && url.port === "80") || (url.protocol === "https:" && url.port === "443")) {
      url.port = "";
    }
    url.pathname = url.pathname || "/";
    url.hash = "";

    const retainedParameters = [...url.searchParams.entries()].filter(
      ([name]) => !effectivePolicy.dropTrackingParameters || !isTrackingParameter(name, effectivePolicy.trackingParameterPatterns)
    );
    if (effectivePolicy.sortQueryParameters) {
      retainedParameters.sort(([leftName], [rightName]) => leftName.localeCompare(rightName));
    }
    url.search = "";
    for (const [name, parameterValue] of retainedParameters) {
      url.searchParams.append(name, parameterValue);
    }

    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Accepts only a same-host canonical declaration resolved against the retrieved final URL.
 * This lets a site collapse equivalent URLs without allowing a page to redirect crawl identity elsewhere.
 */
export function validateDeclaredCanonicalUrl(
  declaredCanonicalUrl: string | undefined,
  finalUrl: string,
  policy: UrlCanonicalizationPolicy = {}
): string | null {
  if (!declaredCanonicalUrl || declaredCanonicalUrl.length > 4096) {
    return null;
  }
  const normalizedFinalUrl = canonicalizeHttpUrl(finalUrl, policy);
  if (!normalizedFinalUrl) {
    return null;
  }
  const normalizedCanonicalUrl = canonicalizeHttpUrl(declaredCanonicalUrl, policy, normalizedFinalUrl);
  if (!normalizedCanonicalUrl) {
    return null;
  }
  try {
    return new URL(normalizedCanonicalUrl).hostname === new URL(normalizedFinalUrl).hostname
      ? normalizedCanonicalUrl
      : null;
  } catch {
    return null;
  }
}
