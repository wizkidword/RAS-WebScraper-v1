import { describe, expect, it } from "vitest";
import { parseTimeOfDay } from "../../src/shared/schedules";
import { DEVELOPMENT_RENDERER_CSP, PRODUCTION_RENDERER_CSP } from "../../src/shared/renderer-csp";
import {
  didDeleteRows,
  hostnameMatchesAllowedDomain,
  isHttpUrl,
  isPathWithinRoot,
  isPrivateOrLoopbackIpAddress,
  isTcdbHostname,
  neutralizeCsvCell
} from "../../src/main/security/input-policy";
import {
  getAllowedDevelopmentRendererUrl,
  isApprovedIpcSender,
  isApprovedRendererNavigation,
  isSafeExternalHttpUrl,
  MAIN_WINDOW_WEB_PREFERENCES
} from "../../src/main/security/renderer-security";
import { getEnvCandidatePaths } from "../../src/main/runtime-paths";

describe("Milestone 0 safety baseline", () => {
  it("parses midnight without falling back to 09:00", () => {
    expect(parseTimeOfDay("00:05")).toEqual({ hour: 0, minute: 5 });
    expect(parseTimeOfDay("24:00")).toEqual({ hour: 9, minute: 0 });
    expect(parseTimeOfDay("09:75")).toEqual({ hour: 9, minute: 0 });
  });

  it("matches TCDB only at the hostname boundary", () => {
    expect(isTcdbHostname("tcdb.com")).toBe(true);
    expect(isTcdbHostname("www.tcdb.com")).toBe(true);
    expect(isTcdbHostname("notcdb.com")).toBe(false);
    expect(isTcdbHostname("tcdb.com.evil.example")).toBe(false);
  });

  it("supports exact and subdomain allowed-domain rules", () => {
    expect(hostnameMatchesAllowedDomain("cards.example.com", "example.com")).toBe(true);
    expect(hostnameMatchesAllowedDomain("example.com", "example.com", false)).toBe(true);
    expect(hostnameMatchesAllowedDomain("cards.example.com", "example.com", false)).toBe(false);
    expect(hostnameMatchesAllowedDomain("notexample.com", "example.com")).toBe(false);
  });

  it("contains paths below an owned output root", () => {
    expect(isPathWithinRoot("C:\\scrapes\\run-1", "metadata\\run-manifest.json")).toBe(true);
    expect(isPathWithinRoot("C:\\scrapes\\run-1", "C:\\scrapes\\run-1\\images\\capture.png")).toBe(true);
    expect(isPathWithinRoot("C:\\scrapes\\run-1", "..\\other-run\\secret.txt")).toBe(false);
  });

  it("neutralizes spreadsheet formulas before CSV quoting", () => {
    expect(neutralizeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(neutralizeCsvCell("  +cmd")).toBe("'  +cmd");
    expect(neutralizeCsvCell("ordinary text")).toBe("ordinary text");
  });

  it("treats only an immediate positive deletion result as successful", () => {
    expect(didDeleteRows(1)).toBe(true);
    expect(didDeleteRows(0)).toBe(false);
    expect(didDeleteRows(Number.NaN)).toBe(false);
  });

  it("accepts only credential-free HTTP(S) URLs", () => {
    expect(isHttpUrl("https://example.com/path")).toBe(true);
    expect(isHttpUrl("file:///C:/secret.txt")).toBe(false);
    expect(isHttpUrl("https://user:pass@example.com")).toBe(false);
    expect(isSafeExternalHttpUrl("https://example.com")).toBe(true);
    expect(isSafeExternalHttpUrl("javascript:alert(1)")).toBe(false);
  });

  it("detects loopback and private IP targets", () => {
    for (const address of ["127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.1.1", "::1", "fc00::1", "fe80::1"]) {
      expect(isPrivateOrLoopbackIpAddress(address)).toBe(true);
    }
    expect(isPrivateOrLoopbackIpAddress("8.8.8.8")).toBe(false);
  });
});

describe("Milestone 1 renderer boundary", () => {
  it("allows development renderer URLs only from loopback origins", () => {
    expect(getAllowedDevelopmentRendererUrl("http://127.0.0.1:5173")).toBe("http://127.0.0.1:5173/");
    expect(getAllowedDevelopmentRendererUrl("http://localhost:5173")).toBe("http://localhost:5173/");
    expect(getAllowedDevelopmentRendererUrl("https://remote.example")).toBeNull();
    expect(getAllowedDevelopmentRendererUrl("file:///C:/app/index.html")).toBeNull();
  });

  it("permits renderer navigation only to the approved origin or bundled file", () => {
    expect(isApprovedRendererNavigation("http://127.0.0.1:5173/settings", "http://127.0.0.1:5173/")).toBe(true);
    expect(isApprovedRendererNavigation("https://example.com", "http://127.0.0.1:5173/")).toBe(false);
    expect(isApprovedRendererNavigation("file:///C:/app/dist/index.html#section", "file:///C:/app/dist/index.html")).toBe(true);
    expect(isApprovedRendererNavigation("file:///C:/app/dist/other.html", "file:///C:/app/dist/index.html")).toBe(false);
  });

  it("accepts IPC only from the approved main renderer frame", () => {
    expect(isApprovedIpcSender("http://127.0.0.1:5173/", "http://127.0.0.1:5173/", true)).toBe(true);
    expect(isApprovedIpcSender("https://example.com/", "http://127.0.0.1:5173/", true)).toBe(false);
    expect(isApprovedIpcSender("http://127.0.0.1:5173/", "http://127.0.0.1:5173/", false)).toBe(false);
    expect(isApprovedIpcSender("http://127.0.0.1:5173/", null, true)).toBe(false);
  });

  it("uses explicit locked-down BrowserWindow preferences", () => {
    expect(MAIN_WINDOW_WEB_PREFERENCES).toEqual({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false
    });
  });

  it("loads environment files only from user data in packaged builds", () => {
    expect(getEnvCandidatePaths("C:\\app", "C:\\user-data", true)).toEqual([
      "C:\\user-data\\.env.local",
      "C:\\user-data\\.env"
    ]);
  });

  it("keeps production CSP local-only while isolating development WebSocket access", () => {
    expect(PRODUCTION_RENDERER_CSP).toContain("default-src 'self'");
    expect(PRODUCTION_RENDERER_CSP).toContain("img-src 'self' data: blob: ras-artifact:");
    expect(PRODUCTION_RENDERER_CSP).toContain("frame-src 'none'");
    expect(PRODUCTION_RENDERER_CSP).not.toContain("ws://");
    expect(PRODUCTION_RENDERER_CSP).not.toContain("https:");
    expect(PRODUCTION_RENDERER_CSP).not.toContain("file:");
    expect(DEVELOPMENT_RENDERER_CSP).toContain("ws://127.0.0.1:*");
  });
});
