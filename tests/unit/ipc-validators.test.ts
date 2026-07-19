import { describe, expect, it } from "vitest";
import { requireRunArtifactId, validateSchedule, validateScrapeJobConfig } from "../../src/main/ipc/validators";

function validConfig() {
  return {
    scrapeMode: "generic-web",
    startUrl: "https://example.com/start",
    allowedDomains: ["example.com"],
    maxPages: 10,
    saveDirectory: "C:\\Scrapes",
    contentTypes: { text: true, images: true, documents: false, audio: false, video: false },
    respectRobots: true,
    avoidTrackers: true,
    captureScreenshots: true,
    crawlDelayMs: 1000,
    paginationMode: "auto",
    pageRescrapeMode: "skip-known-pages",
    assetDeduplicationMode: "skip-seen-assets",
    maxScrollRounds: 2,
    maxLoadMoreClicks: 1,
    finishTcdbFamily: false,
    tcdbFamilyHardPageLimit: 500,
    apiProvider: "none",
    useLocalFallbacks: true,
    cloudEnrichment: {
      allowCloudEnrichment: false,
      allowedOrigins: [],
      redactAllQueryParameters: false,
      redactionPatterns: []
    },
    enrichment: {
      ocrImages: false,
      transcribeAudio: false,
      transcribeVideo: false,
      generateVideoThumbnails: false,
      tagImages: false,
      summarizePages: false
    },
    openAiBudget: {
      enabled: false,
      maxOcrCallsPerRun: 0,
      maxTagCallsPerRun: 0,
      maxSummaryCallsPerRun: 0,
      maxTranscriptionsPerRun: 0,
      maxSummaryChars: 100,
      maxImageBytesMB: 1,
      maxAudioBytesMB: 1,
      maxVideoAudioBytesMB: 1
    }
  };
}

describe("Milestone 1 IPC validation", () => {
  it("rejects non-finite and excessive scrape limits", () => {
    expect(() => validateScrapeJobConfig({ ...validConfig(), maxPages: Number.POSITIVE_INFINITY })).toThrow("Max pages is invalid.");
    expect(() => validateScrapeJobConfig({ ...validConfig(), crawlDelayMs: 999999 })).toThrow("Crawl delay is invalid.");
    expect(() => validateScrapeJobConfig({ ...validConfig(), runLimits: { maxQueueSize: 10_001 } })).toThrow("maxQueueSize");
  });

  it("keeps dynamic clicking opt-in through a bounded explicit selector", () => {
    expect(validateScrapeJobConfig({ ...validConfig(), loadMoreSelector: "button[data-load-more]" }).loadMoreSelector).toBe(
      "button[data-load-more]"
    );
    expect(() => validateScrapeJobConfig({ ...validConfig(), loadMoreSelector: "x".repeat(501) })).toThrow(
      "Load-more selector is invalid."
    );
  });

  it("requires an explicit TCDB family hard cap when family completion is enabled", () => {
    expect(
      validateScrapeJobConfig({
        ...validConfig(),
        finishTcdbFamily: true,
        tcdbFamilyHardPageLimit: 25
      }).tcdbFamilyHardPageLimit
    ).toBe(25);
    expect(() =>
      validateScrapeJobConfig({
        ...validConfig(),
        finishTcdbFamily: true,
        tcdbFamilyHardPageLimit: 9
      })
    ).toThrow("TCDB family hard cap must not be below the normal page limit.");
  });

  it("rejects unsafe URLs and malformed artifact identifiers", () => {
    expect(() => validateScrapeJobConfig({ ...validConfig(), startUrl: "file:///C:/secret.txt" })).toThrow("URL is invalid.");
    expect(() => requireRunArtifactId("../secret.txt")).toThrow("Artifact identifier is invalid.");
    expect(requireRunArtifactId("page:page-1:text")).toBe("page:page-1:text");
  });

  it("validates URL-rule expressions before a crawl can start", () => {
    expect(
      validateScrapeJobConfig({
        ...validConfig(),
        urlRules: {
          includePathPrefixes: ["/articles"],
          excludePathPrefixes: ["/account"],
          includeRegex: ["/article-\\d+"],
          excludeRegex: [],
          retainQueryParameters: ["page", "category"],
          removeQueryParameters: ["ref", "session_*"]
        }
      }).urlRules
    ).toMatchObject({ includePathPrefixes: ["/articles"], removeQueryParameters: ["ref", "session_*"] });
    expect(() => validateScrapeJobConfig({
      ...validConfig(),
      urlRules: { includePathPrefixes: [], excludePathPrefixes: [], includeRegex: ["("], excludeRegex: [], retainQueryParameters: [], removeQueryParameters: [] }
    })).toThrow("Regular-expression rules are invalid.");
  });

  it("requires a bounded, exact-origin cloud privacy policy", () => {
    const approved = validateScrapeJobConfig({
      ...validConfig(),
      apiProvider: "openai",
      cloudEnrichment: {
        allowCloudEnrichment: true,
        allowedOrigins: ["https://portal.example.com/"],
        redactAllQueryParameters: true,
        redactionPatterns: ["email-address"]
      }
    });
    expect(approved.cloudEnrichment).toEqual({
      allowCloudEnrichment: true,
      allowedOrigins: ["https://portal.example.com"],
      redactAllQueryParameters: true,
      redactionPatterns: ["email-address"]
    });
    expect(() =>
      validateScrapeJobConfig({
        ...validConfig(),
        cloudEnrichment: { ...validConfig().cloudEnrichment, allowedOrigins: ["https://example.com/private"] }
      })
    ).toThrow("Cloud enrichment origins are invalid.");
  });

  it("validates schedule times and weekday bounds", () => {
    const base = {
      name: "Weekday scrape",
      frequency: "weekly",
      enabled: true,
      executionMode: "app-open",
      runConfig: validConfig(),
      timeOfDay: "09:30",
      weekdays: [1, 2, 3]
    };
    expect(validateSchedule(base).weekdays).toEqual([1, 2, 3]);
    expect(() => validateSchedule({ ...base, timeOfDay: "25:00" })).toThrow("Schedule time is invalid.");
    expect(() => validateSchedule({ ...base, weekdays: [1, 8] })).toThrow("Schedule weekday is invalid.");
  });
});
