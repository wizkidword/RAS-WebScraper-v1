import { describe, expect, it } from "vitest";
import { getExplicitDynamicAction } from "../../src/main/services/dynamic-action-policy";
import type { ScrapeJobConfig } from "../../src/shared/types";

function config(overrides: Partial<ScrapeJobConfig> = {}): ScrapeJobConfig {
  return {
    scrapeMode: "generic-web",
    startUrl: "https://example.com",
    allowedDomains: ["example.com"],
    maxPages: 1,
    saveDirectory: "C:\\scrapes",
    contentTypes: { text: true, images: false, documents: false, audio: false, video: false },
    respectRobots: true,
    avoidTrackers: true,
    captureScreenshots: false,
    crawlDelayMs: 0,
    paginationMode: "auto",
    pageRescrapeMode: "skip-known-pages",
    assetDeduplicationMode: "skip-seen-assets",
    maxScrollRounds: 0,
    maxLoadMoreClicks: 3,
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
    },
    ...overrides
  };
}

describe("explicit dynamic-action policy", () => {
  it("does not grant click authority from legacy click counts alone", () => {
    expect(getExplicitDynamicAction(config())).toBeUndefined();
  });

  it("requires a user selector and honors links-only mode", () => {
    expect(getExplicitDynamicAction(config({ loadMoreSelector: "button[data-load-more]" }))).toEqual({
      selector: "button[data-load-more]",
      maximumClicks: 3
    });
    expect(
      getExplicitDynamicAction(config({ paginationMode: "links-only", loadMoreSelector: "button[data-load-more]" }))
    ).toBeUndefined();
  });
});
