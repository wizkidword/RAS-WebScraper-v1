import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type { RunManifest, ScrapedAssetRecord, ScrapedPageRecord, ScraperAPI, StoredRun } from "../../shared/types";
import { assetArtifactId, pageArtifactId } from "../../shared/run-artifacts";
import {
  assetMatchesFilter,
  assetMatchesQuery,
  hasAssetExtras,
  pageMatchesFilter,
  pageMatchesQuery,
  pickAssetVisualPath,
  type ArtifactPreview,
  type ArtifactSelection,
  type AssetArtifactFilter,
  type AssetDisplayMode,
  type PageArtifactFilter
} from "../app-shell-support";

interface ArtifactBrowserStateOptions {
  scraperAPI: ScraperAPI;
  selectedRun: StoredRun | null;
  selectedRunManifest: RunManifest | null;
  activeRunId?: string;
  livePages: ScrapedPageRecord[];
  liveAssets: ScrapedAssetRecord[];
}

export function selectArtifactForFilteredResults(
  current: ArtifactSelection,
  pages: ScrapedPageRecord[],
  assets: ScrapedAssetRecord[]
): ArtifactSelection {
  if (pages.length > 0) {
    return current?.kind === "page" && pages.some((page) => page.id === current.id)
      ? current
      : { kind: "page", id: pages[0].id };
  }
  if (assets.length > 0) {
    return current?.kind === "asset" && assets.some((asset) => asset.id === current.id)
      ? current
      : { kind: "asset", id: assets[0].id };
  }
  return null;
}

