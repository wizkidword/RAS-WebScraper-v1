import { useCallback, useEffect, useMemo, useState } from "react";
import type { RunManifest, RunReportBundle, ScraperAPI, StoredRun } from "../../shared/types";
import {
  contentOptions,
  enrichmentOptions,
  formatAllowedDomains,
  formatApiProvider,
  formatEnabledItems,
  formatScrapeMode,
  normalizeScrapeConfig,
  type ManifestInspectorMode
} from "../app-shell-support";

interface SelectedRunDetailsStateOptions {
  scraperAPI: ScraperAPI;
  selectedRun: StoredRun | null;
  setStatusMessage: (message: string) => void;
}

export type ManifestConfigSummary = {
  mode: string;
  domains: string;
  content: string;
  enrichment: string;
  rules: string;
  crawl: string;
  browser: string;
  session: string;
  provider: string;
  budget: string;
};

export function createManifestConfigSummary(manifest: RunManifest | null): ManifestConfigSummary | null {
  if (!manifest) {
    return null;
  }

  const manifestConfig = normalizeScrapeConfig(manifest.config);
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
      manifestConfig.captureScreenshots ? "Screenshots on" : "Screenshots off",
      (() => {
        const rules = manifestConfig.urlRules;
        const count = rules
          ? rules.includePathPrefixes.length + rules.excludePathPrefixes.length + rules.includeRegex.length + rules.excludeRegex.length
          : 0;
        return count > 0 ? `${count} page URL rule${count === 1 ? "" : "s"}` : "No page URL filters";
      })()
    ].join(", "),
    crawl: [
      `${manifestConfig.maxPages} page target`,
      manifestConfig.finishTcdbFamily
        ? `TCDB family hard cap ${manifestConfig.tcdbFamilyHardPageLimit}`
        : "TCDB family completion off",
      `${manifestConfig.crawlDelayMs} ms delay`,
      `${manifestConfig.paginationMode} pagination`,
      `${manifestConfig.pageRescrapeMode} page revisit`,
      `${manifestConfig.assetDeduplicationMode} asset dedupe`
    ].join(", "),
    browser: `Separate Selenium Chrome window${manifestConfig.waitForSelector ? `, waits for ${manifestConfig.waitForSelector}` : ""}${manifestConfig.loadMoreSelector ? `, explicit dynamic action ${manifestConfig.loadMoreSelector}` : ""}`,
    session: manifestConfig.sessionProfileId ? `Saved session ${manifestConfig.sessionProfileId}` : "No saved login session",
    provider: `${formatApiProvider(manifestConfig.apiProvider)}${manifestConfig.useLocalFallbacks ? " with local fallback" : ""}${manifestConfig.apiProvider === "openai" ? manifestConfig.cloudEnrichment?.allowCloudEnrichment ? "; cloud approved" : "; cloud approval required" : ""}`,
    budget:
      manifestConfig.apiProvider === "openai"
        ? manifestConfig.openAiBudget.enabled
          ? `Budget on: OCR ${manifestConfig.openAiBudget.maxOcrCallsPerRun}, tags ${manifestConfig.openAiBudget.maxTagCallsPerRun}, summaries ${manifestConfig.openAiBudget.maxSummaryCallsPerRun}, transcripts ${manifestConfig.openAiBudget.maxTranscriptionsPerRun}`
          : "Budget off: process everything selected"
        : "Budget controls not in use"
  };
}

export function selectAvailableReportFiles(reportBundle: RunReportBundle | null): RunReportBundle["files"] {
  return reportBundle?.files.filter((file) => file.exists) ?? [];
}

export function useSelectedRunDetailsState({ scraperAPI, selectedRun, setStatusMessage }: SelectedRunDetailsStateOptions) {
  const [selectedRunManifest, setSelectedRunManifest] = useState<RunManifest | null>(null);
  const [isRunManifestLoading, setIsRunManifestLoading] = useState(false);
  const [selectedRunReportBundle, setSelectedRunReportBundle] = useState<RunReportBundle | null>(null);
  const [isRunReportBundleLoading, setIsRunReportBundleLoading] = useState(false);
  const [manifestInspectorMode, setManifestInspectorMode] = useState<ManifestInspectorMode>("config");
  const [reportExportRunId, setReportExportRunId] = useState<string | null>(null);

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

    void Promise.all([scraperAPI.getRunManifest(selectedRun.id), scraperAPI.getRunReportBundle(selectedRun.id)])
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

  const manifestConfigSummary = useMemo(() => createManifestConfigSummary(selectedRunManifest), [selectedRunManifest]);
  const manifestJson = useMemo(
    () => (selectedRunManifest ? JSON.stringify(selectedRunManifest, null, 2) : null),
    [selectedRunManifest]
  );
  const availableReportFiles = useMemo(
    () => selectAvailableReportFiles(selectedRunReportBundle),
    [selectedRunReportBundle]
  );

  const exportSelectedRunReport = useCallback(
    async (run: StoredRun) => {
      setReportExportRunId(run.id);
      setStatusMessage(`Exporting report bundle for ${run.siteLabel}...`);
      const result = await scraperAPI.exportRunReport(run.id);
      setReportExportRunId(null);
      if (!result.ok) {
        setStatusMessage(result.error ?? `Unable to export report bundle for ${run.siteLabel}.`);
        return;
      }

      const refreshedBundle = await scraperAPI.getRunReportBundle(run.id);
      setSelectedRunReportBundle(refreshedBundle);

      const opened = await scraperAPI.openRunArtifact(run.id, "report:markdown");
      setStatusMessage(
        opened
          ? `Exported report bundle for ${run.siteLabel} and opened the Markdown summary.`
          : `Exported report bundle for ${run.siteLabel}.`
      );
    },
    [scraperAPI, setStatusMessage]
  );

  return {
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
  };
}
