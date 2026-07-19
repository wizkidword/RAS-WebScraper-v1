import { mkdir, readFile, writeFile } from "node:fs/promises";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { neutralizeSpreadsheetFormula } from "../../shared/csv-safety";
import type {
  RunManifest,
  RunReportBundle,
  ScrapedAssetRecord,
  ScrapedPageRecord,
  StructuredFieldValue
} from "../../shared/types";

interface InternalRunReportExportResult {
  ok: boolean;
  error?: string;
}

interface CardExportRecord {
  run_id: string;
  page_id: string;
  source: string;
  source_url: string;
  title: string;
  tcdb_sid: string;
  tcdb_cid: string;
  sport: string;
  brand: string;
  manufacturer: string;
  set_year: string;
  set_name: string;
  set_full_name: string;
  card_number: string;
  player: string;
  team: string;
  medium_price: string;
  rookie: string;
  variation: string;
  error_card: string;
  insert: string;
  autograph: string;
  memorabilia: string;
  parallel: string;
  text_file: string;
  metadata_file: string;
  extracted_at: string;
  front_image_source_url: string;
  front_image_file: string;
  back_image_source_url: string;
  back_image_file: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatTimestamp(value?: string): string {
  if (!value) {
    return "--";
  }
  return new Date(value).toLocaleString();
}

function formatDuration(startedAt: string, endedAt?: string): string {
  if (!endedAt) {
    return "Still running";
  }

  const durationMs = Math.max(0, new Date(endedAt).getTime() - new Date(startedAt).getTime());
  const totalMinutes = Math.round(durationMs / 60000);
  if (totalMinutes < 1) {
    return "Under a minute";
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes} min`;
  }
  return `${hours} hr ${minutes} min`;
}

function formatSize(sizeBytes?: number): string {
  return sizeBytes ? `${Math.max(1, Math.round(sizeBytes / 1024))} KB` : "--";
}

const OVERVIEW_REPORT_CSP =
  "default-src 'none'; base-uri 'none'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'; img-src 'none'; media-src 'none'; object-src 'none'; script-src 'none'; style-src 'unsafe-inline'";

const MEDIA_REPORT_CSP =
  "default-src 'none'; base-uri 'none'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'; img-src file:; media-src 'none'; object-src 'none'; script-src 'none'; style-src 'unsafe-inline'";

function contentSecurityPolicyMeta(policy: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${policy}" />`;
}

function csvEscape(value: string | number | boolean | undefined): string {
  const text = neutralizeSpreadsheetFormula(value);
  if (text.includes(",") || text.includes("\"") || text.includes("\n")) {
    return `"${text.replace(/"/g, "\"\"")}"`;
  }
  return text;
}

function stringifyStructuredValue(value: StructuredFieldValue | undefined): string {
  if (Array.isArray(value)) {
    return value.join(" | ");
  }
  if (value == null) {
    return "";
  }
  return String(value);
}

function classifyCardImageSide(asset: ScrapedAssetRecord): "front" | "back" | null {
  const value = `${asset.url} ${asset.filePath ?? ""}`.toLowerCase();
  if (/\bback\b/.test(value) || /bk\./.test(value)) {
    return "back";
  }
  if (/\bfront\b/.test(value) || /fr\./.test(value)) {
    return "front";
  }
  return null;
}

export function buildCardsExport(manifest: RunManifest): CardExportRecord[] {
  return manifest.pages
    .filter((page) => page.structuredData?.source === "tcdb" && page.structuredData?.page_type === "card")
    .map((page) => {
      const relatedImages = manifest.assets.filter(
        (asset) => asset.type === "images" && asset.status === "saved" && asset.sourcePageUrl === page.url
      );
      const frontImage = relatedImages.find((asset) => classifyCardImageSide(asset) === "front");
      const backImage = relatedImages.find((asset) => classifyCardImageSide(asset) === "back");

      return {
        run_id: page.runId,
        page_id: page.id,
        source: stringifyStructuredValue(page.structuredData?.source),
        source_url: page.url,
        title: page.title,
        tcdb_sid: stringifyStructuredValue(page.structuredData?.tcdb_sid),
        tcdb_cid: stringifyStructuredValue(page.structuredData?.tcdb_cid),
        sport: stringifyStructuredValue(page.structuredData?.sport),
        brand: stringifyStructuredValue(page.structuredData?.brand),
        manufacturer: stringifyStructuredValue(page.structuredData?.manufacturer),
        set_year: stringifyStructuredValue(page.structuredData?.set_year),
        set_name: stringifyStructuredValue(page.structuredData?.set_name),
        set_full_name: stringifyStructuredValue(page.structuredData?.set_full_name),
        card_number: stringifyStructuredValue(page.structuredData?.card_number),
        player: stringifyStructuredValue(page.structuredData?.player),
        team: stringifyStructuredValue(page.structuredData?.team),
        medium_price: stringifyStructuredValue(page.structuredData?.medium_price),
        rookie: stringifyStructuredValue(page.structuredData?.rookie),
        variation: stringifyStructuredValue(page.structuredData?.variation),
        error_card: stringifyStructuredValue(page.structuredData?.error_card),
        insert: stringifyStructuredValue(page.structuredData?.insert),
        autograph: stringifyStructuredValue(page.structuredData?.autograph),
        memorabilia: stringifyStructuredValue(page.structuredData?.memorabilia),
        parallel: stringifyStructuredValue(page.structuredData?.parallel),
        text_file: page.textFilePath,
        metadata_file: page.metadataFilePath,
        extracted_at: page.extractedAt,
        front_image_source_url: frontImage?.url ?? "",
        front_image_file: frontImage?.filePath ?? "",
        back_image_source_url: backImage?.url ?? "",
        back_image_file: backImage?.filePath ?? ""
      };
    });
}

export function buildCardsCsv(manifest: RunManifest): string {
  const rows = buildCardsExport(manifest).map((card) => Object.values(card).map(csvEscape).join(","));
  return [
    [
      "run_id",
      "page_id",
      "source",
      "source_url",
      "title",
      "tcdb_sid",
      "tcdb_cid",
      "sport",
      "brand",
      "manufacturer",
      "set_year",
      "set_name",
      "set_full_name",
      "card_number",
      "player",
      "team",
      "medium_price",
      "rookie",
      "variation",
      "error_card",
      "insert",
      "autograph",
      "memorabilia",
      "parallel",
      "text_file",
      "metadata_file",
      "extracted_at",
      "front_image_source_url",
      "front_image_file",
      "back_image_source_url",
      "back_image_file"
    ].join(","),
    ...rows
  ].join("\n");
}

function summarizePage(page: ScrapedPageRecord): string[] {
  const flags = [`${page.textLength.toLocaleString()} chars`, `${page.counts.images} images`];
  if (page.summaryFilePath) {
    flags.push("summary");
  }
  if (page.screenshotPath) {
    flags.push("screenshot");
  }
  return flags;
}

function summarizeAsset(asset: ScrapedAssetRecord): string[] {
  const flags: string[] = [asset.status];
  if (asset.enrichment?.transcriptPath) {
    flags.push("transcript");
  }
  if (asset.enrichment?.ocrPath) {
    flags.push("ocr");
  }
  if (asset.enrichment?.tagsPath) {
    flags.push("tags");
  }
  if (asset.enrichment?.thumbnailPaths?.length) {
    flags.push("thumbnail");
  }
  return flags;
}

function pickAssetVisualPath(asset: ScrapedAssetRecord): string | undefined {
  if (asset.type === "images" && asset.filePath) {
    return asset.filePath;
  }
  return asset.enrichment?.thumbnailPaths?.[0];
}

function buildMarkdownReport(manifest: RunManifest): string {
  const { run, config, pages, assets } = manifest;
  const enabledContent = Object.entries(config.contentTypes)
    .filter(([, enabled]) => enabled)
    .map(([key]) => key)
    .join(", ") || "none";
  const enabledEnrichment = Object.entries(config.enrichment)
    .filter(([, enabled]) => enabled)
    .map(([key]) => key)
    .join(", ") || "none";
  const topPages = pages.slice(0, 12);
  const topAssets = assets.slice(0, 18);

  return [
    `# Run Report: ${run.siteLabel}`,
    "",
    `Generated: ${formatTimestamp(new Date().toISOString())}`,
    `Run ID: ${run.id}`,
    `Status: ${run.status}`,
    `Trigger: ${run.trigger}`,
    `Started: ${formatTimestamp(run.startedAt)}`,
    `Ended: ${formatTimestamp(run.endedAt)}`,
    `Duration: ${formatDuration(run.startedAt, run.endedAt)}`,
    "",
    "## Summary",
    "",
    `- Start URL: ${run.startUrl}`,
    `- Output folder: ${run.rootOutputDir}`,
    `- Pages: ${run.counts.pages}`,
    `- Assets: ${run.counts.assets}`,
    `- Images: ${run.counts.images}`,
    `- Documents: ${run.counts.documents}`,
    `- Audio: ${run.counts.audio}`,
    `- Video: ${run.counts.video}`,
    `- Error: ${run.errorMessage ?? "None"}`,
    "",
    "## Config",
    "",
    `- Allowed domains: ${config.allowedDomains.join(", ") || "Uses the start URL domain"}`,
    `- Content types: ${enabledContent}`,
    `- Enrichment: ${enabledEnrichment}`,
    `- Provider: ${config.apiProvider}`,
    `- Local fallback: ${config.useLocalFallbacks ? "on" : "off"}`,
    "- Browser display: Separate Selenium Chrome window",
    `- Crawl delay: ${config.crawlDelayMs} ms`,
    `- Pagination mode: ${config.paginationMode}`,
    `- Revisit rule: ${config.pageRescrapeMode}`,
    `- Asset dedupe: ${config.assetDeduplicationMode}`,
    `- Robots respected: ${config.respectRobots ? "yes" : "no"}`,
    `- Trackers avoided: ${config.avoidTrackers ? "yes" : "no"}`,
    `- Screenshots: ${config.captureScreenshots ? "yes" : "no"}`,
    "",
    "## Saved Pages",
    "",
    ...(
      topPages.length > 0
        ? topPages.flatMap((page, index) => [
            `${index + 1}. ${page.title}`,
            `   - URL: ${page.url}`,
            `   - Details: ${summarizePage(page).join(", ")}`
          ])
        : ["No saved pages."]
    ),
    "",
    "## Saved Assets",
    "",
    ...(
      topAssets.length > 0
        ? topAssets.flatMap((asset, index) => [
            `${index + 1}. ${asset.type.toUpperCase()} - ${asset.url}`,
            `   - Source page: ${asset.sourcePageUrl}`,
            `   - Details: ${summarizeAsset(asset).join(", ")}, ${formatSize(asset.sizeBytes)}`
          ])
        : ["No saved assets."]
    ),
    "",
    "## Notes",
    "",
    `- Manifest path: ${join(run.rootOutputDir, "metadata", "run-manifest.json")}`,
    `- Report includes the first ${topPages.length} pages and first ${topAssets.length} assets for readability.`
  ].join("\n");
}

export function buildHtmlReport(manifest: RunManifest): string {
  const { run, config, pages, assets } = manifest;
  const enabledContent = Object.entries(config.contentTypes)
    .filter(([, enabled]) => enabled)
    .map(([key]) => key)
    .join(", ") || "none";
  const enabledEnrichment = Object.entries(config.enrichment)
    .filter(([, enabled]) => enabled)
    .map(([key]) => key)
    .join(", ") || "none";

  const summaryItems = [
    ["Start URL", run.startUrl],
    ["Output folder", run.rootOutputDir],
    ["Pages", String(run.counts.pages)],
    ["Assets", String(run.counts.assets)],
    ["Images", String(run.counts.images)],
    ["Documents", String(run.counts.documents)],
    ["Audio", String(run.counts.audio)],
    ["Video", String(run.counts.video)],
    ["Error", run.errorMessage ?? "None"]
  ];

  const configItems = [
    ["Allowed domains", config.allowedDomains.join(", ") || "Uses the start URL domain"],
    ["Content types", enabledContent],
    ["Enrichment", enabledEnrichment],
    ["Provider", config.apiProvider],
    ["Local fallback", config.useLocalFallbacks ? "on" : "off"],
    ["Browser display", "Separate Selenium Chrome window"],
    ["Crawl delay", `${config.crawlDelayMs} ms`],
    ["Pagination mode", config.paginationMode],
    ["Revisit rule", config.pageRescrapeMode],
    ["Asset dedupe", config.assetDeduplicationMode],
    ["Robots respected", config.respectRobots ? "yes" : "no"],
    ["Trackers avoided", config.avoidTrackers ? "yes" : "no"],
    ["Screenshots", config.captureScreenshots ? "yes" : "no"]
  ];

  const pageRows = pages
    .slice(0, 12)
    .map(
      (page) => `
        <tr>
          <td>${escapeHtml(page.title)}</td>
          <td>${escapeHtml(page.url)}</td>
          <td>${escapeHtml(summarizePage(page).join(", "))}</td>
        </tr>`
    )
    .join("");

  const assetRows = assets
    .slice(0, 18)
    .map(
      (asset) => `
        <tr>
          <td>${escapeHtml(asset.type)}</td>
          <td>${escapeHtml(asset.url)}</td>
          <td>${escapeHtml(asset.sourcePageUrl)}</td>
          <td>${escapeHtml(`${summarizeAsset(asset).join(", ")}, ${formatSize(asset.sizeBytes)}`)}</td>
        </tr>`
    )
    .join("");

  const detailCards = (items: string[][]) =>
    items
      .map(
        ([label, value]) => `
          <div class="card">
            <span>${escapeHtml(label)}</span>
            <strong>${escapeHtml(value)}</strong>
          </div>`
      )
      .join("");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    ${contentSecurityPolicyMeta(OVERVIEW_REPORT_CSP)}
    <title>Run Report - ${escapeHtml(run.siteLabel)}</title>
    <style>
      :root { color-scheme: dark; font-family: Inter, Segoe UI, sans-serif; }
      body { margin: 0; background: #12100c; color: #f5f0e1; }
      main { max-width: 1200px; margin: 0 auto; padding: 28px; display: grid; gap: 18px; }
      section { border: 1px solid rgba(241,220,178,.08); background: rgba(29,23,16,.92); border-radius: 6px; padding: 18px; }
      h1, h2, p { margin: 0; }
      h1 { font-size: 1.8rem; margin-bottom: 8px; }
      h2 { font-size: 1rem; margin-bottom: 12px; }
      .meta { color: #cdbd98; line-height: 1.6; }
      .grid { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 12px; }
      .card { border: 1px solid rgba(241,220,178,.08); background: rgba(18,15,11,.9); border-radius: 6px; padding: 12px; }
      .card span { display: block; color: #c7b280; font-size: .8rem; }
      .card strong { display: block; margin-top: 6px; line-height: 1.5; word-break: break-word; }
      table { width: 100%; border-collapse: collapse; }
      th, td { text-align: left; padding: 10px 8px; border-top: 1px solid rgba(241,220,178,.08); vertical-align: top; word-break: break-word; }
      th { color: #c7b280; font-weight: 600; }
      .note { color: #cdbd98; margin-top: 12px; line-height: 1.6; }
      @media (max-width: 900px) { .grid { grid-template-columns: 1fr; } }
    </style>
  </head>
  <body>
    <main>
      <section>
        <h1>${escapeHtml(run.siteLabel)}</h1>
        <p class="meta">
          Status: ${escapeHtml(run.status)}<br />
          Trigger: ${escapeHtml(run.trigger)}<br />
          Started: ${escapeHtml(formatTimestamp(run.startedAt))}<br />
          Ended: ${escapeHtml(formatTimestamp(run.endedAt))}<br />
          Duration: ${escapeHtml(formatDuration(run.startedAt, run.endedAt))}
        </p>
      </section>
      <section>
        <h2>Summary</h2>
        <div class="grid">${detailCards(summaryItems)}</div>
      </section>
      <section>
        <h2>Config</h2>
        <div class="grid">${detailCards(configItems)}</div>
      </section>
      <section>
        <h2>Saved Pages</h2>
        <table>
          <thead><tr><th>Title</th><th>URL</th><th>Details</th></tr></thead>
          <tbody>${pageRows || '<tr><td colspan="3">No saved pages.</td></tr>'}</tbody>
        </table>
      </section>
      <section>
        <h2>Saved Assets</h2>
        <table>
          <thead><tr><th>Type</th><th>URL</th><th>Source Page</th><th>Details</th></tr></thead>
          <tbody>${assetRows || '<tr><td colspan="4">No saved assets.</td></tr>'}</tbody>
        </table>
        <p class="note">
          Manifest path: ${escapeHtml(join(run.rootOutputDir, "metadata", "run-manifest.json"))}<br />
          Report includes the first ${pages.slice(0, 12).length} pages and first ${assets.slice(0, 18).length} assets for readability.
        </p>
      </section>
    </main>
  </body>
</html>`;
}

export function buildMediaHtmlReport(manifest: RunManifest): string {
  const { run, assets } = manifest;
  const featuredAssets = assets.filter((asset) => Boolean(pickAssetVisualPath(asset))).slice(0, 24);
  const mediaCards = featuredAssets
    .map((asset) => {
      const visualPath = pickAssetVisualPath(asset);
      const visualUrl = visualPath ? pathToFileURL(visualPath).href : "";
      return `
        <article class="media-card">
          ${
            visualPath
              ? `<img src="${escapeHtml(visualUrl)}" alt="${escapeHtml(asset.type)} preview" />`
              : `<div class="placeholder">No visual preview</div>`
          }
          <div class="copy">
            <span>${escapeHtml(asset.type.toUpperCase())}</span>
            <strong>${escapeHtml(asset.url)}</strong>
            <p>${escapeHtml(asset.sourcePageUrl)}</p>
            <p>${escapeHtml(`${summarizeAsset(asset).join(", ")}, ${formatSize(asset.sizeBytes)}`)}</p>
          </div>
        </article>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    ${contentSecurityPolicyMeta(MEDIA_REPORT_CSP)}
    <title>Media Report - ${escapeHtml(run.siteLabel)}</title>
    <style>
      :root { color-scheme: dark; font-family: Inter, Segoe UI, sans-serif; }
      body { margin: 0; background: #12100c; color: #f5f0e1; }
      main { max-width: 1320px; margin: 0 auto; padding: 28px; display: grid; gap: 18px; }
      section { border: 1px solid rgba(241,220,178,.08); background: rgba(29,23,16,.92); border-radius: 6px; padding: 18px; }
      h1, h2, p { margin: 0; }
      h1 { font-size: 1.8rem; margin-bottom: 8px; }
      .meta { color: #cdbd98; line-height: 1.6; }
      .gallery { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; }
      .media-card { border: 1px solid rgba(241,220,178,.08); background: rgba(18,15,11,.9); border-radius: 6px; overflow: hidden; display: flex; flex-direction: column; }
      .media-card img, .placeholder { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; background: rgba(36,28,19,.92); }
      .placeholder { display: grid; place-items: center; color: #cdbd98; }
      .copy { padding: 12px; display: grid; gap: 8px; }
      .copy span { color: #c7b280; font-size: .78rem; }
      .copy strong { line-height: 1.45; word-break: break-word; }
      .copy p { color: #cdbd98; line-height: 1.5; word-break: break-word; }
    </style>
  </head>
  <body>
    <main>
      <section>
        <h1>${escapeHtml(run.siteLabel)} Media Report</h1>
        <p class="meta">
          Generated: ${escapeHtml(formatTimestamp(new Date().toISOString()))}<br />
          Status: ${escapeHtml(run.status)}<br />
          Assets with visuals: ${featuredAssets.length} of ${assets.length}
        </p>
      </section>
      <section>
        <h2>Featured Media</h2>
        ${
          mediaCards
            ? `<div class="gallery">${mediaCards}</div>`
            : `<p class="meta">No image or thumbnail-ready assets were available for this run.</p>`
        }
      </section>
    </main>
  </body>
</html>`;
}

function buildPagesCsv(manifest: RunManifest): string {
  const rows = manifest.pages.map((page) =>
    [
      page.id,
      page.title,
      page.url,
      page.identity?.requestedUrl ?? page.url,
      page.identity?.redirectChain.join(" -> ") ?? page.url,
      page.identity?.finalUrl ?? page.url,
      page.identity?.declaredCanonicalUrl ?? "",
      page.identity?.normalizedUrlKey ?? "",
      page.identity?.retrievedAt ?? page.extractedAt,
      page.identity?.navigationStatus ?? "",
      page.identity?.httpStatus ?? "",
      page.identity?.redirectCount ?? "",
      page.identity?.contentSha256 ?? "",
      page.identity?.normalizedTextSha256 ?? "",
      page.identity?.robotsDecision ?? "",
      page.identity?.sessionProfileId ?? "",
      page.textLength,
      page.counts.images,
      page.counts.documents,
      page.counts.audio,
      page.counts.video,
      page.summaryFilePath ?? "",
      JSON.stringify(page.enrichmentProvenance ?? []),
      page.screenshotPath ?? "",
      page.textFilePath,
      page.metadataFilePath,
      page.extractedAt,
      stringifyStructuredValue(page.structuredData?.source),
      stringifyStructuredValue(page.structuredData?.page_type),
      stringifyStructuredValue(page.structuredData?.tcdb_sid),
      stringifyStructuredValue(page.structuredData?.tcdb_cid),
      stringifyStructuredValue(page.structuredData?.sport),
      stringifyStructuredValue(page.structuredData?.brand),
      stringifyStructuredValue(page.structuredData?.manufacturer),
      stringifyStructuredValue(page.structuredData?.set_year),
      stringifyStructuredValue(page.structuredData?.set_name),
      stringifyStructuredValue(page.structuredData?.set_full_name),
      stringifyStructuredValue(page.structuredData?.total_cards),
      stringifyStructuredValue(page.structuredData?.release_date),
      stringifyStructuredValue(page.structuredData?.card_number),
      stringifyStructuredValue(page.structuredData?.player),
      stringifyStructuredValue(page.structuredData?.team),
      stringifyStructuredValue(page.structuredData?.rookie),
      stringifyStructuredValue(page.structuredData?.variation),
      stringifyStructuredValue(page.structuredData?.error_card),
      stringifyStructuredValue(page.structuredData?.insert),
      stringifyStructuredValue(page.structuredData?.autograph),
      stringifyStructuredValue(page.structuredData?.memorabilia),
      stringifyStructuredValue(page.structuredData?.parallel),
      stringifyStructuredValue(page.structuredData?.medium_price)
    ]
      .map(csvEscape)
      .join(",")
  );

  return [
    [
      "id",
      "title",
      "url",
      "requested_url",
      "redirect_chain",
      "final_url",
      "declared_canonical_url",
      "normalized_url_key",
      "retrieved_at",
      "navigation_status",
      "http_status",
      "redirect_count",
      "content_sha256",
      "normalized_text_sha256",
      "robots_decision",
      "session_profile_id",
      "text_length",
      "images_found",
      "documents_found",
      "audio_found",
      "video_found",
      "summary_file",
      "enrichment_provenance",
      "screenshot_file",
      "text_file",
      "metadata_file",
      "extracted_at",
      "source",
      "page_type",
      "tcdb_sid",
      "tcdb_cid",
      "sport",
      "brand",
      "manufacturer",
      "set_year",
      "set_name",
      "set_full_name",
      "set_total_cards",
      "set_release_date",
      "card_number",
      "player",
      "team",
      "rookie",
      "variation",
      "error_card",
      "insert",
      "autograph",
      "memorabilia",
      "parallel",
      "medium_price"
    ].join(","),
    ...rows
  ].join("\n");
}

function buildAssetsCsv(manifest: RunManifest): string {
  const rows = manifest.assets.map((asset) =>
    [
      asset.id,
      asset.type,
      asset.status,
      asset.url,
      asset.sourcePageUrl,
      asset.mimeType ?? "",
      asset.sizeBytes ?? "",
      asset.reason ?? "",
      asset.filePath ?? "",
      asset.enrichment?.transcriptPath ?? "",
      asset.enrichment?.ocrPath ?? "",
      asset.enrichment?.tagsPath ?? "",
      asset.enrichment?.thumbnailPaths?.join(" | ") ?? "",
      JSON.stringify(asset.enrichment?.provenance ?? []),
      asset.discoveredAt
    ]
      .map(csvEscape)
      .join(",")
  );

  return [
    [
      "id",
      "type",
      "status",
      "url",
      "source_page_url",
      "mime_type",
      "size_bytes",
      "reason",
      "file_path",
      "transcript_path",
      "ocr_path",
      "tags_path",
      "thumbnail_paths",
      "enrichment_provenance",
      "discovered_at"
    ].join(","),
    ...rows
  ].join("\n");
}

export async function exportRunReport(rootOutputDir: string): Promise<InternalRunReportExportResult> {
  try {
    const metadataDir = join(rootOutputDir, "metadata");
    const manifestPath = join(metadataDir, "run-manifest.json");
    const rawManifest = await readFile(manifestPath, "utf8");
    const manifest = JSON.parse(rawManifest) as RunManifest;

    await mkdir(metadataDir, { recursive: true });

    const markdownPath = join(metadataDir, "run-report.md");
    const htmlPath = join(metadataDir, "run-report.html");
    const mediaHtmlPath = join(metadataDir, "run-report-media.html");
    const pagesCsvPath = join(metadataDir, "run-pages.csv");
    const assetsCsvPath = join(metadataDir, "run-assets.csv");
    const cardsCsvPath = join(metadataDir, "run-cards.csv");
    const cardsJsonPath = join(metadataDir, "run-cards.json");

    await writeFile(markdownPath, buildMarkdownReport(manifest), "utf8");
    await writeFile(htmlPath, buildHtmlReport(manifest), "utf8");
    await writeFile(mediaHtmlPath, buildMediaHtmlReport(manifest), "utf8");
    await writeFile(pagesCsvPath, buildPagesCsv(manifest), "utf8");
    await writeFile(assetsCsvPath, buildAssetsCsv(manifest), "utf8");
    await writeFile(cardsCsvPath, buildCardsCsv(manifest), "utf8");
    await writeFile(cardsJsonPath, JSON.stringify(buildCardsExport(manifest), null, 2), "utf8");

    return {
      ok: true
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Unable to export run report."
    };
  }
}

export async function getRunReportBundle(rootOutputDir: string): Promise<RunReportBundle> {
  const metadataDir = join(rootOutputDir, "metadata");
  const fileDefinitions: Array<{ id: RunReportBundle["files"][number]["id"]; label: string; path: string }> = [
    { id: "html", label: "Overview HTML", path: join(metadataDir, "run-report.html") },
    { id: "media-html", label: "Media HTML", path: join(metadataDir, "run-report-media.html") },
    { id: "markdown", label: "Markdown", path: join(metadataDir, "run-report.md") },
    { id: "pages-csv", label: "Pages CSV", path: join(metadataDir, "run-pages.csv") },
    { id: "assets-csv", label: "Assets CSV", path: join(metadataDir, "run-assets.csv") },
    { id: "cards-csv", label: "Cards CSV", path: join(metadataDir, "run-cards.csv") },
    { id: "cards-json", label: "Cards JSON", path: join(metadataDir, "run-cards.json") }
  ];

  const files = await Promise.all(
    fileDefinitions.map(async (file) => {
      try {
        const details = await stat(file.path);
        return {
          id: file.id,
          label: file.label,
          exists: true,
          updatedAt: details.mtime.toISOString()
        };
      } catch {
        return {
          id: file.id,
          label: file.label,
          exists: false
        };
      }
    })
  );

  return { files };
}
