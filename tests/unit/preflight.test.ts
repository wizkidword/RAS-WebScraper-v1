import robotsParser from "robots-parser";
import { describe, expect, it } from "vitest";
import type { PreflightDependencies } from "../../src/main/services/preflight";
import { runScrapePreflight } from "../../src/main/services/preflight";
import type { ScrapeJobConfig } from "../../src/shared/types";

function validConfig(): ScrapeJobConfig {
  return {
    scrapeMode: "generic-web",
    startUrl: "https://example.com/start",
    allowedDomains: ["example.com"],
    maxPages: 10,
    saveDirectory: "C:\\Scrapes",
    contentTypes: { text: true, images: true, documents: false, audio: false, video: false },
    respectRobots: true,
    avoidTrackers: true,
    captureScreenshots: false,
    crawlDelayMs: 1_000,
    paginationMode: "auto",
    pageRescrapeMode: "skip-known-pages",
    assetDeduplicationMode: "skip-seen-assets",
    maxScrollRounds: 2,
    maxLoadMoreClicks: 1,
    finishTcdbFamily: false,
    tcdbFamilyHardPageLimit: 500,
    apiProvider: "none",
    useLocalFallbacks: false,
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
      maxSummaryCallsPerRun: 100,
      maxTranscriptionsPerRun: 0,
      maxImageBytesMB: 1,
      maxAudioBytesMB: 1,
      maxVideoAudioBytesMB: 1
    }
  };
}

function readyDependencies(overrides: Partial<PreflightDependencies> = {}): Partial<PreflightDependencies> {
  return {
    resolveAddresses: async () => ["93.184.216.34"],
    probeOutputDirectory: async () => ({ writable: true, availableBytes: 4 * 1024 * 1024 * 1024 }),
    findExecutable: async () => "C:\\Tools\\tool.exe",
    findChrome: async () => "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    seleniumManagerPath: () => "C:\\Tools\\selenium-manager.exe",
    localEnrichmentScriptPath: () => "C:\\App\\scripts\\local_enrich.py",
    inspectPythonRuntime: async () => ({
      version: [3, 11, 8],
      packages: { "faster-whisper": "1.2.1", "rapidocr-onnxruntime": "1.4.4" }
    }),
    inspectFfmpegVersion: async () => "8.1.1",
    pathExists: async () => true,
    fetchRobots: async () => robotsParser("https://example.com/robots.txt", "User-agent: *\nAllow: /"),
    getSessionProfile: async () => undefined,
    getSessionWindowState: () => ({ active: false }),
    isOpenAiConfigured: () => false,
    ...overrides
  };
}

