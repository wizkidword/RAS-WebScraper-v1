import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { ScrapeJobConfig } from "../../src/shared/types";
import {
  LOCAL_ENRICHMENT_RUNTIME,
  isSupportedLocalEnrichmentPythonVersion,
  requiredLocalEnrichmentPythonPackages
} from "../../src/main/services/local-enrichment-runtime";

function localConfig(overrides: Partial<ScrapeJobConfig> = {}): ScrapeJobConfig {
  return {
    apiProvider: "local",
    useLocalFallbacks: false,
    enrichment: {
      ocrImages: false,
      transcribeAudio: false,
      transcribeVideo: false,
      generateVideoThumbnails: false,
      tagImages: false,
      summarizePages: false
    },
    ...overrides
  } as ScrapeJobConfig;
}

describe("local enrichment runtime", () => {
  it("accepts supported Python versions and identifies only needed packages", () => {
    expect(isSupportedLocalEnrichmentPythonVersion([3, 9, 0])).toBe(true);
    expect(isSupportedLocalEnrichmentPythonVersion([3, 12, 9])).toBe(true);
    expect(isSupportedLocalEnrichmentPythonVersion([3, 8, 18])).toBe(false);
    expect(isSupportedLocalEnrichmentPythonVersion([3, 13, 0])).toBe(false);

    expect(
      requiredLocalEnrichmentPythonPackages(
        localConfig({ enrichment: { ...localConfig().enrichment, ocrImages: true, transcribeVideo: true } })
      )
    ).toEqual(["rapidocr-onnxruntime", "faster-whisper"]);
    expect(requiredLocalEnrichmentPythonPackages(localConfig())).toEqual([]);
  });

  it("keeps the packaged requirements aligned with the runtime validation contract", async () => {
    const requirements = await readFile("scripts/requirements-local-enrichment.txt", "utf8");

    for (const [packageName, version] of Object.entries(LOCAL_ENRICHMENT_RUNTIME.packages)) {
      expect(requirements).toContain(`${packageName}==${version}`);
    }
  });
});
