import { createHash, randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { createReadStream } from "node:fs";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, parse } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import type {
  ApiProvider,
  EnrichmentOperation as ProvenanceOperation,
  EnrichmentProvenance,
  EnrichmentUsage,
  ScrapeJobConfig,
  ScrapedAssetRecord,
  ScrapedPageRecord
} from "../../shared/types";
import {
  OPENAI_COST_ASSUMPTIONS,
  OPENAI_IMAGE_MODEL,
  OPENAI_OCR_MAX_OUTPUT_TOKENS,
  OPENAI_SUMMARY_MAX_OUTPUT_TOKENS,
  OPENAI_TAG_MAX_OUTPUT_TOKENS,
  OPENAI_TEXT_MODEL,
  OPENAI_TRANSCRIBE_MODEL,
  OPENAI_PRICING,
  getOpenAiPricingStatus
} from "../../shared/openai-costs";
import {
  assertBase64RequestSize,
  assertMultipartRequestSize,
  assertRequestBodySize,
  readBoundedJsonResponse,
  withEnrichmentRequestTimeout
} from "./enrichment-io";
import { resolveRunLimits } from "./run-limits";
import { ENRICHMENT_SAFETY_LIMITS, resolveEnrichmentLimits, type EnrichmentOperation } from "./enrichment-limits";
import { LocalEnrichmentWorker, type LocalEnrichmentMode, type LocalEnrichmentResult } from "./local-enrichment-worker";
import {
  buildCompletedEnrichmentProvenance,
  buildFailedEnrichmentProvenance,
  type CompletedEnrichmentDetails
} from "./enrichment-provenance";
import { cloudEnrichmentPermission, redactTextForCloudEnrichment } from "../../shared/cloud-enrichment-privacy";
import type { ChildProcessControl } from "./run-coordinator";

interface BudgetTracker {
  totalCalls: number;
  ocrCalls: number;
  tagCalls: number;
  summaryCalls: number;
  transcriptionCalls: number;
  openAiOcrCalls: number;
  openAiTagCalls: number;
  openAiSummaryCalls: number;
  openAiTranscriptionCalls: number;
}

interface EnrichmentContext {
  config: ScrapeJobConfig;
  metadataDirectory: string;
  log: (level: "info" | "warn" | "error", message: string) => void;
  budget: BudgetTracker;
  abortSignal?: AbortSignal;
  runDeadlineMs?: number;
  onChildProcessCreated?: (childProcess: ChildProcessControl) => void;
}

const localEnrichmentWorker = new LocalEnrichmentWorker();

interface OpenAIResult {
  text: string;
  usage?: EnrichmentUsage;
}

interface EnrichmentExecution extends CompletedEnrichmentDetails {
  text: string;
}

interface EnrichmentAttempt {
  execution: EnrichmentExecution;
  fallbackReason?: string;
}

interface TrackedEnrichmentAttempt {
  execution?: EnrichmentExecution;
  provenance: EnrichmentProvenance;
}

class EnrichmentAttemptError extends Error {
  constructor(message: string, readonly fallbackReason?: string) {
    super(message);
  }
}

export async function shutdownLocalEnrichmentWorker(): Promise<void> {
  await localEnrichmentWorker.shutdown();
}

function getOpenAIKey(): string | null {
  const key = process.env.OPENAI_API_KEY?.trim();
  return key ? key : null;
}

function cancellationError(): Error {
  return new Error("The scrape run was cancelled.");
}

function nowIso(): string {
  return new Date().toISOString();
}

function safeErrorMessage(error: unknown, config: ScrapeJobConfig): string {
  const message = error instanceof Error ? error.message : "Unknown enrichment error";
  return redactTextForCloudEnrichment(message, config.cloudEnrichment).replace(/[\r\n]+/g, " ").slice(0, 500);
}

function assertCloudEnrichmentAllowed(context: EnrichmentContext, sourceUrl: string): void {
  const permission = cloudEnrichmentPermission(context.config.cloudEnrichment, sourceUrl);
  if (!permission.allowed) {
    throw new Error(permission.reason);
  }
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk: Buffer) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolve(hash.digest("hex")));
  });
}

function roundedUsd(value: number | undefined): number | undefined {
  return value == null || !Number.isFinite(value) ? undefined : Math.round(value * 100_000_000) / 100_000_000;
}

function tokenCost(usage: EnrichmentUsage | undefined, inputUsdPerMillion: number, outputUsdPerMillion: number): number | undefined {
  if (usage?.inputTokens == null || usage.outputTokens == null) {
    return undefined;
  }
  return roundedUsd((usage.inputTokens * inputUsdPerMillion + usage.outputTokens * outputUsdPerMillion) / 1_000_000);
}

