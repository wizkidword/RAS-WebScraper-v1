import type { ScraperAPI } from "../shared/types";

declare global {
  interface Window {
    scraperAPI: ScraperAPI;
  }
}

export {};
