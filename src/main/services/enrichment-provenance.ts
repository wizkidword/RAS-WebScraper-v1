import type {
  ApiProvider,
  EnrichmentOperation,
  EnrichmentOutcome,
  EnrichmentProvenance,
  EnrichmentUsage
} from "../../shared/types";

export interface CompletedEnrichmentDetails {
  actualProvider: Exclude<ApiProvider, "none">;
  tool: string;
  toolVersion?: string;
  model?: string;
  usage?: EnrichmentUsage;
  estimatedCostUsd?: number;
  pricingStatus?: EnrichmentProvenance["pricingStatus"];
  pricingVerifiedOn?: string;
  pricingAgeDays?: number;
  actualCostUsd?: number;
}

export interface FailedEnrichmentDetails {
  inputSha256?: string;
  fallbackReason?: string;
  failureReason: string;
  outcome: Extract<EnrichmentOutcome, "failed" | "cancelled">;
}

/**
 * Builds the immutable, content-free record stored with an enrichment result.
 * The requested provider intentionally remains distinct from the provider that
 * completed the work so fallback behavior can be audited accurately.
 */
export function buildCompletedEnrichmentProvenance(
  operation: EnrichmentOperation,
  requestedProvider: ApiProvider,
  inputSha256: string,
  startedAt: string,
  completedAt: string,
  details: CompletedEnrichmentDetails,
  fallbackReason?: string
): EnrichmentProvenance {
  return {
    operation,
    requestedProvider,
    actualProvider: details.actualProvider,
    tool: details.tool,
    toolVersion: details.toolVersion,
    model: details.model,
    inputSha256,
    startedAt,
    completedAt,
    outcome: "completed",
    fallbackReason,
    estimatedCostUsd: details.estimatedCostUsd,
    pricingStatus: details.pricingStatus,
    pricingVerifiedOn: details.pricingVerifiedOn,
    pricingAgeDays: details.pricingAgeDays,
    actualUsage: details.usage,
    actualCostUsd: details.actualCostUsd
  };
}

export function buildFailedEnrichmentProvenance(
  operation: EnrichmentOperation,
  requestedProvider: ApiProvider,
  startedAt: string,
  completedAt: string,
  details: FailedEnrichmentDetails
): EnrichmentProvenance {
  return {
    operation,
    requestedProvider,
    inputSha256: details.inputSha256,
    startedAt,
    completedAt,
    outcome: details.outcome,
    fallbackReason: details.fallbackReason,
    failureReason: details.failureReason
  };
}
