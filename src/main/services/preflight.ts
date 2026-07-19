import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { execFile } from "node:child_process";
import { access, mkdir, rm, statfs, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import robotsParser from "robots-parser";
import type { PreflightCheck, ScrapeJobConfig, ScrapePreflightReport, SessionProfile, SessionWindowState } from "../../shared/types";
import { cloudEnrichmentPermission } from "../../shared/cloud-enrichment-privacy";
import { resolveTcdbFamilyExpansion } from "../../shared/tcdb-family-policy";
import { hostnameMatchesAllowedDomain, isPrivateOrLoopbackIpAddress } from "../security/input-policy";
import { resolveBundledResourcePath, resolveSeleniumManagerPath } from "../runtime-paths";
import { resolveEnrichmentLimits } from "./enrichment-limits";
import {
  LOCAL_ENRICHMENT_RUNTIME,
  formatPythonVersion,
  isSupportedLocalEnrichmentPythonVersion,
  requiredLocalEnrichmentPythonPackages,
  type PythonVersion
} from "./local-enrichment-runtime";
import { resolveRunLimits } from "./run-limits";

const execFileAsync = promisify(execFile);
const ROBOTS_TIMEOUT_MS = 4_000;

export interface OutputDirectoryProbe {
  writable: boolean;
  availableBytes?: number;
  error?: string;
}

export interface PythonRuntimeInfo {
  version: PythonVersion;
  packages: Record<string, string | undefined>;
}

export interface PreflightDependencies {
  resolveAddresses: (hostname: string) => Promise<string[]>;
  probeOutputDirectory: (directory: string) => Promise<OutputDirectoryProbe>;
  findExecutable: (name: string) => Promise<string | undefined>;
  findChrome: () => Promise<string | undefined>;
  seleniumManagerPath: () => string | undefined;
  localEnrichmentScriptPath: () => string;
  inspectPythonRuntime: (command: string) => Promise<PythonRuntimeInfo | undefined>;
  inspectFfmpegVersion: (command: string) => Promise<string | undefined>;
  pathExists: (path: string) => Promise<boolean>;
  fetchRobots: (url: string) => Promise<ReturnType<typeof robotsParser> | null>;
  getSessionProfile: (profileId: string | undefined) => Promise<SessionProfile | undefined>;
  getSessionWindowState: () => SessionWindowState;
  isOpenAiConfigured: () => boolean;
}

function createCheck(id: string, label: string, status: PreflightCheck["status"], summary: string, detail?: string): PreflightCheck {
  return { id, label, status, summary, detail };
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "unknown";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1_000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return remainingSeconds ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`;
}

function hasSelectedEnrichment(config: ScrapeJobConfig): boolean {
  return Object.values(config.enrichment).some(Boolean);
}

function needsFfmpeg(config: ScrapeJobConfig): boolean {
  return config.enrichment.transcribeVideo || config.enrichment.generateVideoThumbnails;
}

function needsLocalEnrichment(config: ScrapeJobConfig): boolean {
  return hasSelectedEnrichment(config) && (config.apiProvider === "local" || config.useLocalFallbacks);
}

async function commandPath(name: string): Promise<string | undefined> {
  const command = process.platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(command, [name], { windowsHide: true, timeout: 3_000 });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
  } catch {
    return undefined;
  }
}

async function defaultFindChrome(): Promise<string | undefined> {
  const executable = process.platform === "win32" ? "chrome.exe" : "google-chrome";
  const fromPath = await commandPath(executable);
  if (fromPath) {
    return fromPath;
  }

  if (process.platform !== "win32") {
    return undefined;
  }

  const candidates = [
    process.env.PROGRAMFILES ? join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe") : "",
    process.env["PROGRAMFILES(X86)"] ? join(process.env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe") : "",
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe") : ""
  ];
  return candidates.find((candidate) => candidate && existsSync(candidate));
}

async function defaultProbeOutputDirectory(directory: string): Promise<OutputDirectoryProbe> {
  let probePath: string | undefined;
  try {
    await mkdir(directory, { recursive: true });
    probePath = join(directory, `.ras-webscraper-preflight-${randomUUID()}.tmp`);
    await writeFile(probePath, "preflight", { encoding: "utf8", flag: "wx" });
    await rm(probePath, { force: true });
    probePath = undefined;
    try {
      const filesystem = await statfs(directory);
      const availableBytes = Number(filesystem.bavail) * Number(filesystem.bsize);
      return { writable: true, availableBytes: Number.isFinite(availableBytes) ? availableBytes : undefined };
    } catch {
      return { writable: true };
    }
  } catch (error) {
    return { writable: false, error: error instanceof Error ? error.message : "The folder could not be prepared for writing." };
  } finally {
    if (probePath) {
      await rm(probePath, { force: true }).catch(() => undefined);
    }
  }
}

async function defaultFetchRobots(url: string): Promise<ReturnType<typeof robotsParser> | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ROBOTS_TIMEOUT_MS);
  try {
    const parsed = new URL(url);
    const robotsUrl = `${parsed.protocol}//${parsed.host}/robots.txt`;
    const response = await fetch(robotsUrl, { signal: controller.signal });
    if (!response.ok) {
      return null;
    }
    return robotsParser(robotsUrl, await response.text());
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

const PYTHON_RUNTIME_PROBE = [
  "import importlib.metadata as metadata, json, sys",
  "installed = {distribution.metadata.get('Name', '').lower(): distribution.version for distribution in metadata.distributions()}",
  `required = ${JSON.stringify(Object.keys(LOCAL_ENRICHMENT_RUNTIME.packages))}`,
  "print(json.dumps({'version': list(sys.version_info[:3]), 'packages': {name: installed.get(name.lower()) for name in required}}))"
].join("; ");

function isPythonVersion(value: unknown): value is PythonVersion {
  return Array.isArray(value) && value.length === 3 && value.every((entry) => Number.isInteger(entry) && entry >= 0);
}

async function defaultInspectPythonRuntime(command: string): Promise<PythonRuntimeInfo | undefined> {
  try {
    const { stdout } = await execFileAsync(command, ["-c", PYTHON_RUNTIME_PROBE], { windowsHide: true, timeout: 5_000 });
    const parsed = JSON.parse(stdout) as { version?: unknown; packages?: unknown };
    if (!isPythonVersion(parsed.version) || !parsed.packages || typeof parsed.packages !== "object" || Array.isArray(parsed.packages)) {
      return undefined;
    }
    const packages = Object.fromEntries(
      Object.entries(parsed.packages).map(([name, version]) => [name, typeof version === "string" ? version : undefined])
    );
    return { version: parsed.version, packages };
  } catch {
    return undefined;
  }
}

async function defaultInspectFfmpegVersion(command: string): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await execFileAsync(command, ["-version"], { windowsHide: true, timeout: 5_000 });
    return /ffmpeg version\s+([^\s]+)/i.exec(`${stdout}\n${stderr}`)?.[1];
  } catch {
    return undefined;
  }
}

