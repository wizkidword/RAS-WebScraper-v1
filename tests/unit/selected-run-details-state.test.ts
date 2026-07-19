import { describe, expect, it } from "vitest";
import type { RunManifest, RunReportBundle } from "../../src/shared/types";
import { defaultConfig } from "../../src/renderer/app-shell-support";
import {
  createManifestConfigSummary,
  selectAvailableReportFiles
} from "../../src/renderer/hooks/use-selected-run-details-state";

describe("selected run details state", () => {
  it("summarizes the saved run configuration and handles unavailable manifests", () => {
    expect(createManifestConfigSummary(null)).toBeNull();

    const manifest = {
      config: {
        ...defaultConfig,
        allowedDomains: ["example.test"],
        maxPages: 42,
        useLocalFallbacks: true
      }
    } as RunManifest;
    const summary = createManifestConfigSummary(manifest);

    expect(summary).toMatchObject({
      domains: "example.test",
      crawl: expect.stringContaining("42 page target"),
      provider: expect.stringContaining("with local fallback"),
      rules: expect.stringContaining("robots")
    });
  });

  it("returns only report files that are ready to open", () => {
    const reportBundle = {
      files: [
        { id: "markdown", exists: true },
        { id: "csv", exists: false },
        { id: "json", exists: true }
      ]
    } as RunReportBundle;

    expect(selectAvailableReportFiles(reportBundle).map((file) => file.id)).toEqual(["markdown", "json"]);
    expect(selectAvailableReportFiles(null)).toEqual([]);
  });
});
