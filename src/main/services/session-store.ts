import { rm } from "node:fs/promises";
import type { SessionProfile } from "../../shared/types";
import { AppDatabase } from "./app-database";

export class SessionStore {
  constructor(private readonly database: AppDatabase) {}

  async listProfiles(): Promise<SessionProfile[]> {
    return this.database.listProfiles();
  }

  async getProfile(profileId: string): Promise<SessionProfile | undefined> {
    return this.database.getProfile(profileId);
  }

  async saveProfile(profile: SessionProfile): Promise<SessionProfile> {
    return this.database.saveProfile(profile);
  }

  async deleteProfile(profileId: string, removeDir?: string): Promise<boolean> {
    const deleted = await this.database.deleteProfile(profileId);
    if (!deleted) {
      return false;
    }
    if (removeDir) {
      await rm(removeDir, { recursive: true, force: true });
    }
    return true;
  }
}