function defaultDependencies(): PreflightDependencies {
  return {
    resolveAddresses: async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address),
    probeOutputDirectory: defaultProbeOutputDirectory,
    findExecutable: commandPath,
    findChrome: defaultFindChrome,
    seleniumManagerPath: resolveSeleniumManagerPath,
    localEnrichmentScriptPath: () => resolveBundledResourcePath("scripts", "local_enrich.py"),
    inspectPythonRuntime: defaultInspectPythonRuntime,
    inspectFfmpegVersion: defaultInspectFfmpegVersion,
    pathExists: async (path) => access(path).then(() => true).catch(() => false),
    fetchRobots: defaultFetchRobots,
    getSessionProfile: async () => undefined,
    getSessionWindowState: () => ({ active: false }),
    isOpenAiConfigured: () => Boolean(process.env.OPENAI_API_KEY?.trim())
  };
}

function mergeDependencies(overrides: Partial<PreflightDependencies>): PreflightDependencies {
  return { ...defaultDependencies(), ...overrides };
}

function allowedDomainCheck(config: ScrapeJobConfig, parsedUrl: URL): PreflightCheck {
  const configuredDomains = [...new Set(config.allowedDomains.map((domain) => domain.toLowerCase()))];
  const startHostIsConfigured = configuredDomains.some((domain) => hostnameMatchesAllowedDomain(parsedUrl.hostname, domain));
  if (configuredDomains.length === 0) {
    return createCheck(
      "allowed-domains",
      "Allowed domains",
      "pass",
      `The starting host ${parsedUrl.hostname} is allowed automatically. No additional domains are configured.`
    );
  }
  return createCheck(
    "allowed-domains",
    "Allowed domains",
    "pass",
    startHostIsConfigured
      ? `The starting host ${parsedUrl.hostname} matches the configured scope. Subdomains are included.`
      : `The starting host ${parsedUrl.hostname} is allowed automatically; ${configuredDomains.length} additional configured domain${configuredDomains.length === 1 ? "" : "s"} will also be followed.`,
    configuredDomains.join(", ")
  );
}