function normalizeUsage(value: unknown): EnrichmentUsage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const source = value as Record<string, unknown>;
  const numberValue = (key: string): number | undefined =>
    typeof source[key] === "number" && Number.isFinite(source[key]) && source[key] >= 0 ? source[key] : undefined;
  const inputTokens = numberValue("input_tokens");
  const outputTokens = numberValue("output_tokens");
  const totalTokens = numberValue("total_tokens");
  return inputTokens == null && outputTokens == null && totalTokens == null ? undefined : { inputTokens, outputTokens, totalTokens };
}

function imageEstimatedCost(kind: "ocr" | "tag"): number {
  const inputTokens = OPENAI_COST_ASSUMPTIONS.imageInputTokensHigh + (kind === "ocr" ? OPENAI_COST_ASSUMPTIONS.imageOcrPromptTokens : OPENAI_COST_ASSUMPTIONS.imageTagPromptTokens);
  const outputTokens = kind === "ocr" ? OPENAI_OCR_MAX_OUTPUT_TOKENS : OPENAI_TAG_MAX_OUTPUT_TOKENS;
  return roundedUsd((inputTokens * OPENAI_PRICING.image.inputUsdPer1MTokens + outputTokens * OPENAI_PRICING.image.outputUsdPer1MTokens) / 1_000_000) ?? 0;
}

function summaryEstimatedCost(inputChars: number): number {
  const inputTokens = Math.ceil(inputChars / OPENAI_COST_ASSUMPTIONS.summaryInputCharsPerTokenHigh);
  return roundedUsd((inputTokens * OPENAI_PRICING.text.inputUsdPer1MTokens + OPENAI_SUMMARY_MAX_OUTPUT_TOKENS * OPENAI_PRICING.text.outputUsdPer1MTokens) / 1_000_000) ?? 0;
}

function transcriptionEstimatedCost(inputBytes: number): number {
  const megabytes = inputBytes / (1024 * 1024);
  return roundedUsd(megabytes * OPENAI_COST_ASSUMPTIONS.transcriptionMinutesPerMbHigh * OPENAI_PRICING.transcription.approxUsdPerMinute) ?? 0;
}

function openAiPricingDetails(
  estimatedCostUsd: number,
  actualCostUsd: number | undefined
): Pick<
  CompletedEnrichmentDetails,
  "estimatedCostUsd" | "actualCostUsd" | "pricingStatus" | "pricingVerifiedOn" | "pricingAgeDays"
> {
  const pricing = getOpenAiPricingStatus();
  return {
    estimatedCostUsd: pricing.status === "unavailable" ? undefined : estimatedCostUsd,
    actualCostUsd: pricing.status === "unavailable" ? undefined : actualCostUsd,
    pricingStatus: pricing.status,
    pricingVerifiedOn: pricing.verifiedOn,
    pricingAgeDays: pricing.ageDays
  };
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw cancellationError();
  }
}

function isCancellationError(error: unknown): boolean {
  return error instanceof Error && /cancelled|aborted/i.test(error.message);
}

function remainingEnrichmentDurationMs(context: EnrichmentContext): number {
  const remainingMs = context.runDeadlineMs == null
    ? resolveRunLimits(context.config).maxRunDurationMs
    : context.runDeadlineMs - Date.now();
  if (remainingMs <= 0) {
    throw new Error("The run-duration safety limit was reached before enrichment could continue.");
  }
  return remainingMs;
}

const operationCounters: Record<EnrichmentOperation, keyof Pick<BudgetTracker, "ocrCalls" | "tagCalls" | "summaryCalls" | "transcriptionCalls">> = {
  ocr: "ocrCalls",
  tag: "tagCalls",
  summary: "summaryCalls",
  transcription: "transcriptionCalls"
};

const openAiOperationCounters: Record<EnrichmentOperation, keyof Pick<BudgetTracker, "openAiOcrCalls" | "openAiTagCalls" | "openAiSummaryCalls" | "openAiTranscriptionCalls">> = {
  ocr: "openAiOcrCalls",
  tag: "openAiTagCalls",
  summary: "openAiSummaryCalls",
  transcription: "openAiTranscriptionCalls"
};

function reserveEnrichmentCall(context: EnrichmentContext, operation: EnrichmentOperation, provider: ApiProvider): void {
  const limits = resolveEnrichmentLimits(context.config);
  if (context.budget.totalCalls >= limits.maxTotalCalls) {
    throw new Error("The enrichment safety call limit was reached for this run.");
  }
  const operationCounter = operationCounters[operation];
  if (context.budget[operationCounter] >= limits.operationCalls[operation]) {
    throw new Error(`The ${operation} safety call limit was reached for this run.`);
  }
  if (provider === "openai") {
    const openAiCounter = openAiOperationCounters[operation];
    if (context.budget[openAiCounter] >= limits.openAiOperationCalls[operation]) {
      throw new Error(`The OpenAI ${operation} spending cap was reached for this run.`);
    }
    context.budget[openAiCounter] += 1;
  }
  context.budget.totalCalls += 1;
  context.budget[operationCounter] += 1;
}

