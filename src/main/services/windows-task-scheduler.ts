import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ScheduledJob, WindowsTaskHealth } from "../../shared/types";
import { parseTimeOfDay, withScheduleDefaults } from "../../shared/schedules";

const execFileAsync = promisify(execFile);
const WINDOWS_TASK_NAME_PREFIX = "RAS WebScraper ";
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

interface TaskLaunchContext {
  executablePath: string;
  mainScriptPath: string;
  packaged: boolean;
  workingDirectory: string;
}

interface ScheduledTaskInspection {
  exists?: unknown;
  state?: unknown;
  execute?: unknown;
  arguments?: unknown;
  workingDirectory?: unknown;
}

type PowerShellRunner = (script: string) => Promise<string>;

function psString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function commandArgumentString(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

function buildTaskArgument(scheduleId: string, context: TaskLaunchContext): string {
  const scheduleFlag = `--run-schedule ${commandArgumentString(scheduleId)}`;
  return context.packaged
    ? scheduleFlag
    : `${commandArgumentString(context.mainScriptPath)} ${scheduleFlag}`;
}

function buildTriggerScript(schedule: ScheduledJob): string {
  const normalized = withScheduleDefaults(schedule);
  if (normalized.frequency === "hourly") {
    const hours = Math.max(1, normalized.intervalHours ?? 4);
    const anchor = normalized.nextRunAt
      ? `([DateTimeOffset]::Parse(${psString(normalized.nextRunAt)})).LocalDateTime`
      : `(Get-Date).AddHours(${hours})`;
    return `$trigger = New-ScheduledTaskTrigger -Once -At ${anchor} -RepetitionInterval (New-TimeSpan -Hours ${hours}) -RepetitionDuration (New-TimeSpan -Days 3650)`;
  }

  const { hour, minute } = parseTimeOfDay(normalized.timeOfDay);
  const atTime = `((Get-Date).Date.AddHours(${hour}).AddMinutes(${minute}))`;
  if (normalized.frequency === "daily") {
    return `$trigger = New-ScheduledTaskTrigger -Daily -At ${atTime}`;
  }

  const weekdays = (normalized.weekdays && normalized.weekdays.length > 0 ? normalized.weekdays : [1])
    .map((day) => WEEKDAY_NAMES[day] ?? WEEKDAY_NAMES[1])
    .join(", ");
  return `$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek @(${weekdays
    .split(", ")
    .map((day) => psString(day))
    .join(", ")}) -At ${atTime}`;
}

function buildRegistrationScript(schedule: ScheduledJob, context: TaskLaunchContext): string {
  const normalized = withScheduleDefaults(schedule);
  const taskName = `${WINDOWS_TASK_NAME_PREFIX}${normalized.id}`;
  const description = `RAS WebScraper scheduled job for ${normalized.runConfig.startUrl}`;
  const argument = buildTaskArgument(normalized.id, context);

  return [
    "$ErrorActionPreference = 'Stop'",
    `$action = New-ScheduledTaskAction -Execute ${psString(context.executablePath)} -Argument ${psString(argument)} -WorkingDirectory ${psString(context.workingDirectory)}`,
    buildTriggerScript(normalized),
    "$principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited",
    "$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 12) -MultipleInstances IgnoreNew",
    `Register-ScheduledTask -TaskName ${psString(taskName)} -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description ${psString(description)} -Force | Out-Null`
  ].join("; ");
}

function buildUnregisterScript(scheduleId: string): string {
  const taskName = `${WINDOWS_TASK_NAME_PREFIX}${scheduleId}`;
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$task = Get-ScheduledTask -TaskName ${psString(taskName)}`,
    "if ($null -ne $task) {",
    `  Unregister-ScheduledTask -TaskName ${psString(taskName)} -Confirm:$false | Out-Null`,
    "}"
  ].join(" ");
}

function buildInspectScript(scheduleId: string): string {
  const taskName = `${WINDOWS_TASK_NAME_PREFIX}${scheduleId}`;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$task = Get-ScheduledTask -TaskName ${psString(taskName)} -ErrorAction SilentlyContinue`,
    "if ($null -eq $task) { [PSCustomObject]@{ exists = $false } | ConvertTo-Json -Compress; exit 0 }",
    "$action = @($task.Actions)[0]",
    "[PSCustomObject]@{ exists = $true; state = [string]$task.State; execute = [string]$action.Execute; arguments = [string]$action.Arguments; workingDirectory = [string]$action.WorkingDirectory } | ConvertTo-Json -Compress"
  ].join("; ");
}

