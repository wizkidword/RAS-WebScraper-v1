import type { ScrapeJobConfig } from "../../shared/types";
import { resolveRunLimits } from "./run-limits";

export type EnrichmentOperation = "ocr" | "tag" | "summary" | "transcription";

export const ENRICHMENT_SAFETY_LIMITS = {
  maxOcrCallsPerRun: 20,
  maxTagCallsPerRun: 12,
  maxSummaryCallsPerRun: 25,
  maxTranscriptionsPerRun: 10,
  maxSummaryChars: 4_000,
  minImageBytes: 12 * 1024,
  maxImageBytes: 4 * 1024 * 1024,
  maxAudioBytes: 25 * 1024 * 1024,
  maxVideoInputBytes: 40 * 1024 * 1024
} as const;

export interface EnrichmentLimits {
  maxTotalCalls: number;
  maxInputBytes: number;
  maxImageInputBytes: number;
  maxAudioInputBytes: number;
  maxVideoInputBytes: number;
  maxSummaryChars: number;
  operationCalls: Record<EnrichmentOperation, number>;
  openAiOperationCalls: Record<EnrichmentOperation, number>;
  openAiImageInputBytes: number;
  openAiAudioInputBytes: number;
  openAiVideoInputBytes: number;
  openAiSummaryChars: number;
}

function minConfiguredLimit(safetyMaximum: number, enabled: boolean, configured: number): number {
  return enabled ? Math.min(safetyMaximum, Math.max(0, Math.floor(configured))) : safetyMaximum;
}

function megabytesToBytes(value: number): number {
  return Math.max(1, Math.floor(value)) * 1024 * 1024;
}

/**
 * Financial settings may tighten OpenAI use, but they can never relax the
 * independent safety ceilings that protect memory, runtime, and call volume.
 */
export function resolveEnrichmentLimits(config: ScrapeJobConfig): Readonly<EnrichmentLimits> {
  const runLimits = resolveRunLimits(config);
  const budget = config.openAiBudget;
  const safetyOperationCalls: Record<EnrichmentOperation, number> = {
    ocr: ENRICHMENT_SAFETY_LIMITS.maxOcrCallsPerRun,
    tag: ENRICHMENT_SAFETY_LIMITS.maxTagCallsPerRun,
    summary: ENRICHMENT_SAFETY_LIMITS.maxSummaryCallsPerRun,
    transcription: ENRICHMENT_SAFETY_LIMITS.maxTranscriptionsPerRun
  };
  const maxInputBytes = runLimits.maxEnrichmentInputBytes;
  const maxImageInputBytes = Math.min(ENRICHMENT_SAFETY_LIMITS.maxImageBytes, maxInputBytes);
  const maxAudioInputBytes = Math.min(ENRICHMENT_SAFETY_LIMITS.maxAudioBytes, maxInputBytes);
  const maxVideoInputBytes = Math.min(ENRICHMENT_SAFETY_LIMITS.maxVideoInputBytes, maxInputBytes);

  return Object.freeze({
    maxTotalCalls: runLimits.maxEnrichmentCalls,
    maxInputBytes,
    maxImageInputBytes,
    maxAudioInputBytes,
    maxVideoInputBytes,
    maxSummaryChars: Math.min(ENRICHMENT_SAFETY_LIMITS.maxSummaryChars, maxInputBytes),
    operationCalls: safetyOperationCalls,
    openAiOperationCalls: {
      ocr: minConfiguredLimit(safetyOperationCalls.ocr, budget.enabled, budget.maxOcrCallsPerRun),
      tag: minConfiguredLimit(safetyOperationCalls.tag, budget.enabled, budget.maxTagCallsPerRun),
      summary: minConfiguredLimit(safetyOperationCalls.summary, budget.enabled, budget.maxSummaryCallsPerRun),
      transcription: minConfiguredLimit(safetyOperationCalls.transcription, budget.enabled, budget.maxTranscriptionsPerRun)
    },
    openAiImageInputBytes: budget.enabled
      ? Math.min(maxImageInputBytes, megabytesToBytes(budget.maxImageBytesMB))
      : maxImageInputBytes,
    openAiAudioInputBytes: budget.enabled
      ? Math.min(maxAudioInputBytes, megabytesToBytes(budget.maxAudioBytesMB))
      : maxAudioInputBytes,
    openAiVideoInputBytes: budget.enabled
      ? Math.min(maxVideoInputBytes, megabytesToBytes(budget.maxVideoAudioBytesMB))
      : maxVideoInputBytes,
    openAiSummaryChars: budget.enabled
      ? Math.min(Math.min(ENRICHMENT_SAFETY_LIMITS.maxSummaryChars, maxInputBytes), Math.max(500, budget.maxSummaryChars))
      : Math.min(ENRICHMENT_SAFETY_LIMITS.maxSummaryChars, maxInputBytes)
  });
}
