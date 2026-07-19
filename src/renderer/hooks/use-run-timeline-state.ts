import { useCallback, useEffect, useMemo, useState } from "react";
import type { RunManifest, ScrapedAssetRecord, ScrapedPageRecord, ScraperAPI, StoredRun } from "../../shared/types";
import { detectCrawlChanges } from "../../shared/change-detection";
import {
  createTimelineSiteKey,
  loadTimelinePresets,
  persistTimelinePresets,
  sortRunsByStartedAt,
  type CompareDeltaItem,
  type TimelineEntry,
  type TimelineFilter,
  type TimelinePreset,
  type TimelineSort
} from "../app-shell-support";

interface RunTimelineStateOptions {
  scraperAPI: ScraperAPI;
  selectedRun: StoredRun | null;
  selectedRunManifest: RunManifest | null;
  selectedRunPages: ScrapedPageRecord[];
  selectedRunAssets: ScrapedAssetRecord[];
  recentRuns: StoredRun[];
  setStatusMessage: (message: string) => void;
}

export function selectComparisonRun(runs: StoredRun[], compareRunId: string): StoredRun | null {
  return runs.find((run) => run.id === compareRunId) ?? runs[0] ?? null;
}

export function createTimelineEntries(runs: StoredRun[]): TimelineEntry[] {
  return runs.map((run, index) => {
    const previousRun = runs[index + 1] ?? null;
    const pageDelta = previousRun ? run.counts.pages - previousRun.counts.pages : 0;
    const assetDelta = previousRun ? run.counts.assets - previousRun.counts.assets : 0;
    const imageDelta = previousRun ? run.counts.images - previousRun.counts.images : 0;
    const audioDelta = previousRun ? run.counts.audio - previousRun.counts.audio : 0;
    const videoDelta = previousRun ? run.counts.video - previousRun.counts.video : 0;

    return {
      run,
      previousRun,
      pageDelta,
      assetDelta,
      imageDelta,
      audioDelta,
      videoDelta,
      hasNewMedia: imageDelta > 0 || audioDelta > 0 || videoDelta > 0,
      hasBigChange: Math.abs(pageDelta) >= 5 || Math.abs(assetDelta) >= 10
    };
  });
}

export function filterTimelineEntries(
  entries: TimelineEntry[],
  filter: TimelineFilter,
  sort: TimelineSort
): TimelineEntry[] {
  const filtered = entries.filter((entry) => {
    switch (filter) {
      case "failed":
        return entry.run.status === "failed";
      case "new-media":
        return entry.hasNewMedia;
      case "big-change":
        return entry.hasBigChange;
      default:
        return true;
    }
  });

  if (sort === "oldest") {
    return [...filtered].sort((a, b) => new Date(a.run.startedAt).getTime() - new Date(b.run.startedAt).getTime());
  }

  if (sort === "largest-shift") {
    return [...filtered].sort((a, b) => {
      const aMagnitude = Math.abs(a.assetDelta) + Math.abs(a.pageDelta);
      const bMagnitude = Math.abs(b.assetDelta) + Math.abs(b.pageDelta);
      return bMagnitude - aMagnitude;
    });
  }

  return filtered;
}

