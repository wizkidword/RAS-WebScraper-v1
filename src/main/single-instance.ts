const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;

function validScheduleId(value: unknown): string | undefined {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value) ? value : undefined;
}

export function readCommandLineFlag(commandLine: readonly string[], flag: string): string | undefined {
  const exact = `--${flag}`;
  const prefixed = `${exact}=`;
  const index = commandLine.findIndex((value) => value === exact || value.startsWith(prefixed));
  if (index === -1) {
    return undefined;
  }

  const argument = commandLine[index];
  return argument === exact ? commandLine[index + 1] : argument.slice(prefixed.length);
}

export function readRequestedScheduleId(commandLine: readonly string[]): string | undefined {
  return validScheduleId(readCommandLineFlag(commandLine, "run-schedule"));
}

export function readForwardedScheduleId(commandLine: readonly string[], additionalData: unknown): string | undefined {
  const forwarded =
    additionalData && typeof additionalData === "object" && "runScheduleId" in additionalData
      ? validScheduleId((additionalData as { runScheduleId?: unknown }).runScheduleId)
      : undefined;
  return forwarded ?? readRequestedScheduleId(commandLine);
}
