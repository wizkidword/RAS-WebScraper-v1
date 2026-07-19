import { readBoundedStream } from "./run-limits";

const REQUEST_FRAMING_OVERHEAD_BYTES = 64 * 1024;

export function assertRequestBodySize(body: string, maximumBytes: number, label: string): void {
  const byteLength = Buffer.byteLength(body, "utf8");
  if (byteLength > maximumBytes) {
    throw new Error(`${label} request exceeds the ${Math.ceil(maximumBytes / (1024 * 1024))} MB safety limit.`);
  }
}

/** Base64 expands binary input by roughly one third before JSON framing. */
export function assertBase64RequestSize(fileBytes: number, maximumBytes: number, label: string): void {
  const estimatedBytes = Math.ceil(fileBytes / 3) * 4 + REQUEST_FRAMING_OVERHEAD_BYTES;
  if (estimatedBytes > maximumBytes) {
    throw new Error(`${label} request exceeds the ${Math.ceil(maximumBytes / (1024 * 1024))} MB safety limit.`);
  }
}

/**
 * Multipart encoders add a small boundary/header overhead. Reserve a generous
 * fixed amount so an accepted file always remains within the request ceiling.
 */
export function assertMultipartRequestSize(
  fileBytes: number,
  fileName: string,
  maximumBytes: number,
  label: string
): void {
  const estimatedBytes = fileBytes + Buffer.byteLength(fileName, "utf8") + REQUEST_FRAMING_OVERHEAD_BYTES;
  if (estimatedBytes > maximumBytes) {
    throw new Error(`${label} request exceeds the ${Math.ceil(maximumBytes / (1024 * 1024))} MB safety limit.`);
  }
}

export async function readBoundedJsonResponse<T>(response: Response, maximumBytes: number, label: string): Promise<T> {
  const contentLength = response.headers.get("content-length");
  const declaredLength = contentLength == null ? undefined : Number(contentLength);
  if (declaredLength != null && Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    if (response.body) {
      await response.body.cancel("Response safety limit exceeded").catch(() => undefined);
    }
    throw new Error(`${label} response exceeds the ${Math.ceil(maximumBytes / (1024 * 1024))} MB safety limit.`);
  }

  const streamed = await readBoundedStream(response.body, maximumBytes);
  if (streamed.exceeded) {
    throw new Error(`${label} response exceeds the ${Math.ceil(maximumBytes / (1024 * 1024))} MB safety limit.`);
  }

  try {
    const payload = Buffer.concat(streamed.chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
    return JSON.parse(payload) as T;
  } catch {
    throw new Error(`${label} response was not valid JSON.`);
  }
}

/** Runs request upload, response headers, and response reading under one timeout. */
export async function withEnrichmentRequestTimeout<T>(
  abortSignal: AbortSignal | undefined,
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const timeoutController = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, timeoutMs);
  const signal = abortSignal ? AbortSignal.any([abortSignal, timeoutController.signal]) : timeoutController.signal;

  try {
    return await operation(signal);
  } catch (error) {
    if (abortSignal?.aborted) {
      throw error;
    }
    if (timedOut) {
      throw new Error(`OpenAI request timed out after ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
