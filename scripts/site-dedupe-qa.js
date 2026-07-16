const { mkdir, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { startScrapeRun } = require("../dist-electron/main/services/scraper.js");

const OUTPUT_ROOT = join(process.cwd(), "qa-output");
const REPORT_ROOT = join(process.cwd(), "qa-reports");

const target = {
  id: "books-dedupe",
  label: "Books To Scrape Dedupe Probe",
  startUrl: "https://books.toscrape.com/catalogue/category/books/travel_2/index.html",
  waitForSelector: ".product_pod"
};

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

class MemoryRunStore {
  constructor() {
    this.runs = [];
  }

  async upsertRun(run) {
    this.runs.push({ ...run });
  }
}

function timestampSlug() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function buildConfig(saveDirectory, mode) {
  return {
    startUrl: target.startUrl,
    allowedDomains: [],
    maxPages: 2,
    saveDirectory,
    contentTypes: {
      text: true,
      images: true,
      documents: false,
      audio: false,
      video: false
    },
    respectRobots: true,
    avoidTrackers: true,
    captureScreenshots: true,
    browserDisplayMode: "separate-window",
    crawlDelayMs: 900,
    paginationMode: "auto",
    pageRescrapeMode: mode === "second" ? "skip-known-pages" : "revisit-known-pages",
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

async function runPass(saveDirectory, mode) {
  const runStore = new MemoryRunStore();
  const startedAt = Date.now();
  let finalRun = null;
  let pageEvents = 0;
  let assetsSaved = 0;
  let assetsSkipped = 0;
  let assetsFailed = 0;

  const emit = (event) => {
    if (event.type === "page-scraped") {
      pageEvents += 1;
    }
    if (event.type === "asset-saved") {
      if (event.asset.status === "saved") {
        assetsSaved += 1;
      } else if (event.asset.status === "skipped") {
        assetsSkipped += 1;
      } else if (event.asset.status === "failed") {
        assetsFailed += 1;
      }
    }
    if (event.type === "run-complete" || event.type === "run-stopped") {
      finalRun = event.run;
    }
  };

  const control = await startScrapeRun(buildConfig(saveDirectory, mode), runStore, emit, {
    runIdPrefix: `qa-${mode}`,
    runTrigger: "manual"
  });
  await control.finished;

  const stored = runStore.runs[runStore.runs.length - 1] ?? finalRun;
  return {
    mode,
    durationSeconds: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
    status: stored?.status ?? "failed",
    rootOutputDir: stored?.rootOutputDir ?? "",
    counts: stored?.counts ?? {
      pages: pageEvents,
      assets: assetsSaved,
      images: 0,
      documents: 0,
      audio: 0,
      video: 0
    },
    pageEvents,
    assetsSaved,
    assetsSkipped,
    assetsFailed,
    errorMessage: stored?.errorMessage
  };
}

function evaluate(firstRun, secondRun) {
  const assertions = [
    { label: "First pass completed", passed: firstRun.status === "completed" },
    { label: "First pass saved at least 10 assets", passed: firstRun.assetsSaved >= 10 },
    { label: "Second pass completed", passed: secondRun.status === "completed" },
    { label: "Second pass skipped known assets", passed: secondRun.assetsSkipped >= 10 },
    { label: "Second pass did not save more than 2 assets", passed: secondRun.assetsSaved <= 2 },
    { label: "Second pass did not revisit more pages than the first", passed: secondRun.counts.pages <= firstRun.counts.pages }
  ];

  return {
    assertions,
    passed: assertions.every((assertion) => assertion.passed)
  };
}

function toMarkdown(reportPath, saveDirectory, firstRun, secondRun, evaluation) {
  const lines = [
    "# Dedupe QA Report",
    "",
    `Generated: ${new Date().toISOString()}`,
    `Report path: ${reportPath}`,
    `Suite output root: ${saveDirectory}`,
    "",
    "## Passes",
    "",
    `- First pass: ${firstRun.status}, ${firstRun.durationSeconds}s, pages ${firstRun.counts.pages}, saved ${firstRun.assetsSaved}, skipped ${firstRun.assetsSkipped}`,
    `- Second pass: ${secondRun.status}, ${secondRun.durationSeconds}s, pages ${secondRun.counts.pages}, saved ${secondRun.assetsSaved}, skipped ${secondRun.assetsSkipped}`,
    "",
    "## Assertions",
    ""
  ];

  for (const assertion of evaluation.assertions) {
    lines.push(`- ${assertion.passed ? "PASS" : "FAIL"}: ${assertion.label}`);
  }

  return lines.join("\n");
}

async function main() {
  await mkdir(OUTPUT_ROOT, { recursive: true });
  await mkdir(REPORT_ROOT, { recursive: true });

  const suiteSlug = `dedupe-${timestampSlug()}`;
  const suiteOutputRoot = join(OUTPUT_ROOT, suiteSlug);
  await mkdir(suiteOutputRoot, { recursive: true });

  console.log("Running dedupe QA first pass...");
  const firstRun = await runPass(suiteOutputRoot, "first");
  console.log("Running dedupe QA second pass...");
  const secondRun = await runPass(suiteOutputRoot, "second");

  const evaluation = evaluate(firstRun, secondRun);
  const report = {
    target,
    suiteOutputRoot,
    firstRun,
    secondRun,
    evaluation
  };

  const jsonPath = join(REPORT_ROOT, `${suiteSlug}.json`);
  const markdownPath = join(REPORT_ROOT, `${suiteSlug}.md`);
  await writeFile(jsonPath, JSON.stringify(report, null, 2), "utf8");
  await writeFile(markdownPath, toMarkdown(markdownPath, suiteOutputRoot, firstRun, secondRun, evaluation), "utf8");

  console.log(`JSON report: ${jsonPath}`);
  console.log(`Markdown report: ${markdownPath}`);

  if (!evaluation.passed) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
