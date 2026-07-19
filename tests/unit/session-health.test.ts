import { describe, expect, it } from "vitest";
import { capturedOnlyConfiguredLoginPage, evaluateSessionHealthNavigation, isSessionHealthCheckReady } from "../../src/main/services/session-health";
import type { RunManifest, SessionProfile } from "../../src/shared/types";

const profile: SessionProfile = {
  id: "profile-1",
  name: "Example account",
  profileDir: "C:\\profiles\\profile-1",
  loginUrl: "https://portal.example.com/login",
  healthCheck: {
    url: "https://portal.example.com/account",
    expectedUrl: "https://portal.example.com/account",
    expectedSelector: "#account-menu"
  },
  createdAt: "2026-07-18T00:00:00.000Z",
  updatedAt: "2026-07-18T00:00:00.000Z"
};

function manifest(finalUrl: string): RunManifest {
  return {
    run: {
      id: "run-1",
      siteLabel: "portal",
      startUrl: "https://portal.example.com/records",
      rootOutputDir: "C:\\scrapes\\portal",
      trigger: "scheduled",
      status: "completed",
      startedAt: "2026-07-18T00:00:00.000Z",
      counts: { pages: 1, assets: 0, images: 0, documents: 0, audio: 0, video: 0 }
    },
    config: {} as RunManifest["config"],
    pages: [
      {
        id: "page-1",
        runId: "run-1",
        url: "https://portal.example.com/records",
        title: "Sign in",
        textFilePath: "C:\\scrapes\\portal\\text\\page.md",
        metadataFilePath: "C:\\scrapes\\portal\\metadata\\page.json",
        textLength: 12,
        extractedAt: "2026-07-18T00:00:00.000Z",
        counts: { text: 1, images: 0, documents: 0, audio: 0, video: 0 },
        identity: {
          requestedUrl: "https://portal.example.com/records",
          redirectChain: ["https://portal.example.com/records", finalUrl],
          finalUrl,
          normalizedUrlKey: finalUrl,
          retrievedAt: "2026-07-18T00:00:00.000Z",
          navigationStatus: "loaded",
          contentSha256: "a".repeat(64),
          normalizedTextSha256: "b".repeat(64),
          outputPaths: { text: "text/page.md", metadata: "metadata/page.json" },
          robotsDecision: "allowed"
        }
      }
    ],
    assets: []
  };
}

describe("Milestone 9.2 session health", () => {
  it("requires an explicit expected URL or selector before a saved session can be confirmed", () => {
    expect(isSessionHealthCheckReady({ url: "https://portal.example.com/account" })).toBe(false);
    expect(isSessionHealthCheckReady({ url: "https://portal.example.com/account", expectedSelector: "#account-menu" })).toBe(true);
  });

  it("accepts a same-origin signed-in URL while ignoring query values and rejects login redirects", () => {
    expect(
      evaluateSessionHealthNavigation(profile.healthCheck!, "https://portal.example.com/account?tab=overview", true)
    ).toMatchObject({ status: "healthy" });
    expect(
      evaluateSessionHealthNavigation(profile.healthCheck!, "https://portal.example.com/login?return=%2Faccount", false)
    ).toMatchObject({ status: "expired" });
  });

  it("flags only the narrow case where a scheduled run captured exactly the configured login page", () => {
    expect(capturedOnlyConfiguredLoginPage(manifest("https://portal.example.com/login?return=%2Frecords"), profile)).toBe(true);
    expect(capturedOnlyConfiguredLoginPage(manifest("https://portal.example.com/account"), profile)).toBe(false);
    expect(capturedOnlyConfiguredLoginPage({ ...manifest("https://portal.example.com/login"), pages: [] }, profile)).toBe(false);
  });
});
