const { mkdir, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { startScrapeRun } = require("../dist-electron/main/services/scraper.js");

const OUTPUT_ROOT = join(process.cwd(), "qa-output");
const REPORT_ROOT = join(process.cwd(), "qa-reports");

const defaultOpenAiBudget = {
  enabled: false,
  maxOcrCallsPerRun: 0,
  maxTagCallsPerRun: 0,
  maxSummaryCallsPerRun: 0,
  maxTranscriptionsPerRun: 0,
  maxSummaryChars: 1000,
  maxImageBytesMB: 1,
  maxAudioBytesMB: 1,
  maxVideoAudioBytesMB: 1
};

const defaultEnrichment = {
  ocrImages: false,
  transcribeAudio: false,
  transcribeVideo: false,
  generateVideoThumbnails: false,
  tagImages: false,
  summarizePages: false
};

const targets = [
  {
    id: "books",
    label: "Books To Scrape",
    category: "Ecommerce-like listings",
    startUrl: "https://books.toscrape.com/catalogue/category/books/travel_2/index.html",
    maxPages: 2,
    crawlDelayMs: 900,
    paginationMode: "auto",
    waitForSelector: ".product_pod",
    contentTypes: {
      text: true,
      images: true,
      documents: false,
      audio: false,
      video: false
    },
    expectations: {
      minPages: 2,
      minSavedAssets: 10
    }
  },
  {
    id: "hacker-news",
    label: "Hacker News",
    category: "News / text-heavy feed",
    startUrl: "https://news.ycombinator.com/",
    maxPages: 2,
    crawlDelayMs: 700,
    paginationMode: "links-only",
    waitForSelector: ".athing",
    contentTypes: {
      text: true,
      images: false,
      documents: false,
      audio: false,
      video: false
    },
    expectations: {
      minPages: 2,
      minSavedAssets: 0
    }
  },
  {
    id: "freecodecamp-forum",
    label: "freeCodeCamp Forum",
    category: "Public community / forum",
    startUrl: "https://forum.freecodecamp.org/latest",
    maxPages: 1,
    crawlDelayMs: 900,
    paginationMode: "links-only",
    waitForSelector: ".topic-list",
    contentTypes: {
      text: true,
      images: true,
      documents: false,
      audio: false,
      video: false
    },
    expectations: {
      minPages: 1,
      minSavedAssets: 5
    }
  },
  {
    id: "irs-pdfs",
    label: "IRS PDF Downloads",
    category: "Document repository",
    startUrl: "https://www.irs.gov/downloads/irs-pdf",
    maxPages: 1,
    crawlDelayMs: 700,
    paginationMode: "links-only",
    waitForSelector: "body",
    contentTypes: {
      text: true,
      images: false,
      documents: true,
      audio: false,
      video: false
    },
    expectations: {
      minPages: 1,
      minSavedAssets: 10
    }
  },
  {
    id: "python-ftp",
    label: "Python Release Mirror",
    category: "Public file mirror / release archive",
    startUrl: "https://www.python.org/ftp/python/",
    maxPages: 1,
    crawlDelayMs: 700,
    paginationMode: "links-only",
    waitForSelector: "body",
    contentTypes: {
      text: true,
      images: false,
      documents: false,
      audio: false,
      video: false
    },
    expectations: {
      minPages: 1,
      minSavedAssets: 0
    }
  }
];

class MemoryRunStore {
  constructor() {
    this.runs = [];
  }

  async upsertRun(run) {
    this.runs.push({
      ...run
    });
  }
}

function timestampSlug() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function createConfig(target, saveDirectory) {
  return {
    startUrl: target.startUrl,
    allowedDomains: [],
    maxPages: target.maxPages,
    saveDirectory,
    contentTypes: target.contentTypes,
    respectRobots: true,
    avoidTrackers: true,
    captureScreenshots: true,
    browserDisplayMode: "separate-window",
    crawlDelayMs: target.crawlDelayMs,
    paginationMode: target.paginationMode,
    pageRescrapeMode: "revisit-known-pages",
    assetDeduplicationMode: "skip-same-content",
    maxScrollRounds: 3,
    maxLoadMoreClicks: 2,
    waitForSelector: target.waitForSelector,
    apiProvider: "none",
    useLocalFallbacks: false,
    enrichment: defaultEnrichment,
    openAiBudget: defaultOpenAiBudget,
    sessionProfileId: ""
  };
}

function evaluateResult(target, result) {
  const assertions = [
    {
      label: `Run completed`,
      passed: result.status === "completed"
    },
    {
      label: `Pages >= ${target.expectations.minPages}`,
      passed: result.counts.pages >= target.expectations.minPages
    },
    {
      label: `Saved assets >= ${target.expectations.minSavedAssets}`,
      passed: result.assetsSaved >= target.expectations.minSavedAssets
    }
  ];

  return {
    assertions,
    qaPassed: assertions.every((assertion) => assertion.passed)
  };
}

async function runTarget(target, saveDirectory) {
  const runStore = new MemoryRunStore();
  const startedAt = Date.now();
  const eventLog = [];
  let finalRun = null;
  let pages = 0;
  let assetsSaved = 0;
  let assetsFailed = 0;
  let assetsSkipped = 0;

  const emit = (event) => {
    if (event.type === "log") {
      eventLog.push(`[${event.level}] ${event.message}`);
    }
    if (event.type === "page-scraped") {
      pages += 1;
    }
    if (event.type === "asset-saved") {
      if (event.asset.status === "saved") {
        assetsSaved += 1;
      } else if (event.asset.status === "failed") {
        assetsFailed += 1;
      } else if (event.asset.status === "skipped") {
        assetsSkipped += 1;
      }
    }
    if (event.type === "run-complete" || event.type === "run-stopped") {
      finalRun = event.run;
    }
  };

  const control = await startScrapeRun(createConfig(target, saveDirectory), runStore, emit, {
    runIdPrefix: `qa-${target.id}`,
    runTrigger: "manual"
  });

  await control.finished;

  const storedRuns = runStore.runs;
  const lastStoredRun = storedRuns[storedRuns.length - 1] ?? finalRun;
  const durationMs = Date.now() - startedAt;
  const logTail = eventLog.slice(-12);

  const result = {
    id: target.id,
    label: target.label,
    category: target.category,
    status: lastStoredRun?.status ?? "failed",
    startedAt: new Date(startedAt).toISOString(),
    durationSeconds: Number((durationMs / 1000).toFixed(1)),
    rootOutputDir: lastStoredRun?.rootOutputDir ?? "",
    counts: lastStoredRun?.counts ?? {
      pages: pages,
      assets: assetsSaved,
      images: 0,
      documents: 0,
      audio: 0,
      video: 0
    },
    pageEvents: pages,
    assetsSaved,
    assetsFailed,
    assetsSkipped,
    errorMessage: lastStoredRun?.errorMessage,
    logTail
  };

  const evaluation = evaluateResult(target, result);
  return {
    ...result,
    assertions: evaluation.assertions,
    qaPassed: evaluation.qaPassed
  };
}

function toMarkdown(results, reportPath) {
  const lines = [
    "# Site QA Smoke Report",
    "",
    `Generated: ${new Date().toISOString()}`,
    `Report path: ${reportPath}`,
    "",
    "## Summary",
    ""
  ];

  for (const result of results) {
    lines.push(
      `- ${result.label}: ${result.qaPassed ? "qa-passed" : "qa-failed"} / ${result.status} in ${result.durationSeconds}s, pages ${result.counts.pages}, saved assets ${result.assetsSaved}`
    );
  }

  lines.push("", "## Details", "");

  for (const result of results) {
    lines.push(`### ${result.label}`);
    lines.push(`- Category: ${result.category}`);
    lines.push(`- Status: ${result.status}`);
    lines.push(`- Duration: ${result.durationSeconds}s`);
    lines.push(`- Output: ${result.rootOutputDir || "--"}`);
    lines.push(`- Counts: pages ${result.counts.pages}, assets ${result.counts.assets}, images ${result.counts.images}, documents ${result.counts.documents}, audio ${result.counts.audio}, video ${result.counts.video}`);
    lines.push(`- Asset outcomes: saved ${result.assetsSaved}, skipped ${result.assetsSkipped}, failed ${result.assetsFailed}`);
    lines.push(`- QA verdict: ${result.qaPassed ? "Passed" : "Failed"}`);
    lines.push("- Assertions:");
    for (const assertion of result.assertions) {
      lines.push(`  - ${assertion.passed ? "PASS" : "FAIL"}: ${assertion.label}`);
    }
    if (result.errorMessage) {
      lines.push(`- Error: ${result.errorMessage}`);
    }
    if (result.logTail.length > 0) {
      lines.push("- Recent log tail:");
      for (const entry of result.logTail) {
        lines.push(`  - ${entry}`);
      }
    }
    lines.push("");
  }

  return lines.join("\n");
}

async function main() {
  await mkdir(REPORT_ROOT, { recursive: true });
  await mkdir(OUTPUT_ROOT, { recursive: true });

  const requestedTargets = process.argv.slice(2).map((value) => value.trim().toLowerCase()).filter(Boolean);
  const selectedTargets =
    requestedTargets.length > 0
      ? targets.filter((target) => requestedTargets.includes(target.id.toLowerCase()))
      : targets;

  if (selectedTargets.length === 0) {
    console.error(`No matching QA targets. Available ids: ${targets.map((target) => target.id).join(", ")}`);
    process.exitCode = 1;
    return;
  }

  const suiteSlug = timestampSlug();
  const suiteOutputRoot = join(OUTPUT_ROOT, suiteSlug);
  await mkdir(suiteOutputRoot, { recursive: true });

  const results = [];
  for (const target of selectedTargets) {
    console.log(`Running QA target: ${target.label}`);
    const result = await runTarget(target, suiteOutputRoot);
    results.push(result);
    console.log(`Completed ${target.label}: ${result.status}`);
  }

  const jsonPath = join(REPORT_ROOT, `site-qa-${suiteSlug}.json`);
  const markdownPath = join(REPORT_ROOT, `site-qa-${suiteSlug}.md`);
  await writeFile(jsonPath, JSON.stringify(results, null, 2), "utf8");
  await writeFile(markdownPath, toMarkdown(results, markdownPath), "utf8");

  console.log(`JSON report: ${jsonPath}`);
  console.log(`Markdown report: ${markdownPath}`);

  const failed = results.filter((result) => !result.qaPassed);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
