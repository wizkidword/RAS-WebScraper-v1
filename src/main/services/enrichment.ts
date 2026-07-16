import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, parse } from "node:path";
import { spawn } from "node:child_process";
import type { ApiProvider, ScrapeJobConfig, ScrapedAssetRecord, ScrapedPageRecord } from "../../shared/types";
import {
  OPENAI_IMAGE_MODEL,
  OPENAI_OCR_MAX_OUTPUT_TOKENS,
  OPENAI_SUMMARY_MAX_OUTPUT_TOKENS,
  OPENAI_TAG_MAX_OUTPUT_TOKENS,
  OPENAI_TEXT_MODEL,
  OPENAI_TRANSCRIBE_MODEL
} from "../../shared/openai-costs";
import { resolveBundledResourcePath } from "../runtime-paths";

interface BudgetTracker {
  ocrCalls: number;
  tagCalls: number;
  summaryCalls: number;
  transcriptionCalls: number;
}

interface EnrichmentContext {
  config: ScrapeJobConfig;
  metadataDirectory: string;
  log: (level: "info" | "warn" | "error", message: string) => void;
  budget: BudgetTracker;
}

const OPENAI_LIMITS = {
  maxOcrCallsPerRun: 20,
  maxTagCallsPerRun: 12,
  maxSummaryCallsPerRun: 25,
  maxTranscriptionsPerRun: 10,
  maxSummaryChars: 4000,
  minImageBytes: 12 * 1024,
  maxImageBytes: 4 * 1024 * 1024,
  maxAudioBytes: 25 * 1024 * 1024,
  maxVideoAudioBytes: 40 * 1024 * 1024
} as const;

function getBudgetSettings(config: ScrapeJobConfig) {
  return {
    enabled: config.openAiBudget.enabled,
    maxOcrCallsPerRun: Math.max(0, config.openAiBudget.maxOcrCallsPerRun),
    maxTagCallsPerRun: Math.max(0, config.openAiBudget.maxTagCallsPerRun),
    maxSummaryCallsPerRun: Math.max(0, config.openAiBudget.maxSummaryCallsPerRun),
    maxTranscriptionsPerRun: Math.max(0, config.openAiBudget.maxTranscriptionsPerRun),
    maxSummaryChars: Math.max(500, config.openAiBudget.maxSummaryChars),
    maxImageBytes: Math.max(1, config.openAiBudget.maxImageBytesMB) * 1024 * 1024,
    maxAudioBytes: Math.max(1, config.openAiBudget.maxAudioBytesMB) * 1024 * 1024,
    maxVideoAudioBytes: Math.max(1, config.openAiBudget.maxVideoAudioBytesMB) * 1024 * 1024
  };
}

function getOpenAIKey(): string | null {
  const key = process.env.OPENAI_API_KEY?.trim();
  return key ? key : null;
}

function mimeFromPath(filePath: string): string {
  const extension = parse(filePath).ext.toLowerCase();
  switch (extension) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".bmp":
      return "image/bmp";
    default:
      return "application/octet-stream";
  }
}

async function runCommand(command: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code ?? -1}`));
      }
    });
  });
}

async function runPythonTool(mode: "ocr" | "transcribe" | "summarize", inputPath: string): Promise<string> {
  const scriptPath = resolveBundledResourcePath("scripts", "local_enrich.py");
  return new Promise<string>((resolve, reject) => {
    const child = spawn("python", [scriptPath, mode, inputPath], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `python exited with code ${code ?? -1}`));
        return;
      }
      try {
        const payload = JSON.parse(stdout) as { text?: string };
        resolve(payload.text?.trim() ?? "");
      } catch {
        reject(new Error("Unable to parse local enrichment output."));
      }
    });
  });
}

async function callOpenAIResponses(
  prompt: string,
  filePath: string,
  options: { model: string; maxOutputTokens: number }
): Promise<string> {
  const apiKey = getOpenAIKey();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not configured.");
  }

  const bytes = await readFile(filePath);
  const imageDataUrl = `data:${mimeFromPath(filePath)};base64,${bytes.toString("base64")}`;
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: options.model,
      max_output_tokens: options.maxOutputTokens,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            { type: "input_image", image_url: imageDataUrl }
          ]
        }
      ]
    })
  });

  if (!response.ok) {
    throw new Error(`OpenAI responses failed with HTTP ${response.status}`);
  }

  const payload = (await response.json()) as { output_text?: string };
  return payload.output_text?.trim() ?? "";
}

async function callOpenAIText(input: string, options: { model: string; maxOutputTokens: number }): Promise<string> {
  const apiKey = getOpenAIKey();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not configured.");
  }

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: options.model,
      max_output_tokens: options.maxOutputTokens,
      input
    })
  });

  if (!response.ok) {
    throw new Error(`OpenAI responses failed with HTTP ${response.status}`);
  }

  const payload = (await response.json()) as { output_text?: string };
  return payload.output_text?.trim() ?? "";
}

async function callOpenAITranscription(filePath: string): Promise<string> {
  const apiKey = getOpenAIKey();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not configured.");
  }

  const audio = await readFile(filePath);
  const form = new FormData();
  form.append("model", OPENAI_TRANSCRIBE_MODEL);
  form.append("file", new Blob([audio]), basename(filePath));

  const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`
    },
    body: form
  });

  if (!response.ok) {
    throw new Error(`OpenAI transcription failed with HTTP ${response.status}`);
  }

  const payload = (await response.json()) as { text?: string };
  return payload.text?.trim() ?? "";
}

