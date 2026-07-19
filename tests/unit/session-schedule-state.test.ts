import { describe, expect, it } from "vitest";
import type { ScheduledJob } from "../../src/shared/types";
import type { SaveSchedulePayload } from "../../src/renderer/app-shell-support";
import { normalizeSavedSchedules, toggleScheduleWeekday } from "../../src/renderer/hooks/use-session-schedule-state";

describe("session and schedule state", () => {
  it("adds and removes schedule weekdays without mutating the existing draft", () => {
    const draft = { name: "Weekly scrape", weekdays: [1, 4] } as SaveSchedulePayload;

    expect(toggleScheduleWeekday(draft, 2).weekdays).toEqual([1, 2, 4]);
    expect(toggleScheduleWeekday(draft, 4).weekdays).toEqual([1]);
    expect(draft.weekdays).toEqual([1, 4]);
  });

  it("normalizes saved schedules for legacy app-open execution", () => {
    const schedules = [
      { id: "legacy", name: "Legacy schedule", executionMode: undefined },
      { id: "task", name: "Task schedule", executionMode: "windows-task" }
    ] as ScheduledJob[];

    expect(normalizeSavedSchedules(schedules).map((schedule) => schedule.executionMode)).toEqual([
      "app-open",
      "windows-task"
    ]);
    expect(schedules[0].executionMode).toBeUndefined();
  });
});
