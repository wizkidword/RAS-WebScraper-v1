import { describe, expect, it, vi } from "vitest";
import type { ScheduleAttempt, ScheduledJob, ScrapeJobConfig } from "../../src/shared/types";
import { SchedulerService } from "../../src/main/services/scheduler";
import type { ScheduleStore } from "../../src/main/services/schedule-store";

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

function scheduledJob(): ScheduledJob {
  return {
    id: "schedule-1",
    name: "Test schedule",
    frequency: "daily",
    executionMode: "windows-task",
    enabled: true,
    runConfig: config,
    timeOfDay: "09:00",
    createdAt: "2026-07-18T09:00:00.000Z",
    updatedAt: "2026-07-18T09:00:00.000Z"
  };
}

class InMemoryScheduleStore {
  readonly records = new Map<string, ScheduledJob>();

  constructor(schedule: ScheduledJob) {
    this.records.set(schedule.id, schedule);
  }

  async listSchedules(): Promise<ScheduledJob[]> {
    return [...this.records.values()];
  }

  async getSchedule(scheduleId: string): Promise<ScheduledJob | undefined> {
    return this.records.get(scheduleId);
  }

  async saveSchedule(schedule: ScheduledJob): Promise<ScheduledJob> {
    this.records.set(schedule.id, schedule);
    return schedule;
  }

  async deleteSchedule(scheduleId: string): Promise<boolean> {
    return this.records.delete(scheduleId);
  }
}