export function useArtifactBrowserState({
  scraperAPI,
  selectedRun,
  selectedRunManifest,
  activeRunId,
  livePages,
  liveAssets
}: ArtifactBrowserStateOptions) {
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactSelection>(null);
  const [artifactQuery, setArtifactQuery] = useState("");
  const [pageArtifactFilter, setPageArtifactFilter] = useState<PageArtifactFilter>("all");
  const [assetArtifactFilter, setAssetArtifactFilter] = useState<AssetArtifactFilter>("all");
  const [assetDisplayMode, setAssetDisplayMode] = useState<AssetDisplayMode>("list");
  const [artifactPreview, setArtifactPreview] = useState<ArtifactPreview | null>(null);
  const [isArtifactPreviewLoading, setIsArtifactPreviewLoading] = useState(false);
  const deferredArtifactQuery = useDeferredValue(artifactQuery.trim().toLowerCase());

  const selectedRunPages = useMemo(() => {
    if (selectedRunManifest && selectedRun && selectedRunManifest.run.id === selectedRun.id) {
      return selectedRunManifest.pages;
    }
    if (selectedRun?.id && activeRunId === selectedRun.id) {
      return livePages;
    }
    return [];
  }, [activeRunId, livePages, selectedRun, selectedRunManifest]);

  const selectedRunAssets = useMemo(() => {
    if (selectedRunManifest && selectedRun && selectedRunManifest.run.id === selectedRun.id) {
      return selectedRunManifest.assets;
    }
    if (selectedRun?.id && activeRunId === selectedRun.id) {
      return liveAssets;
    }
    return [];
  }, [activeRunId, liveAssets, selectedRun, selectedRunManifest]);

  const selectedPageArtifact = useMemo(
    () => (selectedArtifact?.kind === "page" ? selectedRunPages.find((page) => page.id === selectedArtifact.id) ?? null : null),
    [selectedArtifact, selectedRunPages]
  );
  const selectedAssetArtifact = useMemo(
    () => (selectedArtifact?.kind === "asset" ? selectedRunAssets.find((asset) => asset.id === selectedArtifact.id) ?? null : null),
    [selectedArtifact, selectedRunAssets]
  );
  const pageArtifactCounts = useMemo(
    () => ({
      all: selectedRunPages.length,
      "with-summary": selectedRunPages.filter((page) => Boolean(page.summaryFilePath)).length,
      "with-screenshot": selectedRunPages.filter((page) => Boolean(page.screenshotPath)).length
    }),
    [selectedRunPages]
  );
  const assetArtifactCounts = useMemo(
    () => ({
      all: selectedRunAssets.length,
      images: selectedRunAssets.filter((asset) => asset.type === "images").length,
      documents: selectedRunAssets.filter((asset) => asset.type === "documents").length,
      audio: selectedRunAssets.filter((asset) => asset.type === "audio").length,
      video: selectedRunAssets.filter((asset) => asset.type === "video").length,
      enriched: selectedRunAssets.filter((asset) => hasAssetExtras(asset)).length,
      "saved-only": selectedRunAssets.filter((asset) => asset.status === "saved").length,
      "failed-only": selectedRunAssets.filter((asset) => asset.status === "failed").length
    }),
    [selectedRunAssets]
  );
  const filteredRunPages = useMemo(
    () =>
      selectedRunPages.filter(
        (page) => pageMatchesFilter(page, pageArtifactFilter) && pageMatchesQuery(page, deferredArtifactQuery)
      ),
    [deferredArtifactQuery, pageArtifactFilter, selectedRunPages]
  );
  const filteredRunAssets = useMemo(
    () =>
      selectedRunAssets.filter(
        (asset) => assetMatchesFilter(asset, assetArtifactFilter) && assetMatchesQuery(asset, deferredArtifactQuery)
      ),
    [assetArtifactFilter, deferredArtifactQuery, selectedRunAssets]
  );
  const filteredVisualAssetCount = useMemo(
    () => filteredRunAssets.filter((asset) => Boolean(pickAssetVisualPath(asset))).length,
    [filteredRunAssets]
  );

  useEffect(() => {
    setSelectedArtifact((current) => selectArtifactForFilteredResults(current, filteredRunPages, filteredRunAssets));
  }, [filteredRunAssets, filteredRunPages]);

  useEffect(() => {
    const run = selectedRun;
    if (!selectedArtifact || !run) {
      setArtifactPreview(null);
      setIsArtifactPreviewLoading(false);
      return;
    }

    const runId = run.id;
    let cancelled = false;
    setIsArtifactPreviewLoading(true);

    async function loadArtifactPreview(): Promise<void> {
      const artifactSelection = selectedArtifact;
      if (!artifactSelection) {
        if (!cancelled) {
          setArtifactPreview(null);
          setIsArtifactPreviewLoading(false);
        }
        return;
      }

      if (artifactSelection.kind === "page") {
        const page = selectedRunPages.find((entry) => entry.id === artifactSelection.id);
        if (!page) {
          if (!cancelled) {
            setArtifactPreview(null);
            setIsArtifactPreviewLoading(false);
          }
          return;
        }

        const [summaryText, pageText, metadataText] = await Promise.all([
          page.summaryFilePath ? scraperAPI.readRunArtifact(runId, pageArtifactId(page.id, "summary"), 1200) : Promise.resolve(null),
          scraperAPI.readRunArtifact(runId, pageArtifactId(page.id, "text"), 1200),
          scraperAPI.readRunArtifact(runId, pageArtifactId(page.id, "metadata"), 900)
        ]);

        if (cancelled) {
          return;
        }

        setArtifactPreview({
          title: page.title,
          primaryLabel: summaryText ? "Summary preview" : "Page text preview",
          primaryText: summaryText ?? pageText ?? "No saved page text preview available.",
          secondaryLabel: metadataText ? "Metadata preview" : undefined,
          secondaryText: metadataText ?? undefined,
          visualArtifactId: page.screenshotPath ? pageArtifactId(page.id, "screenshot") : undefined
        });
        setIsArtifactPreviewLoading(false);
        return;
      }

      const asset = selectedRunAssets.find((entry) => entry.id === artifactSelection.id);
      if (!asset) {
        if (!cancelled) {
          setArtifactPreview(null);
          setIsArtifactPreviewLoading(false);
        }
        return;
      }

      const [transcriptText, ocrText, tagsText] = await Promise.all([
        asset.enrichment?.transcriptPath ? scraperAPI.readRunArtifact(runId, assetArtifactId(asset.id, "transcript"), 1200) : Promise.resolve(null),
        asset.enrichment?.ocrPath ? scraperAPI.readRunArtifact(runId, assetArtifactId(asset.id, "ocr"), 1200) : Promise.resolve(null),
        asset.enrichment?.tagsPath ? scraperAPI.readRunArtifact(runId, assetArtifactId(asset.id, "tags"), 900) : Promise.resolve(null)
      ]);

      if (cancelled) {
        return;
      }

      const primary = transcriptText
        ? { label: "Transcript preview", text: transcriptText }
        : ocrText
          ? { label: "OCR preview", text: ocrText }
          : tagsText
            ? { label: "Tags preview", text: tagsText }
            : { label: "Artifact note", text: asset.reason ?? "No inline text preview is available for this asset yet." };
      const secondary = transcriptText && tagsText
        ? { label: "Tags preview", text: tagsText }
        : transcriptText && ocrText
          ? { label: "OCR preview", text: ocrText }
          : ocrText && tagsText
            ? { label: "Tags preview", text: tagsText }
            : undefined;

      setArtifactPreview({
        title: asset.url,
        primaryLabel: primary.label,
        primaryText: primary.text,
        secondaryLabel: secondary?.label,
        secondaryText: secondary?.text,
        visualArtifactId:
          asset.type === "images" && asset.filePath
            ? assetArtifactId(asset.id, "file")
            : asset.enrichment?.thumbnailPaths?.[0]
              ? assetArtifactId(asset.id, "thumbnail", 0)
              : undefined
      });
      setIsArtifactPreviewLoading(false);
    }

    void loadArtifactPreview().catch(() => {
      if (cancelled) {
        return;
      }
      setArtifactPreview(null);
      setIsArtifactPreviewLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [scraperAPI, selectedArtifact, selectedRun, selectedRunAssets, selectedRunPages]);

  return {
    artifactQuery,
    setArtifactQuery,
    pageArtifactFilter,
    setPageArtifactFilter,
    assetArtifactFilter,
    setAssetArtifactFilter,
    assetDisplayMode,
    setAssetDisplayMode,
    selectedArtifact,
    setSelectedArtifact,
    artifactPreview,
    isArtifactPreviewLoading,
    selectedRunPages,
    selectedRunAssets,
    selectedPageArtifact,
    selectedAssetArtifact,
    pageArtifactCounts,
    assetArtifactCounts,
    filteredRunPages,
    filteredRunAssets,
    filteredVisualAssetCount
  };
}
