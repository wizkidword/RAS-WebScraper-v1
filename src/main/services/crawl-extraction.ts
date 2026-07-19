import type { WebDriver } from "selenium-webdriver";
import type { StructuredFieldValue } from "../../shared/types";
import type { RunLimits } from "./run-limits";

export interface CrawlExtractedPageData {
  currentUrl: string;
  declaredCanonicalUrl?: string;
  navigation?: {
    httpStatus?: number;
    redirectCount?: number;
  };
  title: string;
  text: string;
  headings: string[];
  metadata: Record<string, string>;
  structuredData?: Record<string, StructuredFieldValue>;
  links: string[];
  paginationCandidates: string[];
  images: string[];
  documents: string[];
  audio: string[];
  video: string[];
  limitHits?: Array<{ limit: string; action: "truncated" }>;
}

export interface CrawlExtractionCaps {
  maxExtractedTextCharsPerPage: number;
  maxLinksPerPage: number;
  maxAssetCandidatesPerPage: number;
}

export function getCrawlExtractionCaps(limits: Readonly<RunLimits>): CrawlExtractionCaps {
  return {
    maxExtractedTextCharsPerPage: limits.maxExtractedTextCharsPerPage,
    maxLinksPerPage: limits.maxLinksPerPage,
    maxAssetCandidatesPerPage: limits.maxAssetCandidatesPerPage
  };
}

