import type { StoredRun } from "../../shared/types";
import { AppDatabase } from "./app-database";

export class RunStore {
  constructor(private readonly database: AppDatabase) {}

  async listRuns(): Promise<StoredRun[]> {
    return this.database.listRuns();
  }

  async upsertRun(run: StoredRun): Promise<void> {
    await this.database.upsertRun(run);
  }
}
