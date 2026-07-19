import { randomUUID } from "node:crypto";
import type { ScrapeJobConfig } from "../../shared/types";

export type RunCoordinatorState =
  | "idle"
  | "preparing"
  | "running"
  | "stopping"
  | "completed"
  | "failed"
  | "cancelled";

export interface RunControl {
  stop: () => Promise<void>;
  finished: Promise<void>;
}

export interface SeleniumDriverControl {
  quit: () => Promise<void>;
}

export interface ChildProcessControl {
  terminate: () => Promise<void> | void;
}

export interface RunStartContext {
  runId: string;
  config: Readonly<ScrapeJobConfig>;
  abortSignal: AbortSignal;
  registerSeleniumDriver: (driver: SeleniumDriverControl) => boolean;
  registerChildProcess: (childProcess: ChildProcessControl) => boolean;
}

export interface RunStartResult {
  ok: boolean;
  runId?: string;
  error?: string;
}

export interface RunCoordinatorSnapshot {
  state: RunCoordinatorState;
  runId?: string;
  config?: Readonly<ScrapeJobConfig>;
}

interface ActiveRun {
  runId: string;
  config: Readonly<ScrapeJobConfig>;
  state: RunCoordinatorState;
  abortController: AbortController;
  control: RunControl;
  seleniumDriver?: SeleniumDriverControl;
  childProcesses: Set<ChildProcessControl>;
  temporaryFiles: Set<string>;
  leases: Set<string>;
}

function freezeConfig(config: ScrapeJobConfig): Readonly<ScrapeJobConfig> {
  const clone = JSON.parse(JSON.stringify(config)) as ScrapeJobConfig;
  Object.freeze(clone.allowedDomains);
  Object.freeze(clone.contentTypes);
  Object.freeze(clone.enrichment);
  Object.freeze(clone.openAiBudget);
  if (clone.urlRules) {
    Object.freeze(clone.urlRules.includePathPrefixes);
    Object.freeze(clone.urlRules.excludePathPrefixes);
    Object.freeze(clone.urlRules.includeRegex);
    Object.freeze(clone.urlRules.excludeRegex);
    Object.freeze(clone.urlRules.retainQueryParameters);
    Object.freeze(clone.urlRules.removeQueryParameters);
    Object.freeze(clone.urlRules);
  }
  Object.freeze(clone.cloudEnrichment.allowedOrigins);
  Object.freeze(clone.cloudEnrichment.redactionPatterns);
  Object.freeze(clone.cloudEnrichment);
  return Object.freeze(clone);
}

export class RunCoordinator {
  private transitionQueue: Promise<void> = Promise.resolve();
  private activeRun: ActiveRun | null = null;
  private state: RunCoordinatorState = "idle";
  private readonly completions = new Map<string, Promise<void>>();

  constructor(private readonly createRunId: (prefix?: string) => string = (prefix) => `${prefix ? `${prefix}-` : ""}${randomUUID()}`) {}

  getSnapshot(): RunCoordinatorSnapshot {
    return this.activeRun
      ? { state: this.activeRun.state, runId: this.activeRun.runId, config: this.activeRun.config }
      : { state: this.state };
  }

  async start(
    config: ScrapeJobConfig,
    startRunner: (context: RunStartContext) => Promise<RunControl>,
    options: { runIdPrefix?: string; runId?: string } = {}
  ): Promise<RunStartResult> {
    return this.serialize(async () => {
      if (this.activeRun) {
        return { ok: false, error: "A scrape run is already in progress." };
      }

      const runId = options.runId ?? this.createRunId(options.runIdPrefix);
      const immutableConfig = freezeConfig(config);
      const abortController = new AbortController();
      this.state = "preparing";

      let control: RunControl;
      try {
        control = await startRunner({
          runId,
          config: immutableConfig,
          abortSignal: abortController.signal,
          registerSeleniumDriver: (driver) => this.registerSeleniumDriver(runId, driver),
          registerChildProcess: (childProcess) => this.registerChildProcess(runId, childProcess)
        });
      } catch {
        this.state = "failed";
        return { ok: false, error: "Unable to prepare the scrape run." };
      }

      const activeRun: ActiveRun = {
        runId,
        config: immutableConfig,
        state: "running",
        abortController,
        control,
        childProcesses: new Set(),
        temporaryFiles: new Set(),
        leases: new Set()
      };
      this.activeRun = activeRun;
      this.state = "running";

      const completion = control.finished
        .catch(() => undefined)
        .then(() => this.finalize(runId));
      this.completions.set(runId, completion);
      void completion.finally(() => this.completions.delete(runId));
      return { ok: true, runId };
    });
  }

  async stop(): Promise<boolean> {
    const activeRun = await this.serialize(async () => {
      if (!this.activeRun || this.activeRun.state === "stopping") {
        return undefined;
      }
      this.activeRun.state = "stopping";
      this.state = "stopping";
      this.activeRun.abortController.abort();
      return this.activeRun;
    });
    if (!activeRun) {
      return false;
    }

    await activeRun.seleniumDriver?.quit().catch(() => undefined);
    await Promise.all([...activeRun.childProcesses].map((childProcess) => Promise.resolve(childProcess.terminate()).catch(() => undefined)));
    await activeRun.control.stop();
    await this.waitForCompletion(activeRun.runId);
    return true;
  }

  async markTerminal(runId: string, state: Extract<RunCoordinatorState, "completed" | "failed" | "cancelled">): Promise<void> {
    await this.serialize(async () => {
      if (!this.activeRun || this.activeRun.runId !== runId) {
        return;
      }
      this.activeRun.state = this.activeRun.state === "stopping" ? "cancelled" : state;
      this.state = this.activeRun.state;
    });
  }

  registerChildProcess(runId: string, childProcess: ChildProcessControl): boolean {
    return this.registerForActiveRun(runId, (activeRun) => activeRun.childProcesses.add(childProcess));
  }

  registerSeleniumDriver(runId: string, driver: SeleniumDriverControl): boolean {
    return this.registerForActiveRun(runId, (activeRun) => {
      activeRun.seleniumDriver = driver;
    });
  }

  registerTemporaryFile(runId: string, filePath: string): boolean {
    return this.registerForActiveRun(runId, (activeRun) => activeRun.temporaryFiles.add(filePath));
  }

  registerLease(runId: string, lease: string): boolean {
    return this.registerForActiveRun(runId, (activeRun) => activeRun.leases.add(lease));
  }

  async waitForCompletion(runId: string): Promise<void> {
    await this.completions.get(runId);
  }

  private registerForActiveRun(runId: string, register: (activeRun: ActiveRun) => void): boolean {
    if (!this.activeRun || this.activeRun.runId !== runId) {
      return false;
    }
    register(this.activeRun);
    return true;
  }

  private async finalize(runId: string): Promise<void> {
    await this.serialize(async () => {
      if (!this.activeRun || this.activeRun.runId !== runId) {
        return;
      }
      if (this.activeRun.state === "stopping") {
        this.activeRun.state = "cancelled";
      } else if (this.activeRun.state === "preparing" || this.activeRun.state === "running") {
        this.activeRun.state = this.activeRun.abortController.signal.aborted ? "cancelled" : "failed";
      }
      this.state = this.activeRun.state;
      this.activeRun = null;
    });
  }

  private async serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.transitionQueue.then(operation, operation);
    this.transitionQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }
}