export async function extractCrawlPageData(driver: WebDriver, limits: Readonly<RunLimits>): Promise<CrawlExtractedPageData> {
  return driver.executeScript<CrawlExtractedPageData>(`
    const caps = arguments[0];
    const limitHits = new Set();
    const unique = (values) => Array.from(new Set(values.filter(Boolean)));
    const capValues = (values, maximum, limit) => {
      if (values.length > maximum) limitHits.add(limit);
      return values.slice(0, maximum);
    };
    const capText = (value) => {
      if (value.length > caps.maxExtractedTextCharsPerPage) limitHits.add("maxExtractedTextCharsPerPage");
      return value.slice(0, caps.maxExtractedTextCharsPerPage);
    };
    const absolute = (value) => {
      try {
        return new URL(value, window.location.href).href;
      } catch (error) {
        return null;
      }
    };
    const parseSrcset = (value) => {
      if (!value) return [];
      return value
        .split(",")
        .map((part) => part.trim().split(/\\s+/)[0])
        .map(absolute)
        .filter(Boolean);
    };
    const pullAttrUrls = (node, attrs) => attrs
      .map((attr) => node.getAttribute(attr))
      .filter(Boolean)
      .flatMap((value) => [absolute(value), ...parseSrcset(value)])
      .filter(Boolean);
    const backgroundUrls = Array.from(document.querySelectorAll("[style]"))
      .flatMap((node) => {
        const style = node.getAttribute("style") || "";
        return Array.from(style.matchAll(/url\\((['"]?)(.*?)\\1\\)/g)).map((match) => absolute(match[2]));
      })
      .filter(Boolean);
    const domainMatches = (hostname, expected) => hostname === expected || hostname.endsWith("." + expected);
    const routeIdFromUrl = (value, label) => {
      try {
        const parsed = new URL(value, window.location.href);
        const parts = parsed.pathname.split("/").filter(Boolean);
        const index = parts.findIndex((part) => part.toLowerCase() === label);
        const fromPath = index >= 0 ? parts[index + 1] : "";
        const fromQuery = parsed.searchParams.get(label) || "";
        return (fromPath || fromQuery || "").trim() || null;
      } catch (error) {
        return null;
      }
    };
    const extractLabelValue = (label) => {
      const lines = (document.body ? document.body.innerText : "")
        .split("\\n")
        .map((line) => line.trim())
        .filter(Boolean);
      const prefix = label.toLowerCase() + ":";
      const match = lines.find((line) => line.toLowerCase().startsWith(prefix));
      if (!match) return null;
      return match.slice(prefix.length).trim() || null;
    };
    const extractSectionCopy = (headingText) => {
      const headings = Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6"));
      const heading = headings.find((node) => (node.textContent || "").trim().toLowerCase() === headingText.toLowerCase());
      if (!heading) return null;
      const chunks = [];
      let cursor = heading.nextElementSibling;
      while (cursor) {
        if (/^H[1-6]$/.test(cursor.tagName)) break;
        const text = (cursor.textContent || "").trim();
        if (text) chunks.push(text);
        cursor = cursor.nextElementSibling;
      }
      return chunks.join("\\n").trim() || null;
    };
    const extractBodyLines = () =>
      (document.body ? document.body.innerText : "")
        .split("\\n")
        .map((line) => line.trim())
        .filter(Boolean);
    const detectSport = () => {
      const bodyText = extractBodyLines().join("\\n");
      const match = bodyText.match(
        /(?:^|\\n)(Baseball|Basketball|Boxing|Cricket|Football|Gaming|Golf|Hockey|Misc Sports|MMA|Multi-Sport|Non-Sport|Racing|Soccer|Tennis|Wrestling)(?:\\n)+Sets(?:\\n)+\\d{4}(?:\\n)+Overview/i
      );
      return match ? match[1] : null;
    };
    const detectManufacturer = () =>
      extractLabelValue("Card Manufacturer") ||
      extractLabelValue("Manufacturer") ||
      extractLabelValue("Publisher");
    const isTcdbCardImageUrl = (value) => /\\/Images\\/(Cards|Large)\\//i.test(value || "");
    const splitSetLabel = (value) => {
      const full = (value || "").trim();
      if (!full) {
        return {
          setYear: null,
          setName: null,
          setFullName: null
        };
      }

      const match = full.match(/^(\\d{4})\\s+(.+)$/);
      if (!match) {
        return {
          setYear: null,
          setName: full,
          setFullName: full
        };
      }

      return {
        setYear: Number(match[1]),
        setName: match[2].trim() || full,
        setFullName: full
      };
    };
    const getTcdbData = () => {
      if (!domainMatches(window.location.hostname.toLowerCase(), "tcdb.com")) {
        return null;
      }

      const sid = routeIdFromUrl(window.location.href, "sid");
      const cid = routeIdFromUrl(window.location.href, "cid");
      const path = window.location.pathname.toLowerCase();
      const setHeading =
        Array.from(document.querySelectorAll("h1, h2"))
          .map((node) => (node.textContent || "").trim())
          .find((value) => /^\\d{4}\\s+/.test(value)) ||
        document.title.replace(/\\s*[-|].*$/, "").trim();

      if (path.includes("/viewcard.cfm")) {
        const headingText =
          Array.from(document.querySelectorAll("h1, h2, h3, h4"))
            .map((node) => (node.textContent || "").trim())
            .find((value) => /^#/.test(value)) || "";
        const headingMatch = headingText.match(/^#\\s*([^\\s-]+)\\s*-\\s*(.+?)(?:\\s+-\\s+(.+))?$/);
        const titleCore = document.title.replace(/\\s*[-|].*$/, "").trim();
        const setLabelFromCardTitle = titleCore.split(/\\s+#/)[0].trim();
        const setInfo = splitSetLabel(setLabelFromCardTitle || setHeading);
        const titleMatch = titleCore.match(/#\\s*([A-Za-z0-9-]+)\\s+(.+)$/);
        const cardNumber = headingMatch ? headingMatch[1].trim() : titleMatch ? titleMatch[1].trim() : null;
        const player = headingMatch ? headingMatch[2].trim() : titleMatch ? titleMatch[2].trim() : null;
        const team = headingMatch ? headingMatch[3].trim() : null;
        const sport = detectSport();
        const manufacturer = detectManufacturer();
        const bodyLines = extractBodyLines();
        const headingIndex = bodyLines.findIndex((line) => line === headingText);
        const cardContext = (headingIndex >= 0 ? bodyLines.slice(headingIndex, headingIndex + 20) : bodyLines.slice(0, 20)).join(" ");
        const explicitFlags = {
          rookie: /(?:^|\\W)(RC|Rookie(?: Card)?)(?:$|\\W)/i.test(cardContext),
          variation: /\\bvariation\\b/i.test(cardContext),
          error_card: /\\berror\\b/i.test(cardContext),
          insert: /\\binsert\\b/i.test(cardContext),
          autograph: /\\bautograph\\b|\\bauto\\b/i.test(cardContext),
          memorabilia: /\\bmemorabilia\\b|\\brelic\\b|\\bpatch\\b|\\bjersey\\b|\\bswatch\\b/i.test(cardContext),
          parallel: /\\bparallel\\b/i.test(cardContext)
        };
        const frontBackImages = unique(
          Array.from(document.querySelectorAll("img"))
            .filter((node) => /\\b(front|back)\\b/i.test(node.getAttribute("alt") || ""))
            .flatMap((node) => pullAttrUrls(node, ["src", "currentSrc", "data-src", "data-lazy-src", "data-original", "srcset", "data-srcset"]))
            .filter((url) => isTcdbCardImageUrl(url))
        );
        const nextCardLinks = unique(
          Array.from(document.querySelectorAll("a[href]"))
            .filter((anchor) => /\\bnext\\b/i.test((anchor.textContent || "").trim()))
            .map((anchor) => absolute(anchor.getAttribute("href")))
            .filter((href) => href && /\\/viewcard\\.cfm/i.test(href))
        );
        const mediumPriceRaw = extractLabelValue("Med. Price");

        return {
          images: frontBackImages,
          links: nextCardLinks,
          structuredData: {
            source: "tcdb",
            page_type: "card",
            tcdb_sid: sid,
            tcdb_cid: cid,
            set_year: setInfo.setYear,
            set_name: setInfo.setName,
            set_full_name: setInfo.setFullName,
            sport,
            brand: setInfo.setName,
            manufacturer,
            card_number: cardNumber,
            player,
            team,
            medium_price: mediumPriceRaw,
            rookie: explicitFlags.rookie,
            variation: explicitFlags.variation,
            error_card: explicitFlags.error_card,
            insert: explicitFlags.insert,
            autograph: explicitFlags.autograph,
            memorabilia: explicitFlags.memorabilia,
            parallel: explicitFlags.parallel
          }
        };
      }

      if (path.includes("/inserts.cfm")) {
        const setInfo = splitSetLabel(setHeading);
        const sport = detectSport();
        const manufacturer = detectManufacturer();
        const classifyBucket = (node) => {
          let cursor = node;
          while (cursor) {
            const idText = ((cursor.getAttribute && (cursor.getAttribute("id") || cursor.getAttribute("name"))) || "").toLowerCase();
            const text = (cursor.textContent || "").replace(/\\s+/g, " ").trim().toLowerCase();
            if (idText.includes("parallel") || /\\bparallel sets?\\b/.test(text)) return "parallels";
            if (idText.includes("related") || /\\brelated sets?\\b/.test(text)) return "related";
            if (idText.includes("insert") || /\\binserts?\\b/.test(text)) return "inserts";
            cursor = cursor.previousElementSibling;
          }
          return "inserts";
        };
        const discoveredSetMap = {};
        Array.from(document.querySelectorAll("a[href*='ViewSet.cfm'], a[href*='viewset.cfm'], a[href*='Checklist.cfm'], a[href*='checklist.cfm']"))
          .forEach((anchor) => {
            const href = absolute(anchor.getAttribute("href"));
            if (!href) return;
            const nextSid = routeIdFromUrl(href, "sid");
            if (!nextSid || nextSid === sid) return;
            const row = anchor.closest("tr, li, p, div");
            const anchorText = (anchor.textContent || "").replace(/\\s+/g, " ").trim();
            const rowText = (row ? row.textContent || "" : "").replace(/\\s+/g, " ").trim();
            const label = (anchorText && !/^checklist$/i.test(anchorText) ? anchorText : rowText) || ("TCDB Set " + nextSid);
            const bucket = classifyBucket(anchor);
            if (!discoveredSetMap[nextSid] || /\\/checklist\\.cfm/i.test(href)) {
              discoveredSetMap[nextSid] = {
                sid: nextSid,
                url: href,
                label,
                bucket
              };
            }
          });
        const discoveredSets = Object.values(discoveredSetMap);

        return {
          images: [],
          links: discoveredSets.map((item) => item.url),
          structuredData: {
            source: "tcdb",
            page_type: "set-inserts",
            tcdb_sid: sid,
            set_year: setInfo.setYear,
            set_name: setInfo.setName,
            set_full_name: setInfo.setFullName,
            sport,
            brand: setInfo.setName,
            manufacturer,
            discovered_set_count: discoveredSets.length,
            discovered_set_sids: discoveredSets.map((item) => item.sid),
            discovered_set_entries: discoveredSets.map((item) => JSON.stringify(item))
          }
        };
      }

      if (path.includes("/viewset.cfm") || path.includes("/checklist.cfm")) {
        const setInfo = splitSetLabel(setHeading);
        const sport = detectSport();
        const manufacturer = detectManufacturer();
        const insertsPageLinks = unique(
          Array.from(document.querySelectorAll("a[href]"))
            .filter((anchor) => /\\binserts?\\s+and\\s+related\\s+sets\\b/i.test((anchor.textContent || "").replace(/\\s+/g, " ").trim()))
            .map((anchor) => absolute(anchor.getAttribute("href")))
            .filter(Boolean)
        );
        const cardLinks = unique(
          Array.from(document.querySelectorAll("a[href*='ViewCard.cfm'], a[href*='viewcard.cfm']"))
            .map((anchor) => absolute(anchor.getAttribute("href")))
        );
        const checklistRows = Array.from(document.querySelectorAll("tr"))
          .map((row) => {
            const cardAnchors = Array.from(row.querySelectorAll("a[href*='ViewCard.cfm'], a[href*='viewcard.cfm']"));
            if (cardAnchors.length === 0) {
              return null;
            }
            const href = absolute(cardAnchors[0].getAttribute("href"));
            const texts = unique(cardAnchors.map((anchor) => (anchor.textContent || "").trim()).filter(Boolean));
            const cardNumber = texts.find((value) => /^#?[A-Za-z0-9-]+$/.test(value)) || null;
            const player = texts.find((value) => value !== cardNumber) || null;
            const allAnchorTexts = unique(Array.from(row.querySelectorAll("a[href]")).map((anchor) => (anchor.textContent || "").trim()).filter(Boolean));
            const team = allAnchorTexts.find((value) => value && value !== cardNumber && value !== player) || null;
            const rowText = (row.textContent || "").replace(/\\s+/g, " ").trim();
            return href
              ? {
                  card_url: href,
                  card_number: cardNumber ? cardNumber.replace(/^#/, "") : null,
                  player,
                  team,
                  rookie: /\\bRC\\b/.test(rowText)
                }
              : null;
          })
          .filter(Boolean);

        return {
          images: [],
          links: [...cardLinks, ...insertsPageLinks],
          structuredData: {
            source: "tcdb",
            page_type: path.includes("/checklist.cfm") ? "set-checklist" : "set-overview",
            tcdb_sid: sid,
            set_year: setInfo.setYear,
            set_name: setInfo.setName,
            set_full_name: setInfo.setFullName,
            sport,
            brand: setInfo.setName,
            manufacturer,
            total_cards: extractLabelValue("Total Cards"),
            release_date: extractLabelValue("Release Date"),
            notes: extractSectionCopy("Notes"),
            checklist_count: checklistRows.length,
            checklist_preview: checklistRows.slice(0, 25).map((row) =>
              [row.card_number, row.player, row.team].filter(Boolean).join(" | ")
            )
          }
        };
      }

      const setInfo = splitSetLabel(setHeading);
      const sport = detectSport();
      const manufacturer = detectManufacturer();
      return {
        images: [],
        links: [],
        structuredData: {
          source: "tcdb",
          page_type: "other",
          tcdb_sid: sid,
          tcdb_cid: cid,
          set_year: setInfo.setYear,
          set_name: setInfo.setName,
          set_full_name: setInfo.setFullName,
          sport,
          brand: setInfo.setName,
          manufacturer
        }
      };
    };

    const metadata = {};
    for (const node of Array.from(document.querySelectorAll("meta[name], meta[property]"))) {
      const key = node.getAttribute("name") || node.getAttribute("property");
      const value = node.getAttribute("content");
      if (key && value) metadata[key] = value;
    }

    const anchors = Array.from(document.querySelectorAll("a[href]"));
    const links = unique(anchors.map((anchor) => absolute(anchor.getAttribute("href"))));
    const paginationCandidates = unique(
      anchors
        .filter((anchor) => {
          const text = (anchor.innerText || anchor.getAttribute("aria-label") || anchor.getAttribute("rel") || "").trim();
          const rel = (anchor.getAttribute("rel") || "").trim();
          return /\\bnext\\b/i.test(rel) || /\\b(next|more|older|continue|see more|load more|show more|view more|more results)\\b/i.test(text);
        })
        .map((anchor) => absolute(anchor.getAttribute("href")))
    );

    const imageLike = unique([
      ...Array.from(document.querySelectorAll("img")).flatMap((node) => pullAttrUrls(node, ["src", "currentSrc", "data-src", "data-lazy-src", "data-original", "srcset", "data-srcset"])),
      ...Array.from(document.querySelectorAll("video[poster]")).map((node) => absolute(node.getAttribute("poster"))),
      ...backgroundUrls,
      ...anchors.map((anchor) => absolute(anchor.getAttribute("href"))).filter((href) => /\\.(png|jpe?g|gif|webp|bmp|svg|avif)(\\?|#|$)/i.test(href))
    ]);

    const audioLike = unique([
      ...Array.from(document.querySelectorAll("audio, source")).flatMap((node) => pullAttrUrls(node, ["src", "data-src"])),
      ...anchors.map((anchor) => absolute(anchor.getAttribute("href"))).filter((href) => /\\.(mp3|wav|m4a|aac|ogg|flac)(\\?|#|$)/i.test(href))
    ]);

    const videoLike = unique([
      ...Array.from(document.querySelectorAll("video, source")).flatMap((node) => pullAttrUrls(node, ["src", "data-src"])),
      ...anchors.map((anchor) => absolute(anchor.getAttribute("href"))).filter((href) => /\\.(mp4|mov|m4v|webm|avi|mkv)(\\?|#|$)/i.test(href))
    ]);
    const tcdbData = getTcdbData();
    const sourceLinks = tcdbData ? unique(tcdbData.links) : links;
    const sourceImages = tcdbData ? unique(tcdbData.images) : imageLike;
    const sourceDocuments = tcdbData ? [] : unique(links.filter((href) => /\\.(pdf|doc|docx|xls|xlsx|ppt|pptx|csv|txt|rtf)(\\?|#|$)/i.test(href)));
    const sourceAudio = tcdbData ? [] : audioLike;
    const sourceVideo = tcdbData ? [] : videoLike;
    let remainingAssetCandidates = caps.maxAssetCandidatesPerPage;
    const capAssetValues = (values) => {
      const capped = capValues(values, Math.max(0, remainingAssetCandidates), "maxAssetCandidatesPerPage");
      remainingAssetCandidates -= capped.length;
      return capped;
    };
    const rawText = document.body ? (document.body.innerText || "") : "";
    const headings = Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6"))
      .map((node) => (node.textContent || "").replace(/\\s+/g, " ").trim())
      .filter(Boolean)
      .slice(0, 100);
    const canonicalLink = Array.from(document.querySelectorAll("link[rel][href]")).find((node) =>
      (node.getAttribute("rel") || "").split(/\\s+/).some((value) => value.toLowerCase() === "canonical")
    );
    const navigationEntry = performance.getEntriesByType("navigation")[0];
    const httpStatus = Number(navigationEntry && navigationEntry.responseStatus);
    const redirectCount = Number(navigationEntry && navigationEntry.redirectCount);

    return {
      currentUrl: window.location.href,
      declaredCanonicalUrl: canonicalLink ? absolute(canonicalLink.getAttribute("href")) || undefined : undefined,
      navigation: {
        httpStatus: Number.isInteger(httpStatus) && httpStatus > 0 ? httpStatus : undefined,
        redirectCount: Number.isInteger(redirectCount) && redirectCount > 0 ? redirectCount : undefined
      },
      title: document.title || "",
      text: capText(rawText),
      headings,
      metadata,
      structuredData: tcdbData ? tcdbData.structuredData : undefined,
      links: capValues(sourceLinks, caps.maxLinksPerPage, "maxLinksPerPage"),
      paginationCandidates: capValues(paginationCandidates, caps.maxLinksPerPage, "maxLinksPerPage"),
      images: capAssetValues(sourceImages),
      documents: capAssetValues(sourceDocuments),
      audio: capAssetValues(sourceAudio),
      video: capAssetValues(sourceVideo),
      limitHits: [...limitHits].map((limit) => ({ limit, action: "truncated" }))
    };
  `, getCrawlExtractionCaps(limits));
}