async function privateNetworkCheck(parsedUrl: URL, dependencies: PreflightDependencies): Promise<PreflightCheck> {
  try {
    const addresses = await dependencies.resolveAddresses(parsedUrl.hostname);
    if (addresses.length === 0) {
      return createCheck("private-network", "Private-network protection", "warning", "The hostname did not return an address during preflight.");
    }
    const privateAddresses = addresses.filter(isPrivateOrLoopbackIpAddress);
    if (privateAddresses.length > 0) {
      return createCheck(
        "private-network",
        "Private-network protection",
        "error",
        "The target resolves to a private, loopback, or reserved network address. Change the target before starting."
      );
    }
    return createCheck("private-network", "Private-network protection", "pass", "The target resolved only to public network addresses.");
  } catch {
    return createCheck(
      "private-network",
      "Private-network protection",
      "warning",
      "The hostname could not be resolved during preflight. The live browser may still be able to resolve it."
    );
  }
}

async function robotsCheck(config: ScrapeJobConfig, parsedUrl: URL, privateNetworkStatus: PreflightCheck["status"], dependencies: PreflightDependencies): Promise<PreflightCheck> {
  if (!config.respectRobots) {
    return createCheck("robots", "robots.txt", "pass", "Robots checking is turned off for this run.");
  }
  if (privateNetworkStatus === "error") {
    return createCheck("robots", "robots.txt", "warning", "Not checked because the target is a private or reserved network address.");
  }
  const robots = await dependencies.fetchRobots(parsedUrl.toString());
  if (!robots) {
    return createCheck("robots", "robots.txt", "warning", "No robots.txt policy could be read within the preflight timeout. The run will retry its normal policy check.");
  }
  if (robots.isAllowed(parsedUrl.toString(), "RAS-WebScraper") === false) {
    return createCheck("robots", "robots.txt", "error", "robots.txt disallows the starting page for RAS-WebScraper. Change the target or stop before starting.");
  }
  return createCheck("robots", "robots.txt", "pass", "robots.txt allows the starting page for RAS-WebScraper.");
}

async function outputDirectoryCheck(config: ScrapeJobConfig, dependencies: PreflightDependencies): Promise<PreflightCheck> {
  const probe = await dependencies.probeOutputDirectory(config.saveDirectory);
  if (!probe.writable) {
    return createCheck(
      "output-directory",
      "Output folder and disk space",
      "error",
      "The selected output folder is not writable. Choose a folder you can write to.",
      probe.error
    );
  }
  const limits = resolveRunLimits(config);
  if (probe.availableBytes == null) {
    return createCheck("output-directory", "Output folder and disk space", "warning", "The folder is writable, but available disk space could not be read.");
  }
  const available = formatBytes(probe.availableBytes);
  const ceiling = formatBytes(limits.maxTotalOutputBytes);
  if (probe.availableBytes < limits.maxTotalOutputBytes) {
    return createCheck(
      "output-directory",
      "Output folder and disk space",
      "warning",
      `The folder is writable with ${available} free. That is below this run's ${ceiling} output ceiling.`
    );
  }
  return createCheck(
    "output-directory",
    "Output folder and disk space",
    "pass",
    `The folder is writable with ${available} free. This run's output ceiling is ${ceiling}.`
  );
}

async function browserCheck(dependencies: PreflightDependencies): Promise<PreflightCheck> {
  const [chromePath, managerPath] = await Promise.all([
    dependencies.findChrome(),
    Promise.resolve(dependencies.seleniumManagerPath())
  ]);
  const managerAvailable = managerPath ? await dependencies.pathExists(managerPath) : false;
  if (!chromePath || !managerAvailable) {
    const missing = [!chromePath ? "Google Chrome" : "", !managerAvailable ? "Selenium Manager" : ""].filter(Boolean).join(" and ");
    return createCheck("browser", "Chrome and Selenium", "error", `${missing} is not available. Install or repair it before starting.`);
  }
  return createCheck("browser", "Chrome and Selenium", "pass", "Google Chrome and the bundled Selenium Manager are ready.");
}

