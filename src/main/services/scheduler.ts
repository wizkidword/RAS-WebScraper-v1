import { randomUUID } from "node:crypto";
import type { ScheduleAttempt, ScheduleAttemptSource, ScheduleAttemptStatus, ScheduleRetryState, ScheduledJob } from "../../shared/types";
import { computeNextRun, withScheduleDefaults, withScheduleDefaultsList } from "../../shared/schedules";
import { ScheduleStore } from "./schedule-store";

type ScheduleInput = Omit<ScheduledJob, "id" | "createdAt" | "updatedAt" | "lastRunAt" | "lastSuccessfulRunAt" | "lastFailureAt" | "lastFailureReason" | "nextRunAt" | "lastAttempt" | "retryState"> & {
  id?: string;
};

interface ScheduleRunOptions {
  advanceNextRun?: boolean;
  retryOnFailure?: boolean;
}

const RETRY_DELAYS_MS = [5, 15, 60].map((minutes) => minutes * 60 * 1000);
const MAX_SCHEDULE_RETRIES = RETRY_DELAYS_MS.length;

export class SchedulerService {
  private timer: NodeJS.Timeout | null = null;
  private schedules: ScheduledJob[] = [];
  private loaded = false;
  private ticking = false;
  private readonly retryableRunIds = new Set<string>();

  constructor(
    private readonly store: ScheduleStore,
    private readonly onSchedulesChanged: (schedules: ScheduledJob[]) => void,
    private readonly onDue: (schedule: ScheduledJob) => Promise<boolean>,
    private readonly log: (message: string) => void
  ) {}

  async loadSchedules(): Promise<void> {
    this.schedules = withScheduleDefaultsList(await this.store.listSchedules());
    await this.recomputeAll();
    this.loaded = true;
    this.onSchedulesChanged(this.schedules);
  }

  async start(): Promise<void> {
    await this.ensureLoaded();
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, 30000);
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async listSchedules(): Promise<ScheduledJob[]> {
    await this.ensureLoaded();
    return this.schedules;
  }

  async saveSchedule(schedule: ScheduleInput): Promise<ScheduledJob> {
    await this.ensureLoaded();
    const existing = schedule.id ? this.schedules.find((item) => item.id === schedule.id) : undefined;
    const now = new Date().toISOString();
    const next = withScheduleDefaults({
      id: existing?.id ?? randomUUID(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastRunAt: existing?.lastRunAt,
      lastSuccessfulRunAt: existing?.lastSuccessfulRunAt,
      lastFailureAt: existing?.lastFailureAt,
      lastFailureReason: existing?.lastFailureReason,
      lastAttempt: existing?.lastAttempt,
      retryState: existing?.retryState,
      nextRunAt: undefined,
      ...schedule
    });
    next.nextRunAt = computeNextRun(next, new Date());
    return this.persistSchedule(next);
  }

  async deleteSchedule(scheduleId: string): Promise<boolean> {
    await this.ensureLoaded();
    const deleted = await this.store.deleteSchedule(scheduleId);
    if (!deleted) {
      return false;
    }
    this.schedules = this.schedules.filter((schedule) => schedule.id !== scheduleId);
    this.onSchedulesChanged(this.schedules);
    return true;
  }

  async markTriggered(
    scheduleId: string,
    attempt: ScheduleAttempt,
    options: ScheduleRunOptions = {}
  ): Promise<ScheduledJob | undefined> {
    const schedule = await this.findSchedule(scheduleId);
    if (!schedule) {
      return undefined;
    }

    const startedAt = new Date(attempt.startedAt);
    const updated: ScheduledJob = {
      ...withScheduleDefaults(schedule),
      updatedAt: startedAt.toISOString(),
      lastRunAt: startedAt.toISOString(),
      lastAttempt: attempt
    };
    updated.nextRunAt = options.advanceNextRun ?? true ? computeNextRun(updated, startedAt) : schedule.nextRunAt;
    const persisted = await this.persistSchedule(updated);
    if (options.retryOnFailure && attempt.runId) {
      this.retryableRunIds.add(attempt.runId);
    }
    return persisted;
  }

  async recordRejectedAttempt(
    scheduleId: string,
    source: ScheduleAttemptSource,
    failureReason: string,
    attemptedAt = new Date(),
    retryOnFailure = false
  ): Promise<ScheduledJob | undefined> {
    const schedule = await this.findSchedule(scheduleId);
    if (!schedule) {
      return undefined;
    }
    const timestamp = attemptedAt.toISOString();
    const retry = this.getRetryPlan(schedule, attemptedAt, retryOnFailure);
    return this.persistSchedule({
      ...schedule,
      updatedAt: timestamp,
      nextRunAt: retry.nextRunAt,
      retryState: retry.retryState,
      lastAttempt: {
        source,
        status: "rejected",
        startedAt: timestamp,
        completedAt: timestamp,
        failureReason
      },
      lastFailureAt: timestamp,
      lastFailureReason: failureReason
    });
  }

  async completeAttempt(
    scheduleId: string,
    runId: string,
    status: Extract<ScheduleAttemptStatus, "completed" | "failed" | "cancelled">,
    failureReason?: string,
    completedAt = new Date()
  ): Promise<ScheduledJob | undefined> {
    const schedule = await this.findSchedule(scheduleId);
    const retryOnFailure = this.retryableRunIds.delete(runId);
    if (!schedule || schedule.lastAttempt?.runId !== runId || schedule.lastAttempt.status !== "running") {
      return undefined;
    }

    const retry = status === "failed"
      ? this.getRetryPlan(schedule, completedAt, retryOnFailure)
      : { nextRunAt: schedule.nextRunAt, retryState: undefined };
    return this.persistSchedule({
      ...schedule,
      updatedAt: completedAt.toISOString(),
      lastSuccessfulRunAt: status === "completed" ? completedAt.toISOString() : schedule.lastSuccessfulRunAt,
      lastFailureAt: status === "failed" ? completedAt.toISOString() : schedule.lastFailureAt,
      lastFailureReason: status === "failed" ? failureReason || "The scheduled run failed." : schedule.lastFailureReason,
      nextRunAt: retry.nextRunAt,
      retryState: retry.retryState,
      lastAttempt: {
        ...schedule.lastAttempt,
        status,
        completedAt: completedAt.toISOString(),
        failureReason: failureReason || undefined
      }
    });
  }

  private getRetryPlan(
    schedule: ScheduledJob,
    now: Date,
    retryOnFailure: boolean
  ): { nextRunAt?: string; retryState?: ScheduleRetryState } {
    const retryEligible = retryOnFailure && schedule.enabled && schedule.executionMode !== "windows-task";
    if (!retryEligible) {
      return {
        nextRunAt: computeNextRun(schedule, now),
        retryState: undefined
      };
    }

    const consecutiveFailures = (schedule.retryState?.consecutiveFailures ?? 0) + 1;
    if (consecutiveFailures > MAX_SCHEDULE_RETRIES) {
      return {
        nextRunAt: computeNextRun(schedule, now),
        retryState: { consecutiveFailures: MAX_SCHEDULE_RETRIES }
      };
    }

    const nextRetryAt = new Date(now.getTime() + RETRY_DELAYS_MS[consecutiveFailures - 1]).toISOString();
    return {
      nextRunAt: nextRetryAt,
      retryState: { consecutiveFailures, nextRetryAt }
    };
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) {
      await this.loadSchedules();
    }
  }

