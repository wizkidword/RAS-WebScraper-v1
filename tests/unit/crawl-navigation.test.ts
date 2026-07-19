import { describe, expect, it, vi } from "vitest";
import type { WebDriver } from "selenium-webdriver";
import type { ScrapeJobConfig } from "../../src/shared/types";
import {
  loadCrawlPageWithRecovery,
  readCrawlPageSnapshot,
  settleCrawlPage,
  waitForCrawlSelector
} from "../../src/main/services/crawl-navigation";

function pageConfig(overrides: Partial<ScrapeJobConfig> = {}): ScrapeJobConfig {
  return {
    paginationMode: "auto",
    maxScrollRounds: 0,
    crawlDelayMs: 0,
    maxLoadMoreClicks: 0,
    ...overrides
  } as ScrapeJobConfig;
}

describe("crawl navigation", () => {
  it("reads a bounded page snapshot and ignores an optional selector timeout", async () => {
    const snapshot = { url: "https://example.com/page", title: "Example", bodyText: "Rendered body" };
    const executeScript = vi.fn().mockResolvedValue(snapshot);
    const wait = vi.fn().mockRejectedValue(new Error("not found"));
    const driver = { executeScript, wait } as unknown as WebDriver;

    await expect(readCrawlPageSnapshot(driver)).resolves.toEqual(snapshot);
    await expect(waitForCrawlSelector(driver, "#content")).resolves.toBeUndefined();
    await expect(waitForCrawlSelector(driver)).resolves.toBeUndefined();

    expect(executeScript).toHaveBeenCalledWith(expect.stringContaining("bodyText"));
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it("stops and retries a navigation timeout once", async () => {
    const get = vi.fn().mockRejectedValueOnce(new Error("page load timeout")).mockResolvedValueOnce(undefined);
    const executeScript = vi.fn().mockResolvedValue(undefined);
    const wait = vi.fn().mockResolvedValue(undefined);
    const log = vi.fn();
    const controller = new AbortController();
    const driver = { get, executeScript } as unknown as WebDriver;

    await loadCrawlPageWithRecovery(driver, "https://example.com", log, controller.signal, { wait });

    expect(get).toHaveBeenCalledTimes(2);
    expect(executeScript).toHaveBeenCalledWith("window.stop();");
    expect(wait).toHaveBeenCalledWith(1200, controller.signal);
    expect(log).toHaveBeenCalledWith("warn", expect.stringContaining("retrying once"));
  });

  it("propagates a non-timeout navigation failure without retrying", async () => {
    const get = vi.fn().mockRejectedValue(new Error("net::ERR_NAME_NOT_RESOLVED"));
    const executeScript = vi.fn();
    const wait = vi.fn();
    const driver = { get, executeScript } as unknown as WebDriver;

    await expect(loadCrawlPageWithRecovery(driver, "https://example.com", vi.fn(), undefined, { wait })).rejects.toThrow(
      "net::ERR_NAME_NOT_RESOLVED"
    );

    expect(get).toHaveBeenCalledTimes(1);
    expect(executeScript).not.toHaveBeenCalled();
    expect(wait).not.toHaveBeenCalled();
  });

  it("limits links-only settling and returns the page to the top", async () => {
    const executeScript = vi
      .fn()
      .mockResolvedValueOnce(1800)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(1800)
      .mockResolvedValueOnce(undefined);
    const wait = vi.fn().mockResolvedValue(undefined);
    const controller = new AbortController();
    const driver = { executeScript } as unknown as WebDriver;

    await settleCrawlPage(driver, pageConfig({ paginationMode: "links-only", maxScrollRounds: 10 }), vi.fn(), controller.signal, {
      wait
    });

    expect(executeScript).toHaveBeenCalledTimes(4);
    expect(executeScript.mock.calls.at(-1)?.[0]).toBe("window.scrollTo({ top: 0, behavior: 'instant' });");
    expect(wait).toHaveBeenNthCalledWith(1, 150, controller.signal);
    expect(wait).toHaveBeenNthCalledWith(2, 150, controller.signal);
  });

  it("does not activate an unusable explicit dynamic control", async () => {
    const executeScript = vi.fn().mockResolvedValueOnce({ clicked: false, reason: "control is disabled" }).mockResolvedValueOnce(undefined);
    const wait = vi.fn().mockResolvedValue(undefined);
    const log = vi.fn();
    const driver = { executeScript } as unknown as WebDriver;

    await settleCrawlPage(
      driver,
      pageConfig({ loadMoreSelector: "#load-more", maxLoadMoreClicks: 2, crawlDelayMs: 20 }),
      log,
      undefined,
      { wait }
    );

    expect(log).toHaveBeenCalledWith("Skipped explicit dynamic action: control is disabled.");
    expect(executeScript).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(300, undefined);
  });
});