async function localToolsCheck(config: ScrapeJobConfig, dependencies: PreflightDependencies): Promise<PreflightCheck> {
  const localRequired = needsLocalEnrichment(config);
  const ffmpegRequired = needsFfmpeg(config);
  if (!localRequired && !ffmpegRequired) {
    return createCheck("local-tools", "Python and FFmpeg", "pass", "Python and FFmpeg are not required by the selected enrichment options.");
  }

  const [pythonPath, ffmpegPath, localScriptAvailable] = await Promise.all([
    localRequired ? dependencies.findExecutable("python") : Promise.resolve(undefined),
    ffmpegRequired ? dependencies.findExecutable("ffmpeg") : Promise.resolve(undefined),
    localRequired ? dependencies.pathExists(dependencies.localEnrichmentScriptPath()) : Promise.resolve(true)
  ]);
  const [pythonRuntime, ffmpegVersion] = await Promise.all([
    localRequired && pythonPath ? dependencies.inspectPythonRuntime(pythonPath) : Promise.resolve(undefined),
    ffmpegRequired && ffmpegPath ? dependencies.inspectFfmpegVersion(ffmpegPath) : Promise.resolve(undefined)
  ]);
  const issues = [
    localRequired && !pythonPath ? "Python is not available" : "",
    localRequired && !localScriptAvailable ? "the bundled local enrichment helper is missing" : "",
    ffmpegRequired && !ffmpegPath ? "FFmpeg is not available" : ""
  ].filter(Boolean);

  if (localRequired && pythonPath) {
    if (!pythonRuntime) {
      issues.push("Python could not report its runtime version and installed packages");
    } else if (!isSupportedLocalEnrichmentPythonVersion(pythonRuntime.version)) {
      issues.push(
        `Python ${formatPythonVersion(pythonRuntime.version)} is unsupported (requires ${formatPythonVersion(LOCAL_ENRICHMENT_RUNTIME.python.minimumVersion)} through 3.12)`
      );
    } else {
      for (const packageName of requiredLocalEnrichmentPythonPackages(config)) {
        const expectedVersion = LOCAL_ENRICHMENT_RUNTIME.packages[packageName];
        const installedVersion = pythonRuntime.packages[packageName];
        if (installedVersion !== expectedVersion) {
          issues.push(
            `${packageName} ${installedVersion ? `is ${installedVersion}` : "is not installed"} (requires ${expectedVersion})`
          );
        }
      }
    }
  }

  if (ffmpegRequired && ffmpegPath && !ffmpegVersion) {
    issues.push("FFmpeg did not return a version");
  }

  if (issues.length > 0) {
    const canFallBackToOpenAi = config.apiProvider === "openai" && dependencies.isOpenAiConfigured();
    const remediation = [
      localRequired ? "Install the pinned Python dependencies from scripts/requirements-local-enrichment.txt." : "",
      ffmpegRequired ? "Install or repair FFmpeg." : ""
    ]
      .filter(Boolean)
      .join(" ");
    return createCheck(
      "local-tools",
      "Python and FFmpeg",
      canFallBackToOpenAi ? "warning" : "error",
      `${issues.join("; ")}. ${remediation}${canFallBackToOpenAi ? " OpenAI is configured, so supported work can fall back to it." : ""}`
    );
  }

  const readyTools = [
    localRequired && pythonRuntime
      ? `Python ${formatPythonVersion(pythonRuntime.version)}${requiredLocalEnrichmentPythonPackages(config).length > 0 ? " with the required pinned packages" : ""}`
      : "",
    ffmpegRequired && ffmpegVersion ? `FFmpeg ${ffmpegVersion}` : ""
  ].filter(Boolean);
  return createCheck(
    "local-tools",
    "Python and FFmpeg",
    "pass",
    `The local tools required by the selected enrichment options are ready: ${readyTools.join(" and ")}.`
  );
}

function openAiCheck(config: ScrapeJobConfig, dependencies: PreflightDependencies): PreflightCheck {
  if (config.apiProvider !== "openai" || !hasSelectedEnrichment(config)) {
    return createCheck("openai", "OpenAI configuration", "pass", "OpenAI is not selected for this run.");
  }
  const permission = cloudEnrichmentPermission(config.cloudEnrichment, config.startUrl);
  const configured = dependencies.isOpenAiConfigured();
  const missing: string[] = [];
  if (!configured) {
    missing.push("an OpenAI API key");
  }
  if (!permission.allowed) {
    missing.push("cloud-enrichment permission for this source");
  }
  if (missing.length > 0) {
    return createCheck(
      "openai",
      "OpenAI configuration",
      config.useLocalFallbacks ? "warning" : "error",
      `${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} missing.${config.useLocalFallbacks ? " Local fallback is enabled." : " Enable a local fallback or fix the configuration before starting."}`
    );
  }
  return createCheck("openai", "OpenAI configuration", "pass", "An API key and the selected cloud-enrichment privacy policy are ready. The key is not exposed here.");
}

