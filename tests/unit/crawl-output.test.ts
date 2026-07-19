import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCrawlMarkdown,
  buildCrawlOutputDirectories,
  canReuseCrawlOutputPath,
  createCrawlOutputDirectories,
  deriveCrawlOutputLabel,
  getNextOutputOrdinal,
  readOrdinalFromOutputPath,
  resolveCrawlOutputDir,
  sanitizeOutputSegment,
  writeCrawlFileAtomically,
  writeCrawlJsonAtomically
} from "../../src/main/services/crawl-output";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })));
});

describe("crawl output", () => {
  it("derives stable safe site labels and avoids duplicate site folders", () => {
    expect(deriveCrawlOutputLabel("https://www.example.com/articles")).toBe("example.com");
    expect(deriveCrawlOutputLabel("https://www.tcdb.com/Checklist.cfm/sid/506623/2025-Bowman")).toBe("2025 Bowman");
    expect(sanitizeOutputSegment(" <a:b> ", "fallback")).toBe("ab");
    expect(resolveCrawlOutputDir("C:\\Scrapes\\example.com", "https://example.com")).toBe("C:\\Scrapes\\example.com");
    expect(resolveCrawlOutputDir("C:\\Scrapes", "https://example.com")).toBe("C:\\Scrapes\\example.com");
  });

  it("creates the full owned layout and numbers saved pages from the highest prior ordinal", async () => {
    const root = await mkdtemp(join(tmpdir(), "ras-crawl-output-"));
    temporaryRoots.push(root);
    const directories = await createCrawlOutputDirectories(root);

    await Promise.all(Object.values(directories).map(async (directory) => expect((await stat(directory)).isDirectory()).toBe(true)));
    await writeCrawlFileAtomically(join(directories.text, "003-first.md"), "first");
    await writeCrawlFileAtomically(join(directories.text, "019-last.md"), "last");
    await writeCrawlFileAtomically(join(directories.text, "untitled.md"), "ignored");
    await expect(getNextOutputOrdinal(directories.text)).resolves.toBe(20);
    expect(readOrdinalFromOutputPath("019-last.md")).toBe(19);
    expect(readOrdinalFromOutputPath("19-too-short.md")).toBeNull();
  });

  it("keeps reused output paths inside the active crawl root", () => {
    const root = "C:\\Scrapes\\example.com";
    expect(canReuseCrawlOutputPath(root, "metadata\\001-page.json")).toBe(true);
    expect(canReuseCrawlOutputPath(root, "C:\\Scrapes\\example.com\\text\\001-page.md")).toBe(true);
    expect(canReuseCrawlOutputPath(root, "..\\other-site\\text\\001-page.md")).toBe(false);
    expect(canReuseCrawlOutputPath(root, "C:\\Elsewhere\\page.md")).toBe(false);
  });

  it("writes complete JSON and text artifacts without leaving temporary files", async () => {
    const root = await mkdtemp(join(tmpdir(), "ras-crawl-output-"));
    temporaryRoots.push(root);
    const directories = buildCrawlOutputDirectories(root);
    await createCrawlOutputDirectories(root);
    const textPath = join(directories.metadata, "run-manifest.json");
    const jsonPath = join(directories.metadata, "page.json");

    await writeCrawlFileAtomically(textPath, buildCrawlMarkdown("Example", "https://example.com", "  Saved text  "));
    await writeCrawlJsonAtomically(jsonPath, { version: 1, saved: true });

    await expect(readFile(textPath, "utf8")).resolves.toBe("# Example\n\nSource: https://example.com\n\nSaved text");
    await expect(readFile(jsonPath, "utf8")).resolves.toBe('{\n  "version": 1,\n  "saved": true\n}');
    expect((await readdir(directories.metadata)).some((name) => name.endsWith(".tmp"))).toBe(false);
  });
});
