import type { ScheduleExecutionMode, ScheduledJob } from "./types";

export const DEFAULT_SCHEDULE_EXECUTION_MODE: ScheduleExecutionMode = "app-open";
export const SCHEDULE_TIMEZONE_POLICY = "system-local" as const;
export const SCHEDULE_MISSED_RUN_POLICY = "skip-and-schedule-next" as const;

function parseTimeSegment(value: string | undefined, fallback: number, upperBound: number): number {
  if (!value || !/^\d{1,2}$/.test(value)) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= upperBound ? parsed : fallback;
}

export function parseTimeOfDay(value?: string): { hour: number; minute: number } {
  const [hourRaw = "9", minuteRaw = "0"] = (value ?? "09:00").split(":");
  return {
    hour: parseTimeSegment(hourRaw, 9, 23),
    minute: parseTimeSegment(minuteRaw, 0, 59)
  };
}

export function withScheduleDefaults(schedule: ScheduledJob): ScheduledJob & { executionMode: ScheduleExecutionMode } {
  return {
    ...schedule,
    executionMode: schedule.executionMode ?? DEFAULT_SCHEDULE_EXECUTION_MODE
  };
}

export function withScheduleDefaultsList(schedules: ScheduledJob[]): Array<ScheduledJob & { executionMode: ScheduleExecutionMode }> {
  return schedules.map((schedule) => withScheduleDefaults(schedule));
}

export function computeNextRun(schedule: ScheduledJob, now: Date): string | undefined {
  const normalized = withScheduleDefaults(schedule);
  if (!normalized.enabled) {
    return undefined;
  }

  if (normalized.frequency === "hourly") {
    const hours = Math.max(1, normalized.intervalHours ?? 4);
    const last = normalized.lastRunAt ? new Date(normalized.lastRunAt) : now;
    const next = new Date(last.getTime());
    next.setHours(next.getHours() + hours, 0, 0, 0);
    if (next <= now) {
      next.setTime(now.getTime() + hours * 60 * 60 * 1000);
    }
    return next.toISOString();
  }

  const { hour, minute } = parseTimeOfDay(normalized.timeOfDay);
  const next = new Date(now);
  next.setSeconds(0, 0);
  next.setHours(hour, minute, 0, 0);

  if (normalized.frequency === "daily") {
    if (next <= now) {
      next.setDate(next.getDate() + 1);
    }
    return next.toISOString();
  }

  const weekdays = normalized.weekdays && normalized.weekdays.length > 0 ? normalized.weekdays : [1];
  for (let offset = 0; offset < 8; offset += 1) {
    const candidate = new Date(next);
    candidate.setDate(candidate.getDate() + offset);
    if (weekdays.includes(candidate.getDay()) && candidate > now) {
      return candidate.toISOString();
    }
  }

  next.setDate(next.getDate() + 7);
  return next.toISOString();
}
