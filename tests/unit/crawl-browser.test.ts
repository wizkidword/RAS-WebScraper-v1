import { describe, expect, it, vi } from "vitest";
import type { WebDriver } from "selenium-webdriver";
import {
  configureCrawlChromeOptions,
  createCrawlBrowserDriver,
  isRecoverableCrawlDriverDisconnect,
  waitForCrawlPageReady,
  type CrawlChromeOptions
} from "../../src/main/services/crawl-browser";

function createOptionsRecorder(): {
  options: CrawlChromeOptions;
  arguments_: string[];
  preferences: Record<string, unknown>[];
  strategies: string[];
} {
  const arguments_: string[] = [];
  const preferences: Record<string, unknown>[] = [];
  const strategies: string[] = [];
  const options: CrawlChromeOptions = {
    addArguments: (...values) => {
      arguments_.push(...values);
      return options;
    },
    setUserPreferences: (values) => {
      preferences.push(values);
      return options;
    },
    setPageLoadStrategy: (value) => {
      strategies.push(value);
      return options;
    }
  };
  return { options, arguments_, preferences, strategies };
}

function createDriver(): { driver: WebDriver; setTimeouts: ReturnType<typeof vi.fn> } {
  const setTimeouts = vi.fn().mockResolvedValue(undefined);
  return {
    driver: {
      manage: () => ({ setTimeouts })
    } as unknown as WebDriver,
    setTimeouts
  };
}

describe("crawl browser", () => {
  it("configures Chrome for a persistent scrape session and automatic downloads", () => {
    const recorder = createOptionsRecorder();
    expect(configureCrawlChromeOptions(recorder.options, "C:\\Scrapes", "C:\\Profiles\\Saved Session")).toBe(recorder.options);
    expect(recorder.arguments_).toEqual([
      "--disable-blink-features=AutomationControlled",
      "--window-size=1440,960",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-default-apps",
      "--disable-search-engine-choice-screen",
      "--user-data-dir=C:\\Profiles\\Saved Session"
    ]);
    expect(recorder.preferences).toEqual([
      {
        "download.default_directory": "C:\\Scrapes",
        "download.prompt_for_download": false,
        "profile.default_content_setting_values.automatic_downloads": 1
      }
    ]);
    expect(recorder.strategies).toEqual(["eager"]);
  });

  it("retries Chrome startup without the bundled Selenium Manager", async () => {
    const first = createOptionsRecorder();
    const second = createOptionsRecorder();
    const { driver, setTimeouts } = createDriver();
    const buildDriver = vi
      .fn()
      .mockRejectedValueOnce(new Error("session not created: Chrome instance exited"))
      .mockResolvedValueOnce(driver);

    await expect(
      createCrawlBrowserDriver("C:\\Scrapes", undefined, {
        createOptions: vi.fn().mockReturnValueOnce(first.options).mockReturnValueOnce(second.options),
        buildDriver,
        resolveSeleniumManagerPath: () => "C:\\app\\selenium-manager.exe"
      })
    ).resolves.toBe(driver);

    expect(buildDriver.mock.calls.map(([, managerPath]) => managerPath)).toEqual(["C:\\app\\selenium-manager.exe", undefined]);
    expect(first.arguments_).toContain("--window-size=1440,960");
    expect(second.arguments_).toContain("--window-size=1440,960");
    expect(setTimeouts).toHaveBeenCalledWith({ pageLoad: 45000, script: 45000, implicit: 0 });
  });

  it("does not hide non-startup driver failures or retry them", async () => {
    const recorder = createOptionsRecorder();
    const buildDriver = vi.fn().mockRejectedValue(new Error("navigation failed"));

    await expect(
      createCrawlBrowserDriver("C:\\Scrapes", undefined, {
        createOptions: () => recorder.options,
        buildDriver,
        resolveSeleniumManagerPath: () => "C:\\app\\selenium-manager.exe"
      })
    ).rejects.toThrow("navigation failed");

    expect(buildDriver).toHaveBeenCalledTimes(1);
    expect(isRecoverableCrawlDriverDisconnect(new Error("invalid session id"))).toBe(true);
    expect(isRecoverableCrawlDriverDisconnect(new Error("navigation failed"))).toBe(false);
  });

  it("waits only until the document is usable and passes cancellation to the delay", async () => {
    const executeScript = vi.fn().mockResolvedValueOnce("loading").mockResolvedValueOnce("interactive");
    const wait = vi.fn().mockResolvedValue(undefined);
    const controller = new AbortController();
    const driver = { executeScript } as unknown as WebDriver;

    await waitForCrawlPageReady(driver, controller.signal, { wait });

    expect(executeScript).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(250, controller.signal);
  });
});
