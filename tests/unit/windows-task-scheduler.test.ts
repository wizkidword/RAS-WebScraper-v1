import { describe, expect, it } from "vitest";
import { WindowsTaskScheduler } from "../../src/main/services/windows-task-scheduler";
import type { ScheduledJob } from "../../src/shared/types";

const launchContext = {
  executablePath: "C:\\RAS WebScraper\\RAS WebScraper.exe",
  mainScriptPath: "C:\\RAS WebScraper\\dist-electron\\main\\main.js",
  packaged: true,
  workingDirectory: "C:\\RAS WebScraper"
};

const schedule: ScheduledJob = {
  id: "schedule-1",
  name: "Nightly account scrape",
  frequency: "daily",
  executionMode: "windows-task",
  enabled: true,
  runConfig: {} as ScheduledJob["runConfig"],
  timeOfDay: "02:00",
  createdAt: "2026-07-18T00:00:00.000Z",
  updatedAt: "2026-07-18T00:00:00.000Z"
};

function getHealth(inspectedTask: Record<string, unknown>) {
  const scheduler = new WindowsTaskScheduler(
    () => launchContext,
    () => undefined,
    async () => JSON.stringify(inspectedTask),
    () => true
  );
  return scheduler.getHealth(schedule);
}

describe("Milestone 9.3 Windows task health", () => {
  it("reports a registered task when its launch context still matches the running app", async () => {
    await expect(
      getHealth({
        exists: true,
        state: "Ready",
        execute: "C:/RAS WebScraper/RAS WebScraper.exe",
        arguments: '--run-schedule "schedule-1"',
        workingDirectory: "C:\\RAS WebScraper"
      })
    ).resolves.toEqual({
      status: "registered",
      summary: "The Windows background task is registered for this app.",
      taskState: "Ready"
    });
  });

  it("surfaces a stale executable or a missing task as distinct actionable states", async () => {
    await expect(
      getHealth({
        exists: true,
        state: "Ready",
        execute: "C:\\Old Install\\RAS WebScraper.exe",
        arguments: '--run-schedule "schedule-1"',
        workingDirectory: "C:\\RAS WebScraper"
      })
    ).resolves.toMatchObject({ status: "stale-launch-path" });
    await expect(getHealth({ exists: false })).resolves.toMatchObject({ status: "missing" });
  });

  it("does not require a Windows task for app-open schedules", async () => {
    const scheduler = new WindowsTaskScheduler(
      () => launchContext,
      () => undefined,
      async () => {
        throw new Error("Should not inspect a task");
      },
      () => true
    );

    await expect(scheduler.getHealth({ ...schedule, executionMode: "app-open" })).resolves.toMatchObject({ status: "not-required" });
  });
});
