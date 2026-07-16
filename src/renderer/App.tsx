import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type {
  ContentSelection,
  EnrichmentSelection,
  OpenAIBudgetSettings,
  RunManifest,
  RunReportBundle,
  ScheduledJob,
  ScrapeEvent,
  ScrapeJobConfig,
  ScrapeProgress,
  ScrapedAssetRecord,
  ScrapedPageRecord,
  SessionProfile,
  SessionWindowState,
  StoredRun
} from "../shared/types";
import { withScheduleDefaults } from "../shared/schedules";
import {
  OPENAI_COST_ASSUMPTIONS,
  OPENAI_IMAGE_MODEL,
  OPENAI_OCR_MAX_OUTPUT_TOKENS,
  OPENAI_PRICING,
  OPENAI_PRICING_VERIFIED_ON,
  OPENAI_SUMMARY_MAX_OUTPUT_TOKENS,
  OPENAI_TAG_MAX_OUTPUT_TOKENS,
  OPENAI_TEXT_MODEL,
  OPENAI_TRANSCRIBE_MODEL
} from "../shared/openai-costs";
import { AppSidebar } from "./components/AppSidebar";
import { ArtifactBrowser } from "./components/ArtifactBrowser";
import { WorkspacePanels } from "./components/WorkspacePanels";
import {
  AppErrorBoundary,
  assetDeduplicationOptions,
  assetComparisonKey,
  assetMatchesFilter,
  assetMatchesQuery,
  browserDisplayOptions,
  browserPreviewAPI,
  contentOptions,
  createDefaultScheduleDraft,
  createTimelineSiteKey,
  defaultConfig,
  defaultCounts,
  enrichmentOptions,
  formatAllowedDomains,
  formatApiProvider,
  formatBrowserDisplayMode,
  formatScrapeMode,
  formatRunDuration,
  formatEnabledItems,
  formatRunStatus,
  formatRunTrigger,
  formatScheduleExecutionMode,
  formatTimestamp,
  formatUsdRange,
  hasAssetExtras,
  loadTimelinePresets,
  looksLikePlaceholderUrl,
  manifestPathForRun,
  multiplyCostRange,
  normalizeScrapeConfig,
  normalizePreviewableUrl,
  openAiBudgetPresets,
  pageMatchesFilter,
  pageMatchesQuery,
  paginationOptions,
  pageRescrapeOptions,
  pickAssetVisualPath,
  persistTimelinePresets,
  providerOptions,
  applyScrapeModeDefaults,
  scrapeModeOptions,
  sortRunsByStartedAt,
  starterPresets,
  sumCostRanges,
  toScheduleSavePayload,
  tokensToUsd,
  type ArtifactPreview,
  type ArtifactSelection,
  type AssetArtifactFilter,
  type AssetDisplayMode,
  type CompareDeltaItem,
  type CostRange,
  type EmbeddedPreviewState,
  type ManifestInspectorMode,
  type PageArtifactFilter,
  type SaveSchedulePayload,
  type StarterPreset,
  type TimelineEntry,
  type TimelineFilter,
  type TimelinePreset,
  type TimelineSort,
  upsertRecentRun
} from "./app-shell-support";

