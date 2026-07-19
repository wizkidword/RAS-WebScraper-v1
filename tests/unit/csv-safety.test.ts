import { describe, expect, it } from "vitest";
import { neutralizeSpreadsheetFormula } from "../../src/shared/csv-safety";

describe("spreadsheet-safe CSV cells", () => {
  it("neutralizes every formula-leading character after optional whitespace", () => {
    for (const value of ["=SUM(A1:A2)", "+1+1", "-42", "@HYPERLINK(\"https://example.test\")", "  =1+1"]) {
      const safe = neutralizeSpreadsheetFormula(value);
      expect(safe.startsWith("'")).toBe(true);
      expect(safe.slice(1)).toBe(value);
    }
  });

  it("preserves ordinary CSV values without adding a text marker", () => {
    expect(neutralizeSpreadsheetFormula("Example, Inc.")).toBe("Example, Inc.");
    expect(neutralizeSpreadsheetFormula("2026-07-18")).toBe("2026-07-18");
    expect(neutralizeSpreadsheetFormula(42)).toBe("42");
  });
});
