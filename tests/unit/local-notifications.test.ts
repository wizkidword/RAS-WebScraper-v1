import { describe, expect, it, vi } from "vitest";
import {
  LocalNotificationService,
  notificationForChanges,
  notificationForRun,
  notificationForScheduledRunBlocked
} from "../../src/main/services/local-notifications";
import type { CrawlChangeSummary, SessionHealthStatus, SessionProfile, StoredRun } from "../../src/shared/types";

function run(status: StoredRun["status"]): StoredRun {
  return {
    id: "run-1",
    siteLabel: "Example",
    startUrl: "https://example.test",
    rootOutputDir: "C:\\scrapes\\example",
    trigger: "manual",
    startedAt: "2026-07-18T12:00:00.000Z",
    status,
    counts: { pages: 2, assets: 3, images: 2, documents: 0, audio: 0, video: 0 }
  };
}

const changes: CrawlChangeSummary = {
  baselineRunId: "run-0",
  removalsChecked: true,
  pages: { added: 1, removed: 0, changed: 1 },
  assets: { added: 0, removed: 0, changed: 0 },
  highlights: []
};

function profile(status?: SessionHealthStatus): SessionProfile {
  return {
    id: "profile-1",
    name: "Example account",
    profileDir: "C:\\profiles\\profile-1",
    health: status ? { status } : undefined,
    createdAt: "2026-07-18T12:00:00.000Z",
    updatedAt: "2026-07-18T12:00:00.000Z"
  };
}

describe("local notifications", () => {
  it("creates outcome and change notifications without sensitive run details", () => {
    expect(notificationForRun(run("completed"))).toEqual({
      kind: "run-completed",
      title: "RAS WebScraper run completed",
      body: "2 pages and 3 assets were saved. Open the app for details."
    });
    expect(notificationForRun(run("failed"))).toMatchObject({ kind: "run-failed" });
    expect(notificationForRun(run("stopped"))).toBeUndefined();
    expect(notificationForChanges(changes)).toMatchObject({ kind: "change-detected", body: expect.stringContaining("2 changes") });
    expect(notificationForChanges({ ...changes, pages: { added: 0, removed: 0, changed: 0 } })).toBeUndefined();
    expect(notificationForScheduledRunBlocked().body).not.toContain("schedule");
  });

  it("notifies only when a known session transitions to expired", () => {
    const show = vi.fn();
    const service = new LocalNotificationService({ isSupported: () => true, show });

    expect(service.observeSessions([profile("unknown")])).toBe(false);
    expect(service.observeSessions([profile("expired")])).toBe(true);
    expect(service.observeSessions([profile("expired")])).toBe(false);
    expect(service.observeSessions([profile("healthy")])).toBe(false);
    expect(service.observeSessions([profile("expired")])).toBe(true);
    expect(show).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ title: expect.stringContaining("session") }));
  });

  it("quietly does nothing when native notifications are unavailable or fail", () => {
    const unavailable = new LocalNotificationService({ isSupported: () => false, show: vi.fn() });
    expect(unavailable.notifyRun(run("completed"))).toBe(false);

    const log = vi.fn();
    const failing = new LocalNotificationService({ isSupported: () => true, show: () => { throw new Error("toast failure"); } }, log);
    expect(failing.notifyRun(run("completed"))).toBe(false);
    expect(log).toHaveBeenCalledWith("Local notification could not be shown: run-completed.");
  });
});
