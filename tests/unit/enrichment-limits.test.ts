import { describe, expect, it } from "vitest";
import { ENRICHMENT_SAFETY_LIMITS, resolveEnrichmentLimits } from "../../src/main/services/enrichment-limits";
import type { OpenAIBudgetSettings, ScrapeJobConfig } from "../../src/shared/types";

function budget(overrides: Partial<OpenAIBudgetSettings> = {}): OpenAIBudgetSettings {
  return {
    enabled: false,
    maxOcrCallsPerRun: 0,
    maxTagCallsPerRun: 0,
    maxSummaryCallsPerRun: 0,
    maxTranscriptionsPerRun: 0,
    maxSummaryChars: 0,
    maxImageBytesMB: 0,
    maxAudioBytesMB: 0,
    maxVideoAudioBytesMB: 0,
    ...overrides
  };
}

function config(overrides: Partial<ScrapeJobConfig> = {}): ScrapeJobConfig {
  return {
    scrapeMode: "generic-web",
    startUrl: "https://example.com",
    allowedDomains: ["example.com"],
    maxPages: 10,
    saveDirectory: "C:\\scrapes",
    contentTypes: { text: true, images: true, documents: false, audio: true, video: true },
    respectRobots: true,
    avoidTrackers: true,
    captureScreenshots: false,
    crawlDelayMs: 0,
    paginationMode: "auto",
    pageRescrapeMode: "skip-known-pages",
    assetDeduplicationMode: "skip-seen-assets",
    maxScrollRounds: 0,
    maxLoadMoreClicks: 0,
    finishTcdbFamily: false,
    tcdbFamilyHardPageLimit: 500,
    apiProvider: "openai",
    useLocalFallbacks: false,
    cloudEnrichment: {
      allowCloudEnrichment: false,
      allowedOrigins: [],
      redactAllQueryParameters: false,
      redactionPatterns: []
    },
    enrichment: {
      ocrImages: true,
      transcribeAudio: true,
      transcribeVideo: true,
      generateVideoThumbnails: false,
      tagImages: true,
      summarizePages: true
    },
    openAiBudget: budget(),
    ...overrides
  };
}

describe("enrichment financial budgets and safety limits", () => {
  it("keeps fixed safety ceilings when the optional financial budget is disabled", () => {
    const limits = resolveEnrichmentLimits(config({ openAiBudget: budget({ enabled: false }) }));

    expect(limits.operationCalls).toEqual({
      ocr: ENRICHMENT_SAFETY_LIMITS.maxOcrCallsPerRun,
      tag: ENRICHMENT_SAFETY_LIMITS.maxTagCallsPerRun,
      summary: ENRICHMENT_SAFETY_LIMITS.maxSummaryCallsPerRun,
      transcription: ENRICHMENT_SAFETY_LIMITS.maxTranscriptionsPerRun
    });
    expect(limits.openAiOperationCalls).toEqual(limits.operationCalls);
    expect(limits.openAiImageInputBytes).toBe(ENRICHMENT_SAFETY_LIMITS.maxImageBytes);
    expect(limits.openAiAudioInputBytes).toBe(ENRICHMENT_SAFETY_LIMITS.maxAudioBytes);
    expect(limits.openAiSummaryChars).toBe(ENRICHMENT_SAFETY_LIMITS.maxSummaryChars);
  });

  it("uses an enabled financial budget only to tighten the independent limits", () => {
    const limits = resolveEnrichmentLimits(
      config({
        openAiBudget: budget({
          enabled: true,
          maxOcrCallsPerRun: 3,
          maxTagCallsPerRun: 2,
          maxSummaryCallsPerRun: 4,
          maxTranscriptionsPerRun: 1,
          maxSummaryChars: 800,
          maxImageBytesMB: 1,
          maxAudioBytesMB: 1,
          maxVideoAudioBytesMB: 1
        }),
        runLimits: {
          maxEnrichmentCalls: 7,
          maxEnrichmentInputBytes: 1_024 * 1_024
        }
      })
    );

    expect(limits.maxTotalCalls).toBe(7);
    expect(limits.operationCalls.ocr).toBe(ENRICHMENT_SAFETY_LIMITS.maxOcrCallsPerRun);
    expect(limits.openAiOperationCalls).toEqual({ ocr: 3, tag: 2, summary: 4, transcription: 1 });
    expect(limits.maxImageInputBytes).toBe(1_024 * 1_024);
    expect(limits.openAiImageInputBytes).toBe(1_024 * 1_024);
    expect(limits.openAiSummaryChars).toBe(800);
  });

  it("never lets an enabled budget raise a fixed safety ceiling", () => {
    const limits = resolveEnrichmentLimits(
      config({
        openAiBudget: budget({
          enabled: true,
          maxOcrCallsPerRun: 999,
          maxTagCallsPerRun: 999,
          maxSummaryCallsPerRun: 999,
          maxTranscriptionsPerRun: 999,
          maxSummaryChars: 99_999,
          maxImageBytesMB: 99,
          maxAudioBytesMB: 99,
          maxVideoAudioBytesMB: 99
        })
      })
    );

    expect(limits.openAiOperationCalls).toEqual(limits.operationCalls);
    expect(limits.openAiImageInputBytes).toBe(ENRICHMENT_SAFETY_LIMITS.maxImageBytes);
    expect(limits.openAiAudioInputBytes).toBe(ENRICHMENT_SAFETY_LIMITS.maxAudioBytes);
    expect(limits.openAiSummaryChars).toBe(ENRICHMENT_SAFETY_LIMITS.maxSummaryChars);
  });
});
