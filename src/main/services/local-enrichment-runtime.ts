import type { ScrapeJobConfig } from "../../shared/types";

export type PythonVersion = readonly [major: number, minor: number, patch: number];

export const LOCAL_ENRICHMENT_RUNTIME = {
  python: {
    minimumVersion: [3, 9, 0] as PythonVersion,
    maximumExclusiveVersion: [3, 13, 0] as PythonVersion
  },
  packages: {
    "faster-whisper": "1.2.1",
    "rapidocr-onnxruntime": "1.4.4"
  }
} as const;

export type LocalEnrichmentPythonPackage = keyof typeof LOCAL_ENRICHMENT_RUNTIME.packages;

function comparePythonVersions(left: PythonVersion, right: PythonVersion): number {
  for (let index = 0; index < left.length; index += 1) {
    const difference = left[index] - right[index];
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

export function isSupportedLocalEnrichmentPythonVersion(version: PythonVersion): boolean {
  return (
    comparePythonVersions(version, LOCAL_ENRICHMENT_RUNTIME.python.minimumVersion) >= 0 &&
    comparePythonVersions(version, LOCAL_ENRICHMENT_RUNTIME.python.maximumExclusiveVersion) < 0
  );
}

export function formatPythonVersion(version: PythonVersion): string {
  return version.join(".");
}

export function requiredLocalEnrichmentPythonPackages(config: ScrapeJobConfig): LocalEnrichmentPythonPackage[] {
  if (config.apiProvider !== "local" && !config.useLocalFallbacks) {
    return [];
  }

  const packages: LocalEnrichmentPythonPackage[] = [];
  if (config.enrichment.ocrImages) {
    packages.push("rapidocr-onnxruntime");
  }
  if (config.enrichment.transcribeAudio || config.enrichment.transcribeVideo) {
    packages.push("faster-whisper");
  }
  return packages;
}
