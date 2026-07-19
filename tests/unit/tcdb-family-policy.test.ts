import { describe, expect, it } from "vitest";
import { resolveTcdbFamilyExpansion } from "../../src/shared/tcdb-family-policy";

describe("TCDB family expansion policy", () => {
  it("keeps the normal page limit when family completion is off", () => {
    expect(
      resolveTcdbFamilyExpansion(
        { maxPages: 140, finishTcdbFamily: false, tcdbFamilyHardPageLimit: 500 },
        true
      )
    ).toMatchObject({ enabled: false, normalPageLimit: 140, hardPageLimit: 500, effectivePageLimit: 140 });
  });

  it("uses the explicitly chosen hard cap only for eligible opted-in TCDB runs", () => {
    const config = { maxPages: 140, finishTcdbFamily: true, tcdbFamilyHardPageLimit: 650 };
    expect(resolveTcdbFamilyExpansion(config, true)).toMatchObject({ enabled: true, effectivePageLimit: 650 });
    expect(resolveTcdbFamilyExpansion(config, false)).toMatchObject({ enabled: false, effectivePageLimit: 140 });
  });

  it("never resolves an effective cap below the normal page limit", () => {
    expect(
      resolveTcdbFamilyExpansion(
        { maxPages: 300, finishTcdbFamily: true, tcdbFamilyHardPageLimit: 20 },
        true
      )
    ).toMatchObject({ hardPageLimit: 300, effectivePageLimit: 300 });
  });
});
