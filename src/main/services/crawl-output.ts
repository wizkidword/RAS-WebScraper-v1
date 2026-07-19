import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { URL } from "node:url";
import sanitizeFilename from "sanitize-filename";
import { isTcdbHostname } from "../security/input-policy";

export interface CrawlOutputDirectories {
  root: string;
  text: string;
  images: string;
  documents: string;
  audio: string;
  video: string;
  screenshots: string;
  metadata: string;
  runManifests: string;
  pageEnrichment: string;
  assetEnrichment: string;
  exports: string;
}

export function sanitizeOutputSegment(value: string, fallback: string): string {
  const sanitized = sanitizeFilename(value).trim();
  return sanitized.length > 0 ? sanitized : fallback;
}

function siteLabelFromUrl(input: string): string {
  try {
    return sanitizeFilename(new URL(input).hostname.replace(/^www\./, ""));
  } catch {
    return "scrape-run";
  }
}

function isTcdbUrl(input: string): boolean {
  try {
    return isTcdbHostname(new URL(input).hostname);
  } catch {
    return false;
  }
}

function normalizeIdentity(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Derives the stable site folder name used for a crawl's owned output root. */
export function deriveCrawlOutputLabel(input: string): string {
  try {
    const parsed = new URL(input);
    if (isTcdbUrl(input)) {
      const slug = parsed.pathname.split("/").filter(Boolean).at(-1)?.trim();
      if (slug) {
        return sanitizeOutputSegment(slug.replace(/[-_]+/g, " "), siteLabelFromUrl(input));
      }
    }
  } catch {
    // Fall back to the hostname-derived label below.
  }
  return siteLabelFromUrl(input);
}

function saveDirectoryMatchesLabel(saveDirectory: string, label: string): boolean {
  const baseName = basename(saveDirectory);
  if (normalizeIdentity(baseName) === normalizeIdentity(label)) {
    return true;
  }
  const yearMatch = label.match(/^(\d{4})\s+(.+)$/);
  return Boolean(
    yearMatch &&
      normalizeIdentity(basename(dirname(saveDirectory))) === normalizeIdentity(yearMatch[1]) &&
      normalizeIdentity(baseName) === normalizeIdentity(yearMatch[2])
  );
}

/** Preserves a user-selected folder when it already names this crawl's site. */
export function resolveCrawlOutputDir(saveDirectory: string, startUrl: string): string {
  const scrapeLabel = deriveCrawlOutputLabel(startUrl);
  return saveDirectoryMatchesLabel(saveDirectory, scrapeLabel) ? saveDirectory : join(saveDirectory, scrapeLabel);
}

export function buildCrawlOutputDirectories(rootOutputDir: string): CrawlOutputDirectories {
  return {
    root: rootOutputDir,
    text: join(rootOutputDir, "text"),
    images: join(rootOutputDir, "images"),
    documents: join(rootOutputDir, "documents"),
    audio: join(rootOutputDir, "audio"),
    video: join(rootOutputDir, "video"),
    screenshots: join(rootOutputDir, "screenshots"),
    metadata: join(rootOutputDir, "metadata"),
    runManifests: join(rootOutputDir, "metadata", "run-manifests"),
    pageEnrichment: join(rootOutputDir, "metadata", "page-enrichment"),
    assetEnrichment: join(rootOutputDir, "metadata", "asset-enrichment"),
    exports: join(rootOutputDir, "exports")
  };
}

export async function createCrawlOutputDirectories(rootOutputDir: string): Promise<CrawlOutputDirectories> {
  const directories = buildCrawlOutputDirectories(rootOutputDir);
  await Promise.all(Object.values(directories).map((directory) => mkdir(directory, { recursive: true })));
  return directories;
}

export async function getNextOutputOrdinal(directory: string): Promise<number> {
  try {
    const names = await readdir(directory);
    const highestOrdinal = names.reduce((highest, name) => {
      const ordinal = readOrdinalFromOutputPath(name);
      return ordinal == null ? highest : Math.max(highest, ordinal);
    }, 0);
    return highestOrdinal + 1;
  } catch {
    return 1;
  }
}

export function readOrdinalFromOutputPath(filePath?: string): number | null {
  if (!filePath) {
    return null;
  }
  const match = basename(filePath).match(/^(\d{3,})-/);
  if (!match) {
    return null;
  }
  const ordinal = Number.parseInt(match[1], 10);
  return Number.isFinite(ordinal) ? ordinal : null;
}

/** Keeps index-reused files inside the active crawl root, including on a different drive. */
export function canReuseCrawlOutputPath(rootOutputDir: string, indexedPath?: string): indexedPath is string {
  if (!indexedPath) {
    return false;
  }
  try {
    const absoluteRoot = resolve(rootOutputDir);
    const absoluteIndexedPath = isAbsolute(indexedPath) ? resolve(indexedPath) : resolve(rootOutputDir, indexedPath);
    const relativePath = relative(absoluteRoot, absoluteIndexedPath);
    return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
  } catch {
    return false;
  }
}

/** Writes a complete replacement file or leaves the prior file intact after a write failure. */
export async function writeCrawlFileAtomically(filePath: string, contents: string | Uint8Array): Promise<void> {
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    if (typeof contents === "string") {
      await writeFile(temporaryPath, contents, "utf8");
    } else {
      await writeFile(temporaryPath, contents);
    }
    await rename(temporaryPath, filePath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

export async function writeCrawlJsonAtomically(filePath: string, payload: unknown): Promise<void> {
  await writeCrawlFileAtomically(filePath, JSON.stringify(payload, null, 2));
}

export function buildCrawlMarkdown(title: string, url: string, text: string): string {
  return [`# ${title || "Untitled page"}`, "", `Source: ${url}`, "", text.trim()].join("\n");
}
