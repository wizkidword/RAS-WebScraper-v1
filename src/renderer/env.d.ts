import type { ScraperAPI } from "../shared/types";

declare global {
  interface Window {
    scraperAPI: ScraperAPI;
  }

  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        src?: string;
        class?: string;
        className?: string;
      };
    }
  }
}

export {};