  private async findSchedule(scheduleId: string): Promise<ScheduledJob | undefined> {
    await this.ensureLoaded();
    return this.schedules.find((schedule) => schedule.id === scheduleId);
  }

  private async persistSchedule(schedule: ScheduledJob): Promise<ScheduledJob> {
    await this.store.saveSchedule(schedule);
    this.schedules = [schedule, ...this.schedules.filter((item) => item.id !== schedule.id)].sort((left, right) =>
      left.name.localeCompare(right.name)
    );
    this.onSchedulesChanged(this.schedules);
    return schedule;
  }

  private async recomputeAll(): Promise<void> {
    const now = new Date();
    this.schedules = await Promise.all(
      this.schedules.map(async (schedule) => {
        const retryAt = schedule.retryState?.nextRetryAt ? new Date(schedule.retryState.nextRetryAt) : undefined;
        const preserveRetry =
          retryAt &&
          Number.isFinite(retryAt.getTime()) &&
          retryAt > now &&
          schedule.enabled &&
          schedule.executionMode !== "windows-task";
        const updated = {
          ...withScheduleDefaults(schedule),
          nextRunAt: preserveRetry ? retryAt.toISOString() : computeNextRun(schedule, now),
          retryState: preserveRetry
            ? schedule.retryState
            : schedule.retryState?.consecutiveFailures
              ? { consecutiveFailures: schedule.retryState.consecutiveFailures }
              : undefined
        };
        await this.store.saveSchedule(updated);
        return updated;
      })
    );
  }

  private async delaySchedule(schedule: ScheduledJob, now: Date): Promise<void> {
    await this.persistSchedule({
      ...withScheduleDefaults(schedule),
      updatedAt: now.toISOString(),
      nextRunAt: computeNextRun(schedule, now),
      retryState: undefined
    });
  }

  private async tick(): Promise<void> {
    if (this.ticking) {
      return;
    }
    this.ticking = true;
    try {
      await this.ensureLoaded();
      const now = new Date();

      for (const schedule of [...this.schedules]) {
        const normalized = withScheduleDefaults(schedule);
        if (!normalized.enabled || !normalized.nextRunAt || normalized.executionMode === "windows-task") {
          continue;
        }
        const dueAt = new Date(normalized.nextRunAt);
        if (dueAt > now) {
          continue;
        }

        try {
          const started = await this.onDue(normalized);
          if (started) {
            this.log(`Scheduled job started: ${normalized.name}`);
            continue;
          }

          const current = this.schedules.find((item) => item.id === normalized.id);
          if (!current?.nextRunAt || new Date(current.nextRunAt) <= now) {
            await this.delaySchedule(normalized, now);
          }
          this.log(`Scheduled job was not started: ${normalized.name}`);
        } catch (error) {
          await this.delaySchedule(normalized, now);
          this.log(`Scheduled job failed before starting: ${normalized.name} (${error instanceof Error ? error.message : "Unknown error"})`);
        }
      }
    } finally {
      this.ticking = false;
    }
  }
}
