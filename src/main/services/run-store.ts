import type { RunHistoryPage, StoredRun } from "../../shared/types";
import { AppDatabase } from "./app-database";

export class RunStore {
  constructor(private readonly database: AppDatabase) {}

  async listRuns(): Promise<StoredRun[]> {
    return this.database.listRuns();
  }

  async listRunsPage(page: number, pageSize: number): Promise<RunHistoryPage> {
    return this.database.listRunsPage(page, pageSize);
  }

  async getRun(runId: string): Promise<StoredRun | undefined> {
    return this.database.getRun(runId);
  }

  async upsertRun(run: StoredRun): Promise<void> {
    await this.database.upsertRun(run);
  }

  async deleteRuns(runIds: readonly string[]): Promise<string[]> {
    return this.database.deleteRuns(runIds);
  }
}
