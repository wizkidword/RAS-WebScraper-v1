import { describe, expect, it, vi } from "vitest";
import { RunCoordinator, type RunControl } from "../../src/main/services/run-coordinator";
import type { ScrapeJobConfig } from "../../src/shared/types";

const config: ScrapeJobConfig = {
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
  paginationMode: "links-only",
  pageRescrapeMode: "skip-known-pages",
  assetDeduplicationMode: "skip-seen-assets",
  maxScrollRounds: 0,
  maxLoadMoreClicks: 0,
  finishTcdbFamily: false,
  tcdbFamilyHardPageLimit: 500,
  maxVideoAudioBytesMB: 1,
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
    maxSummaryChars: 0,
    maxImageBytesMB: 0,
    maxAudioBytesMB: 0,
    maxVideoAudioBytesMB: 0
  }
};

function deferredControl(): { control: RunControl; complete: () => void; stop: ReturnType<typeof vi.fn> } {
  let complete = () => undefined;
  const finished = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const stop = vi.fn(async () => undefined);
  return {
    control: { stop, finished },
    complete,
    stop
  };
}

describe("RunCoordinator", () => {
  it("serializes rapid starts and preserves the first run identity", async () => {
    const coordinator = new RunCoordinator((prefix) => `${prefix ?? "manual"}-run`);
    const firstControl = deferredControl();
    const first = await coordinator.start(config, async (context) => {
      expect(context.runId).toBe("manual-run");
      expect(Object.isFrozen(context.config)).toBe(true);
      expect(Object.isFrozen(context.config.allowedDomains)).toBe(true);
      return firstControl.control;
    });
    const second = await coordinator.start(config, async () => deferredControl().control);

    expect(first).toEqual({ ok: true, runId: "manual-run" });
    expect(second).toEqual({ ok: false, error: "A scrape run is already in progress." });

    firstControl.complete();
    await coordinator.waitForCompletion("manual-run");
    expect(coordinator.getSnapshot()).toEqual({ state: "failed" });
  });

  it("ignores terminal callbacks from an older run", async () => {
    const ids = ["first-run", "second-run"];
    const coordinator = new RunCoordinator(() => ids.shift() ?? "unexpected-run");
    const firstControl = deferredControl();
    const first = await coordinator.start(config, async () => firstControl.control);

    await coordinator.markTerminal(first.runId!, "completed");
    firstControl.complete();
    await coordinator.waitForCompletion(first.runId!);

    const secondControl = deferredControl();
    const second = await coordinator.start(config, async () => secondControl.control);
    expect(coordinator.registerChildProcess(first.runId!, { terminate: async () => undefined })).toBe(false);
    await coordinator.markTerminal(first.runId!, "failed");

    expect(coordinator.getSnapshot()).toMatchObject({ state: "running", runId: second.runId });

    await coordinator.markTerminal(second.runId!, "completed");
    secondControl.complete();
    await coordinator.waitForCompletion(second.runId!);
    expect(coordinator.getSnapshot()).toEqual({ state: "completed" });
  });

  it("stops the active run once and reports it as cancelled", async () => {
    const coordinator = new RunCoordinator(() => "stoppable-run");
    const control = deferredControl();
    const driver = { quit: vi.fn(async () => undefined) };
    const childProcess = { terminate: vi.fn(async () => undefined) };
    let abortObserved = false;
    control.stop.mockImplementation(async () => control.complete());
    const started = await coordinator.start(config, async (context) => {
      context.abortSignal.addEventListener("abort", () => {
        abortObserved = true;
      });
      return control.control;
    });
    expect(coordinator.registerSeleniumDriver(started.runId!, driver)).toBe(true);
    expect(coordinator.registerChildProcess(started.runId!, childProcess)).toBe(true);

    await expect(coordinator.stop()).resolves.toBe(true);
    expect(abortObserved).toBe(true);
    expect(driver.quit).toHaveBeenCalledTimes(1);
    expect(childProcess.terminate).toHaveBeenCalledTimes(1);
    expect(control.stop).toHaveBeenCalledTimes(1);
    expect(coordinator.getSnapshot()).toEqual({ state: "cancelled" });
    await expect(coordinator.stop()).resolves.toBe(false);
    await coordinator.waitForCompletion(started.runId!);
  });
});
