import { describe, expect, it, vi } from "vitest";
import type { WebDriver } from "selenium-webdriver";
import type { RunLimits } from "../../src/main/services/run-limits";
import {
  extractCrawlPageData,
  getCrawlExtractionCaps,
  type CrawlExtractedPageData
} from "../../src/main/services/crawl-extraction";

const limits = {
  maxExtractedTextCharsPerPage: 12_000,
  maxLinksPerPage: 345,
  maxAssetCandidatesPerPage: 67
} as RunLimits;

describe("crawl extraction", () => {
  it("derives only the DOM extraction caps needed by the rendered-page script", () => {
    expect(getCrawlExtractionCaps(limits)).toEqual({
      maxExtractedTextCharsPerPage: 12_000,
      maxLinksPerPage: 345,
      maxAssetCandidatesPerPage: 67
    });
  });

  it("runs the TCDB-aware rendered-page extractor with the configured caps", async () => {
    const extracted: CrawlExtractedPageData = {
      currentUrl: "https://www.tcdb.com/ViewCard.cfm/cid/1",
      title: "Example Card",
      text: "Example card text",
      headings: ["Example Card"],
      metadata: { description: "Example" },
      structuredData: { source: "tcdb", page_type: "card", tcdb_cid: "1" },
      links: ["https://www.tcdb.com/ViewCard.cfm/cid/2"],
      paginationCandidates: [],
      images: ["https://www.tcdb.com/Images/Cards/1.jpg"],
      documents: [],
      audio: [],
      video: [],
      limitHits: []
    };
    const executeScript = vi.fn().mockResolvedValue(extracted);
    const driver = { executeScript } as unknown as WebDriver;

    await expect(extractCrawlPageData(driver, limits)).resolves.toEqual(extracted);

    expect(executeScript).toHaveBeenCalledWith(
      expect.stringContaining("const getTcdbData"),
      getCrawlExtractionCaps(limits)
    );
    expect(executeScript.mock.calls[0]?.[0]).toContain("maxAssetCandidatesPerPage");
  });
});