describe("Milestone 9.1 preflight", () => {
  it("reports a ready target, policy, output folder, browser, and effective safety ceilings", async () => {
    const report = await runScrapePreflight(validConfig(), readyDependencies());

    expect(report.canStart).toBe(true);
    expect(report.checks.every((check) => check.status === "pass")).toBe(true);
    expect(report.checks.find((check) => check.id === "allowed-domains")?.summary).toContain("matches the configured scope");
    expect(report.checks.find((check) => check.id === "effective-limits")?.summary).toContain("10 pages");
  });

  it("blocks private targets before reading robots and explains the problem without exposing network details", async () => {
    let robotsFetched = false;
    const report = await runScrapePreflight(
      validConfig(),
      readyDependencies({
        resolveAddresses: async () => ["127.0.0.1"],
        fetchRobots: async () => {
          robotsFetched = true;
          return robotsParser("https://example.com/robots.txt", "User-agent: *\nAllow: /");
        }
      })
    );

    expect(report.canStart).toBe(false);
    expect(report.checks.find((check) => check.id === "private-network")).toMatchObject({ status: "error" });
    expect(report.checks.find((check) => check.id === "robots")?.summary).toContain("Not checked");
    expect(robotsFetched).toBe(false);
  });

  it("blocks a disallowed starting page and surfaces session, local-tool, and OpenAI fallbacks as actionable checks", async () => {
    const config: ScrapeJobConfig = {
      ...validConfig(),
      sessionProfileId: "missing-session",
      apiProvider: "openai",
      useLocalFallbacks: true,
      enrichment: { ...validConfig().enrichment, transcribeVideo: true, summarizePages: true },
      openAiBudget: { ...validConfig().openAiBudget, enabled: true, maxSummaryCallsPerRun: 7, maxTranscriptionsPerRun: 2 }
    };
    const report = await runScrapePreflight(
      config,
      readyDependencies({
        findExecutable: async () => undefined,
        isOpenAiConfigured: () => true,
        fetchRobots: async () => robotsParser("https://example.com/robots.txt", "User-agent: RAS-WebScraper\nDisallow: /start")
      })
    );

    expect(report.canStart).toBe(false);
    expect(report.checks.find((check) => check.id === "robots")).toMatchObject({ status: "error" });
    expect(report.checks.find((check) => check.id === "session")).toMatchObject({ status: "error" });
    expect(report.checks.find((check) => check.id === "local-tools")).toMatchObject({ status: "warning" });
    expect(report.checks.find((check) => check.id === "openai")).toMatchObject({ status: "warning" });
  });

  it("blocks a saved session that was marked expired by a health check", async () => {
    const config = { ...validConfig(), sessionProfileId: "profile-1" };
    const report = await runScrapePreflight(
      config,
      readyDependencies({
        getSessionProfile: async () => ({
          id: "profile-1",
          name: "Portal session",
          profileDir: "C:\\profiles\\profile-1",
          createdAt: "2026-07-18T00:00:00.000Z",
          updatedAt: "2026-07-18T00:00:00.000Z",
          health: {
            status: "expired",
            checkedAt: "2026-07-18T01:00:00.000Z",
            message: "The expected signed-in page marker was not found."
          }
        })
      })
    );

    expect(report.canStart).toBe(false);
    expect(report.checks.find((check) => check.id === "session")).toMatchObject({ status: "error" });
  });

  it("validates the supported Python version and only the pinned packages required by local enrichment", async () => {
    const config: ScrapeJobConfig = {
      ...validConfig(),
      apiProvider: "local",
      enrichment: { ...validConfig().enrichment, ocrImages: true, transcribeAudio: true }
    };
    const ready = await runScrapePreflight(config, readyDependencies());

    expect(ready.checks.find((check) => check.id === "local-tools")).toMatchObject({
      status: "pass",
      summary: expect.stringContaining("required pinned packages")
    });

    const unsupported = await runScrapePreflight(
      config,
      readyDependencies({
        inspectPythonRuntime: async () => ({
          version: [3, 13, 0],
          packages: { "faster-whisper": "1.2.1", "rapidocr-onnxruntime": "1.4.4" }
        })
      })
    );

    expect(unsupported.canStart).toBe(false);
    expect(unsupported.checks.find((check) => check.id === "local-tools")).toMatchObject({
      status: "error",
      summary: expect.stringContaining("unsupported")
    });
  });

  it("downgrades a missing pinned local package to a warning only when OpenAI fallback is available", async () => {
    const config: ScrapeJobConfig = {
      ...validConfig(),
      apiProvider: "openai",
      useLocalFallbacks: true,
      enrichment: { ...validConfig().enrichment, ocrImages: true }
    };
    const report = await runScrapePreflight(
      config,
      readyDependencies({
        inspectPythonRuntime: async () => ({
          version: [3, 11, 8],
          packages: { "rapidocr-onnxruntime": undefined }
        }),
        isOpenAiConfigured: () => true
      })
    );

    expect(report.canStart).toBe(true);
    expect(report.checks.find((check) => check.id === "local-tools")).toMatchObject({
      status: "warning",
      summary: expect.stringContaining("rapidocr-onnxruntime is not installed")
    });
  });
});
