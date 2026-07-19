import type { CrawlChangeSummary, SessionHealthStatus, SessionProfile, StoredRun } from "../../shared/types";

export type LocalNotificationKind = "run-completed" | "run-failed" | "change-detected" | "session-expired" | "scheduled-run-blocked";

export interface LocalNotificationPayload {
  kind: LocalNotificationKind;
  title: string;
  body: string;
}

export interface LocalNotificationAdapter {
  isSupported(): boolean;
  show(payload: Pick<LocalNotificationPayload, "title" | "body">): void;
}

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

/** Builds privacy-safe messages: no URLs, output paths, scraped text, error stacks, or session details. */
export function notificationForRun(run: StoredRun): LocalNotificationPayload | undefined {
  if (run.status === "completed") {
    return {
      kind: "run-completed",
      title: "RAS WebScraper run completed",
      body: `${plural(run.counts.pages, "page")} and ${plural(run.counts.assets, "asset")} were saved. Open the app for details.`
    };
  }
  if (run.status === "failed") {
    return {
      kind: "run-failed",
      title: "RAS WebScraper run failed",
      body: "A scrape needs attention. Open the app to review the failure summary."
    };
  }
  return undefined;
}

export function notificationForChanges(summary: CrawlChangeSummary): LocalNotificationPayload | undefined {
  const total =
    summary.pages.added +
    summary.pages.removed +
    summary.pages.changed +
    summary.assets.added +
    summary.assets.removed +
    summary.assets.changed;
  if (total === 0) {
    return undefined;
  }
  return {
    kind: "change-detected",
    title: "RAS WebScraper detected changes",
    body: `${plural(total, "change")} were found in the latest completed run. Open the app to review them.`
  };
}

export function notificationForSessionExpired(): LocalNotificationPayload {
  return {
    kind: "session-expired",
    title: "RAS WebScraper session needs attention",
    body: "A saved session may be signed out or expired. Open the app to sign in again and check its health."
  };
}

export function notificationForScheduledRunBlocked(): LocalNotificationPayload {
  return {
    kind: "scheduled-run-blocked",
    title: "RAS WebScraper scheduled run could not start",
    body: "A saved job was blocked before it started. Open the app to review its health and configuration."
  };
}

/**
 * A tiny main-process-only facade over Electron notifications. It is intentionally
 * unconfigured: notifications are local-only and no event content leaves the device.
 */
export class LocalNotificationService {
  private initializedSessions = false;
  private readonly sessionStatuses = new Map<string, SessionHealthStatus>();

  constructor(
    private readonly adapter: LocalNotificationAdapter,
    private readonly log: (message: string) => void = () => undefined
  ) {}

  notify(payload: LocalNotificationPayload | undefined): boolean {
    if (!payload) {
      return false;
    }
    try {
      if (!this.adapter.isSupported()) {
        return false;
      }
      this.adapter.show(payload);
      return true;
    } catch {
      this.log(`Local notification could not be shown: ${payload.kind}.`);
      return false;
    }
  }

  notifyRun(run: StoredRun): boolean {
    return this.notify(notificationForRun(run));
  }

  notifyChanges(summary: CrawlChangeSummary | undefined): boolean {
    return this.notify(summary ? notificationForChanges(summary) : undefined);
  }

  notifyScheduledRunBlocked(): boolean {
    return this.notify(notificationForScheduledRunBlocked());
  }

  /** Emits only on a transition to expired, avoiding a toast on every startup or refresh. */
  observeSessions(profiles: readonly SessionProfile[]): boolean {
    const next = new Map(profiles.map((profile) => [profile.id, profile.health?.status]));
    const newlyExpired = this.initializedSessions && profiles.some(
      (profile) => profile.health?.status === "expired" && this.sessionStatuses.get(profile.id) !== "expired"
    );
    this.sessionStatuses.clear();
    for (const [profileId, status] of next) {
      if (status) {
        this.sessionStatuses.set(profileId, status);
      }
    }
    this.initializedSessions = true;
    return newlyExpired ? this.notify(notificationForSessionExpired()) : false;
  }
}