async function writeTextArtifact(targetPath: string, contents: string): Promise<string | undefined> {
  const trimmed = contents.trim();
  if (!trimmed) {
    return undefined;
  }
  await writeFile(targetPath, trimmed, "utf8");
  return targetPath;
}

async function buildVideoThumbnail(asset: ScrapedAssetRecord, context: EnrichmentContext): Promise<string[] | undefined> {
  if (!asset.filePath) {
    return undefined;
  }
  const targetPath = join(context.metadataDirectory, `${parse(asset.filePath).name}-thumb.jpg`);
  await runCommand("ffmpeg", ["-y", "-i", asset.filePath, "-vf", "thumbnail,scale=1280:-1", "-frames:v", "1", targetPath]);
  return [targetPath];
}

async function extractVideoAudio(videoPath: string, metadataDirectory: string): Promise<string> {
  const targetPath = join(metadataDirectory, `${parse(videoPath).name}-audio.mp3`);
  await runCommand("ffmpeg", ["-y", "-i", videoPath, "-vn", "-acodec", "libmp3lame", targetPath]);
  return targetPath;
}

async function shouldUseOpenAIForImage(
  context: EnrichmentContext,
  filePath: string,
  kind: "ocr" | "tag"
): Promise<boolean> {
  const budget = getBudgetSettings(context.config);
  if (!budget.enabled) {
    return true;
  }
  const fileStats = await stat(filePath);
  if (fileStats.size < OPENAI_LIMITS.minImageBytes) {
    context.log("info", `Skipped OpenAI ${kind} for tiny image (${Math.round(fileStats.size / 1024)} KB).`);
    return false;
  }
  if (fileStats.size > budget.maxImageBytes) {
    context.log("info", `Skipped OpenAI ${kind} for large image (${Math.round(fileStats.size / 1024)} KB).`);
    return false;
  }
  if (kind === "ocr" && context.budget.ocrCalls >= budget.maxOcrCallsPerRun) {
    context.log("info", "Reached OpenAI OCR budget for this run.");
    return false;
  }
  if (kind === "tag" && context.budget.tagCalls >= budget.maxTagCallsPerRun) {
    context.log("info", "Reached OpenAI image-tagging budget for this run.");
    return false;
  }
  return true;
}

async function shouldUseOpenAIForTranscription(
  context: EnrichmentContext,
  filePath: string,
  limitBytes: number
): Promise<boolean> {
  const budget = getBudgetSettings(context.config);
  if (!budget.enabled) {
    return true;
  }
  const fileStats = await stat(filePath);
  if (fileStats.size > limitBytes) {
    context.log("info", `Skipped OpenAI transcription for large media file (${Math.round(fileStats.size / 1024 / 1024)} MB).`);
    return false;
  }
  if (context.budget.transcriptionCalls >= budget.maxTranscriptionsPerRun) {
    context.log("info", "Reached OpenAI transcription budget for this run.");
    return false;
  }
  return true;
}

