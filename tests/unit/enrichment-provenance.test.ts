import { describe, expect, it } from "vitest";
import {
  buildCompletedEnrichmentProvenance,
  buildFailedEnrichmentProvenance
} from "../../src/main/services/enrichment-provenance";

describe("enrichment provenance", () => {
  it("records the provider that completed a fallback, not only the provider requested", () => {
    const provenance = buildCompletedEnrichmentProvenance(
      "audio-transcription",
      "openai",
      "a".repeat(64),
      "2026-07-18T12:00:00.000Z",
      "2026-07-18T12:00:02.000Z",
      {
        actualProvider: "local",
        tool: "faster-whisper",
        toolVersion: "1.2.3",
        model: "tiny",
        estimatedCostUsd: 0,
        actualCostUsd: 0
      },
      "OpenAI request timed out"
    );

    expect(provenance).toMatchObject({
      requestedProvider: "openai",
      actualProvider: "local",
      fallbackReason: "OpenAI request timed out",
      inputSha256: "a".repeat(64),
      outcome: "completed"
    });
  });

  it("retains failure and cancellation reasons without inventing an actual provider", () => {
    const provenance = buildFailedEnrichmentProvenance(
      "page-summary",
      "openai",
      "2026-07-18T12:00:00.000Z",
      "2026-07-18T12:00:01.000Z",
      {
        inputSha256: "b".repeat(64),
        outcome: "cancelled",
        failureReason: "The scrape run was cancelled."
      }
    );

    expect(provenance).toMatchObject({
      requestedProvider: "openai",
      outcome: "cancelled",
      failureReason: "The scrape run was cancelled."
    });
    expect(provenance.actualProvider).toBeUndefined();
  });

  it("marks cloud costs with the pricing table status that produced them", () => {
    const provenance = buildCompletedEnrichmentProvenance(
      "page-summary",
      "openai",
      "c".repeat(64),
      "2026-07-18T12:00:00.000Z",
      "2026-07-18T12:00:01.000Z",
      {
        actualProvider: "openai",
        tool: "openai.responses",
        model: "gpt-5-nano",
        estimatedCostUsd: 0.01,
        pricingStatus: "stale",
        pricingVerifiedOn: "2026-04-11",
        pricingAgeDays: 98
      }
    );

    expect(provenance).toMatchObject({
      pricingStatus: "stale",
      pricingVerifiedOn: "2026-04-11",
      pricingAgeDays: 98
    });
  });
});