function AppShell() {
  const hasDesktopAPI = typeof window !== "undefined" && typeof window.scraperAPI !== "undefined";
  const scraperAPI = hasDesktopAPI ? window.scraperAPI : browserPreviewAPI;
  const [config, setConfig] = useState<ScrapeJobConfig>(defaultConfig);
  const [statusMessage, setStatusMessage] = useState(
    hasDesktopAPI ? "Ready. Set a start URL and save folder." : "Browser preview mode. Open the desktop app for live scraping."
  );
  const [isRunning, setIsRunning] = useState(false);
  const [logs, setLogs] = useState<Array<{ id: string; level: string; message: string; timestamp: string }>>([]);
  const [pages, setPages] = useState<ScrapedPageRecord[]>([]);
  const [assets, setAssets] = useState<ScrapedAssetRecord[]>([]);
  const [progress, setProgress] = useState<ScrapeProgress | null>(null);
  const [recentRuns, setRecentRuns] = useState<StoredRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedRunManifest, setSelectedRunManifest] = useState<RunManifest | null>(null);
  const [isRunManifestLoading, setIsRunManifestLoading] = useState(false);
  const [selectedRunReportBundle, setSelectedRunReportBundle] = useState<RunReportBundle | null>(null);
  const [isRunReportBundleLoading, setIsRunReportBundleLoading] = useState(false);
  const [compareRunId, setCompareRunId] = useState("");
  const [compareRunManifest, setCompareRunManifest] = useState<RunManifest | null>(null);
  const [isCompareRunManifestLoading, setIsCompareRunManifestLoading] = useState(false);
  const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>("all");
  const [timelineSort, setTimelineSort] = useState<TimelineSort>("newest");
  const [timelinePresetName, setTimelinePresetName] = useState("");
  const [timelinePresets, setTimelinePresets] = useState<TimelinePreset[]>([]);
  const [activeTimelinePresetId, setActiveTimelinePresetId] = useState<string | null>(null);
  const [manifestInspectorMode, setManifestInspectorMode] = useState<ManifestInspectorMode>("config");
  const [reportExportRunId, setReportExportRunId] = useState<string | null>(null);
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactSelection>(null);
  const [artifactQuery, setArtifactQuery] = useState("");
  const [pageArtifactFilter, setPageArtifactFilter] = useState<PageArtifactFilter>("all");
  const [assetArtifactFilter, setAssetArtifactFilter] = useState<AssetArtifactFilter>("all");
  const [assetDisplayMode, setAssetDisplayMode] = useState<AssetDisplayMode>("list");
  const [artifactPreview, setArtifactPreview] = useState<ArtifactPreview | null>(null);
  const [isArtifactPreviewLoading, setIsArtifactPreviewLoading] = useState(false);
  const [sessions, setSessions] = useState<SessionProfile[]>([]);
  const [sessionWindow, setSessionWindow] = useState<SessionWindowState>({ active: false });
  const [schedules, setSchedules] = useState<ScheduledJob[]>([]);
  const [releaseNotesPath, setReleaseNotesPath] = useState<string | null>(null);
  const [releaseNotesContent, setReleaseNotesContent] = useState<string | null>(null);
  const [embeddedPreviewState, setEmbeddedPreviewState] = useState<EmbeddedPreviewState>("idle");
  const [embeddedPreviewError, setEmbeddedPreviewError] = useState<string | null>(null);
  const [loginSessionName, setLoginSessionName] = useState("Default login");
  const [loginUrl, setLoginUrl] = useState("https://example.com/login");
  const [scheduleDraft, setScheduleDraft] = useState<SaveSchedulePayload>({
    ...createDefaultScheduleDraft(defaultConfig)
  });
  const embeddedPreviewRef = useRef<HTMLElement | null>(null);
  const selectRun = useCallback((run: StoredRun) => {
    setRecentRuns((current) => upsertRecentRun(current, run));
    setSelectedRunId(run.id);
  }, []);

  useEffect(() => {
    if (!hasDesktopAPI) {
      return;
    }

    void Promise.all([
      scraperAPI.getRecentRuns(),
      scraperAPI.listSessions(),
      scraperAPI.getSessionWindowState(),
      scraperAPI.listSchedules()
    ]).then(([runs, sessionProfiles, sessionState, savedSchedules]) => {
      setRecentRuns(runs);
      setSelectedRunId((current) => current ?? runs[0]?.id ?? null);
      setSessions(sessionProfiles);
      setSessionWindow(sessionState);
      setSchedules(savedSchedules.map((schedule) => withScheduleDefaults(schedule)));
    });

    return scraperAPI.onScrapeEvent((event: ScrapeEvent) => {
      if (event.type === "run-started") {
        setIsRunning(true);
        setLogs([]);
        setPages([]);
        setAssets([]);
        selectRun(event.run);
        setProgress({
          runId: event.run.id,
          currentUrl: event.run.startUrl,
          queued: 1,
          visited: 0,
          pageTarget: config.maxPages,
          counts: event.run.counts
        });
        setStatusMessage(`Run started for ${event.run.siteLabel}. Chrome is live.`);
      } else if (event.type === "log") {
        setLogs((current) => [
          {
            id: `${event.timestamp}-${current.length}`,
            level: event.level,
            message: event.message,
            timestamp: event.timestamp
          },
          ...current
        ].slice(0, 160));
      } else if (event.type === "progress") {
        setProgress(event.progress);
      } else if (event.type === "page-scraped") {
        setPages((current) => [event.page, ...current].slice(0, 80));
      } else if (event.type === "asset-saved") {
        setAssets((current) => [event.asset, ...current].slice(0, 140));
      } else if (event.type === "run-complete") {
        setIsRunning(false);
        setStatusMessage(
          event.run.status === "failed"
            ? "Run ended with an error. Check the session log for details."
            : `Run completed with ${event.run.counts.pages} pages and ${event.run.counts.assets} saved assets.`
        );
        selectRun(event.run);
      } else if (event.type === "run-error") {
        setIsRunning(false);
        setStatusMessage(event.message);
      } else if (event.type === "run-stopped") {
        setIsRunning(false);
        setStatusMessage("Run stopped.");
        selectRun(event.run);
      } else if (event.type === "session-updated") {
        setSessions(event.sessions);
        setSessionWindow(event.sessionWindow);
      } else if (event.type === "schedule-updated") {
        setSchedules(event.schedules.map((schedule) => withScheduleDefaults(schedule)));
      }
    });
  }, [config.maxPages, hasDesktopAPI, scraperAPI, selectRun]);

  useEffect(() => {
    if (typeof scraperAPI.getReleaseNotes !== "function") {
      setReleaseNotesPath(null);
      setReleaseNotesContent("Restart the desktop app to load the in-app release notes panel.");
      return;
    }

    void scraperAPI.getReleaseNotes().then((document) => {
      setReleaseNotesPath(document.path);
      setReleaseNotesContent(document.content);
    });
  }, [scraperAPI]);

  const embeddedPreviewUrl = useMemo(() => progress?.currentUrl ?? config.startUrl, [config.startUrl, progress?.currentUrl]);
  const embeddedPreviewTarget = useMemo(() => normalizePreviewableUrl(embeddedPreviewUrl), [embeddedPreviewUrl]);

  useEffect(() => {
    if (!hasDesktopAPI || config.browserDisplayMode !== "embedded-preview") {
      setEmbeddedPreviewState("idle");
      setEmbeddedPreviewError(null);
      return;
    }

    if (!embeddedPreviewTarget) {
      setEmbeddedPreviewState("error");
      setEmbeddedPreviewError("This page cannot be previewed here yet. Use a normal http or https URL.");
      return;
    }

    setEmbeddedPreviewState("loading");
    setEmbeddedPreviewError(null);
  }, [config.browserDisplayMode, embeddedPreviewTarget, hasDesktopAPI]);

  useEffect(() => {
    const webview = embeddedPreviewRef.current as
      | (HTMLElement & {
          reload?: () => void;
          addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
          removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
        })
      | null;

    if (!webview || !hasDesktopAPI) {
      return;
    }

    const handleStart = () => {
      setEmbeddedPreviewState("loading");
      setEmbeddedPreviewError(null);
    };
    const handleReady = () => {
      setEmbeddedPreviewState("ready");
      setEmbeddedPreviewError(null);
    };
    const handleStop = () => {
      setEmbeddedPreviewState((current) => (current === "loading" ? "ready" : current));
    };
    const handleFail = (rawEvent: Event) => {
      const event = rawEvent as Event & { errorCode?: number; errorDescription?: string };
      if (event.errorCode === -3) {
        return;
      }
      setEmbeddedPreviewState("error");
      setEmbeddedPreviewError(event.errorDescription ?? "The embedded preview could not load this page.");
    };

    webview.addEventListener("did-start-loading", handleStart);
    webview.addEventListener("dom-ready", handleReady);
    webview.addEventListener("did-stop-loading", handleStop);
    webview.addEventListener("did-fail-load", handleFail);

    return () => {
      webview.removeEventListener("did-start-loading", handleStart);
      webview.removeEventListener("dom-ready", handleReady);
      webview.removeEventListener("did-stop-loading", handleStop);
      webview.removeEventListener("did-fail-load", handleFail);
    };
  }, [hasDesktopAPI]);

  const latestScreenshot = useMemo(() => pages.find((page) => page.screenshotPath)?.screenshotPath, [pages]);
  const deferredArtifactQuery = useDeferredValue(artifactQuery.trim().toLowerCase());
  const currentCounts = progress?.counts ?? defaultCounts;
  const progressRatio = progress ? Math.min(progress.visited / Math.max(progress.pageTarget, 1), 1) : 0;
  const liveTcdb = progress?.tcdb ?? null;
  const liveTcdbChildSets = liveTcdb?.childSets.slice(0, 8) ?? [];
  const selectedRun = useMemo(
    () => recentRuns.find((run) => run.id === selectedRunId) ?? recentRuns[0] ?? null,
    [recentRuns, selectedRunId]
  );
  const hasSavedRuns = recentRuns.length > 0;
  const selectedContentCount = Object.values(config.contentTypes).filter(Boolean).length;
  const runReadiness = useMemo(
    () => [
      {
        id: "start-url",
        label: looksLikePlaceholderUrl(config.startUrl) ? "Replace the sample URL with a real site." : "Start URL looks ready.",
        ready: !looksLikePlaceholderUrl(config.startUrl)
      },
      {
        id: "save-folder",
        label: config.saveDirectory ? "Save folder selected." : "Pick a save folder for this run.",
        ready: Boolean(config.saveDirectory)
      },
      {
        id: "page-limit",
        label:
          config.maxPages <= 20
            ? `First-run page limit is small (${config.maxPages}).`
            : `Page limit is ${config.maxPages}. Consider 20 or less for the first pass.`,
        ready: config.maxPages <= 20
      },
      {
        id: "content",
        label:
          selectedContentCount > 0
            ? `${selectedContentCount} content type${selectedContentCount === 1 ? "" : "s"} selected.`
            : "Choose at least one content type.",
        ready: selectedContentCount > 0
      }
    ],
    [config.maxPages, config.saveDirectory, config.startUrl, selectedContentCount]
  );
  const releaseNotesPreview = useMemo(() => {
    if (!releaseNotesContent) {
      return null;
    }
    const normalized = releaseNotesContent.replace(/\r\n/g, "\n").trim();
    if (!normalized) {
      return null;
    }
    return normalized.length > 1800 ? `${normalized.slice(0, 1800).trimEnd()}...` : normalized;
  }, [releaseNotesContent]);
  const embeddedPreviewStatusLabel = useMemo(() => {
    if (config.browserDisplayMode !== "embedded-preview") {
      return latestScreenshot ? "Saved" : "Pending";
    }
    switch (embeddedPreviewState) {
      case "loading":
        return "Loading";
      case "ready":
        return "Live";
      case "error":
        return latestScreenshot ? "Fallback" : "Needs attention";
      default:
        return "Embedded";
    }
  }, [config.browserDisplayMode, embeddedPreviewState, latestScreenshot]);
  const selectedTimelineSiteKey = useMemo(
    () => (selectedRun ? createTimelineSiteKey(selectedRun) : null),
    [selectedRun]
  );
  useEffect(() => {
    if (!selectedRun) {
      setSelectedRunManifest(null);
      setIsRunManifestLoading(false);
      setSelectedRunReportBundle(null);
      setIsRunReportBundleLoading(false);
      return;
    }

    let cancelled = false;
    setIsRunManifestLoading(true);
    setIsRunReportBundleLoading(true);

    void Promise.all([
      scraperAPI.getRunManifest(selectedRun.rootOutputDir),
      scraperAPI.getRunReportBundle(selectedRun.rootOutputDir)
    ])
      .then(([manifest, reportBundle]) => {
        if (cancelled) {
          return;
        }
        setSelectedRunManifest(manifest);
        setSelectedRunReportBundle(reportBundle);
        setIsRunManifestLoading(false);
        setIsRunReportBundleLoading(false);
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        setSelectedRunManifest(null);
        setSelectedRunReportBundle(null);
        setIsRunManifestLoading(false);
        setIsRunReportBundleLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [scraperAPI, selectedRun]);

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

  const scheduleRunLookup = useMemo(() => {
    const lookup = new Map<string, StoredRun[]>();
    for (const run of recentRuns) {
      if (!run.scheduleId) {
        continue;
      }
      const group = lookup.get(run.scheduleId) ?? [];
      group.push(run);
      lookup.set(run.scheduleId, group);
    }
    return lookup;
  }, [recentRuns]);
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
  const siteTimelineEntries = useMemo<TimelineEntry[]>(() => {
    return siteTimelineRuns.map((run, index) => {
      const previousRun = siteTimelineRuns[index + 1] ?? null;
      const pageDelta = previousRun ? run.counts.pages - previousRun.counts.pages : 0;
      const assetDelta = previousRun ? run.counts.assets - previousRun.counts.assets : 0;
      const imageDelta = previousRun ? run.counts.images - previousRun.counts.images : 0;
      const audioDelta = previousRun ? run.counts.audio - previousRun.counts.audio : 0;
      const videoDelta = previousRun ? run.counts.video - previousRun.counts.video : 0;
      const hasNewMedia = imageDelta > 0 || audioDelta > 0 || videoDelta > 0;
      const hasBigChange = Math.abs(pageDelta) >= 5 || Math.abs(assetDelta) >= 10;
      return {
        run,
        previousRun,
        pageDelta,
        assetDelta,
        imageDelta,
        audioDelta,
        videoDelta,
        hasNewMedia,
        hasBigChange
      };
    });
  }, [siteTimelineRuns]);
  const filteredTimelineEntries = useMemo(() => {
    const filtered = siteTimelineEntries.filter((entry) => {
      switch (timelineFilter) {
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

    if (timelineSort === "oldest") {
      return [...filtered].sort((a, b) => new Date(a.run.startedAt).getTime() - new Date(b.run.startedAt).getTime());
    }

    if (timelineSort === "largest-shift") {
      return [...filtered].sort((a, b) => {
        const aMagnitude = Math.abs(a.assetDelta) + Math.abs(a.pageDelta);
        const bMagnitude = Math.abs(b.assetDelta) + Math.abs(b.pageDelta);
        return bMagnitude - aMagnitude;
      });
    }

    return filtered;
  }, [siteTimelineEntries, timelineFilter, timelineSort]);
  const compareRun = useMemo(
    () => comparableRuns.find((run) => run.id === compareRunId) ?? comparableRuns[0] ?? null,
    [comparableRuns, compareRunId]
  );
  const selectedRunPages = useMemo(() => {
    if (selectedRunManifest && selectedRun && selectedRunManifest.run.id === selectedRun.id) {
      return selectedRunManifest.pages;
    }
    if (selectedRun?.id && progress?.runId === selectedRun.id) {
      return pages;
    }
    return [];
  }, [pages, progress?.runId, selectedRun, selectedRunManifest]);
  const selectedRunAssets = useMemo(() => {
    if (selectedRunManifest && selectedRun && selectedRunManifest.run.id === selectedRun.id) {
      return selectedRunManifest.assets;
    }
    if (selectedRun?.id && progress?.runId === selectedRun.id) {
      return assets;
    }
    return [];
  }, [assets, progress?.runId, selectedRun, selectedRunManifest]);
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
      "saved-only": selectedRunAssets.filter((asset) => asset.status === "saved").length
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
  const manifestConfigSummary = useMemo(() => {
    if (!selectedRunManifest) {
      return null;
    }

    const manifestConfig = normalizeScrapeConfig(selectedRunManifest.config);
    const enabledContent = contentOptions
      .filter((option) => manifestConfig.contentTypes[option.key])
      .map((option) => option.label);
    const enabledEnrichment = enrichmentOptions
      .filter((option) => manifestConfig.enrichment[option.key])
      .map((option) => option.label);

    return {
      mode: formatScrapeMode(manifestConfig.scrapeMode),
      domains: formatAllowedDomains(manifestConfig.allowedDomains),
      content: formatEnabledItems(enabledContent),
      enrichment: formatEnabledItems(enabledEnrichment),
      rules: [
        manifestConfig.respectRobots ? "Respect robots.txt" : "Robots rules overridden",
        manifestConfig.avoidTrackers ? "Skip ads and trackers" : "Trackers allowed",
        manifestConfig.captureScreenshots ? "Screenshots on" : "Screenshots off"
      ].join(", "),
      crawl: [
        `${manifestConfig.maxPages} page target`,
        `${manifestConfig.crawlDelayMs} ms delay`,
        `${manifestConfig.paginationMode} pagination`,
        `${manifestConfig.pageRescrapeMode} page revisit`,
        `${manifestConfig.assetDeduplicationMode} asset dedupe`
      ].join(", "),
      browser: `${formatBrowserDisplayMode(manifestConfig.browserDisplayMode)}${manifestConfig.waitForSelector ? `, waits for ${manifestConfig.waitForSelector}` : ""}`,
      session: manifestConfig.sessionProfileId ? `Saved session ${manifestConfig.sessionProfileId}` : "No saved login session",
      provider: `${formatApiProvider(manifestConfig.apiProvider)}${manifestConfig.useLocalFallbacks ? " with local fallback" : ""}`,
      budget: manifestConfig.apiProvider === "openai"
        ? manifestConfig.openAiBudget.enabled
          ? `Budget on: OCR ${manifestConfig.openAiBudget.maxOcrCallsPerRun}, tags ${manifestConfig.openAiBudget.maxTagCallsPerRun}, summaries ${manifestConfig.openAiBudget.maxSummaryCallsPerRun}, transcripts ${manifestConfig.openAiBudget.maxTranscriptionsPerRun}`
          : "Budget off: process everything selected"
        : "Budget controls not in use"
    };
  }, [selectedRunManifest]);
  const manifestJson = useMemo(
    () => (selectedRunManifest ? JSON.stringify(selectedRunManifest, null, 2) : null),
    [selectedRunManifest]
  );
  const availableReportFiles = useMemo(
    () => selectedRunReportBundle?.files.filter((file) => file.exists) ?? [],
    [selectedRunReportBundle]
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

    const currentPageByUrl = new Map(selectedRunPages.map((page) => [page.url, page]));
    const basePageByUrl = new Map(basePages.map((page) => [page.url, page]));
    const currentAssetByKey = new Map(selectedRunAssets.map((asset) => [assetComparisonKey(asset), asset]));
    const baseAssetByKey = new Map(baseAssets.map((asset) => [assetComparisonKey(asset), asset]));

    const newPages = selectedRunPages.filter((page) => !basePageByUrl.has(page.url));
    const missingPages = basePages.filter((page) => !currentPageByUrl.has(page.url));
    const changedPages = selectedRunPages.filter((page) => {
      const baseline = basePageByUrl.get(page.url);
      if (!baseline) {
        return false;
      }
      return (
        baseline.textLength !== page.textLength ||
        baseline.counts.images !== page.counts.images ||
        baseline.counts.documents !== page.counts.documents ||
        baseline.counts.audio !== page.counts.audio ||
        baseline.counts.video !== page.counts.video ||
        Boolean(baseline.summaryFilePath) !== Boolean(page.summaryFilePath)
      );
    });

    const newAssets = selectedRunAssets.filter((asset) => !baseAssetByKey.has(assetComparisonKey(asset)));
    const missingAssets = baseAssets.filter((asset) => !currentAssetByKey.has(assetComparisonKey(asset)));
    const changedAssets = selectedRunAssets.filter((asset) => {
      const baseline = baseAssetByKey.get(assetComparisonKey(asset));
      if (!baseline) {
        return false;
      }
      return (
        baseline.status !== asset.status ||
        (baseline.sizeBytes ?? 0) !== (asset.sizeBytes ?? 0) ||
        Boolean(baseline.enrichment?.transcriptPath) !== Boolean(asset.enrichment?.transcriptPath) ||
        Boolean(baseline.enrichment?.ocrPath) !== Boolean(asset.enrichment?.ocrPath) ||
        Boolean(baseline.enrichment?.tagsPath) !== Boolean(asset.enrichment?.tagsPath) ||
        Boolean(baseline.enrichment?.thumbnailPaths?.length) !== Boolean(asset.enrichment?.thumbnailPaths?.length)
      );
    });

    return {
      newPages: newPages.slice(0, 6),
      missingPages: missingPages.slice(0, 6),
      changedPages: changedPages.slice(0, 6),
      newAssets: newAssets.slice(0, 6),
      missingAssets: missingAssets.slice(0, 6),
      changedAssets: changedAssets.slice(0, 6)
    };
  }, [compareRun, compareRunManifest, selectedRunAssets, selectedRunPages]);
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
      .getRunManifest(compareRun.rootOutputDir)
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

  useEffect(() => {
    if (filteredRunPages.length > 0) {
      setSelectedArtifact((current) =>
        current?.kind === "page" && filteredRunPages.some((page) => page.id === current.id)
          ? current
          : { kind: "page", id: filteredRunPages[0].id }
      );
      return;
    }
    if (filteredRunAssets.length > 0) {
      setSelectedArtifact((current) =>
        current?.kind === "asset" && filteredRunAssets.some((asset) => asset.id === current.id)
          ? current
          : { kind: "asset", id: filteredRunAssets[0].id }
      );
      return;
    }
    setSelectedArtifact(null);
  }, [filteredRunAssets, filteredRunPages]);

  useEffect(() => {
    if (!selectedArtifact) {
      setArtifactPreview(null);
      setIsArtifactPreviewLoading(false);
      return;
    }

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
          page.summaryFilePath ? scraperAPI.readTextSnippet(page.summaryFilePath, 1200) : Promise.resolve(null),
          scraperAPI.readTextSnippet(page.textFilePath, 1200),
          scraperAPI.readTextSnippet(page.metadataFilePath, 900)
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
          visualPath: page.screenshotPath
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
        asset.enrichment?.transcriptPath ? scraperAPI.readTextSnippet(asset.enrichment.transcriptPath, 1200) : Promise.resolve(null),
        asset.enrichment?.ocrPath ? scraperAPI.readTextSnippet(asset.enrichment.ocrPath, 1200) : Promise.resolve(null),
        asset.enrichment?.tagsPath ? scraperAPI.readTextSnippet(asset.enrichment.tagsPath, 900) : Promise.resolve(null)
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
        visualPath: pickAssetVisualPath(asset)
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
  }, [scraperAPI, selectedArtifact, selectedRunAssets, selectedRunPages]);

  const openAiEstimate = useMemo(() => {
    const active = config.apiProvider === "openai";
    const budgetEnabled = config.openAiBudget.enabled;

    const usesImageOcr = active && config.enrichment.ocrImages;
    const usesImageTags = active && config.enrichment.tagImages;
    const usesSummaries = active && config.enrichment.summarizePages;
    const usesTranscription = active && (config.enrichment.transcribeAudio || config.enrichment.transcribeVideo);

    const ocrCap = usesImageOcr ? config.openAiBudget.maxOcrCallsPerRun : 0;
    const tagCap = usesImageTags ? config.openAiBudget.maxTagCallsPerRun : 0;
    const summaryCap = usesSummaries ? config.openAiBudget.maxSummaryCallsPerRun : 0;
    const transcriptionCap = usesTranscription ? config.openAiBudget.maxTranscriptionsPerRun : 0;

    const cappedCallTotal = budgetEnabled ? ocrCap + tagCap + summaryCap + transcriptionCap : null;
    const summaryWorkUnits = usesSummaries
      ? budgetEnabled
        ? Math.min(config.maxPages, config.openAiBudget.maxSummaryCallsPerRun)
        : config.maxPages
      : 0;
    const summaryInputChars = summaryWorkUnits * config.openAiBudget.maxSummaryChars;
    const summaryInputTokensLow = Math.ceil(summaryInputChars / OPENAI_COST_ASSUMPTIONS.summaryInputCharsPerTokenLow);
    const summaryInputTokensHigh = Math.ceil(summaryInputChars / OPENAI_COST_ASSUMPTIONS.summaryInputCharsPerTokenHigh);

    const ocrCostPerCall: CostRange = {
      low:
        tokensToUsd(
          OPENAI_COST_ASSUMPTIONS.imageInputTokensLow + OPENAI_COST_ASSUMPTIONS.imageOcrPromptTokens,
          OPENAI_PRICING.image.inputUsdPer1MTokens
        ) +
        tokensToUsd(OPENAI_COST_ASSUMPTIONS.imageOcrOutputTokensLow, OPENAI_PRICING.image.outputUsdPer1MTokens),
      high:
        tokensToUsd(
          OPENAI_COST_ASSUMPTIONS.imageInputTokensHigh + OPENAI_COST_ASSUMPTIONS.imageOcrPromptTokens,
          OPENAI_PRICING.image.inputUsdPer1MTokens
        ) +
        tokensToUsd(OPENAI_OCR_MAX_OUTPUT_TOKENS, OPENAI_PRICING.image.outputUsdPer1MTokens)
    };

    const tagCostPerCall: CostRange = {
      low:
        tokensToUsd(
          OPENAI_COST_ASSUMPTIONS.imageInputTokensLow + OPENAI_COST_ASSUMPTIONS.imageTagPromptTokens,
          OPENAI_PRICING.image.inputUsdPer1MTokens
        ) +
        tokensToUsd(OPENAI_COST_ASSUMPTIONS.imageTagOutputTokensLow, OPENAI_PRICING.image.outputUsdPer1MTokens),
      high:
        tokensToUsd(
          OPENAI_COST_ASSUMPTIONS.imageInputTokensHigh + OPENAI_COST_ASSUMPTIONS.imageTagPromptTokens,
          OPENAI_PRICING.image.inputUsdPer1MTokens
        ) +
        tokensToUsd(OPENAI_TAG_MAX_OUTPUT_TOKENS, OPENAI_PRICING.image.outputUsdPer1MTokens)
    };

    const summaryCostPerCall: CostRange = {
      low:
        tokensToUsd(summaryInputTokensLow / Math.max(summaryWorkUnits, 1), OPENAI_PRICING.text.inputUsdPer1MTokens) +
        tokensToUsd(OPENAI_COST_ASSUMPTIONS.summaryOutputTokensLow, OPENAI_PRICING.text.outputUsdPer1MTokens),
      high:
        tokensToUsd(summaryInputTokensHigh / Math.max(summaryWorkUnits, 1), OPENAI_PRICING.text.inputUsdPer1MTokens) +
        tokensToUsd(OPENAI_SUMMARY_MAX_OUTPUT_TOKENS, OPENAI_PRICING.text.outputUsdPer1MTokens)
    };

    const transcriptionLowMb =
      config.enrichment.transcribeAudio && config.enrichment.transcribeVideo
        ? Math.min(config.openAiBudget.maxAudioBytesMB, config.openAiBudget.maxVideoAudioBytesMB)
        : config.enrichment.transcribeAudio
          ? config.openAiBudget.maxAudioBytesMB
          : config.enrichment.transcribeVideo
            ? config.openAiBudget.maxVideoAudioBytesMB
            : 0;
    const transcriptionHighMb =
      config.enrichment.transcribeAudio && config.enrichment.transcribeVideo
        ? Math.max(config.openAiBudget.maxAudioBytesMB, config.openAiBudget.maxVideoAudioBytesMB)
        : config.enrichment.transcribeAudio
          ? config.openAiBudget.maxAudioBytesMB
          : config.enrichment.transcribeVideo
            ? config.openAiBudget.maxVideoAudioBytesMB
            : 0;

    const transcriptionCostPerCall: CostRange = {
      low:
        transcriptionLowMb *
        OPENAI_COST_ASSUMPTIONS.transcriptionMinutesPerMbLow *
        OPENAI_PRICING.transcription.approxUsdPerMinute,
      high:
        transcriptionHighMb *
        OPENAI_COST_ASSUMPTIONS.transcriptionMinutesPerMbHigh *
        OPENAI_PRICING.transcription.approxUsdPerMinute
    };

    const ocrSpend = active && usesImageOcr && budgetEnabled ? multiplyCostRange(ocrCostPerCall, ocrCap) : null;
    const tagSpend = active && usesImageTags && budgetEnabled ? multiplyCostRange(tagCostPerCall, tagCap) : null;
    const summarySpend =
      active && usesSummaries ? multiplyCostRange(summaryCostPerCall, summaryWorkUnits) : null;
    const transcriptionSpend =
      active && usesTranscription && budgetEnabled ? multiplyCostRange(transcriptionCostPerCall, transcriptionCap) : null;

    const openEndedFeatures =
      active && !budgetEnabled
        ? [
            usesImageOcr ? "OCR" : null,
            usesImageTags ? "tags" : null,
            usesTranscription ? "transcription" : null
          ].filter(Boolean) as string[]
        : [];

    const baselineSpend = sumCostRanges(summarySpend);
    const totalSpend = budgetEnabled ? sumCostRanges(ocrSpend, tagSpend, summarySpend, transcriptionSpend) : baselineSpend;

    return {
      active,
      budgetEnabled,
      usesImageOcr,
      usesImageTags,
      usesSummaries,
      usesTranscription,
      ocrCap,
      tagCap,
      summaryCap,
      transcriptionCap,
      cappedCallTotal,
      summaryWorkUnits,
      summaryInputChars,
      roughSummaryTokensLow: summaryInputTokensLow,
      roughSummaryTokensHigh: summaryInputTokensHigh,
      ocrSpend,
      tagSpend,
      summarySpend,
      transcriptionSpend,
      totalSpend,
      baselineSpend,
      openEndedFeatures
    };
  }, [config]);

  const handleContentToggle = (key: keyof ContentSelection) => {
    setConfig((current) => ({
      ...current,
      contentTypes: {
        ...current.contentTypes,
        [key]: !current.contentTypes[key]
      }
    }));
  };

  const handleEnrichmentToggle = (key: keyof EnrichmentSelection) => {
    setConfig((current) => ({
      ...current,
      enrichment: {
        ...current.enrichment,
        [key]: !current.enrichment[key]
      }
    }));
  };

  const updateBudget = (key: keyof OpenAIBudgetSettings, value: number) => {
    setConfig((current) => ({
      ...current,
      openAiBudget: {
        ...current.openAiBudget,
        [key]: value
      }
    }));
  };

  const applyOpenAiPreset = (budget: OpenAIBudgetSettings) => {
    setConfig((current) => ({
      ...current,
      apiProvider: "openai",
      openAiBudget: { ...budget }
    }));
  };

  const isBudgetPresetActive = (preset: OpenAIBudgetSettings) => {
    const current = config.openAiBudget;
    return (
      current.enabled === preset.enabled &&
      current.maxOcrCallsPerRun === preset.maxOcrCallsPerRun &&
      current.maxTagCallsPerRun === preset.maxTagCallsPerRun &&
      current.maxSummaryCallsPerRun === preset.maxSummaryCallsPerRun &&
      current.maxTranscriptionsPerRun === preset.maxTranscriptionsPerRun &&
      current.maxSummaryChars === preset.maxSummaryChars &&
      current.maxImageBytesMB === preset.maxImageBytesMB &&
      current.maxAudioBytesMB === preset.maxAudioBytesMB &&
      current.maxVideoAudioBytesMB === preset.maxVideoAudioBytesMB
    );
  };

  const chooseDirectory = async () => {
    const result = await scraperAPI.pickSaveDirectory();
    if (result) {
      setConfig((current) => ({
        ...current,
        saveDirectory: result
      }));
    }
  };

  const applyStarterPreset = (preset: StarterPreset) => {
    setConfig((current) =>
      normalizeScrapeConfig({
        ...current,
        ...preset.config,
        contentTypes: {
          ...current.contentTypes,
          ...preset.config.contentTypes
        }
      })
    );
    setStatusMessage(`Loaded starter preset: ${preset.label}. Pick a save folder, then start a small run.`);
  };

  const updateScrapeMode = (mode: ScrapeJobConfig["scrapeMode"]) => {
    setConfig((current) => applyScrapeModeDefaults(mode, current));
    setStatusMessage(
      mode === "tcdb-data-lake"
        ? "TCDB data lake mode loaded. The app is tuned for set-family runs, resumable cards, and cleaner image capture."
        : "Generic web crawl mode loaded."
    );
  };

  const reloadEmbeddedPreview = () => {
    const webview = embeddedPreviewRef.current as { reload?: () => void } | null;
    if (!webview?.reload) {
      setStatusMessage("Embedded preview is not ready to refresh yet.");
      return;
    }
    webview.reload();
    setEmbeddedPreviewState("loading");
    setEmbeddedPreviewError(null);
    setStatusMessage("Refreshing embedded preview...");
  };

  const openEmbeddedPreviewExternally = async () => {
    if (!embeddedPreviewTarget) {
      setStatusMessage("No preview URL is ready to open yet.");
      return;
    }
    const opened = await scraperAPI.openExternalUrl(embeddedPreviewTarget);
    setStatusMessage(opened ? "Opened the current preview page in your default browser." : "Unable to open the current preview page.");
  };

  const startRun = async () => {
    setStatusMessage("Preparing scrape run...");
    const normalizedConfig = normalizeScrapeConfig(config);
    const result = await scraperAPI.startJob({
      ...normalizedConfig,
      sessionProfileId: normalizedConfig.sessionProfileId || undefined
    });
    if (!result.ok) {
      setStatusMessage(result.error ?? "Unable to start scrape run.");
    }
  };

  const stopRun = async () => {
    const stopped = await scraperAPI.stopActiveJob();
    if (!stopped) {
      setStatusMessage("No active run to stop.");
    }
  };

  const openLoginSession = async () => {
    const profile = await scraperAPI.openLoginSession({
      name: loginSessionName,
      loginUrl,
      existingProfileId: config.sessionProfileId || undefined
    });
    setConfig((current) => ({
      ...current,
      sessionProfileId: profile.id
    }));
    setStatusMessage(`Login session opened for ${profile.name}. Sign in in the Chrome window, then close it here.`);
  };

  const closeLoginSession = async () => {
    await scraperAPI.closeLoginSession();
    setStatusMessage("Login session window closed. The profile remains saved for future scrapes.");
  };

  const deleteSession = async (profileId: string) => {
    await scraperAPI.deleteSession(profileId);
    if (config.sessionProfileId === profileId) {
      setConfig((current) => ({ ...current, sessionProfileId: "" }));
    }
  };

  const saveSchedule = async () => {
    const normalizedConfig = normalizeScrapeConfig(config);
    const saved = await scraperAPI.saveSchedule({
      ...scheduleDraft,
      runConfig: {
        ...normalizedConfig,
        sessionProfileId: normalizedConfig.sessionProfileId || undefined
      }
    });
    const normalized = withScheduleDefaults(saved);
    setScheduleDraft((current) => ({
      ...current,
      id: normalized.id,
      name: normalized.name,
      executionMode: normalized.executionMode
    }));
    setStatusMessage(`Saved schedule: ${normalized.name} (${formatScheduleExecutionMode(normalized.executionMode)})`);
  };

  const resetScheduleEditor = () => {
    setScheduleDraft(createDefaultScheduleDraft(normalizeScrapeConfig(config)));
  };

  const editSchedule = (schedule: ScheduledJob) => {
    const payload = toScheduleSavePayload(schedule);
    setScheduleDraft(payload);
    setConfig(normalizeScrapeConfig(payload.runConfig));
    setStatusMessage(`Loaded schedule into the editor: ${schedule.name}`);
  };

  const toggleScheduleEnabled = async (schedule: ScheduledJob) => {
    const payload = toScheduleSavePayload(schedule);
    const saved = await scraperAPI.saveSchedule({
      ...payload,
      enabled: !schedule.enabled
    });
    const normalized = withScheduleDefaults(saved);
    setStatusMessage(
      `${normalized.name} is now ${normalized.enabled ? "enabled" : "paused"} (${formatScheduleExecutionMode(normalized.executionMode)}).`
    );
  };

  const runScheduleNow = async (schedule: ScheduledJob) => {
    setStatusMessage(`Starting saved schedule: ${schedule.name}...`);
    const result = await scraperAPI.runScheduleNow(schedule.id);
    if (!result.ok) {
      setStatusMessage(result.error ?? `Unable to start schedule: ${schedule.name}`);
      return;
    }
    setStatusMessage(`Saved schedule started: ${schedule.name}`);
  };

  const deleteSchedule = async (schedule: ScheduledJob) => {
    const deleted = await scraperAPI.deleteSchedule(schedule.id);
    if (!deleted) {
      setStatusMessage(`Unable to delete schedule: ${schedule.name}`);
      return;
    }
    if (scheduleDraft.id === schedule.id) {
      setScheduleDraft(createDefaultScheduleDraft(config));
    }
    setStatusMessage(`Deleted schedule: ${schedule.name}`);
  };

  const openRunOutput = async (run: StoredRun) => {
    const opened = await scraperAPI.openPath(run.rootOutputDir);
    setStatusMessage(opened ? `Opened output folder for ${run.siteLabel}.` : `Unable to open output folder for ${run.siteLabel}.`);
  };

  const openRunManifest = async (run: StoredRun) => {
    const opened = await scraperAPI.openPath(manifestPathForRun(run));
    setStatusMessage(opened ? `Opened run manifest for ${run.siteLabel}.` : `Unable to open run manifest for ${run.siteLabel}.`);
  };

  const exportSelectedRunReport = async (run: StoredRun) => {
    setReportExportRunId(run.id);
    setStatusMessage(`Exporting report bundle for ${run.siteLabel}...`);
    const result = await scraperAPI.exportRunReport(run.rootOutputDir);
    setReportExportRunId(null);
    if (!result.ok) {
      setStatusMessage(result.error ?? `Unable to export report bundle for ${run.siteLabel}.`);
      return;
    }

    const preferredPath = result.htmlPath ?? result.markdownPath;
    if (!preferredPath) {
      setStatusMessage(`Report bundle exported for ${run.siteLabel}.`);
      return;
    }

    const refreshedBundle = await scraperAPI.getRunReportBundle(run.rootOutputDir);
    setSelectedRunReportBundle(refreshedBundle);

    const opened = await scraperAPI.openPath(preferredPath);
    setStatusMessage(
      opened
        ? `Exported report bundle for ${run.siteLabel} and opened ${preferredPath.endsWith(".html") ? "the overview HTML" : "the file"}.`
        : `Exported report bundle for ${run.siteLabel}.`
    );
  };

  const saveTimelinePreset = () => {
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
  };

  const applyTimelinePreset = (preset: TimelinePreset) => {
    setTimelineFilter(preset.filter);
    setTimelineSort(preset.sort);
    setActiveTimelinePresetId(preset.id);
    if (selectedRun) {
      setStatusMessage(`Applied saved timeline view for ${selectedRun.siteLabel}: ${preset.name}.`);
    }
  };

  const deleteTimelinePreset = (presetId: string) => {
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
  };

  const openArtifactPath = async (targetPath: string | undefined, successMessage: string, failureMessage: string) => {
    if (!targetPath) {
      setStatusMessage(failureMessage);
      return;
    }
    const opened = await scraperAPI.openPath(targetPath);
    setStatusMessage(opened ? successMessage : failureMessage);
  };

  const toggleWeekday = (value: number) => {
    setScheduleDraft((current) => {
      const currentDays = current.weekdays ?? [];
      return {
        ...current,
        weekdays: currentDays.includes(value)
          ? currentDays.filter((day) => day !== value)
          : [...currentDays, value].sort((a, b) => a - b)
      };
    });
  };

  return (
    <div className="app-shell">
      <aside className="left-pane">
        <header className="pane-header">
          <p className="eyebrow">RAS WebScraper</p>
          <h1>Scrape control</h1>
          <p className="support-copy">Point the run, choose what to keep, and let the queue do the heavy lifting.</p>
        </header>

        <section className="section-block">
          <div className="section-heading">
            <h2>New job</h2>
            <span>{isRunning ? "Running" : "Idle"}</span>
          </div>

          <p className="section-note">Set a start page, choose what to collect, and choose where this run saves its files.</p>

          <div className="starter-panel">
            <div className="subsection-heading">
              <strong>Quick start</strong>
              <span>Starter presets keep your current save folder, session, and enrichment settings.</span>
            </div>

            <div className="starter-grid">
              {starterPresets.map((preset) => (
                <button key={preset.id} type="button" className="starter-card" onClick={() => applyStarterPreset(preset)}>
                  <strong>{preset.label}</strong>
                  <span>{preset.description}</span>
                </button>
              ))}
            </div>

            <div className="save-row">
              <div>
                <span className="field-label">Save folder</span>
                <p className="path-value">{config.saveDirectory || "Choose a destination for this run."}</p>
              </div>
              <button type="button" className="secondary-button" onClick={chooseDirectory}>
                Pick folder
              </button>
            </div>

            <div className="readiness-panel">
              <div className="subsection-heading">
                <strong>Run readiness</strong>
                <span>Small first runs are faster to inspect and cheaper to enrich.</span>
              </div>
              <div className="readiness-list">
                {runReadiness.map((item) => (
                  <div key={item.id} className={item.ready ? "readiness-item readiness-item-ready" : "readiness-item"}>
                    <strong>{item.ready ? "Ready" : "Needs setup"}</strong>
                    <span>{item.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="form-cluster">
            <div className="subsection-heading">
              <strong>Target</strong>
              <span>Tell the run what family of pages it should follow.</span>
            </div>

            <label>
              <span>Scrape mode</span>
              <select
                value={config.scrapeMode}
                onChange={(event) => updateScrapeMode(event.target.value as ScrapeJobConfig["scrapeMode"])}
              >
                {scrapeModeOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <small className="field-hint">
                {scrapeModeOptions.find((option) => option.value === config.scrapeMode)?.description}
              </small>
            </label>

            <label>
              <span>Start URL</span>
              <input
                type="url"
                value={config.startUrl}
                onChange={(event) => setConfig((current) => ({ ...current, startUrl: event.target.value }))}
                placeholder="https://example.com"
              />
            </label>

            <label>
              <span>Allowed domains</span>
              <input
                type="text"
                value={config.allowedDomains.join(", ")}
                onChange={(event) =>
                  setConfig((current) => ({
                    ...current,
                    allowedDomains: event.target.value
                      .split(",")
                      .map((value) => value.trim())
                      .filter(Boolean)
                  }))
                }
                placeholder="example.com, cdn.example.com"
              />
            </label>

            <div className="inline-grid">
              <label>
                <span>Page limit</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={config.maxPages}
                  onChange={(event) =>
                    setConfig((current) => ({ ...current, maxPages: Number(event.target.value) || 1 }))
                  }
                />
              </label>

              <label>
                <span>Delay (ms)</span>
                <input
                  type="number"
                  min={250}
                  step={250}
                  value={config.crawlDelayMs}
                  onChange={(event) =>
                    setConfig((current) => ({ ...current, crawlDelayMs: Number(event.target.value) || 250 }))
                  }
                />
              </label>
            </div>

            <label>
              <span>Saved login session</span>
              <select
                value={config.sessionProfileId || ""}
                onChange={(event) => setConfig((current) => ({ ...current, sessionProfileId: event.target.value }))}
              >
                <option value="">None</option>
                {sessions.map((session) => (
                  <option key={session.id} value={session.id}>
                    {session.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="form-cluster">
            <div className="subsection-heading">
              <strong>Capture</strong>
              <span>Choose what gets saved and how visible the browser stays.</span>
            </div>

            <div className="toggle-grid">
              {contentOptions.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className={config.contentTypes[option.key] ? "toggle-chip active" : "toggle-chip"}
                  onClick={() => handleContentToggle(option.key)}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <div className="rules-grid">
              <button
                type="button"
                className={config.respectRobots ? "rule-pill active" : "rule-pill"}
                onClick={() => setConfig((current) => ({ ...current, respectRobots: !current.respectRobots }))}
              >
                Respect robots.txt
              </button>
              <button
                type="button"
                className={config.avoidTrackers ? "rule-pill active" : "rule-pill"}
                onClick={() => setConfig((current) => ({ ...current, avoidTrackers: !current.avoidTrackers }))}
              >
                Skip trackers
              </button>
              <button
                type="button"
                className={config.captureScreenshots ? "rule-pill active" : "rule-pill"}
                onClick={() => setConfig((current) => ({ ...current, captureScreenshots: !current.captureScreenshots }))}
              >
                Save screenshots
              </button>
            </div>

            <label>
              <span>Browser display</span>
              <select
                value={config.browserDisplayMode}
                onChange={(event) =>
                  setConfig((current) => ({
                    ...current,
                    browserDisplayMode: event.target.value as ScrapeJobConfig["browserDisplayMode"]
                  }))
                }
              >
                {browserDisplayOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="action-row">
              <button type="button" className="primary-button" onClick={startRun} disabled={isRunning}>
                Start scrape
              </button>
              <button type="button" className="secondary-button" onClick={stopRun} disabled={!isRunning}>
                Stop
              </button>
            </div>
          </div>
        </section>

        <section className="section-block section-block-secondary">
          <div className="section-heading">
            <h2>Saved sessions</h2>
            <span>{sessionWindow.active ? "Window open" : `${sessions.length} saved`}</span>
          </div>

          <p className="section-note">Keep a signed-in browser profile handy for sites that need cookies, logins, or a familiar session.</p>

          <div className="form-cluster">
            <div className="inline-grid">
              <label>
                <span>Session name</span>
                <input value={loginSessionName} onChange={(event) => setLoginSessionName(event.target.value)} />
              </label>
              <label>
                <span>Login URL</span>
                <input value={loginUrl} onChange={(event) => setLoginUrl(event.target.value)} />
              </label>
            </div>

            <div className="action-row">
              <button type="button" className="primary-button" onClick={openLoginSession}>
                Open login window
              </button>
              <button type="button" className="secondary-button" onClick={closeLoginSession} disabled={!sessionWindow.active}>
                Close login window
              </button>
            </div>
          </div>

          <div className="run-list">
            {sessions.length === 0 ? (
              <p className="empty-copy">Open a login window, sign in manually, then close it to keep the Chrome profile for future runs.</p>
            ) : (
              sessions.map((session) => (
                <article key={session.id} className="run-item">
                  <div>
                    <strong>{session.name}</strong>
                    <p>{session.loginUrl || "No login URL saved"}</p>
                  </div>
                  <div className="run-meta">
                    <span>{session.lastUsedAt ? `used ${formatTimestamp(session.lastUsedAt)}` : "not used yet"}</span>
                    <button type="button" className="mini-button" onClick={() => deleteSession(session.id)}>
                      Delete
                    </button>
                  </div>
                </article>
              ))
            )}
          </div>
        </section>

        <section className="section-block section-block-secondary">
          <div className="section-heading">
            <h2>Advanced crawl</h2>
          </div>

          <p className="section-note">Fine-tune how the scraper waits, scrolls, and moves through dynamic pages.</p>

          <div className="form-cluster">
            <div className="subsection-heading">
              <strong>Navigation</strong>
              <span>Tell the browser how aggressively it should move through dynamic pages.</span>
            </div>

            <div className="inline-grid">
              <label>
                <span>Pagination mode</span>
                <select
                  value={config.paginationMode}
                  onChange={(event) =>
                    setConfig((current) => ({
                      ...current,
                      paginationMode: event.target.value as ScrapeJobConfig["paginationMode"]
                    }))
                  }
                >
                  {paginationOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span>Wait for selector</span>
                <input
                  type="text"
                  value={config.waitForSelector}
                  onChange={(event) => setConfig((current) => ({ ...current, waitForSelector: event.target.value }))}
                  placeholder=".results-grid"
                />
              </label>
            </div>

            <div className="inline-grid">
              <label>
                <span>Scroll rounds</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={config.maxScrollRounds}
                  onChange={(event) =>
                    setConfig((current) => ({ ...current, maxScrollRounds: Number(event.target.value) || 1 }))
                  }
                />
              </label>

              <label>
                <span>Load-more clicks</span>
                <input
                  type="number"
                  min={0}
                  max={12}
                  value={config.maxLoadMoreClicks}
                  onChange={(event) =>
                    setConfig((current) => ({ ...current, maxLoadMoreClicks: Number(event.target.value) || 0 }))
                  }
                />
              </label>
            </div>
          </div>

          <div className="form-cluster">
            <div className="subsection-heading">
              <strong>Reuse</strong>
              <span>Choose how hard the scraper leans on what is already saved.</span>
            </div>

            <div className="inline-grid">
              <label>
                <span>Page revisit rule</span>
                <select
                  value={config.pageRescrapeMode}
                  onChange={(event) =>
                    setConfig((current) => ({
                      ...current,
                      pageRescrapeMode: event.target.value as ScrapeJobConfig["pageRescrapeMode"]
                    }))
                  }
                >
                  {pageRescrapeOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span>Duplicate file rule</span>
                <select
                  value={config.assetDeduplicationMode}
                  onChange={(event) =>
                    setConfig((current) => ({
                      ...current,
                      assetDeduplicationMode: event.target.value as ScrapeJobConfig["assetDeduplicationMode"]
                    }))
                  }
                >
                  {assetDeduplicationOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </section>

        <section className="section-block">
          <div className="section-heading">
            <h2>Enrichment</h2>
            <span>
              {config.apiProvider === "openai"
                ? "API-first"
                : config.apiProvider === "local"
                  ? "Local"
                  : "Disabled"}
            </span>
          </div>

          <div className="inline-grid">
            <label>
              <span>API provider</span>
              <select
                value={config.apiProvider}
                onChange={(event) =>
                  setConfig((current) => ({
                    ...current,
                    apiProvider: event.target.value as ScrapeJobConfig["apiProvider"]
                  }))
                }
              >
                {providerOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="checkbox-label">
              <span>Local fallbacks</span>
              <button
                type="button"
                className={config.useLocalFallbacks ? "rule-pill active" : "rule-pill"}
                onClick={() =>
                  setConfig((current) => ({ ...current, useLocalFallbacks: !current.useLocalFallbacks }))
                }
              >
                {config.useLocalFallbacks ? "Enabled" : "Disabled"}
              </button>
            </label>
          </div>

          <p className="section-note">Add summaries, transcripts, image reading, and thumbnails after files land on disk.</p>

          <div className="toggle-grid">
            {enrichmentOptions.map((option) => (
              <button
                key={option.key}
                type="button"
                className={config.enrichment[option.key] ? "toggle-chip active" : "toggle-chip"}
                onClick={() => handleEnrichmentToggle(option.key)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </section>

        <section className="section-block">
          <div className="section-heading">
            <h2>OpenAI budget</h2>
            <span>
              {config.apiProvider !== "openai"
                ? "Standby"
                : config.openAiBudget.enabled
                  ? "Budgeted"
                  : "Unlimited"}
            </span>
          </div>

          <p className="section-note">Shape how much OpenAI work happens during a run, or switch the cap off when coverage matters more than cost.</p>

          <div className="action-row budget-toolbar">
            <button
              type="button"
              className={config.openAiBudget.enabled ? "rule-pill active" : "rule-pill"}
              onClick={() =>
                setConfig((current) => ({
                  ...current,
                  openAiBudget: {
                    ...current.openAiBudget,
                    enabled: !current.openAiBudget.enabled
                  }
                }))
              }
            >
              {config.openAiBudget.enabled ? "Budget enabled" : "Budget disabled"}
            </button>
            <span className="budget-estimate">
              {config.apiProvider !== "openai"
                ? "OpenAI provider not selected"
                : openAiEstimate.cappedCallTotal == null
                  ? "No cap on media call volume"
                  : `Approx capped OpenAI calls: ${openAiEstimate.cappedCallTotal}`}
            </span>
          </div>

          <div className="budget-summary-grid">
            <div className="budget-summary-card">
              <span>Estimated spend</span>
              <strong>
                {config.apiProvider !== "openai"
                  ? "--"
                  : openAiEstimate.openEndedFeatures.length > 0
                    ? `${formatUsdRange(openAiEstimate.baselineSpend)} + uncapped media`
                    : formatUsdRange(openAiEstimate.totalSpend)}
              </strong>
              <p>
                {config.apiProvider !== "openai"
                  ? "Enable OpenAI to estimate API spend."
                  : openAiEstimate.openEndedFeatures.length > 0
                    ? `Summary cost is bounded, but ${openAiEstimate.openEndedFeatures.join(", ")} can keep climbing during the run.`
                    : "Rough cap based on your current limits and selected enrichments."}
              </p>
            </div>

            <div className="budget-summary-card">
              <span>Model mix</span>
              <strong>{OPENAI_IMAGE_MODEL}, {OPENAI_TEXT_MODEL}, {OPENAI_TRANSCRIBE_MODEL}</strong>
              <p>Pricing verified {OPENAI_PRICING_VERIFIED_ON}.</p>
            </div>
          </div>

          <div className="preset-row">
            {openAiBudgetPresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={isBudgetPresetActive(preset.budget) ? "preset-button active" : "preset-button"}
                onClick={() => applyOpenAiPreset(preset.budget)}
              >
                <strong>{preset.label}</strong>
                <span>{preset.description}</span>
              </button>
            ))}
          </div>

          <div className="budget-breakdown">
            <div>
              <span>Image OCR</span>
              <strong>
                {!openAiEstimate.active
                  ? "--"
                  : !openAiEstimate.usesImageOcr
                    ? "off"
                    : openAiEstimate.budgetEnabled
                      ? `${openAiEstimate.ocrCap} cap`
                      : "media-driven"}
              </strong>
              <p>{openAiEstimate.active && openAiEstimate.usesImageOcr ? formatUsdRange(openAiEstimate.ocrSpend) : "--"}</p>
            </div>
            <div>
              <span>Image tags</span>
              <strong>
                {!openAiEstimate.active
                  ? "--"
                  : !openAiEstimate.usesImageTags
                    ? "off"
                    : openAiEstimate.budgetEnabled
                      ? `${openAiEstimate.tagCap} cap`
                      : "media-driven"}
              </strong>
              <p>{openAiEstimate.active && openAiEstimate.usesImageTags ? formatUsdRange(openAiEstimate.tagSpend) : "--"}</p>
            </div>
            <div>
              <span>Page summaries</span>
              <strong>
                {!openAiEstimate.active
                  ? "--"
                  : !openAiEstimate.usesSummaries
                    ? "off"
                    : openAiEstimate.budgetEnabled
                      ? `${openAiEstimate.summaryCap} cap`
                      : `~${config.maxPages} pages`}
              </strong>
              <p>{openAiEstimate.active && openAiEstimate.usesSummaries ? formatUsdRange(openAiEstimate.summarySpend) : "--"}</p>
            </div>
            <div>
              <span>Transcription</span>
              <strong>
                {!openAiEstimate.active
                  ? "--"
                  : !openAiEstimate.usesTranscription
                    ? "off"
                    : openAiEstimate.budgetEnabled
                      ? `${openAiEstimate.transcriptionCap} cap`
                      : "media-driven"}
              </strong>
              <p>{openAiEstimate.active && openAiEstimate.usesTranscription ? formatUsdRange(openAiEstimate.transcriptionSpend) : "--"}</p>
            </div>
          </div>

          <p className="budget-note">
            {config.apiProvider !== "openai"
              ? "Switch the enrichment provider to OpenAI to use presets and spending guardrails."
              : openAiEstimate.usesSummaries
                ? `Summary input estimate: ${openAiEstimate.roughSummaryTokensLow.toLocaleString()}-${openAiEstimate.roughSummaryTokensHigh.toLocaleString()} tokens across up to ${openAiEstimate.summaryWorkUnits.toLocaleString()} summaries.`
                : "Summary token preview appears when page summarization is enabled. Vision calls use image-token assumptions, and transcription cost is inferred from file-size caps using a typical compressed-audio range."}
          </p>

          <div className="budget-fields">
            <div className="inline-grid">
              <label>
                <span>OCR calls / run</span>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={config.openAiBudget.maxOcrCallsPerRun}
                  onChange={(event) => updateBudget("maxOcrCallsPerRun", Number(event.target.value) || 0)}
                  disabled={!config.openAiBudget.enabled}
                />
              </label>
              <label>
                <span>Tag calls / run</span>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={config.openAiBudget.maxTagCallsPerRun}
                  onChange={(event) => updateBudget("maxTagCallsPerRun", Number(event.target.value) || 0)}
                  disabled={!config.openAiBudget.enabled}
                />
              </label>
            </div>

            <div className="inline-grid">
              <label>
                <span>Summary calls / run</span>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={config.openAiBudget.maxSummaryCallsPerRun}
                  onChange={(event) => updateBudget("maxSummaryCallsPerRun", Number(event.target.value) || 0)}
                  disabled={!config.openAiBudget.enabled}
                />
              </label>
              <label>
                <span>Transcriptions / run</span>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={config.openAiBudget.maxTranscriptionsPerRun}
                  onChange={(event) => updateBudget("maxTranscriptionsPerRun", Number(event.target.value) || 0)}
                  disabled={!config.openAiBudget.enabled}
                />
              </label>
            </div>

            <div className="inline-grid">
              <label>
                <span>Summary chars</span>
                <input
                  type="number"
                  min={500}
                  max={20000}
                  step={500}
                  value={config.openAiBudget.maxSummaryChars}
                  onChange={(event) => updateBudget("maxSummaryChars", Number(event.target.value) || 500)}
                  disabled={!config.openAiBudget.enabled}
                />
              </label>
              <label>
                <span>Max image MB</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={config.openAiBudget.maxImageBytesMB}
                  onChange={(event) => updateBudget("maxImageBytesMB", Number(event.target.value) || 1)}
                  disabled={!config.openAiBudget.enabled}
                />
              </label>
            </div>

            <div className="inline-grid">
              <label>
                <span>Max audio MB</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={config.openAiBudget.maxAudioBytesMB}
                  onChange={(event) => updateBudget("maxAudioBytesMB", Number(event.target.value) || 1)}
                  disabled={!config.openAiBudget.enabled}
                />
              </label>
              <label>
                <span>Max video-audio MB</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={config.openAiBudget.maxVideoAudioBytesMB}
                  onChange={(event) => updateBudget("maxVideoAudioBytesMB", Number(event.target.value) || 1)}
                  disabled={!config.openAiBudget.enabled}
                />
              </label>
            </div>
          </div>
        </section>

        <section className="section-block recent-runs">
          <div className="section-heading">
            <h2>Recent runs</h2>
            <span>{recentRuns.length}</span>
          </div>

          {recentRuns.length === 0 ? (
            <p className="empty-copy">Runs started here show up after the first page lands.</p>
          ) : (
            <div className="run-list">
              {recentRuns.map((run) => (
                <article key={run.id} className={selectedRun?.id === run.id ? "run-item run-item-selected" : "run-item"}>
                  <div className="run-item-primary">
                    <strong>{run.siteLabel}</strong>
                    <p>{run.startUrl}</p>
                    <div className="feed-meta">
                      <span>{formatRunStatus(run.status)}</span>
                      <span>{formatRunTrigger(run.trigger)}</span>
                      <span>{run.scheduleName ? `Schedule ${run.scheduleName}` : "Manual run"}</span>
                      <span>{formatTimestamp(run.startedAt)}</span>
                      <span>{run.endedAt ? `Took ${formatRunDuration(run)}` : `${formatRunDuration(run)} elapsed`}</span>
                    </div>
                  </div>
                  <div className="run-item-secondary">
                    <div className="run-summary-strip">
                      <span>{run.counts.pages} pages</span>
                      <span>{run.counts.assets} assets</span>
                      <span>{run.counts.images} images</span>
                    </div>
                    <div className="run-actions">
                      <button type="button" className="mini-button" onClick={() => setSelectedRunId(run.id)}>
                        Details
                      </button>
                      <button type="button" className="mini-button" onClick={() => void openRunOutput(run)}>
                        Open folder
                      </button>
                      <button type="button" className="mini-button" onClick={() => void openRunManifest(run)}>
                        Manifest
                      </button>
                      <button
                        type="button"
                        className="mini-button"
                        disabled={reportExportRunId === run.id}
                        onClick={() => void exportSelectedRunReport(run)}
                      >
                        {reportExportRunId === run.id ? "Exporting..." : "Report"}
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </aside>

      <main className="workspace">
        <section className="workspace-header">
          <div>
            <p className="eyebrow">Live session</p>
            <h2>Live scrape</h2>
          </div>
          <div className="status-pill">{statusMessage}</div>
        </section>

        <section className="progress-region">
          <div className="progress-labels">
            <span>{progress?.currentUrl ?? "Waiting for first page..."}</span>
            <span>
              {progress?.visited ?? 0} / {progress?.pageTarget ?? config.maxPages} pages
            </span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${progressRatio * 100}%` }} />
          </div>
          <div className="metric-row">
            <div>
              <span>Pages</span>
              <strong>{currentCounts.pages}</strong>
            </div>
            <div>
              <span>Assets</span>
              <strong>{currentCounts.assets}</strong>
            </div>
            <div>
              <span>Images</span>
              <strong>{currentCounts.images}</strong>
            </div>
            <div>
              <span>Docs</span>
              <strong>{currentCounts.documents}</strong>
            </div>
            <div>
              <span>Audio</span>
              <strong>{currentCounts.audio}</strong>
            </div>
            <div>
              <span>Video</span>
              <strong>{currentCounts.video}</strong>
            </div>
          </div>
          {liveTcdb ? (
            <div className="tcdb-live-panel">
              <div className="tcdb-live-header">
                <div>
                  <span className="eyebrow">TCDB queue</span>
                  <strong>{liveTcdb.summary.parentSetLabel}</strong>
                </div>
                <div className="tcdb-live-meta">
                  <span>{liveTcdb.queueSize} queued pages</span>
                  <span>{liveTcdb.summary.childSetsPending} child sets pending</span>
                </div>
              </div>

              <div className="tcdb-live-stats">
                <div>
                  <span>Active set</span>
                  <strong>{liveTcdb.activeSetLabel ?? "Mapping parent set"}</strong>
                </div>
                <div>
                  <span>Cards covered</span>
                  <strong>{liveTcdb.summary.cardsCovered}</strong>
                </div>
                <div>
                  <span>Expected cards</span>
                  <strong>{liveTcdb.summary.expectedCards ?? "Still mapping"}</strong>
                </div>
                <div>
                  <span>Outstanding</span>
                  <strong>{liveTcdb.summary.cardsOutstanding ?? "--"}</strong>
                </div>
              </div>

              <div className="tcdb-set-list">
                {liveTcdbChildSets.length > 0 ? (
                  liveTcdbChildSets.map((setEntry) => (
                    <div key={setEntry.sid} className={`tcdb-set-item tcdb-set-item-${setEntry.status}`}>
                      <div>
                        <strong>{setEntry.label}</strong>
                        <p>
                          {setEntry.bucket === "parallels"
                            ? "Parallel set"
                            : setEntry.bucket === "related"
                              ? "Related set"
                              : "Insert set"}
                          {" · "}
                          {setEntry.cardsCovered}
                          {setEntry.expectedCards != null ? ` / ${setEntry.expectedCards}` : ""} cards covered
                        </p>
                      </div>
                      <span>{setEntry.status.replace("-", " ")}</span>
                    </div>
                  ))
                ) : (
                  <p className="empty-copy">No child sets discovered yet. Once the inserts page is mapped, they will appear here live.</p>
                )}
              </div>
            </div>
          ) : null}
        </section>

        <WorkspacePanels
          hasSavedRuns={hasSavedRuns}
          selectedRun={selectedRun}
          progressRunId={progress?.runId}
          isRunManifestLoading={isRunManifestLoading}
          selectedRunManifest={selectedRunManifest}
          manifestInspectorMode={manifestInspectorMode}
          setManifestInspectorMode={setManifestInspectorMode}
          manifestConfigSummary={manifestConfigSummary}
          manifestJson={manifestJson}
          reportExportRunId={reportExportRunId}
          openRunOutput={openRunOutput}
          openRunManifest={openRunManifest}
          exportSelectedRunReport={exportSelectedRunReport}
          isRunReportBundleLoading={isRunReportBundleLoading}
          selectedRunReportBundle={selectedRunReportBundle}
          availableReportFiles={availableReportFiles}
          openArtifactPath={openArtifactPath}
          siteTimelineSummary={siteTimelineSummary}
          timelineFilter={timelineFilter}
          setTimelineFilter={setTimelineFilter}
          timelineSort={timelineSort}
          setTimelineSort={setTimelineSort}
          timelinePresetName={timelinePresetName}
          setTimelinePresetName={setTimelinePresetName}
          saveTimelinePreset={saveTimelinePreset}
          timelinePresets={timelinePresets}
          activeTimelinePresetId={activeTimelinePresetId}
          applyTimelinePreset={applyTimelinePreset}
          deleteTimelinePreset={deleteTimelinePreset}
          filteredTimelineEntries={filteredTimelineEntries}
          compareRun={compareRun}
          setSelectedRunId={setSelectedRunId}
          setCompareRunId={setCompareRunId}
          comparableRuns={comparableRuns}
          isCompareRunManifestLoading={isCompareRunManifestLoading}
          compareRunManifest={compareRunManifest}
          compareDeltaCards={compareDeltaCards}
          compareSummary={compareSummary}
        />

        {hasSavedRuns ? (
          <ArtifactBrowser
            artifactQuery={artifactQuery}
            setArtifactQuery={setArtifactQuery}
            selectedRun={selectedRun}
            selectedRunPages={selectedRunPages}
            selectedRunAssets={selectedRunAssets}
            pageArtifactCounts={pageArtifactCounts}
            assetArtifactCounts={assetArtifactCounts}
            pageArtifactFilter={pageArtifactFilter}
            setPageArtifactFilter={setPageArtifactFilter}
            assetArtifactFilter={assetArtifactFilter}
            setAssetArtifactFilter={setAssetArtifactFilter}
            assetDisplayMode={assetDisplayMode}
            setAssetDisplayMode={setAssetDisplayMode}
            filteredVisualAssetCount={filteredVisualAssetCount}
            filteredRunPages={filteredRunPages}
            filteredRunAssets={filteredRunAssets}
            selectedArtifact={selectedArtifact}
            setSelectedArtifact={setSelectedArtifact}
            selectedPageArtifact={selectedPageArtifact}
            selectedAssetArtifact={selectedAssetArtifact}
            isArtifactPreviewLoading={isArtifactPreviewLoading}
            artifactPreview={artifactPreview}
            isRunManifestLoading={isRunManifestLoading}
            openArtifactPath={openArtifactPath}
          />
        ) : null}
      </main>

      <AppSidebar
        schedules={schedules}
        scheduleDraft={scheduleDraft}
        setScheduleDraft={setScheduleDraft}
        toggleWeekday={toggleWeekday}
        saveSchedule={saveSchedule}
        resetScheduleEditor={resetScheduleEditor}
        scheduleRunLookup={scheduleRunLookup}
        editSchedule={editSchedule}
        runScheduleNow={runScheduleNow}
        toggleScheduleEnabled={toggleScheduleEnabled}
        deleteSchedule={deleteSchedule}
        embeddedPreviewStatusLabel={embeddedPreviewStatusLabel}
        embeddedPreviewState={embeddedPreviewState}
        embeddedPreviewError={embeddedPreviewError}
        embeddedPreviewTarget={embeddedPreviewTarget}
        hasDesktopAPI={hasDesktopAPI}
        reloadEmbeddedPreview={reloadEmbeddedPreview}
        openEmbeddedPreviewExternally={openEmbeddedPreviewExternally}
        latestScreenshot={latestScreenshot}
        embeddedPreviewRef={embeddedPreviewRef}
        browserDisplayMode={config.browserDisplayMode}
        logs={logs}
        releaseNotesContent={releaseNotesContent}
        releaseNotesPreview={releaseNotesPreview}
        releaseNotesPath={releaseNotesPath}
        openArtifactPath={openArtifactPath}
      />
    </div>
  );
}

function App() {
  return (
    <AppErrorBoundary>
      <AppShell />
    </AppErrorBoundary>
  );
}

export default App;