async function ensureInputSize(
  context: EnrichmentContext,
  filePath: string,
  maximumBytes: number,
  label: string
): Promise<number> {
  const fileStats = await stat(filePath);
  if (fileStats.size > maximumBytes) {
    throw new Error(`${label} input exceeds the ${Math.ceil(maximumBytes / (1024 * 1024))} MB safety limit.`);
  }
  return fileStats.size;
}

export async function terminateProcessTree(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.killed) {
    return;
  }

  if (process.platform !== "win32") {
    child.kill("SIGTERM");
    return;
  }

  await new Promise<void>((resolve) => {
    const taskkill = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true
    });
    const finish = () => {
      child.kill();
      resolve();
    };
    taskkill.once("error", finish);
    taskkill.once("exit", finish);
  });
}

function bindChildToCancellation(child: ChildProcess, context: EnrichmentContext): () => void {
  const control: ChildProcessControl = { terminate: () => terminateProcessTree(child) };
  context.onChildProcessCreated?.(control);
  const onAbort = () => {
    void control.terminate();
  };
  context.abortSignal?.addEventListener("abort", onAbort, { once: true });
  return () => context.abortSignal?.removeEventListener("abort", onAbort);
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

async function runCommand(command: string, args: string[], context: EnrichmentContext): Promise<void> {
  throwIfCancelled(context.abortSignal);
  const maxRuntimeMs = Math.min(resolveRunLimits(context.config).maxChildProcessRuntimeMs, remainingEnrichmentDurationMs(context));
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", windowsHide: true });
    const unbind = bindChildToCancellation(child, context);
    const timeout = setTimeout(() => {
      void terminateProcessTree(child);
      reject(new Error(`${command} exceeded the child-process runtime limit.`));
    }, maxRuntimeMs);
    const finish = () => {
      clearTimeout(timeout);
      unbind();
    };
    child.on("error", (error) => {
      finish();
      reject(context.abortSignal?.aborted ? cancellationError() : error);
    });
    child.on("exit", (code) => {
      finish();
      if (context.abortSignal?.aborted) {
        reject(cancellationError());
        return;
      }
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code ?? -1}`));
      }
    });
  });
}

async function runLocalEnrichment(mode: LocalEnrichmentMode, inputPath: string, context: EnrichmentContext): Promise<LocalEnrichmentResult> {
  throwIfCancelled(context.abortSignal);
  const limits = resolveRunLimits(context.config);
  return localEnrichmentWorker.execute(mode, inputPath, {
    abortSignal: context.abortSignal,
    timeoutMs: Math.min(limits.maxChildProcessRuntimeMs, remainingEnrichmentDurationMs(context)),
    maxOutputBytes: limits.maxChildProcessOutputBytes
  });
}

function localExecution(result: LocalEnrichmentResult): EnrichmentExecution {
  return {
    text: result.text,
    actualProvider: "local",
    tool: result.tool,
    toolVersion: result.toolVersion,
    model: result.model,
    estimatedCostUsd: 0,
    actualCostUsd: 0
  };
}

async function callOpenAIResponses(
  prompt: string,
  filePath: string,
  options: { model: string; maxOutputTokens: number },
  context: EnrichmentContext,
  maximumInputBytes: number
): Promise<OpenAIResult> {
  const apiKey = getOpenAIKey();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not configured.");
  }

  const fileStats = await stat(filePath);
  if (fileStats.size > maximumInputBytes) {
    throw new Error("OpenAI image input exceeds the configured safety limit.");
  }
  const runLimits = resolveRunLimits(context.config);
  assertBase64RequestSize(fileStats.size, runLimits.maxEnrichmentRequestBytes, "OpenAI image");
  const bytes = await readFile(filePath);
  if (bytes.byteLength > maximumInputBytes) {
    throw new Error("OpenAI image input exceeds the configured safety limit.");
  }
  const imageDataUrl = `data:${mimeFromPath(filePath)};base64,${bytes.toString("base64")}`;
  const requestBody = JSON.stringify({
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
  });
  assertRequestBodySize(requestBody, runLimits.maxEnrichmentRequestBytes, "OpenAI image");

  const payload = await withEnrichmentRequestTimeout(
    context.abortSignal,
    Math.min(runLimits.maxEnrichmentRequestDurationMs, remainingEnrichmentDurationMs(context)),
    async (signal) => {
      const response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`
        },
        body: requestBody,
        signal
      });
      if (!response.ok) {
        throw new Error(`OpenAI responses failed with HTTP ${response.status}`);
      }
      return readBoundedJsonResponse<{ output_text?: string; usage?: unknown }>(response, runLimits.maxEnrichmentResponseBytes, "OpenAI responses");
    }
  );
  return { text: payload.output_text?.trim() ?? "", usage: normalizeUsage(payload.usage) };
}