function shouldUseOpenAIForSummary(context: EnrichmentContext, rawText: string): boolean {
  const budget = getBudgetSettings(context.config);
  if (!budget.enabled) {
    return true;
  }
  if (rawText.trim().length < 400) {
    context.log("info", "Skipped OpenAI summary for very short page.");
    return false;
  }
  if (context.budget.summaryCalls >= budget.maxSummaryCallsPerRun) {
    context.log("info", "Reached OpenAI page-summary budget for this run.");
    return false;
  }
  return true;
}

async function performImageOcr(provider: ApiProvider, context: EnrichmentContext, filePath: string): Promise<string> {
  if (provider === "openai") {
    if (!(await shouldUseOpenAIForImage(context, filePath, "ocr"))) {
      throw new Error("OpenAI OCR budget or size guard blocked this image.");
    }
    context.budget.ocrCalls += 1;
    return callOpenAIResponses("Return only the readable text from this image.", filePath, {
      model: OPENAI_IMAGE_MODEL,
      maxOutputTokens: OPENAI_OCR_MAX_OUTPUT_TOKENS
    });
  }
  if (provider === "local") {
    return runPythonTool("ocr", filePath);
  }
  throw new Error("No OCR provider selected.");
}

async function performImageTagging(provider: ApiProvider, context: EnrichmentContext, filePath: string): Promise<string> {
  if (provider === "openai") {
    if (!(await shouldUseOpenAIForImage(context, filePath, "tag"))) {
      throw new Error("OpenAI tagging budget or size guard blocked this image.");
    }
    context.budget.tagCalls += 1;
    return callOpenAIResponses(
      "Give one short caption, then five comma-separated tags. Keep it concise.",
      filePath,
      { model: OPENAI_IMAGE_MODEL, maxOutputTokens: OPENAI_TAG_MAX_OUTPUT_TOKENS }
    );
  }
  throw new Error("Image tagging currently requires the OpenAI provider.");
}

async function performTranscription(
  provider: ApiProvider,
  context: EnrichmentContext,
  filePath: string,
  limitBytes: number
): Promise<string> {
  if (provider === "openai") {
    if (!(await shouldUseOpenAIForTranscription(context, filePath, limitBytes))) {
      throw new Error("OpenAI transcription budget or size guard blocked this media file.");
    }
    context.budget.transcriptionCalls += 1;
    return callOpenAITranscription(filePath);
  }
  if (provider === "local") {
    return runPythonTool("transcribe", filePath);
  }
  throw new Error("No transcription provider selected.");
}

async function performPageSummary(provider: ApiProvider, context: EnrichmentContext, textFilePath: string): Promise<string> {
  const rawText = await readFile(textFilePath, "utf8");
  const budget = getBudgetSettings(context.config);
  if (provider === "openai") {
    if (!shouldUseOpenAIForSummary(context, rawText)) {
      throw new Error("OpenAI summary budget or size guard blocked this page.");
    }
    context.budget.summaryCalls += 1;
    return callOpenAIText(
      `Summarize this page in up to 4 bullet points focused only on useful information.\n\n${rawText.slice(0, budget.maxSummaryChars)}`,
      {
        model: OPENAI_TEXT_MODEL,
        maxOutputTokens: OPENAI_SUMMARY_MAX_OUTPUT_TOKENS
      }
    );
  }
  if (provider === "local") {
    return runPythonTool("summarize", textFilePath);
  }
  throw new Error("No page-summary provider selected.");
}

async function withLocalFallback<T>(
  context: EnrichmentContext,
  primary: () => Promise<T>,
  fallback: () => Promise<T>
): Promise<T> {
  try {
    return await primary();
  } catch (error) {
    if (!context.config.useLocalFallbacks || context.config.apiProvider === "local") {
      throw error;
    }
    context.log("warn", `Primary enrichment failed, using local fallback: ${error instanceof Error ? error.message : "unknown error"}`);
    return fallback();
  }
}

export function createEnrichmentBudget(): BudgetTracker {
  return {
    ocrCalls: 0,
    tagCalls: 0,
    summaryCalls: 0,
    transcriptionCalls: 0
  };
}

