export const RUN_ARTIFACT_IDS = {
  runRoot: "run-root",
  metadataRoot: "metadata-root",
  manifest: "manifest"
} as const;

export const RUN_ARTIFACT_PROTOCOL = "ras-artifact";
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;
const RUN_ARTIFACT_ID_PATTERN = /^(run-root|metadata-root|manifest|report:[a-z-]+|page:[A-Za-z0-9-]+:(text|metadata|screenshot|summary)|asset:[A-Za-z0-9-]+:(file|transcript|ocr|tags|thumbnail):\d+)$/;

export type ReportArtifactId =
  | "report:html"
  | "report:media-html"
  | "report:markdown"
  | "report:pages-csv"
  | "report:assets-csv"
  | "report:cards-csv"
  | "report:cards-json";

export type PageArtifactKind = "text" | "metadata" | "screenshot" | "summary";
export type AssetArtifactKind = "file" | "transcript" | "ocr" | "tags" | "thumbnail";

export type RunArtifactId =
  | (typeof RUN_ARTIFACT_IDS)[keyof typeof RUN_ARTIFACT_IDS]
  | ReportArtifactId
  | `page:${string}:${PageArtifactKind}`
  | `asset:${string}:${AssetArtifactKind}:${number}`;

export interface RunArtifactProtocolTarget {
  runId: string;
  artifactId: RunArtifactId;
}

export function isRunArtifactId(value: string): value is RunArtifactId {
  return value.length <= 300 && RUN_ARTIFACT_ID_PATTERN.test(value);
}

export function createRunArtifactUrl(runId: string, artifactId: RunArtifactId): string | undefined {
  if (!RUN_ID_PATTERN.test(runId) || !isRunArtifactId(artifactId)) {
    return undefined;
  }
  const url = new URL(`${RUN_ARTIFACT_PROTOCOL}://artifact/`);
  url.pathname = `/${encodeURIComponent(runId)}/${encodeURIComponent(artifactId)}`;
  return url.toString();
}

export function parseRunArtifactUrl(value: string): RunArtifactProtocolTarget | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== `${RUN_ARTIFACT_PROTOCOL}:` ||
      url.hostname !== "artifact" ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length !== 2) {
      return null;
    }
    const [runId, artifactId] = segments.map((segment) => decodeURIComponent(segment));
    return RUN_ID_PATTERN.test(runId) && isRunArtifactId(artifactId) ? { runId, artifactId } : null;
  } catch {
    return null;
  }
}

export function pageArtifactId(pageId: string, kind: PageArtifactKind): RunArtifactId {
  return `page:${pageId}:${kind}`;
}

export function assetArtifactId(assetId: string, kind: Exclude<AssetArtifactKind, "thumbnail">): RunArtifactId;
export function assetArtifactId(assetId: string, kind: "thumbnail", index: number): RunArtifactId;
export function assetArtifactId(assetId: string, kind: AssetArtifactKind, index = 0): RunArtifactId {
  return `asset:${assetId}:${kind}:${index}`;
}
