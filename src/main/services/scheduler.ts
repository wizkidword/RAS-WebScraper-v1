import { randomUUID } from "node:crypto";
import type { ScheduledJob } from "../../shared/types";
import { computeNextRun, withScheduleDefaults, withScheduleDefaultsList } from "../../shared/schedules";
import { ScheduleStore } from "./schedule-store";

export class SchedulerService {
  private timer: NodeJS.Timeout | null = null;
  private schedules: ScheduledJob[] = [];

  constructor(
    private readonly store: ScheduleStore,
    private readonly onSchedulesChanged: (schedules: ScheduledJob[]) => void,
    private readonly onDue: (schedule: ScheduledJob) => Promise<boolean>,
    private readonly log: (message: string) => void
  ) {}

  async start(): Promise<void> {
    this.schedules = withScheduleDefaultsList(await this.store.listSchedules());
    await this.recomputeAll();
    this.timer = setInterval(() => {
      void this.tick();
    }, 30000);
    this.onSchedulesChanged(this.schedules);
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async listSchedules(): Promise<ScheduledJob[]> {
    return this.schedules;
  }

  async saveSchedule(
    schedule: Omit<ScheduledJob, "id" | "createdAt" | "updatedAt" | "lastRunAt" | "nextRunAt"> & { id?: string }
  ): Promise<ScheduledJob> {
    const existing = schedule.id ? this.schedules.find((item) => item.id === schedule.id) : undefined;
    const now = new Date().toISOString();
    const next = withScheduleDefaults({
      id: existing?.id ?? randomUUID(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastRunAt: existing?.lastRunAt,
      nextRunAt: undefined,
      ...schedule
    });
    next.nextRunAt = computeNextRun(next, new Date());
    await this.store.saveSchedule(next);
    this.schedules = [next, ...this.schedules.filter((item) => item.id !== next.id)].sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    this.onSchedulesChanged(this.schedules);
    return next;
  }

  async deleteSchedule(scheduleId: string): Promise<boolean> {
    const deleted = await this.store.deleteSchedule(scheduleId);
    if (!deleted) {
      return false;
    }
    this.schedules = this.schedules.filter((schedule) => schedule.id !== scheduleId);
    this.onSchedulesChanged(this.schedules);
    return true;
  }

  async markTriggered(scheduleId: string, startedAt = new Date(), advanceNextRun = true): Promise<ScheduledJob | undefined> {
    const schedule = this.schedules.find((item) => item.id === scheduleId);
    if (!schedule) {
      return undefined;
    }

    const updated: ScheduledJob = {
      ...withScheduleDefaults(schedule),
      updatedAt: startedAt.toISOString(),
      lastRunAt: startedAt.toISOString()
    };
    updated.nextRunAt = advanceNextRun ? computeNextRun(updated, startedAt) : schedule.nextRunAt;
    await this.store.saveSchedule(updated);
    this.schedules = this.schedules.map((item) => (item.id === updated.id ? updated : item));
    this.onSchedulesChanged(this.schedules);
    return updated;
  }

  private async recomputeAll(): Promise<void> {
    const now = new Date();
    this.schedules = await Promise.all(
      this.schedules.map(async (schedule) => {
        const updated = {
          ...withScheduleDefaults(schedule),
          nextRunAt: computeNextRun(schedule, now)
        };
        await this.store.saveSchedule(updated);
        return updated;
      })
    );
  }

  private async tick(): Promise<void> {
    const now = new Date();
    let changed = false;

    for (const schedule of this.schedules) {
      const normalized = withScheduleDefaults(schedule);
      if (!normalized.enabled || !normalized.nextRunAt || normalized.executionMode === "windows-task") {
        continue;
      }
      const dueAt = new Date(normalized.nextRunAt);
      if (dueAt > now) {
        continue;
      }

      const started = await this.onDue(normalized);
      const updated: ScheduledJob = {
        ...normalized,
        updatedAt: new Date().toISOString(),
        lastRunAt: started ? now.toISOString() : normalized.lastRunAt
      };
      updated.nextRunAt = computeNextRun(updated, started ? now : new Date(now.getTime() + 10 * 60 * 1000));
      await this.store.saveSchedule(updated);
      this.schedules = this.schedules.map((item) => (item.id === updated.id ? updated : item));
      changed = true;
      this.log(started ? `Scheduled job started: ${updated.name}` : `Scheduled job delayed because another run was active: ${updated.name}`);
    }

    if (changed) {
      this.onSchedulesChanged(this.schedules);
    }
  }
}
