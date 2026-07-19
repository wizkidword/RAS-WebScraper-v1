import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { resolveBundledResourcePath } from "../runtime-paths";

export type LocalEnrichmentMode = "ocr" | "transcribe" | "summarize";
export type LocalEnrichmentWorkerStatus = "idle" | "starting" | "ready" | "stopped";

export interface LocalEnrichmentJobOptions {
  abortSignal?: AbortSignal;
  timeoutMs: number;
  maxOutputBytes: number;
}

export interface LocalEnrichmentResult {
  text: string;
  tool: string;
  toolVersion?: string;
  model?: string;
}

export interface LocalEnrichmentWorkerHealth {
  status: LocalEnrichmentWorkerStatus;
  starts: number;
  crashes: number;
  queuedJobs: number;
  activeMode?: LocalEnrichmentMode;
}

export interface LocalEnrichmentWorkerOptions {
  command?: string;
  args?: string[];
  startupTimeoutMs?: number;
}

interface WorkerJob {
  id: string;
  mode: LocalEnrichmentMode;
  inputPath: string;
  timeoutMs: number;
  maxOutputBytes: number;
  abortSignal?: AbortSignal;
  abortListener?: () => void;
  timeout?: NodeJS.Timeout;
  settled: boolean;
  cancelled: boolean;
  outputBytes: number;
  resolve: (result: LocalEnrichmentResult) => void;
  reject: (error: Error) => void;
}

interface WorkerStartup {
  child: ChildProcessWithoutNullStreams;
  timeout: NodeJS.Timeout;
  resolve: (child: ChildProcessWithoutNullStreams) => void;
  reject: (error: Error) => void;
}

interface WorkerResponse {
  id?: unknown;
  type?: unknown;
  ok?: unknown;
  text?: unknown;
  tool?: unknown;
  tool_version?: unknown;
  model?: unknown;
  error?: unknown;
}

const STARTUP_PROTOCOL_LIMIT_BYTES = 64 * 1024;
const STDERR_TAIL_BYTES = 4 * 1024;

function cancellationError(): Error {
  return new Error("The scrape run was cancelled.");
}

function processError(child: ChildProcess, reason: string): Error {
  return new Error(`${reason}${child.exitCode == null ? "" : ` (exit code ${child.exitCode})`}.`);
}

async function terminateWorkerProcess(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.killed) {
    return;
  }
  if (process.platform !== "win32") {
    child.kill("SIGTERM");
    return;
  }
  await new Promise<void>((resolve) => {
    const taskkill = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
    const finish = () => {
      child.kill();
      resolve();
    };
    taskkill.once("error", finish);
    taskkill.once("exit", finish);
  });
}

