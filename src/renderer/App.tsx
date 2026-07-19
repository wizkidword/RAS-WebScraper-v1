import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ContentSelection,
  CloudEnrichmentSettings,
  CloudRedactionPattern,
  EnrichmentSelection,
  OpenAIBudgetSettings,
  RunHistoryDeleteMode,
  ScrapePreflightReport,
  ScrapeEvent,
  ScrapeJobConfig,
  ScrapeProgress,
  ScrapedAssetRecord,
  ScrapedPageRecord,
  StoredRun
} from "../shared/types";
import { DEFAULT_URL_RULE_SETTINGS, validateUrlRuleSettings } from "../shared/url-rules";
import { resolveTcdbFamilyExpansion } from "../shared/tcdb-family-policy";
import { CLOUD_REDACTION_PATTERN_OPTIONS, normalizeCloudEnrichmentOrigin } from "../shared/cloud-enrichment-privacy";
import { createRunArtifactUrl, pageArtifactId, RUN_ARTIFACT_IDS } from "../shared/run-artifacts";
import {
  OPENAI_COST_ASSUMPTIONS,
  OPENAI_IMAGE_MODEL,
  OPENAI_OCR_MAX_OUTPUT_TOKENS,
  OPENAI_PRICING,
  OPENAI_SUMMARY_MAX_OUTPUT_TOKENS,
  OPENAI_TAG_MAX_OUTPUT_TOKENS,
  OPENAI_TEXT_MODEL,
  OPENAI_TRANSCRIBE_MODEL,
  getOpenAiPricingStatus
} from "../shared/openai-costs";
import { AppSidebar } from "./components/AppSidebar";
import { ArtifactBrowser } from "./components/ArtifactBrowser";
import { WorkspacePanels } from "./components/WorkspacePanels";
import {
  AppErrorBoundary,
  assetDeduplicationOptions,
  browserPreviewAPI,
  contentOptions,
  defaultConfig,
  defaultCounts,
  enrichmentOptions,
  formatRunDuration,
  formatRunStatus,
  formatRunTrigger,
  formatTimestamp,
  formatUsdRange,
  looksLikePlaceholderUrl,
  multiplyCostRange,
  normalizeScrapeConfig,
  normalizePreviewableUrl,
  openAiBudgetPresets,
  paginationOptions,
  pageRescrapeOptions,
  providerOptions,
  applyScrapeModeDefaults,
  scrapeModeOptions,
  starterPresets,
  sumCostRanges,
  tokensToUsd,
  type CostRange,
  type StarterPreset,
} from "./app-shell-support";
import { useSessionScheduleState } from "./hooks/use-session-schedule-state";
import { useRunHistoryState } from "./hooks/use-run-history-state";
import { useArtifactBrowserState } from "./hooks/use-artifact-browser-state";
import { useRunTimelineState } from "./hooks/use-run-timeline-state";
import { useSelectedRunDetailsState } from "./hooks/use-selected-run-details-state";

function parseRuleLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function AppShell() {
  const hasDesktopAPI = typeof window !== "undefined" && typeof window.scraperAPI !== "undefined";
  const scraperAPI = hasDesktopAPI ? window.scraperAPI : browserPreviewAPI;
  const [config, setConfig] = useState<ScrapeJobConfig>(defaultConfig);
  const [statusMessage, setStatusMessage] = useState(
    hasDesktopAPI ? "Ready. Set a start URL and save folder." : "Browser preview mode. Open the desktop app for live scraping."
  );
  const [preflightReport, setPreflightReport] = useState<ScrapePreflightReport | null>(null);
  const [isPreflightRunning, setIsPreflightRunning] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [logs, setLogs] = useState<Array<{ id: string; level: string; message: string; timestamp: string }>>([]);
  const [pages, setPages] = useState<ScrapedPageRecord[]>([]);
  const [assets, setAssets] = useState<ScrapedAssetRecord[]>([]);
  const [progress, setProgress] = useState<ScrapeProgress | null>(null);
  const [retryRunId, setRetryRunId] = useState<string | null>(null);
  const [releaseNotesContent, setReleaseNotesContent] = useState<string | null>(null);
  const {
    sessions,
    sessionWindow,
    schedules,
    scheduleHealth,
    isScheduleHealthLoading,
    loginSessionName,
    setLoginSessionName,
    loginUrl,
    setLoginUrl,
    healthCheckUrl,
    setHealthCheckUrl,
    expectedHealthUrl,
    setExpectedHealthUrl,
    expectedHealthSelector,
    setExpectedHealthSelector,
    checkingSessionId,
    scheduleDraft,
    setScheduleDraft,
    refreshScheduleHealth,
    applySessionUpdate,
    applyScheduleUpdate,
    openLoginSession,
    checkSessionHealth,
    editSessionHealth,
    closeLoginSession,
    deleteSession,
    saveSchedule,
    resetScheduleEditor,
    editSchedule,
    toggleScheduleEnabled,
    runScheduleNow,
    deleteSchedule,
    toggleWeekday
  } = useSessionScheduleState({
    scraperAPI,
    hasDesktopAPI,
    config,
    setConfig,
    setStatusMessage
  });
  const {
    recentRuns,
    runHistoryPage,
    runHistoryTotal,
    runHistoryPageCount,
    isRunHistoryLoading,
    isRunHistoryCleanupRunning,
    runHistoryRetention,
    setRunHistoryRetention,
    setSelectedRunId,
    selectedRun,
    hasSavedRuns,
    selectRun,
    loadRunHistory,
    saveRunHistoryRetention,
    applyRunHistoryRetention,
    deleteRunHistory
  } = useRunHistoryState({ scraperAPI, hasDesktopAPI, setStatusMessage });
  const {
    selectedRunManifest,
    isRunManifestLoading,
    selectedRunReportBundle,
    isRunReportBundleLoading,
    manifestInspectorMode,
    setManifestInspectorMode,
    reportExportRunId,
    manifestConfigSummary,
    manifestJson,
    availableReportFiles,
    exportSelectedRunReport
  } = useSelectedRunDetailsState({ scraperAPI, selectedRun, setStatusMessage });
  const {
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
  } = useArtifactBrowserState({
    scraperAPI,
    selectedRun,
    selectedRunManifest,
    activeRunId: progress?.runId,
    livePages: pages,
    liveAssets: assets
  });
  const {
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
  } = useRunTimelineState({
    scraperAPI,
    selectedRun,
    selectedRunManifest,
    selectedRunPages,
    selectedRunAssets,
    recentRuns,
    setStatusMessage
  });

  useEffect(() => {
    if (!hasDesktopAPI) {
      return;
    }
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
        applySessionUpdate(event.sessions, event.sessionWindow);
      } else if (event.type === "schedule-updated") {
        applyScheduleUpdate(event.schedules);
      }
    });
  }, [applyScheduleUpdate, applySessionUpdate, config.maxPages, hasDesktopAPI, scraperAPI, selectRun]);

  useEffect(() => {
    if (typeof scraperAPI.getReleaseNotes !== "function") {
      setReleaseNotesContent("Restart the desktop app to load the in-app release notes panel.");
      return;
    }

    void scraperAPI.getReleaseNotes().then((document) => {
      setReleaseNotesContent(document.content);
    });
  }, [scraperAPI]);

  const currentPageUrl = useMemo(() => progress?.currentUrl ?? config.startUrl, [config.startUrl, progress?.currentUrl]);
  const currentPageTarget = useMemo(() => normalizePreviewableUrl(currentPageUrl), [currentPageUrl]);

  const latestScreenshotUrl = useMemo(() => {
    const latestScreenshot = pages.find((page) => page.screenshotPath);
    return latestScreenshot?.screenshotPath
      ? createRunArtifactUrl(latestScreenshot.runId, pageArtifactId(latestScreenshot.id, "screenshot"))
      : undefined;
  }, [pages]);
  const currentCounts = progress?.counts ?? defaultCounts;
  const progressRatio = progress ? Math.min(progress.visited / Math.max(progress.pageTarget, 1), 1) : 0;
  const tcdbFamilyExpansion = resolveTcdbFamilyExpansion(config, config.scrapeMode === "tcdb-data-lake");
  const liveTcdb = progress?.tcdb ?? null;
  const liveTcdbChildSets = liveTcdb?.childSets.slice(0, 8) ?? [];
  const liveUrlRuleSkips = progress?.urlRuleSummary?.skipped ?? [];
  const urlRuleValidationError = useMemo(() => {
    try {
      validateUrlRuleSettings(config.urlRules);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : "URL rules are invalid.";
    }
  }, [config.urlRules]);
  const selectedContentCount = Object.values(config.contentTypes).filter(Boolean).length;
  const openAiPricing = getOpenAiPricingStatus();
  const pricingAgeLabel = openAiPricing.ageDays == null ? "an unknown age" : `${openAiPricing.ageDays} days old`;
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
  const latestCaptureStatusLabel = latestScreenshotUrl ? "Saved" : "Pending";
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
  const scheduleHealthLookup = useMemo(() => new Map(scheduleHealth.map((report) => [report.scheduleId, report])), [scheduleHealth]);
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

  const updateCloudEnrichment = (updates: Partial<CloudEnrichmentSettings>) => {
    setConfig((current) => ({
      ...current,
      cloudEnrichment: {
        ...current.cloudEnrichment,
        ...updates
      }
    }));
  };

  const toggleCloudEnrichmentConsent = () => {
    setConfig((current) => {
      const allowCloudEnrichment = !current.cloudEnrichment.allowCloudEnrichment;
      const startOrigin = normalizeCloudEnrichmentOrigin(current.startUrl);
      return {
        ...current,
        cloudEnrichment: {
          ...current.cloudEnrichment,
          allowCloudEnrichment,
          allowedOrigins:
            allowCloudEnrichment && current.cloudEnrichment.allowedOrigins.length === 0 && startOrigin
              ? [startOrigin]
              : current.cloudEnrichment.allowedOrigins
        }
      };
    });
  };

  const updateCloudOrigins = (value: string) => {
    updateCloudEnrichment({
      allowedOrigins: [...new Set(value.split(",").map((origin) => origin.trim()).filter(Boolean))]
    });
  };

  const toggleCloudRedactionPattern = (pattern: CloudRedactionPattern) => {
    setConfig((current) => ({
      ...current,
      cloudEnrichment: {
        ...current.cloudEnrichment,
        redactionPatterns: current.cloudEnrichment.redactionPatterns.includes(pattern)
          ? current.cloudEnrichment.redactionPatterns.filter((currentPattern) => currentPattern !== pattern)
          : [...current.cloudEnrichment.redactionPatterns, pattern]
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

  const updateUrlRules = (field: keyof NonNullable<ScrapeJobConfig["urlRules"]>, value: string) => {
    setConfig((current) => ({
      ...current,
      urlRules: {
        ...DEFAULT_URL_RULE_SETTINGS,
        ...(current.urlRules ?? {}),
        [field]: parseRuleLines(value)
      }
    }));
  };

  const openCurrentPageExternally = async () => {
    if (!currentPageTarget) {
      setStatusMessage("No valid http or https page is ready to open yet.");
      return;
    }
    const opened = await scraperAPI.openExternalUrl(currentPageTarget);
    setStatusMessage(opened ? "Opened the current page in your default browser." : "Unable to open the current page.");
  };

  const runPreflight = async (): Promise<{ report: ScrapePreflightReport; normalizedConfig: ScrapeJobConfig } | null> => {
    if (urlRuleValidationError) {
      setStatusMessage(`Fix URL rules before running preflight: ${urlRuleValidationError}`);
      return null;
    }
    const normalizedConfig = normalizeScrapeConfig(config);
    const preparedConfig = {
      ...normalizedConfig,
      sessionProfileId: normalizedConfig.sessionProfileId || undefined
    };
    setIsPreflightRunning(true);
    setStatusMessage("Running preflight checks before Chrome starts...");
    try {
      const report = await scraperAPI.runPreflight(preparedConfig);
      setPreflightReport(report);
      const errors = report.checks.filter((check) => check.status === "error").length;
      const warnings = report.checks.filter((check) => check.status === "warning").length;
      setStatusMessage(
        errors > 0
          ? `Preflight found ${errors} blocking issue${errors === 1 ? "" : "s"}. Fix them before starting.`
          : warnings > 0
            ? `Preflight passed with ${warnings} warning${warnings === 1 ? "" : "s"}. Review them, then start when ready.`
            : "Preflight passed. This run is ready to start."
      );
      return { report, normalizedConfig: preparedConfig };
    } catch (error) {
      setPreflightReport(null);
      setStatusMessage(error instanceof Error ? `Preflight could not complete: ${error.message}` : "Preflight could not complete.");
      return null;
    } finally {
      setIsPreflightRunning(false);
    }
  };

  const startRun = async () => {
    const preflight = await runPreflight();
    if (!preflight || !preflight.report.canStart) {
      return;
    }
    setStatusMessage("Preflight passed. Preparing scrape run...");
    const result = await scraperAPI.startJob(preflight.normalizedConfig);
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

  const resumeRun = async (run: StoredRun) => {
    setStatusMessage(`Resuming ${run.siteLabel} from its saved checkpoint...`);
    const result = await scraperAPI.resumeJob(run.id);
    if (!result.ok) {
      setStatusMessage(result.error ?? "Unable to resume this run.");
    }
  };

  const retryFailedRun = async (run: StoredRun) => {
    setRetryRunId(run.id);
    setStatusMessage(`Starting a targeted retry for failed targets from ${run.siteLabel}...`);
    try {
      const result = await scraperAPI.retryFailedRun(run.id);
      setStatusMessage(
        result.ok
          ? `Targeted retry started for ${run.siteLabel}. Only its recorded failed pages and assets will be revisited.`
          : result.error ?? "Unable to start a targeted retry for this run."
      );
    } finally {
      setRetryRunId(null);
    }
  };



  const openRunOutput = async (run: StoredRun) => {
    const opened = await scraperAPI.revealRunArtifact(run.id, RUN_ARTIFACT_IDS.runRoot);
    setStatusMessage(opened ? `Opened output folder for ${run.siteLabel}.` : `Unable to open output folder for ${run.siteLabel}.`);
  };

  const openRunManifest = async (run: StoredRun) => {
    const opened = await scraperAPI.openRunArtifact(run.id, RUN_ARTIFACT_IDS.manifest);
    setStatusMessage(opened ? `Opened run manifest for ${run.siteLabel}.` : `Unable to open run manifest for ${run.siteLabel}.`);
  };

  const openRunArtifact = async (run: StoredRun, artifactId: string, successMessage: string, failureMessage: string) => {
    const opened = await scraperAPI.openRunArtifact(run.id, artifactId);
    if (opened) {
      setStatusMessage(successMessage);
      return;
    }
    const revealed = await scraperAPI.revealRunArtifact(run.id, artifactId);
    setStatusMessage(revealed ? `${failureMessage} Revealed the containing folder instead.` : failureMessage);
  };

  const openReleaseNotes = async () => {
    const opened = await scraperAPI.openReleaseNotes();
    setStatusMessage(opened ? "Opened release notes." : "Unable to open release notes.");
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
                    setConfig((current) => {
                      const maxPages = Number(event.target.value) || 1;
                      return {
                        ...current,
                        maxPages,
                        tcdbFamilyHardPageLimit: Math.max(maxPages, current.tcdbFamilyHardPageLimit)
                      };
                    })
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

            {config.scrapeMode === "tcdb-data-lake" ? (
              <div className="tcdb-family-settings">
                <button
                  type="button"
                  className={config.finishTcdbFamily ? "rule-pill active" : "rule-pill"}
                  onClick={() => setConfig((current) => ({ ...current, finishTcdbFamily: !current.finishTcdbFamily }))}
                >
                  Finish discovered TCDB family
                </button>
                <label>
                  <span>TCDB family hard cap</span>
                  <input
                    type="number"
                    min={config.maxPages}
                    max={10000}
                    disabled={!config.finishTcdbFamily}
                    value={config.tcdbFamilyHardPageLimit}
                    onChange={(event) =>
                      setConfig((current) => ({
                        ...current,
                        tcdbFamilyHardPageLimit: Math.max(current.maxPages, Number(event.target.value) || current.maxPages)
                      }))
                    }
                  />
                </label>
                <p>
                  Normal page limit: <strong>{tcdbFamilyExpansion.normalPageLimit}</strong>. Effective maximum for this run: {" "}
                  <strong>{tcdbFamilyExpansion.effectivePageLimit}</strong>
                  {config.finishTcdbFamily
                    ? " pages. The crawler may use the extra pages only for discovered TCDB family members."
                    : " pages. Family completion is off."}
                </p>
              </div>
            ) : null}

            <label>
              <span>Saved login session</span>
              <select
                value={config.sessionProfileId || ""}
                onChange={(event) =>
                  setConfig((current) => ({
                    ...current,
                    sessionProfileId: event.target.value,
                    cloudEnrichment:
                      event.target.value && event.target.value !== current.sessionProfileId
                        ? { ...current.cloudEnrichment, allowCloudEnrichment: false }
                        : current.cloudEnrichment
                  }))
                }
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

            <div className="action-row">
              <button type="button" className="secondary-button" onClick={() => void runPreflight()} disabled={isRunning || isPreflightRunning}>
                {isPreflightRunning ? "Checking…" : "Run preflight"}
              </button>
              <button type="button" className="primary-button" onClick={startRun} disabled={isRunning}>
                Start scrape
              </button>
              <button type="button" className="secondary-button" onClick={stopRun} disabled={!isRunning}>
                Stop
              </button>
            </div>

            <div className="preflight-panel" aria-live="polite">
              <div className="subsection-heading">
                <strong>Preflight and dry run</strong>
                <span>Checks the target, policy, tools, session, folder, and limits without opening Chrome.</span>
              </div>
              {preflightReport ? (
                <>
                  <p className={preflightReport.canStart ? "preflight-summary preflight-summary-ready" : "preflight-summary preflight-summary-blocked"}>
                    {preflightReport.canStart ? "Ready to start" : "Fix blocking issues before starting"} · checked {formatTimestamp(preflightReport.checkedAt)}
                  </p>
                  <div className="preflight-list">
                    {preflightReport.checks.map((check) => (
                      <div key={check.id} className={`preflight-item preflight-item-${check.status}`}>
                        <strong>{check.status === "pass" ? "Ready" : check.status === "warning" ? "Review" : "Blocked"}</strong>
                        <div>
                          <span>{check.label}</span>
                          <p>{check.summary}</p>
                          {check.detail ? <small>{check.detail}</small> : null}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p className="section-note">Run this check whenever you change the target, output folder, saved session, or enrichment settings.</p>
              )}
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

            <div className="inline-grid">
              <label>
                <span>Health-check URL</span>
                <input value={healthCheckUrl} onChange={(event) => setHealthCheckUrl(event.target.value)} placeholder="https://site.example/account" />
                <small className="field-hint">The signed-in page checked before an automated run.</small>
              </label>
              <label>
                <span>Expected signed-in URL</span>
                <input value={expectedHealthUrl} onChange={(event) => setExpectedHealthUrl(event.target.value)} placeholder="https://site.example/account" />
                <small className="field-hint">Optional; matching ignores query values.</small>
              </label>
            </div>

            <label>
              <span>Expected signed-in page selector</span>
              <input value={expectedHealthSelector} onChange={(event) => setExpectedHealthSelector(event.target.value)} placeholder="#account-menu or [data-user-id]" />
              <small className="field-hint">Set an expected URL, a selector, or both. Without either, the session remains unknown.</small>
            </label>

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
                    <p className={`session-health session-health-${session.health?.status ?? "unknown"}`}>
                      {session.health?.status === "healthy"
                        ? `Healthy${session.health.checkedAt ? ` · checked ${formatTimestamp(session.health.checkedAt)}` : ""}`
                        : session.health?.status === "expired"
                          ? "Expired or signed out"
                          : "Health not confirmed"}
                    </p>
                    {session.health?.message ? <small className="field-hint">{session.health.message}</small> : null}
                  </div>
                  <div className="run-meta">
                    <span>{session.lastUsedAt ? `used ${formatTimestamp(session.lastUsedAt)}` : "not used yet"}</span>
                    <button type="button" className="mini-button" onClick={() => editSessionHealth(session)} disabled={sessionWindow.active}>
                      Edit
                    </button>
                    <button type="button" className="mini-button" onClick={() => void checkSessionHealth(session.id)} disabled={sessionWindow.active || checkingSessionId === session.id}>
                      {checkingSessionId === session.id ? "Checking…" : "Check health"}
                    </button>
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

              <label>
                <span>Explicit load-more selector</span>
                <input
                  type="text"
                  value={config.loadMoreSelector}
                  onChange={(event) => setConfig((current) => ({ ...current, loadMoreSelector: event.target.value }))}
                  placeholder="button[data-action='load-more']"
                />
              </label>
            </div>

            <p className="dynamic-action-warning">
              Dynamic clicking is off unless you enter this selector. Use it only for a harmless load-more control: the scraper never clicks form controls, submit inputs, or actions that could affect accounts, agreements, payments, or saved data.
            </p>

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
                <span>Maximum explicit clicks</span>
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

          <div className="form-cluster">
            <div className="subsection-heading">
              <strong>URL rules</strong>
              <span>Optional page-only selection rules. Put one value on each line.</span>
            </div>

            <p className="section-note">
              Exclusions always win. If any include rule is entered, a discovered page must match at least one include rule.
              Query rules change page URLs before they are queued; asset download URLs are left unchanged.
            </p>

            <div className="inline-grid">
              <label>
                <span>Include path prefixes</span>
                <textarea
                  value={(config.urlRules?.includePathPrefixes ?? []).join("\n")}
                  onChange={(event) => updateUrlRules("includePathPrefixes", event.target.value)}
                  placeholder={'/articles\n/products'}
                />
              </label>

              <label>
                <span>Exclude path prefixes</span>
                <textarea
                  value={(config.urlRules?.excludePathPrefixes ?? []).join("\n")}
                  onChange={(event) => updateUrlRules("excludePathPrefixes", event.target.value)}
                  placeholder={'/account\n/search'}
                />
              </label>

              <label>
                <span>Include regular expressions</span>
                <textarea
                  value={(config.urlRules?.includeRegex ?? []).join("\n")}
                  onChange={(event) => updateUrlRules("includeRegex", event.target.value)}
                  placeholder={'/articles/\\d+\\b'}
                />
              </label>

              <label>
                <span>Exclude regular expressions</span>
                <textarea
                  value={(config.urlRules?.excludeRegex ?? []).join("\n")}
                  onChange={(event) => updateUrlRules("excludeRegex", event.target.value)}
                  placeholder={'[?&]preview=true(?:&|$)'}
                />
              </label>

              <label>
                <span>Keep only query parameters</span>
                <textarea
                  value={(config.urlRules?.retainQueryParameters ?? []).join("\n")}
                  onChange={(event) => updateUrlRules("retainQueryParameters", event.target.value)}
                  placeholder={'page\ncategory'}
                />
              </label>

              <label>
                <span>Remove query parameters</span>
                <textarea
                  value={(config.urlRules?.removeQueryParameters ?? []).join("\n")}
                  onChange={(event) => updateUrlRules("removeQueryParameters", event.target.value)}
                  placeholder={'ref\nsession_*'}
                />
              </label>
            </div>

            <p className={urlRuleValidationError ? "dynamic-action-warning" : "field-hint"}>
              {urlRuleValidationError ?? "Path prefixes must start with /. Query names support exact matches or a terminal * wildcard."}
            </p>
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

          <div className="form-cluster">
            <div className="subsection-heading">
              <strong>Cloud privacy</strong>
              <span>Cloud calls are off until you explicitly approve the selected content for OpenAI.</span>
            </div>

            <button
              type="button"
              className={config.cloudEnrichment.allowCloudEnrichment ? "rule-pill active" : "rule-pill"}
              onClick={toggleCloudEnrichmentConsent}
              disabled={config.apiProvider !== "openai"}
            >
              {config.cloudEnrichment.allowCloudEnrichment ? "Cloud enrichment approved" : "Approve cloud enrichment"}
            </button>

            <p className="section-note">
              {config.sessionProfileId
                ? "A saved login session is selected, so cloud enrichment stays off until you approve it again."
                : "Approval sends only the selected enrichment inputs to OpenAI; browser session cookies are never sent."}
            </p>

            <label>
              <span>Allowed source origins (comma-separated)</span>
              <input
                type="text"
                value={config.cloudEnrichment.allowedOrigins.join(", ")}
                onChange={(event) => updateCloudOrigins(event.target.value)}
                placeholder="https://portal.example.com"
              />
            </label>

            <p className="section-note">
              With one or more origins listed, only content from those exact origins can be sent to OpenAI. Approval starts with this job&apos;s start origin; clear the field only when you intentionally allow every source origin.
            </p>

            <div className="rules-grid">
              <button
                type="button"
                className={config.cloudEnrichment.redactAllQueryParameters ? "rule-pill active" : "rule-pill"}
                onClick={() => updateCloudEnrichment({ redactAllQueryParameters: !config.cloudEnrichment.redactAllQueryParameters })}
              >
                {config.cloudEnrichment.redactAllQueryParameters ? "Redact all URL query values" : "Redact sensitive URL query values"}
              </button>
            </div>

            <div className="toggle-grid">
              {CLOUD_REDACTION_PATTERN_OPTIONS.map((pattern) => (
                <button
                  key={pattern.value}
                  type="button"
                  className={config.cloudEnrichment.redactionPatterns.includes(pattern.value) ? "toggle-chip active" : "toggle-chip"}
                  onClick={() => toggleCloudRedactionPattern(pattern.value)}
                >
                  Redact {pattern.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="section-block">
          <div className="section-heading">
            <h2>OpenAI budget</h2>
            <span>
              {config.apiProvider !== "openai"
                ? "Standby"
                : openAiPricing.status === "unavailable"
                  ? "Pricing unavailable"
                  : openAiPricing.status === "stale"
                    ? "Pricing stale"
                : config.openAiBudget.enabled
                  ? "Budgeted"
                  : "Safety-capped"}
            </span>
          </div>

          <p className="section-note">Set an optional OpenAI spending cap. Turning it off removes only that financial cap; file, call, and runtime safety limits still apply.</p>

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
                  ? "Financial cap disabled; safety limits remain active"
                  : `Approx capped OpenAI calls: ${openAiEstimate.cappedCallTotal}`}
            </span>
          </div>

          <div className="budget-summary-grid">
            <div className="budget-summary-card">
              <span>Estimated spend</span>
              <strong>
                {config.apiProvider !== "openai"
                  ? "--"
                  : openAiPricing.status === "unavailable"
                    ? "Unavailable"
                  : openAiEstimate.openEndedFeatures.length > 0
                    ? `${openAiPricing.status === "stale" ? "May be stale: " : ""}${formatUsdRange(openAiEstimate.baselineSpend)} + safety-capped media`
                    : `${openAiPricing.status === "stale" ? "May be stale: " : ""}${formatUsdRange(openAiEstimate.totalSpend)}`}
              </strong>
              <p>
                {config.apiProvider !== "openai"
                  ? "Enable OpenAI to estimate API spend."
                  : openAiPricing.status === "unavailable"
                    ? `Pricing verification is ${pricingAgeLabel}; estimates are hidden until the table is reviewed.`
                    : openAiPricing.status === "stale"
                      ? `Pricing verification is ${pricingAgeLabel}; displayed estimates may be stale.`
                  : openAiEstimate.openEndedFeatures.length > 0
                    ? `${openAiEstimate.openEndedFeatures.join(", ")} have no financial cap, but fixed safety ceilings still apply.`
                    : "Rough cap based on your current limits and selected enrichments."}
              </p>
            </div>

            <div className="budget-summary-card">
              <span>Model mix</span>
              <strong>{OPENAI_IMAGE_MODEL}, {OPENAI_TEXT_MODEL}, {OPENAI_TRANSCRIBE_MODEL}</strong>
              <p>
                {openAiPricing.status === "current"
                  ? `Pricing verified ${openAiPricing.verifiedOn} (${pricingAgeLabel}).`
                  : openAiPricing.status === "stale"
                    ? `Pricing verified ${openAiPricing.verifiedOn} (${pricingAgeLabel}); refresh before relying on estimates.`
                    : `Pricing verified ${openAiPricing.verifiedOn}; estimate unavailable until the table is refreshed.`}
              </p>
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
                      : "safety-capped"}
              </strong>
              <p>{openAiPricing.status === "unavailable" ? "unavailable" : openAiEstimate.active && openAiEstimate.usesImageOcr ? formatUsdRange(openAiEstimate.ocrSpend) : "--"}</p>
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
                      : "safety-capped"}
              </strong>
              <p>{openAiPricing.status === "unavailable" ? "unavailable" : openAiEstimate.active && openAiEstimate.usesImageTags ? formatUsdRange(openAiEstimate.tagSpend) : "--"}</p>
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
                      : "safety-capped"}
              </strong>
              <p>{openAiPricing.status === "unavailable" ? "unavailable" : openAiEstimate.active && openAiEstimate.usesSummaries ? formatUsdRange(openAiEstimate.summarySpend) : "--"}</p>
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
                      : "safety-capped"}
              </strong>
              <p>{openAiPricing.status === "unavailable" ? "unavailable" : openAiEstimate.active && openAiEstimate.usesTranscription ? formatUsdRange(openAiEstimate.transcriptionSpend) : "--"}</p>
            </div>
          </div>

          <p className="budget-note">
            {config.apiProvider !== "openai"
              ? "Switch the enrichment provider to OpenAI to use presets and spending guardrails."
              : openAiPricing.status === "unavailable"
                ? "The saved pricing table is too old to show a spend estimate. Refresh the table before making a budget decision."
              : openAiPricing.status === "stale"
                ? "The saved pricing table may be stale. The shown values are only advisory until the table is refreshed."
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
            <h2>Run history</h2>
            <span>{runHistoryTotal}</span>
          </div>

          <div className="history-toolbar">
            <div className="history-pagination" aria-label="Run history pages">
              <span>
                Page {runHistoryPage} of {runHistoryPageCount}
              </span>
              <button
                type="button"
                className="mini-button"
                disabled={isRunHistoryLoading || runHistoryPage <= 1}
                onClick={() => void loadRunHistory(runHistoryPage - 1)}
              >
                Newer
              </button>
              <button
                type="button"
                className="mini-button"
                disabled={isRunHistoryLoading || runHistoryPage >= runHistoryPageCount}
                onClick={() => void loadRunHistory(runHistoryPage + 1)}
              >
                Older
              </button>
            </div>

            <details className="history-retention-panel">
              <summary>Retention and cleanup</summary>
              <p>Leave a limit blank to keep it disabled. Cleanup never removes an output folder that another saved run still uses.</p>
              <div className="history-retention-grid">
                <label>
                  <span>Keep newest runs</span>
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    placeholder="No count limit"
                    value={runHistoryRetention.maxRunCount ?? ""}
                    onChange={(event) => setRunHistoryRetention((current) => ({
                      ...current,
                      maxRunCount: Number(event.target.value) || undefined
                    }))}
                  />
                </label>
                <label>
                  <span>Delete older than days</span>
                  <input
                    type="number"
                    min={1}
                    max={36500}
                    placeholder="No age limit"
                    value={runHistoryRetention.maxAgeDays ?? ""}
                    onChange={(event) => setRunHistoryRetention((current) => ({
                      ...current,
                      maxAgeDays: Number(event.target.value) || undefined
                    }))}
                  />
                </label>
                <label>
                  <span>When cleaning</span>
                  <select
                    value={runHistoryRetention.deleteMode}
                    onChange={(event) => setRunHistoryRetention((current) => ({
                      ...current,
                      deleteMode: event.target.value as RunHistoryDeleteMode
                    }))}
                  >
                    <option value="history-only">Delete history only</option>
                    <option value="history-and-output">Delete history and safe output folders</option>
                  </select>
                </label>
              </div>
              <label className="toggle-chip history-vacuum-toggle">
                <input
                  type="checkbox"
                  checked={runHistoryRetention.vacuumAfterCleanup}
                  onChange={(event) => setRunHistoryRetention((current) => ({ ...current, vacuumAfterCleanup: event.target.checked }))}
                />
                Compact the local history database after cleanup
              </label>
              <div className="action-row">
                <button type="button" className="secondary-button" disabled={isRunHistoryCleanupRunning} onClick={() => void saveRunHistoryRetention()}>
                  Save settings
                </button>
                <button type="button" className="mini-button" disabled={isRunHistoryCleanupRunning} onClick={() => void applyRunHistoryRetention()}>
                  {isRunHistoryCleanupRunning ? "Cleaning..." : "Apply cleanup now"}
                </button>
              </div>
            </details>
          </div>

          {recentRuns.length === 0 ? (
            <p className="empty-copy">{isRunHistoryLoading ? "Loading saved run history..." : "Runs started here show up after the first page lands."}</p>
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
                      <button
                        type="button"
                        className="mini-button"
                        disabled={isRunHistoryCleanupRunning}
                        onClick={() => void deleteRunHistory(run, "history-only")}
                      >
                        Remove history
                      </button>
                      <button
                        type="button"
                        className="mini-button"
                        disabled={isRunHistoryCleanupRunning}
                        onClick={() => void deleteRunHistory(run, "history-and-output")}
                      >
                        Remove history + files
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
          {liveUrlRuleSkips.length > 0 ? (
            <div className="url-rule-progress">
              <span>URLs skipped by rule</span>
              <p>{liveUrlRuleSkips.map((entry) => `${entry.rule}: ${entry.count}`).join(" • ")}</p>
            </div>
          ) : null}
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
          resumeRun={resumeRun}
          retryFailedRun={retryFailedRun}
          retryRunId={retryRunId}
          exportSelectedRunReport={exportSelectedRunReport}
          isRunReportBundleLoading={isRunReportBundleLoading}
          selectedRunReportBundle={selectedRunReportBundle}
          availableReportFiles={availableReportFiles}
          openRunArtifact={openRunArtifact}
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
            openRunArtifact={(artifactId, successMessage, failureMessage) =>
              selectedRun
                ? openRunArtifact(selectedRun, artifactId, successMessage, failureMessage)
                : Promise.resolve(setStatusMessage(failureMessage))
            }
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
        scheduleHealthLookup={scheduleHealthLookup}
        refreshScheduleHealth={refreshScheduleHealth}
        isScheduleHealthLoading={isScheduleHealthLoading}
        editSchedule={editSchedule}
        runScheduleNow={runScheduleNow}
        toggleScheduleEnabled={toggleScheduleEnabled}
        deleteSchedule={deleteSchedule}
        latestCaptureStatusLabel={latestCaptureStatusLabel}
        currentPageTarget={currentPageTarget}
        hasDesktopAPI={hasDesktopAPI}
        openCurrentPageExternally={openCurrentPageExternally}
        latestScreenshotUrl={latestScreenshotUrl}
        logs={logs}
        releaseNotesContent={releaseNotesContent}
        releaseNotesPreview={releaseNotesPreview}
        openReleaseNotes={openReleaseNotes}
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
