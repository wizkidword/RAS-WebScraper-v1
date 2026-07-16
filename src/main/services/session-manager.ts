import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Builder, WebDriver } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import type { LoginSessionRequest, SessionProfile, SessionWindowState } from "../../shared/types";
import { resolveSeleniumManagerPath } from "../runtime-paths";
import { SessionStore } from "./session-store";

export class SessionManager {
  private activeDriver: WebDriver | null = null;
  private activeProfileId?: string;

  constructor(
    private readonly store: SessionStore,
    private readonly profilesRootDir: string,
    private readonly onChange: (profiles: SessionProfile[], state: SessionWindowState) => void
  ) {}

  async listProfiles(): Promise<SessionProfile[]> {
    return this.store.listProfiles();
  }

  getWindowState(): SessionWindowState {
    return {
      active: this.activeDriver !== null,
      profileId: this.activeProfileId
    };
  }

  async openLoginSession(request: LoginSessionRequest): Promise<SessionProfile> {
    if (this.activeDriver) {
      await this.closeLoginSession();
    }

    let profile = request.existingProfileId
      ? await this.store.getProfile(request.existingProfileId)
      : undefined;

    if (!profile) {
      const id = randomUUID();
      profile = {
        id,
        name: request.name.trim() || "Saved session",
        profileDir: join(this.profilesRootDir, id),
        loginUrl: request.loginUrl,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
    } else {
      profile = {
        ...profile,
        name: request.name.trim() || profile.name,
        loginUrl: request.loginUrl || profile.loginUrl,
        updatedAt: new Date().toISOString()
      };
    }

    await mkdir(profile.profileDir, { recursive: true });
    this.activeDriver = await this.createDriver(profile.profileDir);
    this.activeProfileId = profile.id;
    await this.activeDriver.get(profile.loginUrl || "about:blank");
    await this.store.saveProfile(profile);
    await this.emitChange();
    return profile;
  }

  async closeLoginSession(): Promise<boolean> {
    if (!this.activeDriver) {
      return false;
    }

    await this.activeDriver.quit().catch(() => undefined);
    this.activeDriver = null;
    this.activeProfileId = undefined;
    await this.emitChange();
    return true;
  }

  async deleteProfile(profileId: string): Promise<boolean> {
    if (this.activeProfileId === profileId) {
      await this.closeLoginSession();
    }
    const profile = await this.store.getProfile(profileId);
    if (!profile) {
      return false;
    }
    const deleted = await this.store.deleteProfile(profileId, profile.profileDir);
    await this.emitChange();
    return deleted;
  }

  async touchProfile(profileId?: string): Promise<SessionProfile | undefined> {
    if (!profileId) {
      return undefined;
    }
    const profile = await this.store.getProfile(profileId);
    if (!profile) {
      return undefined;
    }
    const updated: SessionProfile = {
      ...profile,
      updatedAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString()
    };
    await this.store.saveProfile(updated);
    await this.emitChange();
    return updated;
  }

  async getProfile(profileId?: string): Promise<SessionProfile | undefined> {
    if (!profileId) {
      return undefined;
    }
    return this.store.getProfile(profileId);
  }

  private async createDriver(profileDir: string): Promise<WebDriver> {
    const seleniumManagerPath = resolveSeleniumManagerPath();
    if (seleniumManagerPath) {
      process.env.SE_MANAGER_PATH = seleniumManagerPath;
    }
    const options = new chrome.Options();
    options.addArguments(`--user-data-dir=${profileDir}`);
    options.addArguments("--window-size=1440,960");
    options.addArguments("--disable-blink-features=AutomationControlled");
    return new Builder().forBrowser("chrome").setChromeOptions(options).build();
  }

  private async emitChange(): Promise<void> {
    this.onChange(await this.store.listProfiles(), this.getWindowState());
  }
}