export async function enrichAsset(asset: ScrapedAssetRecord, context: EnrichmentContext): Promise<ScrapedAssetRecord> {
  if (asset.status !== "saved" || !asset.filePath) {
    return asset;
  }

  const enrichment = { ...(asset.enrichment ?? {}) };
  const tasks: Promise<void>[] = [];
  const provider = context.config.apiProvider;
  const selection = context.config.enrichment;

  if (asset.type === "images" && selection.ocrImages) {
    tasks.push(
      (async () => {
        try {
          const ocrText = await withLocalFallback(
            context,
            () => performImageOcr(provider, context, asset.filePath!),
            () => performImageOcr("local", context, asset.filePath!)
          );
          enrichment.ocrPath = await writeTextArtifact(join(context.metadataDirectory, `${parse(asset.filePath!).name}-ocr.txt`), ocrText);
        } catch (error) {
          context.log("warn", `Image OCR skipped for ${asset.url}: ${error instanceof Error ? error.message : "unknown error"}`);
        }
      })()
    );
  }

  if (asset.type === "images" && selection.tagImages) {
    tasks.push(
      (async () => {
        try {
          const tags = await performImageTagging(provider, context, asset.filePath!);
          enrichment.tagsPath = await writeTextArtifact(join(context.metadataDirectory, `${parse(asset.filePath!).name}-tags.md`), tags);
          asset.enrichmentProvider = "openai";
        } catch (error) {
          context.log("warn", `Image tagging skipped for ${asset.url}: ${error instanceof Error ? error.message : "unknown error"}`);
        }
      })()
    );
  }

  if (asset.type === "audio" && selection.transcribeAudio) {
    tasks.push(
      (async () => {
        try {
          const transcript = await withLocalFallback(
            context,
            () => performTranscription(provider, context, asset.filePath!, getBudgetSettings(context.config).maxAudioBytes),
            () => performTranscription("local", context, asset.filePath!, getBudgetSettings(context.config).maxAudioBytes)
          );
          enrichment.transcriptPath = await writeTextArtifact(join(context.metadataDirectory, `${parse(asset.filePath!).name}-transcript.txt`), transcript);
          asset.enrichmentProvider = provider === "openai" ? "openai" : "local";
        } catch (error) {
          context.log("warn", `Audio transcription skipped for ${asset.url}: ${error instanceof Error ? error.message : "unknown error"}`);
        }
      })()
    );
  }

  if (asset.type === "video" && selection.generateVideoThumbnails) {
    tasks.push(
      (async () => {
        try {
          enrichment.thumbnailPaths = await buildVideoThumbnail(asset, context);
        } catch (error) {
          context.log("warn", `Video thumbnail generation skipped for ${asset.url}: ${error instanceof Error ? error.message : "unknown error"}`);
        }
      })()
    );
  }

  if (asset.type === "video" && selection.transcribeVideo) {
    tasks.push(
      (async () => {
        try {
          const extractedAudioPath = await extractVideoAudio(asset.filePath!, context.metadataDirectory);
          const transcript = await withLocalFallback(
            context,
            () => performTranscription(provider, context, extractedAudioPath, getBudgetSettings(context.config).maxVideoAudioBytes),
            () => performTranscription("local", context, extractedAudioPath, getBudgetSettings(context.config).maxVideoAudioBytes)
          );
          enrichment.transcriptPath = await writeTextArtifact(join(context.metadataDirectory, `${parse(asset.filePath!).name}-transcript.txt`), transcript);
          asset.enrichmentProvider = provider === "openai" ? "openai" : "local";
        } catch (error) {
          context.log("warn", `Video transcription skipped for ${asset.url}: ${error instanceof Error ? error.message : "unknown error"}`);
        }
      })()
    );
  }

  await Promise.all(tasks);
  return {
    ...asset,
    enrichment
  };
}

export async function enrichPage(page: ScrapedPageRecord, context: EnrichmentContext): Promise<ScrapedPageRecord> {
  if (!context.config.enrichment.summarizePages) {
    return page;
  }

  try {
    const summary = await withLocalFallback(
      context,
      () => performPageSummary(context.config.apiProvider, context, page.textFilePath),
      () => performPageSummary("local", context, page.textFilePath)
    );
    const summaryPath = await writeTextArtifact(join(context.metadataDirectory, `${parse(page.textFilePath).name}-summary.md`), summary);
    return {
      ...page,
      summaryFilePath: summaryPath
    };
  } catch (error) {
    context.log("warn", `Page summarization skipped for ${page.url}: ${error instanceof Error ? error.message : "unknown error"}`);
    return page;
  }
}
