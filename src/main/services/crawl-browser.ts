import { Builder, type WebDriver } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { resolveSeleniumManagerPath } from "../runtime-paths";

export interface CrawlChromeOptions {
  addArguments(...arguments_: string[]): unknown;
  setUserPreferences(preferences: Record<string, unknown>): unknown;
  setPageLoadStrategy(strategy: string): unknown;
}

export interface CrawlBrowserDependencies {
  createOptions?: () => CrawlChromeOptions;
  buildDriver?: (options: CrawlChromeOptions, seleniumManagerPath?: string) => Promise<WebDriver>;
  resolveSeleniumManagerPath?: () => string | undefined;
  wait?: (milliseconds: number, abortSignal?: AbortSignal) => Promise<void>;
}

function waitForAbortableDelay(milliseconds: number, abortSignal?: AbortSignal): Promise<void> {
  if (abortSignal?.aborted) {
    return Promise.reject(new Error("The scrape run was cancelled."));
  }

  return new Promise((resolve, reject) => {
    const cleanup = () => abortSignal?.removeEventListener("abort", onAbort);
    const timeout = setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timeout);
      cleanup();
      reject(new Error("The scrape run was cancelled."));
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function buildSeleniumDriver(options: CrawlChromeOptions, seleniumManagerPath?: string): Promise<WebDriver> {
  const previousManagerPath = process.env.SE_MANAGER_PATH;
  if (seleniumManagerPath) {
    process.env.SE_MANAGER_PATH = seleniumManagerPath;
  } else {
    delete process.env.SE_MANAGER_PATH;
  }

  try {
    return await new Builder().forBrowser("chrome").setChromeOptions(options as unknown as chrome.Options).build();
  } finally {
    if (previousManagerPath) {
      process.env.SE_MANAGER_PATH = previousManagerPath;
    } else {
      delete process.env.SE_MANAGER_PATH;
    }
  }
}

function isChromeStartupFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /session not created/i.test(message) || /chrome instance exited/i.test(message) || /devtoolsactiveport/i.test(message);
}

async function configureDriverTimeouts(driver: WebDriver): Promise<WebDriver> {
  await driver.manage().setTimeouts({
    pageLoad: 45000,
    script: 45000,
    implicit: 0
  });
  return driver;
}

export function configureCrawlChromeOptions(
  options: CrawlChromeOptions,
  downloadDirectory: string,
  sessionProfileDir?: string
): CrawlChromeOptions {
  options.addArguments("--disable-blink-features=AutomationControlled");
  options.addArguments("--window-size=1440,960");
  options.addArguments("--no-first-run");
  options.addArguments("--no-default-browser-check");
  options.addArguments("--disable-default-apps");
  options.addArguments("--disable-search-engine-choice-screen");
  if (sessionProfileDir) {
    options.addArguments(`--user-data-dir=${sessionProfileDir}`);
  }
  options.setUserPreferences({
    "download.default_directory": downloadDirectory,
    "download.prompt_for_download": false,
    "profile.default_content_setting_values.automatic_downloads": 1
  });
  options.setPageLoadStrategy("eager");
  return options;
}

export async function createCrawlBrowserDriver(
  downloadDirectory: string,
  sessionProfileDir?: string,
  dependencies: CrawlBrowserDependencies = {}
): Promise<WebDriver> {
  const createOptions: () => CrawlChromeOptions =
    dependencies.createOptions ?? (() => new chrome.Options() as unknown as CrawlChromeOptions);
  const buildDriver = dependencies.buildDriver ?? buildSeleniumDriver;
  const bundledManagerPath = (dependencies.resolveSeleniumManagerPath ?? resolveSeleniumManagerPath)();
  const buildWithManager = (seleniumManagerPath?: string) =>
    buildDriver(configureCrawlChromeOptions(createOptions(), downloadDirectory, sessionProfileDir), seleniumManagerPath);

  try {
    return await configureDriverTimeouts(await buildWithManager(bundledManagerPath));
  } catch (error) {
    if (!bundledManagerPath || !isChromeStartupFailure(error)) {
      throw error;
    }
    return configureDriverTimeouts(await buildWithManager(undefined));
  }
}

export function isRecoverableCrawlDriverDisconnect(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /econnrefused/i.test(message) ||
    /invalid session id/i.test(message) ||
    /session deleted because of page crash/i.test(message) ||
    /chrome not reachable/i.test(message) ||
    /disconnected: not connected to devtools/i.test(message) ||
    /target window already closed/i.test(message)
  );
}

export async function waitForCrawlPageReady(
  driver: WebDriver,
  abortSignal?: AbortSignal,
  dependencies: Pick<CrawlBrowserDependencies, "wait"> = {}
): Promise<void> {
  const wait = dependencies.wait ?? waitForAbortableDelay;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const state = await driver.executeScript("return document.readyState");
    if (state === "complete" || state === "interactive") {
      return;
    }
    await wait(250, abortSignal);
  }
}
