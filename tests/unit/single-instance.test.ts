import { describe, expect, it } from "vitest";
import { readForwardedScheduleId, readRequestedScheduleId } from "../../src/main/single-instance";

describe("single-instance schedule forwarding", () => {
  it("reads a valid scheduled-run identifier from both supported command-line forms", () => {
    expect(readRequestedScheduleId(["app.exe", "--run-schedule", "schedule-123"])).toBe("schedule-123");
    expect(readRequestedScheduleId(["app.exe", "--run-schedule=schedule-456"])).toBe("schedule-456");
  });

  it("uses the explicit forwarded schedule id before the command line", () => {
    expect(
      readForwardedScheduleId(["app.exe", "--run-schedule", "from-command-line"], { runScheduleId: "from-forwarded-data" })
    ).toBe("from-forwarded-data");
  });

  it("rejects malformed forwarded identifiers without treating them as commands", () => {
    expect(readRequestedScheduleId(["app.exe", "--run-schedule", "../../escape"])).toBeUndefined();
    expect(readForwardedScheduleId(["app.exe"], { runScheduleId: "not valid" })).toBeUndefined();
    expect(readForwardedScheduleId(["app.exe", "--run-schedule", "valid-id"], { runScheduleId: "not valid" })).toBe(
      "valid-id"
    );
  });
});