function normalizedPath(value: string | undefined): string {
  return (value ?? "").trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/+$/, "").toLowerCase();
}

function normalizedArgument(value: string | undefined): string {
  return (value ?? "").trim().replace(/\\/g, "/").replace(/\s+/g, " ").toLowerCase();
}

function asInspection(value: unknown): ScheduledTaskInspection | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as ScheduledTaskInspection : undefined;
}

export class WindowsTaskScheduler {
  private readonly executePowerShell: PowerShellRunner;

  constructor(
    private readonly getLaunchContext: () => TaskLaunchContext,
    private readonly log: (message: string) => void,
    executePowerShell?: PowerShellRunner,
    private readonly isWindows: () => boolean = () => process.platform === "win32"
  ) {
    this.executePowerShell = executePowerShell ?? ((script) => this.runPowerShell(script));
  }

  async syncAll(schedules: ScheduledJob[]): Promise<void> {
    for (const schedule of schedules) {
      await this.syncSchedule(schedule);
    }
  }

  async syncSchedule(schedule: ScheduledJob): Promise<void> {
    if (!this.isWindows()) {
      return;
    }

    const normalized = withScheduleDefaults(schedule);
    try {
      if (!normalized.enabled || normalized.executionMode !== "windows-task") {
        await this.deleteSchedule(normalized.id);
        return;
      }

      await this.executePowerShell(buildRegistrationScript(normalized, this.getLaunchContext()));
    } catch (error) {
      this.log(
        `Windows Task Scheduler sync failed for "${normalized.name}": ${error instanceof Error ? error.message : String(error)}`
      );
      throw error;
    }
  }

  async deleteSchedule(scheduleId: string): Promise<void> {
    if (!this.isWindows()) {
      return;
    }

    try {
      await this.executePowerShell(buildUnregisterScript(scheduleId));
    } catch (error) {
      this.log(
        `Windows Task Scheduler cleanup failed for ${scheduleId}: ${error instanceof Error ? error.message : String(error)}`
      );
      throw error;
    }
  }

  async getHealth(schedule: ScheduledJob): Promise<WindowsTaskHealth> {
    const normalized = withScheduleDefaults(schedule);
    if (!normalized.enabled) {
      return { status: "not-required", summary: "This schedule is paused, so no Windows background task is expected." };
    }
    if (normalized.executionMode !== "windows-task") {
      return { status: "not-required", summary: "This schedule runs only while the app is open." };
    }
    if (!this.isWindows()) {
      return { status: "unavailable", summary: "Windows Task Scheduler is unavailable on this operating system." };
    }

    try {
      const raw = await this.executePowerShell(buildInspectScript(normalized.id));
      const inspection = asInspection(JSON.parse(raw.replace(/^\uFEFF/, "").trim()));
      if (!inspection?.exists) {
        return { status: "missing", summary: "The Windows background task is not registered." };
      }

      const launch = this.getLaunchContext();
      const expectedArgument = buildTaskArgument(normalized.id, launch);
      const actualExecute = typeof inspection.execute === "string" ? inspection.execute : "";
      const actualArguments = typeof inspection.arguments === "string" ? inspection.arguments : "";
      const actualWorkingDirectory = typeof inspection.workingDirectory === "string" ? inspection.workingDirectory : "";
      const launchMatches =
        normalizedPath(actualExecute) === normalizedPath(launch.executablePath) &&
        normalizedArgument(actualArguments) === normalizedArgument(expectedArgument) &&
        normalizedPath(actualWorkingDirectory) === normalizedPath(launch.workingDirectory);
      const taskState = typeof inspection.state === "string" && inspection.state.trim() ? inspection.state.trim() : undefined;
      if (!launchMatches) {
        return {
          status: "stale-launch-path",
          summary: "The task is registered, but its executable, launch arguments, or working directory no longer matches this app.",
          taskState
        };
      }
      return { status: "registered", summary: "The Windows background task is registered for this app.", taskState };
    } catch {
      return { status: "unknown", summary: "The app could not inspect this Windows background task." };
    }
  }

  private async runPowerShell(script: string): Promise<string> {
    const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], {
      windowsHide: true
    });
    return stdout;
  }
}
