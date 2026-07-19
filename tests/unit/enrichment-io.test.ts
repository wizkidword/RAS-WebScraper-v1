import { describe, expect, it } from "vitest";
import {
  assertBase64RequestSize,
  assertMultipartRequestSize,
  assertRequestBodySize,
  readBoundedJsonResponse,
  withEnrichmentRequestTimeout
} from "../../src/main/services/enrichment-io";

describe("bounded enrichment I/O", () => {
  it("rejects JSON, base64, and multipart requests before they exceed a configured ceiling", () => {
    expect(() => assertRequestBodySize("12345", 4, "OpenAI summary")).toThrow("request exceeds");
    expect(() => assertBase64RequestSize(3 * 1024 * 1024, 4 * 1024 * 1024, "OpenAI image")).toThrow("request exceeds");
    expect(() => assertMultipartRequestSize(2 * 1024 * 1024, "audio.mp3", 2 * 1024 * 1024, "OpenAI transcription")).toThrow("request exceeds");
  });

  it("parses small JSON responses but rejects declared and streamed oversize responses", async () => {
    await expect(readBoundedJsonResponse<{ ok: boolean }>(new Response('{"ok":true}'), 64, "OpenAI responses")).resolves.toEqual({ ok: true });
    await expect(
      readBoundedJsonResponse(new Response('{"ok":true}', { headers: { "content-length": "65" } }), 64, "OpenAI responses")
    ).rejects.toThrow("response exceeds");

    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"value":"too large"'));
        controller.enqueue(new TextEncoder().encode(' for the configured response"}'));
        controller.close();
      }
    });
    await expect(readBoundedJsonResponse(new Response(oversizedStream), 24, "OpenAI responses")).rejects.toThrow("response exceeds");
  });

  it("converts a transport timeout into a clear enrichment timeout", async () => {
    await expect(
      withEnrichmentRequestTimeout(undefined, 10, (signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("transport aborted")), { once: true });
        })
      )
    ).rejects.toThrow("timed out after 10ms");
  });
});