async function callOpenAIText(input: string, options: { model: string; maxOutputTokens: number }, context: EnrichmentContext): Promise<OpenAIResult> {
  const apiKey = getOpenAIKey();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not configured.");
  }

  const requestBody = JSON.stringify({
    model: options.model,
    max_output_tokens: options.maxOutputTokens,
    input
  });
  const runLimits = resolveRunLimits(context.config);
  assertRequestBodySize(requestBody, runLimits.maxEnrichmentRequestBytes, "OpenAI summary");

  const payload = await withEnrichmentRequestTimeout(
    context.abortSignal,
    Math.min(runLimits.maxEnrichmentRequestDurationMs, remainingEnrichmentDurationMs(context)),
    async (signal) => {
      const response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`
        },
        body: requestBody,
        signal
      });
      if (!response.ok) {
        throw new Error(`OpenAI responses failed with HTTP ${response.status}`);
      }
      return readBoundedJsonResponse<{ output_text?: string; usage?: unknown }>(response, runLimits.maxEnrichmentResponseBytes, "OpenAI responses");
    }
  );
  return { text: payload.output_text?.trim() ?? "", usage: normalizeUsage(payload.usage) };
}

async function callOpenAITranscription(
  filePath: string,
  context: EnrichmentContext,
  maximumInputBytes: number
): Promise<OpenAIResult> {
  const apiKey = getOpenAIKey();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not configured.");
  }

  const fileStats = await stat(filePath);
  if (fileStats.size > maximumInputBytes) {
    throw new Error("OpenAI transcription input exceeds the configured safety limit.");
  }
  const runLimits = resolveRunLimits(context.config);
  const uploadFilename = "enrichment-audio";
  assertMultipartRequestSize(fileStats.size, uploadFilename, runLimits.maxEnrichmentRequestBytes, "OpenAI transcription");
  const audio = await openAsBlob(filePath);
  const form = new FormData();
  form.append("model", OPENAI_TRANSCRIBE_MODEL);
  form.append("file", audio, uploadFilename);

  const payload = await withEnrichmentRequestTimeout(
    context.abortSignal,
    Math.min(runLimits.maxEnrichmentRequestDurationMs, remainingEnrichmentDurationMs(context)),
    async (signal) => {
      const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        credentials: "omit",
        headers: {
          Authorization: `Bearer ${apiKey}`
        },
        body: form,
        signal
      });
      if (!response.ok) {
        throw new Error(`OpenAI transcription failed with HTTP ${response.status}`);
      }
      return readBoundedJsonResponse<{ text?: string; usage?: unknown }>(response, runLimits.maxEnrichmentResponseBytes, "OpenAI transcription");
    }
  );
  return { text: payload.text?.trim() ?? "", usage: normalizeUsage(payload.usage) };
}

async function writeTextArtifact(
  targetPath: string,
  contents: string,
  context: EnrichmentContext
): Promise<string | undefined> {
  const trimmed = contents.trim();
  if (!trimmed) {
    return undefined;
  }
  throwIfCancelled(context.abortSignal);
  const temporaryPath = `${targetPath}.partial-${randomUUID()}`;
  try {
    await writeFile(temporaryPath, trimmed, "utf8");
    throwIfCancelled(context.abortSignal);
    await rename(temporaryPath, targetPath);
    return targetPath;
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

async function buildVideoThumbnail(asset: ScrapedAssetRecord, context: EnrichmentContext): Promise<string[] | undefined> {
  if (!asset.filePath) {
    return undefined;
  }
  await ensureInputSize(
    context,
    asset.filePath,
    resolveEnrichmentLimits(context.config).maxVideoInputBytes,
    "Video thumbnail"
  );
  const targetPath = join(context.metadataDirectory, `${parse(asset.filePath).name}-thumb.jpg`);
  try {
    await runCommand(
      "ffmpeg",
      ["-y", "-i", asset.filePath, "-vf", "thumbnail,scale=1280:-1", "-frames:v", "1", targetPath],
      context
    );
    throwIfCancelled(context.abortSignal);
    return [targetPath];
  } catch (error) {
    await rm(targetPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function extractVideoAudio(videoPath: string, context: EnrichmentContext): Promise<string> {
  await ensureInputSize(
    context,
    videoPath,
    resolveEnrichmentLimits(context.config).maxVideoInputBytes,
    "Video transcription"
  );
  const targetPath = join(context.metadataDirectory, `${parse(videoPath).name}-audio.mp3`);
  try {
    await runCommand("ffmpeg", ["-y", "-i", videoPath, "-vn", "-acodec", "libmp3lame", targetPath], context);
    throwIfCancelled(context.abortSignal);
    return targetPath;
  } catch (error) {
    await rm(targetPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function prepareImageEnrichment(
  provider: ApiProvider,
  context: EnrichmentContext,
  filePath: string,
  operation: "ocr" | "tag"
): Promise<void> {
  const limits = resolveEnrichmentLimits(context.config);
  const maximumBytes = provider === "openai" ? limits.openAiImageInputBytes : limits.maxImageInputBytes;
  const sizeBytes = await ensureInputSize(context, filePath, maximumBytes, "Image enrichment");
  if (provider === "openai" && sizeBytes < ENRICHMENT_SAFETY_LIMITS.minImageBytes) {
    context.log("info", `Skipped OpenAI ${operation} for tiny image (${Math.round(sizeBytes / 1024)} KB).`);
    throw new Error("OpenAI image enrichment requires a larger input image.");
  }
  if (provider === "openai") {
    assertBase64RequestSize(sizeBytes, resolveRunLimits(context.config).maxEnrichmentRequestBytes, "OpenAI image");
  }
  reserveEnrichmentCall(context, operation, provider);
}

async function prepareTranscription(
  provider: ApiProvider,
  context: EnrichmentContext,
  filePath: string,
  kind: "audio" | "video-audio"
): Promise<void> {
  const limits = resolveEnrichmentLimits(context.config);
  const maximumBytes =
    provider === "openai"
      ? kind === "audio"
        ? limits.openAiAudioInputBytes
        : limits.openAiVideoInputBytes
      : kind === "audio"
        ? limits.maxAudioInputBytes
        : limits.maxVideoInputBytes;
  const sizeBytes = await ensureInputSize(context, filePath, maximumBytes, "Transcription");
  if (provider === "openai") {
    assertMultipartRequestSize(
      sizeBytes,
      basename(filePath),
      resolveRunLimits(context.config).maxEnrichmentRequestBytes,
      "OpenAI transcription"
    );
  }
  reserveEnrichmentCall(context, "transcription", provider);
}

async function performImageOcr(
  provider: ApiProvider,
  context: EnrichmentContext,
  filePath: string,
  sourceUrl: string
): Promise<EnrichmentExecution> {
  throwIfCancelled(context.abortSignal);
  if (provider === "openai") {
    assertCloudEnrichmentAllowed(context, sourceUrl);
    await prepareImageEnrichment(provider, context, filePath, "ocr");
    const limits = resolveEnrichmentLimits(context.config);
    const result = await callOpenAIResponses("Return only the readable text from this image.", filePath, {
      model: OPENAI_IMAGE_MODEL,
      maxOutputTokens: OPENAI_OCR_MAX_OUTPUT_TOKENS
    }, context, limits.openAiImageInputBytes);
    return {
      text: result.text,
      actualProvider: "openai",
      tool: "openai.responses",
      toolVersion: "OpenAI API",
      model: OPENAI_IMAGE_MODEL,
      usage: result.usage,
      ...openAiPricingDetails(
        imageEstimatedCost("ocr"),
        tokenCost(result.usage, OPENAI_PRICING.image.inputUsdPer1MTokens, OPENAI_PRICING.image.outputUsdPer1MTokens)
      )
    };
  }
  if (provider === "local") {
    await prepareImageEnrichment(provider, context, filePath, "ocr");
    return localExecution(await runLocalEnrichment("ocr", filePath, context));
  }
  throw new Error("No OCR provider selected.");
}

async function performImageTagging(
  provider: ApiProvider,
  context: EnrichmentContext,
  filePath: string,
  sourceUrl: string
): Promise<EnrichmentExecution> {
  throwIfCancelled(context.abortSignal);
  if (provider === "openai") {
    assertCloudEnrichmentAllowed(context, sourceUrl);
    await prepareImageEnrichment(provider, context, filePath, "tag");
    const limits = resolveEnrichmentLimits(context.config);
    const result = await callOpenAIResponses(
      "Give one short caption, then five comma-separated tags. Keep it concise.",
      filePath,
      { model: OPENAI_IMAGE_MODEL, maxOutputTokens: OPENAI_TAG_MAX_OUTPUT_TOKENS },
      context,
      limits.openAiImageInputBytes
    );
    return {
      text: result.text,
      actualProvider: "openai",
      tool: "openai.responses",
      toolVersion: "OpenAI API",
      model: OPENAI_IMAGE_MODEL,
      usage: result.usage,
      ...openAiPricingDetails(
        imageEstimatedCost("tag"),
        tokenCost(result.usage, OPENAI_PRICING.image.inputUsdPer1MTokens, OPENAI_PRICING.image.outputUsdPer1MTokens)
      )
    };
  }
  throw new Error("Image tagging currently requires the OpenAI provider.");
}

async function performTranscription(
  provider: ApiProvider,
  context: EnrichmentContext,
  filePath: string,
  kind: "audio" | "video-audio",
  sourceUrl: string
): Promise<EnrichmentExecution> {
  throwIfCancelled(context.abortSignal);
  if (provider === "openai") {
    assertCloudEnrichmentAllowed(context, sourceUrl);
    await prepareTranscription(provider, context, filePath, kind);
    const limits = resolveEnrichmentLimits(context.config);
    const maximumInputBytes = kind === "audio" ? limits.openAiAudioInputBytes : limits.openAiVideoInputBytes;
    const result = await callOpenAITranscription(filePath, context, maximumInputBytes);
    const inputBytes = (await stat(filePath)).size;
    return {
      text: result.text,
      actualProvider: "openai",
      tool: "openai.audio.transcriptions",
      toolVersion: "OpenAI API",
      model: OPENAI_TRANSCRIBE_MODEL,
      usage: result.usage,
      ...openAiPricingDetails(
        transcriptionEstimatedCost(inputBytes),
        tokenCost(result.usage, OPENAI_PRICING.transcription.audioInputUsdPer1MTokens, OPENAI_PRICING.transcription.outputUsdPer1MTokens)
      )
    };
  }
  if (provider === "local") {
    await prepareTranscription(provider, context, filePath, kind);
    return localExecution(await runLocalEnrichment("transcribe", filePath, context));
  }
  throw new Error("No transcription provider selected.");
}

async function performPageSummary(
  provider: ApiProvider,
  context: EnrichmentContext,
  textFilePath: string,
  sourceUrl: string
): Promise<EnrichmentExecution> {
  throwIfCancelled(context.abortSignal);
  const limits = resolveEnrichmentLimits(context.config);
  await ensureInputSize(context, textFilePath, limits.maxInputBytes, "Page summary");
  const rawText = await readFile(textFilePath, "utf8");
  throwIfCancelled(context.abortSignal);
  if (provider === "openai") {
    assertCloudEnrichmentAllowed(context, sourceUrl);
    if (rawText.trim().length < 400) {
      context.log("info", "Skipped OpenAI summary for a page with too little text.");
      throw new Error("OpenAI summary requires more page text.");
    }
    assertRequestBodySize(
      JSON.stringify({
        model: OPENAI_TEXT_MODEL,
        max_output_tokens: OPENAI_SUMMARY_MAX_OUTPUT_TOKENS,
        input: `Summarize this page in up to 4 bullet points focused only on useful information.\n\n${rawText.slice(0, limits.openAiSummaryChars)}`
      }),
      resolveRunLimits(context.config).maxEnrichmentRequestBytes,
      "OpenAI summary"
    );
    reserveEnrichmentCall(context, "summary", provider);
    const summaryInput = redactTextForCloudEnrichment(
      `Summarize this page in up to 4 bullet points focused only on useful information.\n\n${rawText.slice(0, limits.openAiSummaryChars)}`,
      context.config.cloudEnrichment
    );
    const result = await callOpenAIText(
      summaryInput,
      {
        model: OPENAI_TEXT_MODEL,
        maxOutputTokens: OPENAI_SUMMARY_MAX_OUTPUT_TOKENS
      },
      context
    );
    return {
      text: result.text,
      actualProvider: "openai",
      tool: "openai.responses",
      toolVersion: "OpenAI API",
      model: OPENAI_TEXT_MODEL,
      usage: result.usage,
      ...openAiPricingDetails(
        summaryEstimatedCost(summaryInput.length),
        tokenCost(result.usage, OPENAI_PRICING.text.inputUsdPer1MTokens, OPENAI_PRICING.text.outputUsdPer1MTokens)
      )
    };
  }
  if (provider === "local") {
    reserveEnrichmentCall(context, "summary", provider);
    return localExecution(await runLocalEnrichment("summarize", textFilePath, context));
  }
  throw new Error("No page-summary provider selected.");
}

async function withLocalFallback(
  context: EnrichmentContext,
  primary: () => Promise<EnrichmentExecution>,
  fallback: () => Promise<EnrichmentExecution>
): Promise<EnrichmentAttempt> {
  try {
    return { execution: await primary() };
  } catch (error) {
    if (isCancellationError(error) || context.abortSignal?.aborted) {
      throw error;
    }
    if (!context.config.useLocalFallbacks || context.config.apiProvider === "local") {
      throw error;
    }
    const fallbackReason = safeErrorMessage(error, context.config);
    context.log("warn", `Primary enrichment failed, using local fallback: ${fallbackReason}`);
    try {
      return { execution: await fallback(), fallbackReason };
    } catch (fallbackError) {
      throw new EnrichmentAttemptError(safeErrorMessage(fallbackError, context.config), fallbackReason);
    }
  }
}

async function executeWithProvenance(
  operation: ProvenanceOperation,
  inputPath: string,
  requestedProvider: ApiProvider,
  context: EnrichmentContext,
  execute: () => Promise<EnrichmentAttempt>
): Promise<TrackedEnrichmentAttempt> {
  const startedAt = nowIso();
  let inputSha256: string | undefined;
  try {
    inputSha256 = await sha256File(inputPath);
    const attempt = await execute();
    const execution = attempt.execution;
    return {
      execution,
      provenance: buildCompletedEnrichmentProvenance(
        operation,
        requestedProvider,
        inputSha256,
        startedAt,
        nowIso(),
        execution,
        attempt.fallbackReason
      )
    };
  } catch (error) {
    const failureReason = safeErrorMessage(error, context.config);
    const cancelled = isCancellationError(error) || context.abortSignal?.aborted;
    return {
      provenance: buildFailedEnrichmentProvenance(operation, requestedProvider, startedAt, nowIso(), {
        inputSha256,
        outcome: cancelled ? "cancelled" : "failed",
        fallbackReason: error instanceof EnrichmentAttemptError ? error.fallbackReason : undefined,
        failureReason
      })
    };
  }
}

function recordAttemptFailure(context: EnrichmentContext, label: string, sourceUrl: string, provenance: EnrichmentProvenance): void {
  if (provenance.outcome === "cancelled") {
    return;
  }
  context.log(
    "warn",
    `${label} skipped for ${redactTextForCloudEnrichment(sourceUrl, context.config.cloudEnrichment)}: ${provenance.failureReason ?? "unknown error"}`
  );
}

async function writeTrackedTextArtifact(
  tracked: TrackedEnrichmentAttempt,
  targetPath: string,
  context: EnrichmentContext
): Promise<string | undefined> {
  if (!tracked.execution) {
    return undefined;
  }
  try {
    const outputPath = await writeTextArtifact(targetPath, tracked.execution.text, context);
    tracked.provenance.outputPath = outputPath;
    tracked.provenance.completedAt = nowIso();
    return outputPath;
  } catch (error) {
    tracked.execution = undefined;
    tracked.provenance.outcome = isCancellationError(error) || context.abortSignal?.aborted ? "cancelled" : "failed";
    tracked.provenance.completedAt = nowIso();
    tracked.provenance.failureReason = safeErrorMessage(error, context.config);
    return undefined;
  }
}

export function createEnrichmentBudget(): BudgetTracker {
  return {
    totalCalls: 0,
    ocrCalls: 0,
    tagCalls: 0,
    summaryCalls: 0,
    transcriptionCalls: 0,
    openAiOcrCalls: 0,
    openAiTagCalls: 0,
    openAiSummaryCalls: 0,
    openAiTranscriptionCalls: 0
  };
}

export async function enrichAsset(asset: ScrapedAssetRecord, context: EnrichmentContext): Promise<ScrapedAssetRecord> {
  if (context.abortSignal?.aborted || asset.status !== "saved" || !asset.filePath) {
    return asset;
  }

  const enrichment = { ...(asset.enrichment ?? {}) };
  const provenance = [...(asset.enrichment?.provenance ?? [])];
  const tasks: Promise<void>[] = [];
  const provider = context.config.apiProvider;
  const selection = context.config.enrichment;

  if (asset.type === "images" && selection.ocrImages) {
    tasks.push(
      (async () => {
        const tracked = await executeWithProvenance("image-ocr", asset.filePath!, provider, context, () =>
          withLocalFallback(
            context,
            () => performImageOcr(provider, context, asset.filePath!, asset.url),
            () => performImageOcr("local", context, asset.filePath!, asset.url)
          )
        );
        provenance.push(tracked.provenance);
        enrichment.ocrPath = await writeTrackedTextArtifact(
          tracked,
          join(context.metadataDirectory, `${parse(asset.filePath!).name}-ocr.txt`),
          context
        );
        if (tracked.execution) {
          asset.enrichmentProvider = tracked.execution.actualProvider;
        } else {
          recordAttemptFailure(context, "Image OCR", asset.url, tracked.provenance);
        }
      })()
    );
  }

  if (asset.type === "images" && selection.tagImages) {
    tasks.push(
      (async () => {
        const tracked = await executeWithProvenance("image-tags", asset.filePath!, provider, context, async () => ({
          execution: await performImageTagging(provider, context, asset.filePath!, asset.url)
        }));
        provenance.push(tracked.provenance);
        enrichment.tagsPath = await writeTrackedTextArtifact(
          tracked,
          join(context.metadataDirectory, `${parse(asset.filePath!).name}-tags.md`),
          context
        );
        if (tracked.execution) {
          asset.enrichmentProvider = tracked.execution.actualProvider;
        } else {
          recordAttemptFailure(context, "Image tagging", asset.url, tracked.provenance);
        }
      })()
    );
  }

  if (asset.type === "audio" && selection.transcribeAudio) {
    tasks.push(
      (async () => {
        const tracked = await executeWithProvenance("audio-transcription", asset.filePath!, provider, context, () =>
          withLocalFallback(
            context,
            () => performTranscription(provider, context, asset.filePath!, "audio", asset.url),
            () => performTranscription("local", context, asset.filePath!, "audio", asset.url)
          )
        );
        provenance.push(tracked.provenance);
        enrichment.transcriptPath = await writeTrackedTextArtifact(
          tracked,
          join(context.metadataDirectory, `${parse(asset.filePath!).name}-transcript.txt`),
          context
        );
        if (tracked.execution) {
          asset.enrichmentProvider = tracked.execution.actualProvider;
        } else {
          recordAttemptFailure(context, "Audio transcription", asset.url, tracked.provenance);
        }
      })()
    );
  }

  if (asset.type === "video" && selection.generateVideoThumbnails) {
    tasks.push(
      (async () => {
        let thumbnailPaths: string[] | undefined;
        const tracked = await executeWithProvenance("video-thumbnail", asset.filePath!, "local", context, async () => {
          thumbnailPaths = await buildVideoThumbnail(asset, context);
          return {
            execution: {
              text: "",
              actualProvider: "local",
              tool: "ffmpeg",
              toolVersion: "system",
              estimatedCostUsd: 0,
              actualCostUsd: 0
            }
          };
        });
        provenance.push(tracked.provenance);
        if (tracked.execution) {
          enrichment.thumbnailPaths = thumbnailPaths;
          tracked.provenance.outputPath = thumbnailPaths?.[0];
          tracked.provenance.completedAt = nowIso();
        } else {
          recordAttemptFailure(context, "Video thumbnail generation", asset.url, tracked.provenance);
        }
      })()
    );
  }

  if (asset.type === "video" && selection.transcribeVideo) {
    tasks.push(
      (async () => {
        let extractedAudioPath: string | undefined;
        let tracked: TrackedEnrichmentAttempt;
        try {
          extractedAudioPath = await extractVideoAudio(asset.filePath!, context);
          tracked = await executeWithProvenance("video-transcription", extractedAudioPath, provider, context, () =>
            withLocalFallback(
              context,
              () => performTranscription(provider, context, extractedAudioPath!, "video-audio", asset.url),
              () => performTranscription("local", context, extractedAudioPath!, "video-audio", asset.url)
            )
          );
        } catch (error) {
          tracked = {
            provenance: {
              operation: "video-transcription",
              requestedProvider: provider,
              startedAt: nowIso(),
              completedAt: nowIso(),
              outcome: isCancellationError(error) || context.abortSignal?.aborted ? "cancelled" : "failed",
              failureReason: safeErrorMessage(error, context.config)
            }
          };
        } finally {
          if (extractedAudioPath) {
            await rm(extractedAudioPath, { force: true }).catch(() => undefined);
          }
        }
        provenance.push(tracked.provenance);
        enrichment.transcriptPath = await writeTrackedTextArtifact(
          tracked,
          join(context.metadataDirectory, `${parse(asset.filePath!).name}-transcript.txt`),
          context
        );
        if (tracked.execution) {
          asset.enrichmentProvider = tracked.execution.actualProvider;
        } else {
          recordAttemptFailure(context, "Video transcription", asset.url, tracked.provenance);
        }
      })()
    );
  }

  await Promise.all(tasks);
  if (context.abortSignal?.aborted) {
    return asset;
  }
  return {
    ...asset,
    enrichment: provenance.length > 0 ? { ...enrichment, provenance } : enrichment
  };
}

export async function enrichPage(page: ScrapedPageRecord, context: EnrichmentContext): Promise<ScrapedPageRecord> {
  if (context.abortSignal?.aborted || !context.config.enrichment.summarizePages) {
    return page;
  }

  const provenance = [...(page.enrichmentProvenance ?? [])];
  const tracked = await executeWithProvenance("page-summary", page.textFilePath, context.config.apiProvider, context, () =>
    withLocalFallback(
      context,
      () => performPageSummary(context.config.apiProvider, context, page.textFilePath, page.url),
      () => performPageSummary("local", context, page.textFilePath, page.url)
    )
  );
  provenance.push(tracked.provenance);
  const summaryPath = await writeTrackedTextArtifact(
    tracked,
    join(context.metadataDirectory, `${parse(page.textFilePath).name}-summary.md`),
    context
  );
  if (!tracked.execution) {
    recordAttemptFailure(context, "Page summarization", page.url, tracked.provenance);
  }
  return {
    ...page,
    summaryFilePath: summaryPath,
    enrichmentProvenance: provenance
  };
}