async function sessionCheck(config: ScrapeJobConfig, dependencies: PreflightDependencies): Promise<PreflightCheck> {
  if (!config.sessionProfileId) {
    return createCheck("session", "Saved login session", "pass", "No saved login session is selected.");
  }
  const profile = await dependencies.getSessionProfile(config.sessionProfileId);
  if (!profile) {
    return createCheck("session", "Saved login session", "error", "The selected saved login session no longer exists. Choose another session or clear the selection.");
  }
  const state = dependencies.getSessionWindowState();
  if (state.active && state.profileId === profile.id) {
    return createCheck("session", "Saved login session", "error", `The ${profile.name} login window is still open. Close it before starting this run.`);
  }
  if (profile.health?.status === "expired") {
    return createCheck(
      "session",
      "Saved login session",
      "error",
      `${profile.name} is marked expired. Open its login window, sign in again, then run the session health check.`,
      profile.health.message
    );
  }
  if (profile.health?.status !== "healthy") {
    return createCheck(
      "session",
      "Saved login session",
      "warning",
      `${profile.name} has not been confirmed healthy yet. Manual runs can continue after review; scheduled runs require a healthy session.`,
      profile.health?.message ?? "Configure an expected signed-in URL or page selector and check the session."
    );
  }
  return createCheck(
    "session",
    "Saved login session",
    "pass",
    `${profile.name} passed its last saved session health check${profile.health.checkedAt ? ` at ${profile.health.checkedAt}` : ""}.`
  );
}

function limitsCheck(config: ScrapeJobConfig, parsedUrl: URL): PreflightCheck {
  const limits = resolveRunLimits(config);
  const enrichment = resolveEnrichmentLimits(config);
  const tcdb = resolveTcdbFamilyExpansion(config, config.scrapeMode === "tcdb-data-lake");
  const tcdbText = tcdb.enabled
    ? ` TCDB family completion may extend the crawl to ${tcdb.effectivePageLimit} pages, but only for discovered family members.`
    : " TCDB family expansion is off.";
  const costText = config.apiProvider === "openai" && config.openAiBudget.enabled
    ? ` OpenAI caps: OCR ${enrichment.openAiOperationCalls.ocr}, image tags ${enrichment.openAiOperationCalls.tag}, summaries ${enrichment.openAiOperationCalls.summary}, transcriptions ${enrichment.openAiOperationCalls.transcription}.`
    : " OpenAI spending caps are not active.";
  return createCheck(
    "effective-limits",
    "Effective safety limits",
    "pass",
    `${limits.maxPages} pages, ${limits.maxAssetsSavedPerRun} assets, ${formatBytes(limits.maxBytesPerAsset)} per asset, ${formatBytes(limits.maxTotalOutputBytes)} total output, and ${formatDuration(limits.maxRunDurationMs)} maximum duration.${tcdbText}${costText}`,
    `Target host: ${parsedUrl.hostname}. Queue: ${limits.maxQueueSize}; redirects: ${limits.maxRedirects}; enrichment calls: ${enrichment.maxTotalCalls}.`
  );
}

/** Runs bounded, non-secret checks before any Selenium browser is created. */
export async function runScrapePreflight(
  config: ScrapeJobConfig,
  overrides: Partial<PreflightDependencies> = {}
): Promise<ScrapePreflightReport> {
  const dependencies = mergeDependencies(overrides);
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(config.startUrl);
  } catch {
    return {
      checkedAt: new Date().toISOString(),
      canStart: false,
      checks: [createCheck("target", "Target URL", "error", "The starting URL could not be parsed. Enter a complete http or https URL.")]
    };
  }

  const target = createCheck("target", "Target URL", "pass", `Parsed ${parsedUrl.toString()} with hostname ${parsedUrl.hostname}.`);
  const privateCheck = await privateNetworkCheck(parsedUrl, dependencies);
  const [robots, output, browser, localTools, session] = await Promise.all([
    robotsCheck(config, parsedUrl, privateCheck.status, dependencies),
    outputDirectoryCheck(config, dependencies),
    browserCheck(dependencies),
    localToolsCheck(config, dependencies),
    sessionCheck(config, dependencies)
  ]);
  const checks = [
    target,
    allowedDomainCheck(config, parsedUrl),
    privateCheck,
    robots,
    output,
    browser,
    localTools,
    openAiCheck(config, dependencies),
    session,
    limitsCheck(config, parsedUrl)
  ];
  return {
    checkedAt: new Date().toISOString(),
    canStart: !checks.some((check) => check.status === "error"),
    checks
  };
}
