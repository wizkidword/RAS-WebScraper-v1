import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { lookup } from "mime-types";
import type { RunManifest, StoredRun } from "../../shared/types";
import type { RunArtifactId } from "../../shared/run-artifacts";
import { isPathWithinRoot } from "../security/input-policy";

export interface ResolvedRunArtifact {
  path: string;
  isDirectory: boolean;
  canOpen: boolean;
}

const REPORT_FILES: Record<string, string> = {
  "report:html": "run-report.html",
  "report:media-html": "run-report-media.html",
  "report:markdown": "run-report.md",
  "report:pages-csv": "run-pages.csv",
  "report:assets-csv": "run-assets.csv",
  "report:cards-csv": "run-cards.csv",
  "report:cards-json": "run-cards.json"
};

const OPENABLE_FILE_TYPES = new Map<string, ReadonlySet<string>>([
  [".txt", new Set(["text/plain"])],
  [".md", new Set(["text/markdown"])],
  [".json", new Set(["application/json"])],
  [".csv", new Set(["text/csv"])],
  [".png", new Set(["image/png"])],
  [".jpg", new Set(["image/jpeg"])],
  [".jpeg", new Set(["image/jpeg"])],
  [".webp", new Set(["image/webp"])],
  [".gif", new Set(["image/gif"])],
  [".avif", new Set(["image/avif"])],
  [".pdf", new Set(["application/pdf"])],
  [".mp3", new Set(["audio/mpeg"])],
  [".wav", new Set(["audio/wav", "audio/x-wav"])],
  [".m4a", new Set(["audio/mp4", "audio/x-m4a"])],
  [".mp4", new Set(["video/mp4"])],
  [".webm", new Set(["video/webm"])]
]);

export function canDirectlyOpenArtifactPath(path: string): boolean {
  const extension = extname(path).toLowerCase();
  const allowedMimeTypes = OPENABLE_FILE_TYPES.get(extension);
  const inferredMimeType = lookup(path);
  return Boolean(allowedMimeTypes && typeof inferredMimeType === "string" && allowedMimeTypes.has(inferredMimeType));
}

function getPageArtifactPath(manifest: RunManifest, artifactId: string): string | undefined {
  const match = /^page:([A-Za-z0-9-]+):(text|metadata|screenshot|summary)$/.exec(artifactId);
  if (!match) {
    return undefined;
  }
  const page = manifest.pages.find((candidate) => candidate.id === match[1]);
  if (!page) {
    return undefined;
  }
  switch (match[2]) {
    case "text": return page.textFilePath;
    case "metadata": return page.metadataFilePath;
    case "screenshot": return page.screenshotPath;
    case "summary": return page.summaryFilePath;
  }
}

function getAssetArtifactPath(manifest: RunManifest, artifactId: string): string | undefined {
  const match = /^asset:([A-Za-z0-9-]+):(file|transcript|ocr|tags|thumbnail):(\d+)$/.exec(artifactId);
  if (!match) {
    return undefined;
  }
  const asset = manifest.assets.find((candidate) => candidate.id === match[1]);
  if (!asset) {
    return undefined;
  }
  switch (match[2]) {
    case "file": return asset.filePath;
    case "transcript": return asset.enrichment?.transcriptPath;
    case "ocr": return asset.enrichment?.ocrPath;
    case "tags": return asset.enrichment?.tagsPath;
    case "thumbnail": return asset.enrichment?.thumbnailPaths?.[Number(match[3])];
  }
}

interface LoadedRunManifest {
  path: string;
  manifest: RunManifest;
}

async function loadRunManifest(rootPath: string, runId: string): Promise<LoadedRunManifest | null> {
  const candidates = [
    join(rootPath, "metadata", "run-manifests", `${runId}.json`),
    join(rootPath, "metadata", "run-manifest.json")
  ];
  for (const candidatePath of candidates) {
    try {
      const resolvedPath = await realpath(candidatePath);
      if (!isPathWithinRoot(rootPath, resolvedPath)) {
        continue;
      }
      const manifest = JSON.parse(await readFile(resolvedPath, "utf8")) as RunManifest;
      if (manifest.run?.id === runId && Array.isArray(manifest.pages) && Array.isArray(manifest.assets)) {
        return { path: resolvedPath, manifest };
      }
    } catch {
      // A missing historical manifest is normal for runs written before durable per-run manifests.
    }
  }
  return null;
}

export class RunArtifactService {
  constructor(private readonly getRun: (runId: string) => Promise<StoredRun | undefined>) {}

  async getManifest(runId: string): Promise<RunManifest | null> {
    const run = await this.getRun(runId);
    if (!run) {
      return null;
    }
    try {
      const rootPath = await realpath(run.rootOutputDir);
      return (await loadRunManifest(rootPath, run.id))?.manifest ?? null;
    } catch {
      return null;
    }
  }

  async resolve(runId: string, artifactId: RunArtifactId): Promise<ResolvedRunArtifact | null> {
    const run = await this.getRun(runId);
    if (!run) {
      return null;
    }
    try {
      const rootPath = await realpath(run.rootOutputDir);
      const loadedManifest = await loadRunManifest(rootPath, run.id);
      let candidatePath: string | undefined;

      if (artifactId === "run-root") {
        candidatePath = rootPath;
      } else if (artifactId === "metadata-root") {
        candidatePath = join(rootPath, "metadata");
      } else if (artifactId === "manifest") {
        candidatePath = loadedManifest?.path;
      } else if (artifactId in REPORT_FILES) {
        candidatePath = join(rootPath, "metadata", REPORT_FILES[artifactId]);
      } else {
        if (!loadedManifest) {
          return null;
        }
        candidatePath = getPageArtifactPath(loadedManifest.manifest, artifactId) ?? getAssetArtifactPath(loadedManifest.manifest, artifactId);
      }

      if (!candidatePath) {
        return null;
      }
      const resolvedPath = await realpath(candidatePath);
      if (!isPathWithinRoot(rootPath, resolvedPath)) {
        return null;
      }
      const details = await stat(resolvedPath);
      const isDirectory = details.isDirectory();
      return {
        path: resolvedPath,
        isDirectory,
        canOpen: isDirectory || canDirectlyOpenArtifactPath(resolvedPath)
      };
    } catch {
      return null;
    }
  }

  async readTextSnippet(runId: string, artifactId: RunArtifactId, maxChars: number): Promise<string | null> {
    const artifact = await this.resolve(runId, artifactId);
    if (!artifact || artifact.isDirectory || ![".txt", ".md", ".json", ".csv"].includes(extname(artifact.path).toLowerCase())) {
      return null;
    }
    try {
      const raw = await readFile(artifact.path, "utf8");
      const normalized = raw.replace(/\r\n/g, "\n").trim();
      return normalized ? (normalized.length > maxChars ? `${normalized.slice(0, maxChars).trimEnd()}...` : normalized) : null;
    } catch {
      return null;
    }
  }
}