function isWorkerResponse(value: unknown): value is WorkerResponse {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Single-process, newline-delimited JSON bridge to the bundled local Python
 * helper. Jobs are serialized so loaded OCR/Whisper models can be reused.
 */
export class LocalEnrichmentWorker {
  private readonly command: string;
  private readonly args: string[];
  private readonly startupTimeoutMs: number;
  private child: ChildProcessWithoutNullStreams | undefined;
  private starting: Promise<ChildProcessWithoutNullStreams> | undefined;
  private startup: WorkerStartup | undefined;
  private readonly queue: WorkerJob[] = [];
  private active: WorkerJob | undefined;
  private stdoutBuffer = "";
  private stderrTail = "";
  private stdoutDecoder = new StringDecoder("utf8");
  private status: LocalEnrichmentWorkerStatus = "idle";
  private starts = 0;
  private crashes = 0;
  private shuttingDown = false;
  private nextJobNumber = 1;

  constructor(options: LocalEnrichmentWorkerOptions = {}) {
    this.command = options.command ?? "python";
    this.args = options.args ?? [resolveBundledResourcePath("scripts", "local_enrich.py"), "--worker"];
    this.startupTimeoutMs = options.startupTimeoutMs ?? 10_000;
  }

  getHealth(): LocalEnrichmentWorkerHealth {
    return {
      status: this.status,
      starts: this.starts,
      crashes: this.crashes,
      queuedJobs: this.queue.length,
      activeMode: this.active?.mode
    };
  }

  async execute(mode: LocalEnrichmentMode, inputPath: string, options: LocalEnrichmentJobOptions): Promise<LocalEnrichmentResult> {
    if (this.shuttingDown) {
      throw new Error("Local enrichment worker is shutting down.");
    }
    if (options.abortSignal?.aborted) {
      throw cancellationError();
    }
    if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 1) {
      throw new Error("Local enrichment worker timeout is invalid.");
    }
    if (!Number.isFinite(options.maxOutputBytes) || options.maxOutputBytes < 1) {
      throw new Error("Local enrichment worker output limit is invalid.");
    }

    return new Promise<LocalEnrichmentResult>((resolve, reject) => {
      const job: WorkerJob = {
        id: `local-${this.nextJobNumber++}`,
        mode,
        inputPath,
        timeoutMs: Math.floor(options.timeoutMs),
        maxOutputBytes: Math.floor(options.maxOutputBytes),
        abortSignal: options.abortSignal,
        settled: false,
        cancelled: false,
        outputBytes: 0,
        resolve,
        reject
      };
      const onAbort = () => this.cancelJob(job);
      job.abortListener = onAbort;
      options.abortSignal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(job);
      void this.pump();
    });
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) {
      return;
    }
    this.shuttingDown = true;
    this.status = "stopped";
    const shutdownError = new Error("Local enrichment worker was shut down.");
    for (const job of this.queue.splice(0)) {
      this.settleJob(job, shutdownError, false);
    }
    if (this.active) {
      this.settleJob(this.active, shutdownError, false);
    }
    const child = this.child;
    this.child = undefined;
    this.rejectStartup(child, shutdownError);
    if (child) {
      child.stdin.end('{"type":"shutdown"}\n');
      await terminateWorkerProcess(child).catch(() => undefined);
    }
  }

  private async pump(): Promise<void> {
    if (this.active || this.starting || this.shuttingDown) {
      return;
    }
    const job = this.queue.shift();
    if (!job) {
      return;
    }
    if (job.cancelled || job.abortSignal?.aborted) {
      this.settleJob(job, cancellationError(), false);
      void this.pump();
      return;
    }

    let child: ChildProcessWithoutNullStreams;
    try {
      child = await this.ensureWorker();
    } catch (error) {
      this.settleJob(job, error instanceof Error ? error : new Error("Unable to start local enrichment worker."), false);
      void this.pump();
      return;
    }
    if (job.cancelled || job.abortSignal?.aborted || this.shuttingDown) {
      this.settleJob(job, job.abortSignal?.aborted ? cancellationError() : new Error("Local enrichment worker was shut down."), false);
      void this.pump();
      return;
    }

    this.active = job;
    job.timeout = setTimeout(() => {
      this.restartForActiveJob(job, new Error(`Local enrichment ${job.mode} timed out after ${job.timeoutMs}ms.`));
    }, job.timeoutMs);
    const request = JSON.stringify({
      id: job.id,
      mode: job.mode,
      input: job.inputPath,
      max_output_bytes: job.maxOutputBytes
    });
    child.stdin.write(`${request}\n`, "utf8", (error) => {
      if (error) {
        this.restartForActiveJob(job, new Error(`Unable to send work to the local enrichment worker: ${error.message}`));
      }
    });
  }

  private async ensureWorker(): Promise<ChildProcessWithoutNullStreams> {
    if (this.child && this.status === "ready") {
      return this.child;
    }
    if (this.starting) {
      return this.starting;
    }

    this.status = "starting";
    const child = spawn(this.command, this.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    }) as ChildProcessWithoutNullStreams;
    this.child = child;
    this.stdoutBuffer = "";
    this.stderrTail = "";
    this.stdoutDecoder = new StringDecoder("utf8");
    this.starts += 1;
    child.stdout.on("data", (chunk: Buffer) => this.handleStdout(child, chunk));
    child.stderr.on("data", (chunk: Buffer) => this.handleStderr(child, chunk));
    child.once("error", (error) => this.handleWorkerExit(child, new Error(`Local enrichment worker failed to start: ${error.message}`)));
    child.once("exit", (code, signal) => {
      this.handleWorkerExit(child, processError(child, `Local enrichment worker stopped${signal ? ` (${signal})` : code == null ? "" : ""}`));
    });

    const promise = new Promise<ChildProcessWithoutNullStreams>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const error = new Error(`Local enrichment worker did not become ready within ${this.startupTimeoutMs}ms.`);
        this.rejectStartup(child, error);
        void terminateWorkerProcess(child);
      }, this.startupTimeoutMs);
      this.startup = { child, timeout, resolve, reject };
    });
    this.starting = promise;
    try {
      return await promise;
    } finally {
      if (this.starting === promise) {
        this.starting = undefined;
      }
    }
  }

  private handleStdout(child: ChildProcessWithoutNullStreams, chunk: Buffer): void {
    if (this.child !== child) {
      return;
    }
    if (this.active) {
      this.active.outputBytes += chunk.byteLength;
      if (this.active.outputBytes > this.active.maxOutputBytes) {
        this.restartForActiveJob(this.active, new Error("Local enrichment worker exceeded the child-process output limit."));
        return;
      }
    }
    this.stdoutBuffer += this.stdoutDecoder.write(chunk);
    const maximumFrameBytes = this.active?.maxOutputBytes ?? STARTUP_PROTOCOL_LIMIT_BYTES;
    if (Buffer.byteLength(this.stdoutBuffer, "utf8") > maximumFrameBytes) {
      const error = new Error("Local enrichment worker emitted an oversized protocol message.");
      if (this.active) {
        this.restartForActiveJob(this.active, error);
      } else {
        this.rejectStartup(child, error);
        void terminateWorkerProcess(child);
      }
      return;
    }

    let newlineIndex = this.stdoutBuffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = this.stdoutBuffer.slice(0, newlineIndex).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      if (line) {
        this.handleProtocolLine(child, line);
      }
      if (this.child !== child) {
        return;
      }
      newlineIndex = this.stdoutBuffer.indexOf("\n");
    }
  }

  private handleStderr(child: ChildProcessWithoutNullStreams, chunk: Buffer): void {
    if (this.child !== child) {
      return;
    }
    if (this.active) {
      this.active.outputBytes += chunk.byteLength;
      if (this.active.outputBytes > this.active.maxOutputBytes) {
        this.restartForActiveJob(this.active, new Error("Local enrichment worker exceeded the child-process output limit."));
        return;
      }
    }
    this.stderrTail = `${this.stderrTail}${chunk.toString("utf8")}`.slice(-STDERR_TAIL_BYTES);
  }

  private handleProtocolLine(child: ChildProcessWithoutNullStreams, line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      const error = new Error("Local enrichment worker emitted invalid protocol JSON.");
      if (this.active) {
        this.restartForActiveJob(this.active, error);
      } else {
        this.rejectStartup(child, error);
        void terminateWorkerProcess(child);
      }
      return;
    }
    if (!isWorkerResponse(parsed)) {
      const error = new Error("Local enrichment worker emitted an invalid protocol response.");
      if (this.active) {
        this.restartForActiveJob(this.active, error);
      } else {
        this.rejectStartup(child, error);
        void terminateWorkerProcess(child);
      }
      return;
    }
    if (parsed.type === "ready") {
      this.resolveStartup(child);
      return;
    }
    const job = this.active;
    if (!job || parsed.id !== job.id || typeof parsed.ok !== "boolean") {
      const error = new Error("Local enrichment worker response did not match the active job.");
      if (job) {
        this.restartForActiveJob(job, error);
      } else {
        this.rejectStartup(child, error);
        void terminateWorkerProcess(child);
      }
      return;
    }
    if (!parsed.ok) {
      const detail = typeof parsed.error === "string" ? parsed.error.slice(0, 500) : "unknown worker error";
      this.settleJob(job, new Error(`Local enrichment ${job.mode} failed: ${detail}`));
      return;
    }
    if (typeof parsed.text !== "string" || typeof parsed.tool !== "string") {
      this.restartForActiveJob(job, new Error("Local enrichment worker response did not include text."));
      return;
    }
    this.settleJob(job, undefined, true, {
      text: parsed.text.trim(),
      tool: parsed.tool,
      toolVersion: typeof parsed.tool_version === "string" ? parsed.tool_version : undefined,
      model: typeof parsed.model === "string" ? parsed.model : undefined
    });
  }

  private resolveStartup(child: ChildProcessWithoutNullStreams): void {
    const startup = this.startup;
    if (!startup || startup.child !== child) {
      return;
    }
    clearTimeout(startup.timeout);
    this.startup = undefined;
    this.status = "ready";
    startup.resolve(child);
  }

  private rejectStartup(child: ChildProcessWithoutNullStreams | undefined, error: Error): void {
    const startup = this.startup;
    if (!startup || (child && startup.child !== child)) {
      return;
    }
    clearTimeout(startup.timeout);
    this.startup = undefined;
    startup.reject(error);
  }

  private handleWorkerExit(child: ChildProcessWithoutNullStreams, error: Error): void {
    this.rejectStartup(child, error);
    if (this.child !== child) {
      return;
    }
    this.child = undefined;
    if (!this.shuttingDown) {
      this.status = "idle";
      this.crashes += 1;
    }
    if (this.active) {
      const details = this.stderrTail.trim();
      this.settleJob(
        this.active,
        details ? new Error(`${error.message} ${details.slice(-500)}`) : error,
        false
      );
    }
    if (!this.shuttingDown) {
      void this.pump();
    }
  }

  private cancelJob(job: WorkerJob): void {
    job.cancelled = true;
    if (this.active === job) {
      this.restartForActiveJob(job, cancellationError());
      return;
    }
    this.settleJob(job, cancellationError(), false);
  }

  private restartForActiveJob(job: WorkerJob, error: Error): void {
    if (this.active !== job) {
      return;
    }
    const child = this.child;
    this.child = undefined;
    this.status = this.shuttingDown ? "stopped" : "idle";
    this.settleJob(job, error, false);
    if (child) {
      void terminateWorkerProcess(child).finally(() => {
        if (!this.shuttingDown) {
          void this.pump();
        }
      });
    } else if (!this.shuttingDown) {
      void this.pump();
    }
  }

  private settleJob(job: WorkerJob, error?: Error, pump = true, result: LocalEnrichmentResult = { text: "", tool: "local-enrichment" }): void {
    if (job.settled) {
      return;
    }
    job.settled = true;
    clearTimeout(job.timeout);
    if (job.abortListener) {
      job.abortSignal?.removeEventListener("abort", job.abortListener);
    }
    const queueIndex = this.queue.indexOf(job);
    if (queueIndex >= 0) {
      this.queue.splice(queueIndex, 1);
    }
    if (this.active === job) {
      this.active = undefined;
    }
    if (error) {
      job.reject(error);
    } else {
      job.resolve(result);
    }
    if (pump && !this.shuttingDown) {
      void this.pump();
    }
  }
}
