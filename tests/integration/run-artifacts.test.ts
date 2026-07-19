import { mkdtemp, mkdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RunManifest, StoredRun } from "../../src/shared/types";
import { canDirectlyOpenArtifactPath, RunArtifactService } from "../../src/main/services/run-artifacts";

describe("run-owned artifact resolution", () => {
  it("permits direct opening only for the explicitly supported file policy", () => {
    expect(canDirectlyOpenArtifactPath("C:\\runs\\notes.txt")).toBe(true);
    expect(canDirectlyOpenArtifactPath("C:\\runs\\preview.avif")).toBe(true);
    expect(canDirectlyOpenArtifactPath("C:\\runs\\report.html")).toBe(false);
    expect(canDirectlyOpenArtifactPath("C:\\runs\\download.exe")).toBe(false);
    expect(canDirectlyOpenArtifactPath("C:\\runs\\unknown.bin")).toBe(false);
  });

  it("resolves only a persisted run's artifacts inside its canonical output root", async () => {
    const root = await mkdtemp(join(tmpdir(), "ras-run-artifacts-"));
    const metadata = join(root, "metadata");
    const pages = join(root, "pages");
    const outside = await mkdtemp(join(tmpdir(), "ras-outside-"));
    await Promise.all([mkdir(metadata), mkdir(pages)]);
    const pageTextPath = join(pages, "page-1.txt");
    const outsidePath = join(outside, "secret.txt");
    await Promise.all([writeFile(pageTextPath, "saved page text"), writeFile(outsidePath, "outside root")]);

    const run: StoredRun = {
      id: "run-123",
      siteLabel: "Example",
      startUrl: "https://example.com",
      rootOutputDir: root,
      trigger: "manual",
      startedAt: new Date().toISOString(),
      status: "completed",
      counts: { pages: 1, assets: 0, images: 0, documents: 0, audio: 0, video: 0 }
    };
    const manifest = {
      run,
      pages: [
        {
          id: "page-1",
          runId: run.id,
          url: "https://example.com/page",
          title: "Page",
          textFilePath: pageTextPath,
          metadataFilePath: outsidePath,
          textLength: 15,
          extractedAt: run.startedAt,
          counts: { text: 1, images: 0, documents: 0, audio: 0, video: 0 }
        }
      ],
      assets: []
    } as unknown as RunManifest;
    await writeFile(join(metadata, "run-manifest.json"), JSON.stringify(manifest));

    const service = new RunArtifactService(async (runId) => (runId === run.id ? run : undefined));
    const textArtifact = await service.resolve(run.id, "page:page-1:text");
    const escapedArtifact = await service.resolve(run.id, "page:page-1:metadata");

    expect(textArtifact).toMatchObject({ path: await realpath(pageTextPath), isDirectory: false, canOpen: true });
    await expect(service.readTextSnippet(run.id, "page:page-1:text", 200)).resolves.toBe("saved page text");
    expect(escapedArtifact).toBeNull();
    await expect(service.resolve("missing-run", "run-root")).resolves.toBeNull();
  });

  it("resolves run-owned paths containing spaces, percent signs, hashes, and Unicode", async () => {
    const root = await mkdtemp(join(tmpdir(), "ras-run-artifacts-"));
    const metadata = join(root, "metadata");
    const pages = join(root, "pages");
    await Promise.all([mkdir(metadata), mkdir(pages)]);
    const pageTextPath = join(pages, "saved # 50% résumé.txt");
    await writeFile(pageTextPath, "saved page text");

    const run: StoredRun = {
      id: "run-special-paths",
      siteLabel: "Example",
      startUrl: "https://example.com",
      rootOutputDir: root,
      trigger: "manual",
      startedAt: new Date().toISOString(),
      status: "completed",
      counts: { pages: 1, assets: 0, images: 0, documents: 0, audio: 0, video: 0 }
    };
    const manifest = {
      run,
      pages: [
        {
          id: "page-special",
          runId: run.id,
          url: "https://example.com/page",
          title: "Page",
          textFilePath: pageTextPath,
          metadataFilePath: join(metadata, "page-special.json"),
          textLength: 15,
          extractedAt: run.startedAt,
          counts: { text: 1, images: 0, documents: 0, audio: 0, video: 0 }
        }
      ],
      assets: []
    } as unknown as RunManifest;
    await Promise.all([
      writeFile(join(metadata, "page-special.json"), "{}"),
      writeFile(join(metadata, "run-manifest.json"), JSON.stringify(manifest))
    ]);

    const service = new RunArtifactService(async (runId) => (runId === run.id ? run : undefined));
    await expect(service.resolve(run.id, "page:page-special:text")).resolves.toMatchObject({
      path: await realpath(pageTextPath),
      canOpen: true
    });
  });

  it("prefers an immutable manifest for the requested historical run", async () => {
    const root = await mkdtemp(join(tmpdir(), "ras-run-artifacts-"));
    const metadata = join(root, "metadata");
    const runManifests = join(metadata, "run-manifests");
    await mkdir(runManifests, { recursive: true });
    const historicalRun: StoredRun = {
      id: "historical-run",
      siteLabel: "Example",
      startUrl: "https://example.com",
      rootOutputDir: root,
      trigger: "manual",
      startedAt: "2026-07-18T12:00:00.000Z",
      status: "completed",
      counts: { pages: 0, assets: 0, images: 0, documents: 0, audio: 0, video: 0 }
    };
    const latestRun: StoredRun = { ...historicalRun, id: "latest-run", startedAt: "2026-07-18T13:00:00.000Z" };
    const historicalManifest = { run: historicalRun, pages: [], assets: [] } as unknown as RunManifest;
    const latestManifest = { run: latestRun, pages: [], assets: [] } as unknown as RunManifest;
    await Promise.all([
      writeFile(join(runManifests, `${historicalRun.id}.json`), JSON.stringify(historicalManifest)),
      writeFile(join(metadata, "run-manifest.json"), JSON.stringify(latestManifest))
    ]);

    const service = new RunArtifactService(async (runId) => (runId === historicalRun.id ? historicalRun : undefined));
    await expect(service.getManifest(historicalRun.id)).resolves.toMatchObject({ run: { id: historicalRun.id } });
    await expect(service.resolve(historicalRun.id, "manifest")).resolves.toMatchObject({
      path: await realpath(join(runManifests, `${historicalRun.id}.json`))
    });
  });
});
