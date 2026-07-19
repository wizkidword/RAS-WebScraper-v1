import { describe, expect, it } from "vitest";
import { describeRunHistoryCleanup, getRunHistoryTargetPage, RUN_HISTORY_PAGE_SIZE } from "../../src/renderer/hooks/use-run-history-state";

describe("run history state", () => {
  it("describes safe cleanup outcomes without exposing output paths", () => {
    expect(
      describeRunHistoryCleanup({
        historyDeleted: 2,
        outputFoldersDeleted: 1,
        outputFoldersSkipped: 3,
        protectedRuns: 0,
        databaseVacuumed: true
      })
    ).toBe("Removed 2 runs from history. Deleted 1 unshared output folder. Kept 3 shared or unverified output folders safe. Compacted the local history database.");
    expect(
      describeRunHistoryCleanup({
        historyDeleted: 0,
        outputFoldersDeleted: 0,
        outputFoldersSkipped: 0,
        protectedRuns: 1,
        databaseVacuumed: false
      })
    ).toBe("The active run was kept safe; no history was removed.");
  });

  it("keeps refreshes on a valid page after cleanup", () => {
    expect(RUN_HISTORY_PAGE_SIZE).toBe(25);
    expect(getRunHistoryTargetPage(3, 26)).toBe(2);
    expect(getRunHistoryTargetPage(2, 0)).toBe(1);
    expect(getRunHistoryTargetPage(1, 125)).toBe(1);
  });
});
