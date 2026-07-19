import { randomUUID } from "node:crypto";
import { Builder, By, until, WebDriver } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import type { LoginSessionRequest, SessionHealthCheck, SessionHealthState, SessionProfile, SessionWindowState } from "../../shared/types";
import { resolveSeleniumManagerPath } from "../runtime-paths";
import {
  ensureSessionProfileDirectory,
  getSessionProfileDirectory,
  isValidSessionProfileId,
  removeSessionProfileDirectory,
  verifySessionProfileDirectory
} from "./session-profile-paths";
import { SessionStore } from "./session-store";
import { evaluateSessionHealthNavigation, isSessionHealthCheckReady } from "./session-health";

const SESSION_HEALTH_MAX_AGE_MS = 10 * 60 * 1_000;
const SESSION_HEALTH_PAGE_TIMEOUT_MS = 20_000;
const SESSION_HEALTH_SELECTOR_TIMEOUT_MS = 10_000;

export interface SessionProfileLease {
  readonly profileId: string;
  release: () => void;
}

export class SessionManager {
  private activeDriver: WebDriver | null = null;
  private activeProfileId?: string;
  private readonly leasedProfileIds = new Set<string>();
  private readonly checkingProfileIds = new Set<string>();

  constructor(
    private readonly store: SessionStore,
    private readonly profilesRootDir: string,
    private readonly onChange: (profiles: SessionProfile[], state: SessionWindowState) => void
  ) {}

  async listProfiles(): Promise<SessionProfile[]> {
    const profiles = await this.store.listProfiles();
    return profiles.flatMap((profile) => {
      const normalized = this.normalizeProfile(profile);
      return normalized ? [normalized] : [];
    });
  }

  getWindowState(): SessionWindowState {
    return {
      active: this.activeDriver !== null,
      profileId: this.activeProfileId
    };
  }

