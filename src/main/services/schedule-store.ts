import type { ScheduledJob } from "../../shared/types";
import { AppDatabase } from "./app-database";

export class ScheduleStore {
  constructor(private readonly database: AppDatabase) {}

  async listSchedules(): Promise<ScheduledJob[]> {
    return this.database.listSchedules();
  }

  async getSchedule(scheduleId: string): Promise<ScheduledJob | undefined> {
    return this.database.getSchedule(scheduleId);
  }

  async saveSchedule(schedule: ScheduledJob): Promise<ScheduledJob> {
    return this.database.saveSchedule(schedule);
  }

  async deleteSchedule(scheduleId: string): Promise<boolean> {
    return this.database.deleteSchedule(scheduleId);
  }
}
