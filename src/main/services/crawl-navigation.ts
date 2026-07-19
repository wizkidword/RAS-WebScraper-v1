import { By, type WebDriver, until } from "selenium-webdriver";
import type { ScrapeJobConfig } from "../../shared/types";
import { getExplicitDynamicAction } from "./dynamic-action-policy";
import { waitForCrawlPageReady } from "./crawl-browser";

type CrawlNavigationLog = (level: "info" | "warn" | "error", message: string) => void;

export interface CrawlPageSnapshot {
  url: string;
  title: string;
  bodyText: string;
}

export interface CrawlNavigationDependencies {
  wait?: (milliseconds: number, abortSignal?: AbortSignal) => Promise<void>;
  waitForPageReady?: (driver: WebDriver, abortSignal?: AbortSignal) => Promise<void>;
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

export async function readCrawlPageSnapshot(driver: WebDriver): Promise<CrawlPageSnapshot> {
  return driver.executeScript<CrawlPageSnapshot>(`
    return {
      url: window.location.href,
      title: document.title || "",
      bodyText: (document.body ? document.body.innerText : "").slice(0, 4000)
    };
  `);
}

export async function waitForCrawlSelector(driver: WebDriver, selector?: string): Promise<void> {
  if (!selector?.trim()) {
    return;
  }
  try {
    await driver.wait(until.elementLocated(By.css(selector.trim())), 5000);
  } catch {
    // Let scraping continue even when the selector never appears.
  }
}

export async function loadCrawlPageWithRecovery(
  driver: WebDriver,
  url: string,
  log: CrawlNavigationLog,
  abortSignal?: AbortSignal,
  dependencies: Pick<CrawlNavigationDependencies, "wait"> = {}
): Promise<void> {
  const wait = dependencies.wait ?? waitForAbortableDelay;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await driver.get(url);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const looksLikeNavigationTimeout =
        /timed out receiving message from renderer/i.test(message) ||
        /timeout/i.test(message) ||
        /page load timeout/i.test(message);

      if (!looksLikeNavigationTimeout || attempt === 1) {
        throw error;
      }

      log("warn", `Navigation to ${url} timed out. Stopping the page and retrying once.`);
      await driver.executeScript("window.stop();").catch(() => undefined);
      await wait(1200, abortSignal);
    }
  }
}

export async function settleCrawlPage(
  driver: WebDriver,
  config: ScrapeJobConfig,
  log: (message: string) => void,
  abortSignal?: AbortSignal,
  dependencies: CrawlNavigationDependencies = {}
): Promise<void> {
  const wait = dependencies.wait ?? waitForAbortableDelay;
  const waitForPageReady = dependencies.waitForPageReady ?? waitForCrawlPageReady;
  let lastHeight = -1;
  const maxScrollRounds =
    config.paginationMode === "links-only" ? Math.min(config.maxScrollRounds, 2) : config.maxScrollRounds;
  const settleDelayMs =
    config.paginationMode === "links-only"
      ? Math.max(150, Math.min(config.crawlDelayMs, 600))
      : Math.max(300, Math.min(config.crawlDelayMs, 1200));

  for (let round = 0; round < maxScrollRounds; round += 1) {
    const pageHeight = Number(
      await driver.executeScript(
        "return Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, window.innerHeight);"
      )
    );

    if (pageHeight === lastHeight) {
      break;
    }
    lastHeight = pageHeight;

    await driver.executeScript(
      `
        const totalHeight = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, window.innerHeight);
        const viewport = window.innerHeight || 900;
        const steps = Math.max(4, Math.ceil(totalHeight / Math.max(1, viewport * 0.75)));
        let i = 0;
        const tick = () => {
          const y = Math.min(totalHeight, Math.round((totalHeight / steps) * i));
          window.scrollTo({ top: y, behavior: "instant" });
          i += 1;
          if (i <= steps) {
            requestAnimationFrame(tick);
          }
        };
        tick();
      `
    );
    await wait(settleDelayMs, abortSignal);
  }

  const dynamicAction = getExplicitDynamicAction(config);
  if (dynamicAction) {
    for (let click = 0; click < dynamicAction.maximumClicks; click += 1) {
      const result = await driver.executeScript<{ clicked: boolean; reason?: string }>(
        `
          const selector = arguments[0];
          const target = document.querySelector(selector);
          if (!(target instanceof HTMLElement)) return { clicked: false, reason: "selector did not match" };
          if (target.closest("form")) return { clicked: false, reason: "form controls are never clicked" };
          if (target.matches("input[type='submit'], input[type='image']")) {
            return { clicked: false, reason: "submit controls are never clicked" };
          }
          if (target.matches("input, textarea, select, option") || target.isContentEditable) {
            return { clicked: false, reason: "data-entry controls are never clicked" };
          }
          if (target.getAttribute("aria-disabled") === "true" || "disabled" in target && target.disabled) {
            return { clicked: false, reason: "control is disabled" };
          }
          const rect = target.getBoundingClientRect();
          const style = window.getComputedStyle(target);
          if (rect.width <= 0 || rect.height <= 0 || style.display === "none" || style.visibility === "hidden") {
            return { clicked: false, reason: "control is not visible" };
          }
          const label = (target.innerText || target.getAttribute("aria-label") || target.getAttribute("title") || "")
            .replace(/\\s+/g, " ")
            .trim();
          if (/\\b(accept|agree|checkout|purchase|pay|buy|delete|remove|account|profile|password|settings|sign[ -]?in|log[ -]?in|register|subscribe|unsubscribe|save|submit|confirm|continue|next)\\b/i.test(label)) {
            return { clicked: false, reason: "control wording is unsafe" };
          }
          if (target instanceof HTMLAnchorElement) {
            const href = (target.getAttribute("href") || "").trim();
            if (href && !/^(?:#.*|javascript:void\\(0\\);?)$/i.test(href)) {
              return { clicked: false, reason: "navigating links are handled by crawling" };
            }
          }
          target.scrollIntoView({ block: "center", inline: "center" });
          target.click();
          return { clicked: true };
        `,
        dynamicAction.selector
      );

      if (!result.clicked) {
        log(`Skipped explicit dynamic action: ${result.reason ?? "control was not usable"}.`);
        break;
      }
      log(`Triggered explicit dynamic action (${click + 1}/${dynamicAction.maximumClicks}).`);
      await wait(Math.max(900, config.crawlDelayMs), abortSignal);
      await waitForPageReady(driver, abortSignal);
    }
  }

  await driver.executeScript("window.scrollTo({ top: 0, behavior: 'instant' });");
  await wait(Math.min(300, settleDelayMs), abortSignal);
}