  async openLoginSession(request: LoginSessionRequest): Promise<SessionProfile> {
    if (request.existingProfileId && this.isProfileBusy(request.existingProfileId)) {
      throw new Error("That saved session is currently in use by a scrape run or health check.");
    }

    if (this.activeDriver) {
      await this.closeLoginSession();
    }

    let profile = request.existingProfileId ? await this.getProfile(request.existingProfileId) : undefined;
    const isNewProfile = !profile;

    if (!profile) {
      const id = randomUUID();
      const profileDir = getSessionProfileDirectory(this.profilesRootDir, id);
      if (!profileDir) {
        throw new Error("Unable to create a safe saved-session profile.");
      }
      profile = {
        id,
        name: request.name.trim() || "Saved session",
        profileDir,
        loginUrl: request.loginUrl,
        healthCheck: this.resolveHealthCheck(request),
        health: { status: "unknown", message: "Sign in, then run a configured health check." },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
    } else {
      const healthCheckChanged = Boolean(request.healthCheckUrl || request.expectedHealthUrl || request.expectedHealthSelector);
      profile = {
        ...profile,
        name: request.name.trim() || profile.name,
        loginUrl: request.loginUrl || profile.loginUrl,
        healthCheck: healthCheckChanged ? this.resolveHealthCheck(request) : (profile.healthCheck ?? this.resolveHealthCheck(request)),
        health: { status: "unknown", message: "Sign in, then run a new health check before an automated run." },
        updatedAt: new Date().toISOString()
      };
    }

    let driver: WebDriver | null = null;
    let opened = false;
    try {
      profile.profileDir = await ensureSessionProfileDirectory(this.profilesRootDir, profile.id);
      driver = await this.createDriver(profile.profileDir);
      this.activeDriver = driver;
      this.activeProfileId = profile.id;
      await driver.get(profile.loginUrl || "about:blank");
      await this.store.saveProfile(profile);
      opened = true;
      await this.emitChange();
      return profile;
    } finally {
      if (!opened) {
        if (this.activeDriver === driver) {
          this.activeDriver = null;
          this.activeProfileId = undefined;
        }
        await driver?.quit().catch(() => undefined);
        if (isNewProfile) {
          await removeSessionProfileDirectory(this.profilesRootDir, profile.id).catch(() => undefined);
        }
      }
    }
  }

  async closeLoginSession(): Promise<boolean> {
    if (!this.activeDriver) {
      return false;
    }

    const driver = this.activeDriver;
    this.activeDriver = null;
    this.activeProfileId = undefined;
    await driver.quit().catch(() => undefined);
    await this.emitChange();
    return true;
  }

  async deleteProfile(profileId: string): Promise<boolean> {
    if (!isValidSessionProfileId(profileId) || this.isProfileBusy(profileId)) {
      return false;
    }
    if (this.activeProfileId === profileId) {
      await this.closeLoginSession();
    }
    const profile = await this.getProfile(profileId);
    if (!profile) {
      return false;
    }
    await removeSessionProfileDirectory(this.profilesRootDir, profileId);
    const deleted = await this.store.deleteProfile(profileId);
    await this.emitChange();
    return deleted;
  }

  async touchProfile(profileId?: string): Promise<SessionProfile | undefined> {
    if (!profileId) {
      return undefined;
    }
    const profile = await this.getProfile(profileId);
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
    if (!isValidSessionProfileId(profileId)) {
      return undefined;
    }
    const profile = await this.store.getProfile(profileId);
    return profile ? this.normalizeProfile(profile) : undefined;
  }

  /**
   * Opens a short-lived Chrome instance with the saved profile and records a
   * health result without reading or exposing cookie values.
   */
  async checkSessionHealth(profileId: string, options: { force?: boolean } = {}): Promise<SessionProfile> {
    if (!isValidSessionProfileId(profileId)) {
      throw new Error("Saved-session profile ID is invalid.");
    }
    if (this.activeProfileId === profileId || this.isProfileLeased(profileId) || this.checkingProfileIds.has(profileId)) {
      throw new Error("Close the active session and wait for any scrape or health check before checking this saved session.");
    }

    const profile = await this.getProfile(profileId);
    if (!profile) {
      throw new Error("Saved session not found.");
    }
    if (!options.force && this.isHealthFresh(profile.health)) {
      return profile;
    }

    const healthCheck = profile.healthCheck ?? (profile.loginUrl ? { url: profile.loginUrl } : undefined);
    if (!isSessionHealthCheckReady(healthCheck)) {
      return this.saveHealth(profile, {
        status: "unknown",
        message: "Add an expected signed-in URL or page selector before this session can be confirmed."
      });
    }

    this.checkingProfileIds.add(profileId);
    let driver: WebDriver | undefined;
    try {
      const profileDir = await verifySessionProfileDirectory(this.profilesRootDir, profileId);
      driver = await this.createDriver(profileDir);
      await driver.manage().setTimeouts({ pageLoad: SESSION_HEALTH_PAGE_TIMEOUT_MS, script: SESSION_HEALTH_PAGE_TIMEOUT_MS, implicit: 0 });
      await driver.get(healthCheck.url);
      const currentUrl = await driver.getCurrentUrl();
      let selectorFound = !healthCheck.expectedSelector;
      if (healthCheck.expectedSelector) {
        try {
          await driver.wait(until.elementLocated(By.css(healthCheck.expectedSelector)), SESSION_HEALTH_SELECTOR_TIMEOUT_MS);
          selectorFound = true;
        } catch {
          selectorFound = false;
        }
      }
      return this.saveHealth(profile, evaluateSessionHealthNavigation(healthCheck, currentUrl, selectorFound));
    } catch {
      return this.saveHealth(profile, {
        status: "unknown",
        message: "The session health check could not reach and verify the configured page."
      });
    } finally {
      this.checkingProfileIds.delete(profileId);
      await driver?.quit().catch(() => undefined);
    }
  }

  async markSessionExpired(profileId: string, message: string): Promise<SessionProfile | undefined> {
    const profile = await this.getProfile(profileId);
    return profile ? this.saveHealth(profile, { status: "expired", message }) : undefined;
  }

  acquireProfileLease(profileId?: string): SessionProfileLease | undefined {
    if (!isValidSessionProfileId(profileId) || this.activeProfileId === profileId || this.isProfileBusy(profileId)) {
      return undefined;
    }
    this.leasedProfileIds.add(profileId);
    let released = false;
    return {
      profileId,
      release: () => {
        if (!released) {
          released = true;
          this.leasedProfileIds.delete(profileId);
        }
      }
    };
  }

  private isProfileLeased(profileId: string): boolean {
    return this.leasedProfileIds.has(profileId);
  }

  private isProfileBusy(profileId: string): boolean {
    return this.isProfileLeased(profileId) || this.checkingProfileIds.has(profileId);
  }

  private resolveHealthCheck(request: LoginSessionRequest): SessionHealthCheck {
    return {
      url: request.healthCheckUrl ?? request.loginUrl,
      expectedUrl: request.expectedHealthUrl,
      expectedSelector: request.expectedHealthSelector
    };
  }

  private isHealthFresh(health: SessionHealthState | undefined): boolean {
    if (!health?.checkedAt) {
      return false;
    }
    const checkedAt = new Date(health.checkedAt).getTime();
    return Number.isFinite(checkedAt) && Date.now() - checkedAt >= 0 && Date.now() - checkedAt < SESSION_HEALTH_MAX_AGE_MS;
  }

  private async saveHealth(profile: SessionProfile, health: SessionHealthState): Promise<SessionProfile> {
    const updated: SessionProfile = {
      ...profile,
      health: {
        ...health,
        checkedAt: new Date().toISOString()
      },
      updatedAt: new Date().toISOString()
    };
    await this.store.saveProfile(updated);
    await this.emitChange();
    return updated;
  }

  private normalizeProfile(profile: SessionProfile): SessionProfile | undefined {
    const profileDir = getSessionProfileDirectory(this.profilesRootDir, profile.id);
    return profileDir ? { ...profile, profileDir } : undefined;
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
    this.onChange(await this.listProfiles(), this.getWindowState());
  }
}
