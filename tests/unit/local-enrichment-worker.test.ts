import { afterEach, describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { LocalEnrichmentWorker } from "../../src/main/services/local-enrichment-worker";

const fixturePath = resolve(process.cwd(), "tests", "fixtures", "local-enrichment-worker-fixture.cjs");
const workers: LocalEnrichmentWorker[] = [];

function createWorker(): LocalEnrichmentWorker {
  const worker = new LocalEnrichmentWorker({
    command: process.execPath,
    args: [fixturePath],
    startupTimeoutMs: 1_000
  });
  workers.push(worker);
  return worker;
}

async function waitForActiveJob(worker: LocalEnrichmentWorker): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (worker.getHealth().activeMode) {
      return;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
  }
  throw new Error("Local enrichment worker did not begin the job in time.");
}

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.shutdown()));
});

describe("LocalEnrichmentWorker", () => {
  it("keeps one worker alive for serialized local jobs", async () => {
    const worker = createWorker();

    await expect(worker.execute("summarize", "first", { timeoutMs: 1_000, maxOutputBytes: 1_024 })).resolves.toMatchObject({
      text: "summarize:first",
      tool: "fixture-worker",
      toolVersion: "1.0.0",
      model: "fixture-model"
    });
    await expect(worker.execute("ocr", "second", { timeoutMs: 1_000, maxOutputBytes: 1_024 })).resolves.toMatchObject({
      text: "ocr:second",
      tool: "fixture-worker"
    });

    expect(worker.getHealth()).toMatchObject({ status: "ready", starts: 1, crashes: 0, queuedJobs: 0 });
  });

  it("restarts after a crashed worker before serving the next job", async () => {
    const worker = createWorker();

    await expect(worker.execute("ocr", "crash", { timeoutMs: 1_000, maxOutputBytes: 1_024 })).rejects.toThrow("worker stopped");
    await expect(worker.execute("ocr", "after-crash", { timeoutMs: 1_000, maxOutputBytes: 1_024 })).resolves.toMatchObject({
      text: "ocr:after-crash",
      tool: "fixture-worker"
    });

    expect(worker.getHealth().starts).toBe(2);
    expect(worker.getHealth().crashes).toBe(1);
  });

  it("interrupts a cancelled local job and starts cleanly for the next one", async () => {
    const worker = createWorker();
    const controller = new AbortController();
    const pending = worker.execute("transcribe", "slow", {
      abortSignal: controller.signal,
      timeoutMs: 1_000,
      maxOutputBytes: 1_024
    });
    await waitForActiveJob(worker);
    controller.abort();

    await expect(pending).rejects.toThrow("cancelled");
    await expect(worker.execute("transcribe", "after-cancel", { timeoutMs: 1_000, maxOutputBytes: 1_024 })).resolves.toMatchObject({
      text: "transcribe:after-cancel",
      tool: "fixture-worker"
    });

    expect(worker.getHealth().starts).toBe(2);
  });

  it("interrupts a local job that exceeds its deadline", async () => {
    const worker = createWorker();

    await expect(worker.execute("summarize", "slow", { timeoutMs: 20, maxOutputBytes: 1_024 })).rejects.toThrow("timed out");
    await expect(worker.execute("summarize", "after-timeout", { timeoutMs: 1_000, maxOutputBytes: 1_024 })).resolves.toMatchObject({
      text: "summarize:after-timeout",
      tool: "fixture-worker"
    });

    expect(worker.getHealth().starts).toBe(2);
  });
});