describe("SchedulerService", () => {
  it("loads schedule state without starting a timer so headless runs can be recorded", async () => {
    const store = new InMemoryScheduleStore(scheduledJob());
    const scheduler = new SchedulerService(store as unknown as ScheduleStore, () => undefined, async () => true, () => undefined);

    await scheduler.loadSchedules();
    const attempt: ScheduleAttempt = {
      source: "windows-task",
      status: "running",
      startedAt: "2026-07-18T10:00:00.000Z",
      runId: "run-1"
    };
    const marked = await scheduler.markTriggered("schedule-1", attempt);

    expect(marked?.lastRunAt).toBe(attempt.startedAt);
    expect(marked?.lastAttempt).toEqual(attempt);
    expect((await store.getSchedule("schedule-1"))?.lastAttempt).toEqual(attempt);
  });

  it("records rejected attempts and ignores stale run completions", async () => {
    const store = new InMemoryScheduleStore(scheduledJob());
    const scheduler = new SchedulerService(store as unknown as ScheduleStore, () => undefined, async () => true, () => undefined);
    await scheduler.loadSchedules();

    const rejected = await scheduler.recordRejectedAttempt(
      "schedule-1",
      "ui",
      "A scrape run is already in progress.",
      new Date("2026-07-18T10:00:00.000Z")
    );
    expect(rejected?.lastAttempt).toMatchObject({ source: "ui", status: "rejected" });
    expect(rejected?.lastRunAt).toBeUndefined();
    expect(rejected?.lastFailureReason).toBe("A scrape run is already in progress.");

    await scheduler.markTriggered("schedule-1", {
      source: "windows-task",
      status: "running",
      startedAt: "2026-07-18T11:00:00.000Z",
      runId: "current-run"
    });
    await scheduler.completeAttempt("schedule-1", "old-run", "failed", "stale error");
    expect((await store.getSchedule("schedule-1"))?.lastAttempt?.status).toBe("running");

    await scheduler.completeAttempt("schedule-1", "current-run", "failed", "network failure", new Date("2026-07-18T11:02:00.000Z"));
    expect((await store.getSchedule("schedule-1"))?.lastAttempt).toMatchObject({
      status: "failed",
      completedAt: "2026-07-18T11:02:00.000Z",
      failureReason: "network failure"
    });
    expect((await store.getSchedule("schedule-1"))?.lastFailureReason).toBe("network failure");
  });

  it("retries automatic schedule failures with a bounded backoff and records successful completion separately", async () => {
    const store = new InMemoryScheduleStore({ ...scheduledJob(), executionMode: "app-open" });
    const scheduler = new SchedulerService(store as unknown as ScheduleStore, () => undefined, async () => true, () => undefined);
    await scheduler.loadSchedules();

    await scheduler.markTriggered(
      "schedule-1",
      { source: "ui", status: "running", startedAt: "2026-07-18T10:00:00.000Z", runId: "first-run" },
      { retryOnFailure: true }
    );
    const failed = await scheduler.completeAttempt(
      "schedule-1",
      "first-run",
      "failed",
      "temporary failure",
      new Date("2026-07-18T10:02:00.000Z")
    );
    expect(failed?.retryState).toEqual({ consecutiveFailures: 1, nextRetryAt: "2026-07-18T10:07:00.000Z" });
    expect(failed?.nextRunAt).toBe("2026-07-18T10:07:00.000Z");
    expect(failed?.lastSuccessfulRunAt).toBeUndefined();

    await scheduler.markTriggered(
      "schedule-1",
      { source: "ui", status: "running", startedAt: "2026-07-18T10:07:00.000Z", runId: "retry-run" },
      { retryOnFailure: true }
    );
    const completed = await scheduler.completeAttempt(
      "schedule-1",
      "retry-run",
      "completed",
      undefined,
      new Date("2026-07-18T10:08:00.000Z")
    );
    expect(completed?.lastSuccessfulRunAt).toBe("2026-07-18T10:08:00.000Z");
    expect(completed?.retryState).toBeUndefined();

    for (const [index, startedAt] of ["2026-07-18T11:00:00.000Z", "2026-07-18T11:10:00.000Z", "2026-07-18T11:30:00.000Z", "2026-07-18T12:30:00.000Z"].entries()) {
      await scheduler.recordRejectedAttempt(
        "schedule-1",
        "ui",
        "Another run is active.",
        new Date(startedAt),
        true
      );
      const updated = await store.getSchedule("schedule-1");
      expect(updated?.retryState?.consecutiveFailures).toBe(Math.min(index + 1, 3));
    }
    expect((await store.getSchedule("schedule-1"))?.retryState).toEqual({ consecutiveFailures: 3 });
  });

  it("does not overlap scheduler ticks while a due run is still being accepted", async () => {
    const store = new InMemoryScheduleStore({ ...scheduledJob(), executionMode: "app-open" });
    let resolveDue: (started: boolean) => void = () => undefined;
    const onDue = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveDue = resolve;
        })
    );
    const scheduler = new SchedulerService(store as unknown as ScheduleStore, () => undefined, onDue, () => undefined);
    await scheduler.loadSchedules();
    const runtimeScheduler = scheduler as unknown as { schedules: ScheduledJob[]; tick: () => Promise<void> };
    runtimeScheduler.schedules[0] = {
      ...runtimeScheduler.schedules[0],
      nextRunAt: new Date(Date.now() - 1000).toISOString()
    };

    const firstTick = runtimeScheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
    const secondTick = runtimeScheduler.tick();

    expect(onDue).toHaveBeenCalledTimes(1);
    resolveDue(true);
    await Promise.all([firstTick, secondTick]);
  });

  it("preserves a future retry across startup but skips a retry that was missed while the app was closed", async () => {
    const futureRetryAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const futureStore = new InMemoryScheduleStore({
      ...scheduledJob(),
      executionMode: "app-open",
      nextRunAt: futureRetryAt,
      retryState: { consecutiveFailures: 1, nextRetryAt: futureRetryAt }
    });
    const futureScheduler = new SchedulerService(futureStore as unknown as ScheduleStore, () => undefined, async () => true, () => undefined);
    await futureScheduler.loadSchedules();
    expect((await futureStore.getSchedule("schedule-1"))?.nextRunAt).toBe(futureRetryAt);

    const missedStore = new InMemoryScheduleStore({
      ...scheduledJob(),
      executionMode: "app-open",
      nextRunAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      retryState: { consecutiveFailures: 2, nextRetryAt: new Date(Date.now() - 30 * 60 * 1000).toISOString() }
    });
    const missedScheduler = new SchedulerService(missedStore as unknown as ScheduleStore, () => undefined, async () => true, () => undefined);
    await missedScheduler.loadSchedules();
    const missed = await missedStore.getSchedule("schedule-1");
    expect(new Date(missed?.nextRunAt ?? 0).getTime()).toBeGreaterThan(Date.now());
    expect(missed?.retryState).toEqual({ consecutiveFailures: 2 });
  });
});
