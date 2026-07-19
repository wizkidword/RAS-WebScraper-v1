import type { ScrapeJobConfig } from "../../shared/types";

export interface ExplicitDynamicAction {
  selector: string;
  maximumClicks: number;
}

/**
 * Dynamic clicks are opt-in. A page can still be scrolled and its links can be
 * crawled without granting the browser authority to activate a page control.
 */
export function getExplicitDynamicAction(config: ScrapeJobConfig): ExplicitDynamicAction | undefined {
  const selector = config.loadMoreSelector?.trim();
  if (config.paginationMode === "links-only" || config.maxLoadMoreClicks <= 0 || !selector) {
    return undefined;
  }
  return {
    selector,
    maximumClicks: config.maxLoadMoreClicks
  };
}