export function useRunTimelineState({
  scraperAPI,
  selectedRun,
  selectedRunManifest,
  selectedRunPages,
  selectedRunAssets,
  recentRuns,
  setStatusMessage
}: RunTimelineStateOptions) {
  const [compareRunId, setCompareRunId] = useState("");
  const [compareRunManifest, setCompareRunManifest] = useState<RunManifest | null>(null);
  const [isCompareRunManifestLoading, setIsCompareRunManifestLoading] = useState(false);
  const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>("all");
  const [timelineSort, setTimelineSort] = useState<TimelineSort>("newest");
  const [timelinePresetName, setTimelinePresetName] = useState("");
  const [timelinePresets, setTimelinePresets] = useState<TimelinePreset[]>([]);
  const [activeTimelinePresetId, setActiveTimelinePresetId] = useState<string | null>(null);

  const selectedTimelineSiteKey = useMemo(
    () => (selectedRun ? createTimelineSiteKey(selectedRun) : null),
    [selectedRun]
  );
  const comparableRuns = useMemo(() => {
    if (!selectedRun) {
      return [];
    }

    return recentRuns.filter(
      (run) => run.id !== selectedRun.id && (run.siteLabel === selectedRun.siteLabel || run.startUrl === selectedRun.startUrl)
    );
  }, [recentRuns, selectedRun]);
  const siteTimelineRuns = useMemo(() => {
    if (!selectedRun) {
      return [];
    }

    return sortRunsByStartedAt(
      recentRuns.filter((run) => run.siteLabel === selectedRun.siteLabel || run.startUrl === selectedRun.startUrl)
    );
  }, [recentRuns, selectedRun]);
  const siteTimelineEntries = useMemo(() => createTimelineEntries(siteTimelineRuns), [siteTimelineRuns]);
  const filteredTimelineEntries = useMemo(
    () => filterTimelineEntries(siteTimelineEntries, timelineFilter, timelineSort),
    [siteTimelineEntries, timelineFilter, timelineSort]
  );
  const compareRun = useMemo(
    () => selectComparisonRun(comparableRuns, compareRunId),
    [comparableRuns, compareRunId]
  );
  const compareDeltaCards = useMemo<CompareDeltaItem[]>(
    () =>
      selectedRun && compareRun
        ? [
            { label: "Pages", value: selectedRun.counts.pages - compareRun.counts.pages },
            { label: "Assets", value: selectedRun.counts.assets - compareRun.counts.assets },
            { label: "Images", value: selectedRun.counts.images - compareRun.counts.images },
            { label: "Documents", value: selectedRun.counts.documents - compareRun.counts.documents },
            { label: "Audio", value: selectedRun.counts.audio - compareRun.counts.audio },
            { label: "Video", value: selectedRun.counts.video - compareRun.counts.video }
          ]
        : [],
    [compareRun, selectedRun]
  );
  const compareSummary = useMemo(() => {
    if (!compareRun) {
      return null;
    }

    const basePages = compareRunManifest?.pages ?? [];
    const baseAssets = compareRunManifest?.assets ?? [];
    return detectCrawlChanges(
      { pages: basePages, assets: baseAssets },
      { pages: selectedRunPages, assets: selectedRunAssets },
      { removalsChecked: selectedRunManifest?.config.pageRescrapeMode === "revisit-known-pages" }
    );
  }, [compareRun, compareRunManifest, selectedRunAssets, selectedRunManifest?.config.pageRescrapeMode, selectedRunPages]);
  const siteTimelineSummary = useMemo(() => {
    if (siteTimelineEntries.length === 0) {
      return null;
    }

    const newest = siteTimelineEntries[0].run;
    const oldest = siteTimelineEntries[siteTimelineEntries.length - 1].run;
    return {
      runCount: siteTimelineEntries.length,
      filteredCount: filteredTimelineEntries.length,
      newest,
      oldest,
      pageDelta: newest.counts.pages - oldest.counts.pages,
      assetDelta: newest.counts.assets - oldest.counts.assets
    };
  }, [filteredTimelineEntries.length, siteTimelineEntries]);

  useEffect(() => {
    if (!selectedTimelineSiteKey) {
      setTimelinePresets([]);
      setActiveTimelinePresetId(null);
      return;
    }

    const presets = loadTimelinePresets(selectedTimelineSiteKey);
    setTimelinePresets(presets);
    setActiveTimelinePresetId(null);
    setTimelinePresetName("");
  }, [selectedTimelineSiteKey]);

  useEffect(() => {
    if (!selectedRun) {
      setCompareRunId("");
      return;
    }

    setCompareRunId((current) => {
      if (current && comparableRuns.some((run) => run.id === current)) {
        return current;
      }
      return comparableRuns[0]?.id ?? "";
    });
  }, [comparableRuns, selectedRun]);

  useEffect(() => {
    if (!activeTimelinePresetId) {
      return;
    }

    const activePreset = timelinePresets.find((preset) => preset.id === activeTimelinePresetId);
    if (!activePreset || activePreset.filter !== timelineFilter || activePreset.sort !== timelineSort) {
      setActiveTimelinePresetId(null);
    }
  }, [activeTimelinePresetId, timelineFilter, timelinePresets, timelineSort]);

  useEffect(() => {
    if (!compareRun) {
      setCompareRunManifest(null);
      setIsCompareRunManifestLoading(false);
      return;
    }

    let cancelled = false;
    setIsCompareRunManifestLoading(true);

    void scraperAPI
      .getRunManifest(compareRun.id)
      .then((manifest) => {
        if (cancelled) {
          return;
        }
        setCompareRunManifest(manifest);
        setIsCompareRunManifestLoading(false);
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        setCompareRunManifest(null);
        setIsCompareRunManifestLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [compareRun, scraperAPI]);

  const saveTimelinePreset = useCallback(() => {
    if (!selectedTimelineSiteKey || !selectedRun) {
      return;
    }

    const trimmedName = timelinePresetName.trim();
    if (!trimmedName) {
      setStatusMessage("Give this saved view a short name first.");
      return;
    }

    const preset: TimelinePreset = {
      id: `preset-${Date.now()}`,
      name: trimmedName,
      filter: timelineFilter,
      sort: timelineSort,
      createdAt: new Date().toISOString()
    };
    const nextPresets = [preset, ...timelinePresets].slice(0, 8);
    persistTimelinePresets(selectedTimelineSiteKey, nextPresets);
    setTimelinePresets(nextPresets);
    setActiveTimelinePresetId(preset.id);
    setTimelinePresetName("");
    setStatusMessage(`Saved timeline view for ${selectedRun.siteLabel}: ${preset.name}.`);
  }, [selectedRun, selectedTimelineSiteKey, setStatusMessage, timelineFilter, timelinePresetName, timelinePresets, timelineSort]);

  const applyTimelinePreset = useCallback(
    (preset: TimelinePreset) => {
      setTimelineFilter(preset.filter);
      setTimelineSort(preset.sort);
      setActiveTimelinePresetId(preset.id);
      if (selectedRun) {
        setStatusMessage(`Applied saved timeline view for ${selectedRun.siteLabel}: ${preset.name}.`);
      }
    },
    [selectedRun, setStatusMessage]
  );

  const deleteTimelinePreset = useCallback(
    (presetId: string) => {
      if (!selectedTimelineSiteKey || !selectedRun) {
        return;
      }

      const nextPresets = timelinePresets.filter((preset) => preset.id !== presetId);
      persistTimelinePresets(selectedTimelineSiteKey, nextPresets);
      setTimelinePresets(nextPresets);
      if (activeTimelinePresetId === presetId) {
        setActiveTimelinePresetId(null);
      }
      setStatusMessage(`Removed a saved timeline view for ${selectedRun.siteLabel}.`);
    },
    [activeTimelinePresetId, selectedRun, selectedTimelineSiteKey, setStatusMessage, timelinePresets]
  );

  return {
    siteTimelineSummary,
    timelineFilter,
    setTimelineFilter,
    timelineSort,
    setTimelineSort,
    timelinePresetName,
    setTimelinePresetName,
    saveTimelinePreset,
    timelinePresets,
    activeTimelinePresetId,
    applyTimelinePreset,
    deleteTimelinePreset,
    filteredTimelineEntries,
    compareRun,
    setCompareRunId,
    comparableRuns,
    isCompareRunManifestLoading,
    compareRunManifest,
    compareDeltaCards,
    compareSummary
  };
}
