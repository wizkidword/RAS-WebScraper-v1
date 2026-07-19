import { describe, expect, it } from "vitest";
import { capCollection, HARD_MAX_PAGES, readBoundedStream, resolveRunLimits, validateRunLimitOverrides } from "../../src/main/services/run-limits";

describe("Milestone 5.1 run limits", () => {
  it("uses safe limits even when the optional cloud budget is disabled", () => {
    const limits = resolveRunLimits({ maxPages: 25, runLimits: undefined });

    expect(limits.maxPages).toBe(25);
    expect(limits.maxRunDurationMs).toBeGreaterThan(0);
    expect(limits.maxQueueSize).toBeGreaterThan(0);
    expect(limits.maxTotalOutputBytes).toBeGreaterThan(0);
    expect(limits.maxEnrichmentCalls).toBeGreaterThan(0);
    expect(limits.maxEnrichmentRequestBytes).toBeGreaterThan(0);
    expect(limits.maxEnrichmentResponseBytes).toBeGreaterThan(0);
    expect(limits.maxEnrichmentRequestDurationMs).toBeGreaterThan(0);
  });

  it("allows bounded user-raised ceilings but rejects malformed or excessive values", () => {
    expect(validateRunLimitOverrides({ maxQueueSize: 3_000, maxRedirects: 12, maxEnrichmentRequestDurationMs: 60_000 })).toEqual({
      maxQueueSize: 3_000,
      maxRedirects: 12,
      maxEnrichmentRequestDurationMs: 60_000
    });
    expect(() => validateRunLimitOverrides({ maxQueueSize: 10_001 })).toThrow("maxQueueSize");
    expect(() => validateRunLimitOverrides({ maxRedirects: Number.NaN })).toThrow("maxRedirects");
    expect(() => validateRunLimitOverrides({ unknown: 1 })).toThrow("Run limits");
  });

  it("retains the hard page ceiling even if a caller bypasses normal IPC validation", () => {
    const limits = resolveRunLimits({ maxPages: HARD_MAX_PAGES + 1, runLimits: { maxQueueSize: 3_000 } });

    expect(limits.maxPages).toBe(HARD_MAX_PAGES);
    expect(limits.maxQueueSize).toBe(3_000);
  });

  it("caps collections and cancels a stream before it can exceed its byte budget", async () => {
    expect(capCollection([1, 2, 3], 2)).toEqual({ items: [1, 2], omitted: 1 });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4]));
        controller.close();
      }
    });
    await expect(readBoundedStream(stream, 3)).resolves.toMatchObject({ exceeded: true, bytesRead: 0 });
  });
});
