import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ScheduledJob } from "../../shared/types";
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

export class WindowsTaskScheduler {
  constructor(
    private readonly getLaunchContext: () => TaskLaunchContext,
    private readonly log: (message: string) => void
  ) {}

  async syncAll(schedules: ScheduledJob[]): Promise<void> {
    for (const schedule of schedules) {
      await this.syncSchedule(schedule);
    }
  }

  async syncSchedule(schedule: ScheduledJob): Promise<void> {
    if (process.platform !== "win32") {
      return;
    }

    const normalized = withScheduleDefaults(schedule);
    try {
      if (!normalized.enabled || normalized.executionMode !== "windows-task") {
        await this.deleteSchedule(normalized.id);
        return;
      }

      await this.runPowerShell(buildRegistrationScript(normalized, this.getLaunchContext()));
    } catch (error) {
      this.log(
        `Windows Task Scheduler sync failed for "${normalized.name}": ${error instanceof Error ? error.message : String(error)}`
      );
      throw error;
    }
  }

  async deleteSchedule(scheduleId: string): Promise<void> {
    if (process.platform !== "win32") {
      return;
    }

    try {
      await this.runPowerShell(buildUnregisterScript(scheduleId));
    } catch (error) {
      this.log(
        `Windows Task Scheduler cleanup failed for ${scheduleId}: ${error instanceof Error ? error.message : String(error)}`
      );
      throw error;
    }
  }

  private async runPowerShell(script: string): Promise<void> {
    await execFileAsync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], {
      windowsHide: true
    });
  }
}
