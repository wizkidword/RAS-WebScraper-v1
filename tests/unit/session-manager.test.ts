import { access, mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { WebDriver } from "selenium-webdriver";
import type { LoginSessionRequest, SessionProfile } from "../../src/shared/types";
import { SessionManager } from "../../src/main/services/session-manager";
import {
  getSessionProfileDirectory,
  removeSessionProfileDirectory
} from "../../src/main/services/session-profile-paths";
import type { SessionStore } from "../../src/main/services/session-store";

class InMemorySessionStore {
  readonly profiles = new Map<string, SessionProfile>();

  async listProfiles(): Promise<SessionProfile[]> {
    return [...this.profiles.values()];
  }

  async getProfile(profileId: string): Promise<SessionProfile | undefined> {
    return this.profiles.get(profileId);
  }

  async saveProfile(profile: SessionProfile): Promise<SessionProfile> {
    this.profiles.set(profile.id, profile);
    return profile;
  }

  async deleteProfile(profileId: string): Promise<boolean> {
    return this.profiles.delete(profileId);
  }
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

async function withProfileRoot(test: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "ras-session-profile-test-"));
  try {
    await test(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const request: LoginSessionRequest = {
  name: "Example login",
  loginUrl: "https://example.com/login"
};

describe("Milestone 4.5 saved-session profile ownership", () => {
  it("derives a direct-child profile directory only from a valid ID", () => {
    const root = "C:\\app-data\\profiles";
    expect(getSessionProfileDirectory(root, "profile-1")).toBe(join(root, "profile-1"));
    expect(getSessionProfileDirectory(root, "../outside")).toBeUndefined();
    expect(getSessionProfileDirectory(root, "profile/child")).toBeUndefined();
    expect(getSessionProfileDirectory(root, "C:\\outside")).toBeUndefined();
  });

  it("does not use a tampered stored path when deleting a profile", async () => {
    await withProfileRoot(async (root) => {
      const store = new InMemorySessionStore();
      const outside = await mkdtemp(join(tmpdir(), "ras-session-outside-"));
      try {
        const profileId = "profile-1";
        const ownedDirectory = join(root, profileId);
        await mkdir(ownedDirectory);
        await writeFile(join(ownedDirectory, "owned.txt"), "remove me");
        await writeFile(join(outside, "must-survive.txt"), "keep me");
        store.profiles.set(profileId, {
          id: profileId,
          name: "Tampered profile",
          profileDir: outside,
          createdAt: "2026-07-18T00:00:00.000Z",
          updatedAt: "2026-07-18T00:00:00.000Z"
        });
        const manager = new SessionManager(store as unknown as SessionStore, root, vi.fn());

        await expect(manager.deleteProfile(profileId)).resolves.toBe(true);
        await expect(exists(join(outside, "must-survive.txt"))).resolves.toBe(true);
        await expect(exists(ownedDirectory)).resolves.toBe(false);
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });
  });

  it("keeps a leased profile from being opened or deleted until the run releases it", async () => {
    await withProfileRoot(async (root) => {
      const store = new InMemorySessionStore();
      const profileId = "profile-1";
      const profileDir = join(root, profileId);
      await mkdir(profileDir);
      store.profiles.set(profileId, {
        id: profileId,
        name: "Leased profile",
        profileDir,
        createdAt: "2026-07-18T00:00:00.000Z",
        updatedAt: "2026-07-18T00:00:00.000Z"
      });
      const manager = new SessionManager(store as unknown as SessionStore, root, vi.fn());
      const lease = manager.acquireProfileLease(profileId);

      expect(lease?.profileId).toBe(profileId);
      await expect(manager.deleteProfile(profileId)).resolves.toBe(false);
      await expect(manager.openLoginSession({ ...request, existingProfileId: profileId })).rejects.toThrow("currently in use");
      expect(await exists(profileDir)).toBe(true);

      lease?.release();
      await expect(manager.deleteProfile(profileId)).resolves.toBe(true);
      expect(await exists(profileDir)).toBe(false);
    });
  });

  it("launches a short-lived saved profile health check and persists a healthy result without exposing browser data", async () => {
    await withProfileRoot(async (root) => {
      const store = new InMemorySessionStore();
      const profileId = "profile-1";
      const profileDir = join(root, profileId);
      await mkdir(profileDir);
      store.profiles.set(profileId, {
        id: profileId,
        name: "Healthy profile",
        profileDir,
        loginUrl: "https://example.com/login",
        healthCheck: {
          url: "https://example.com/account",
          expectedUrl: "https://example.com/account",
          expectedSelector: "#account-menu"
        },
        createdAt: "2026-07-18T00:00:00.000Z",
        updatedAt: "2026-07-18T00:00:00.000Z"
      });
      const manager = new SessionManager(store as unknown as SessionStore, root, vi.fn());
      const setTimeouts = vi.fn().mockResolvedValue(undefined);
      const driver = {
        get: vi.fn().mockResolvedValue(undefined),
        getCurrentUrl: vi.fn().mockResolvedValue("https://example.com/account?tab=home"),
        wait: vi.fn().mockResolvedValue({}),
        manage: vi.fn().mockReturnValue({ setTimeouts }),
        quit: vi.fn().mockResolvedValue(undefined)
      } as unknown as WebDriver;
      (manager as unknown as { createDriver: (profileDir: string) => Promise<WebDriver> }).createDriver = vi.fn().mockResolvedValue(driver);

      const checked = await manager.checkSessionHealth(profileId, { force: true });

      expect(checked.health).toMatchObject({ status: "healthy", message: "The configured signed-in page checks passed." });
      expect(checked.health?.checkedAt).toBeTruthy();
      expect(driver.get).toHaveBeenCalledWith("https://example.com/account");
      expect(setTimeouts).toHaveBeenCalledOnce();
      expect(driver.quit).toHaveBeenCalledOnce();
      expect((await store.getProfile(profileId))?.health?.status).toBe("healthy");
    });
  });

  it("quits a driver, clears active state, and removes a new incomplete profile when login setup fails", async () => {
    await withProfileRoot(async (root) => {
      const store = new InMemorySessionStore();
      const manager = new SessionManager(store as unknown as SessionStore, root, vi.fn());
      const driver = {
        get: vi.fn().mockRejectedValue(new Error("navigation failed")),
        quit: vi.fn().mockResolvedValue(undefined)
      } as unknown as WebDriver;
      (manager as unknown as { createDriver: (profileDir: string) => Promise<WebDriver> }).createDriver = vi.fn().mockResolvedValue(driver);

      await expect(manager.openLoginSession(request)).rejects.toThrow("navigation failed");
      expect(driver.quit).toHaveBeenCalledOnce();
      expect(manager.getWindowState()).toEqual({ active: false, profileId: undefined });
      expect(await store.listProfiles()).toEqual([]);
      expect(await readdir(root)).toEqual([]);
    });
  });

  it("rejects deleting a direct-child link that resolves outside the profile root", async () => {
    await withProfileRoot(async (root) => {
      const profileId = "profile-1";
      const outside = await mkdtemp(join(tmpdir(), "ras-session-link-target-"));
      const profileDir = join(root, profileId);
      try {
        await writeFile(join(outside, "must-survive.txt"), "keep me");
        try {
          const { symlink } = await import("node:fs/promises");
          await symlink(outside, profileDir, process.platform === "win32" ? "junction" : "dir");
        } catch {
          // Some Windows policies do not allow test-created links. The direct
          // path validation is still covered above in those environments.
          return;
        }

        await expect(removeSessionProfileDirectory(root, profileId)).rejects.toThrow("safe directory");
        await expect(exists(join(outside, "must-survive.txt"))).resolves.toBe(true);
      } finally {
        await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
        await rm(outside, { recursive: true, force: true });
      }
    });
  });
});
