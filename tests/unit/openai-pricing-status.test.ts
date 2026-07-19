import { describe, expect, it } from "vitest";
import {
  OPENAI_PRICING_STALE_AFTER_DAYS,
  OPENAI_PRICING_UNAVAILABLE_AFTER_DAYS,
  getOpenAiPricingStatus
} from "../../src/shared/openai-costs";

describe("OpenAI pricing status", () => {
  it("moves estimates from current to stale to unavailable at explicit ages", () => {
    const verifiedOn = "2026-04-11";

    expect(getOpenAiPricingStatus(new Date("2026-07-10T00:00:00.000Z"), verifiedOn)).toMatchObject({
      status: "current",
      ageDays: OPENAI_PRICING_STALE_AFTER_DAYS
    });
    expect(getOpenAiPricingStatus(new Date("2026-07-11T00:00:00.000Z"), verifiedOn)).toMatchObject({
      status: "stale",
      ageDays: OPENAI_PRICING_STALE_AFTER_DAYS + 1
    });
    expect(getOpenAiPricingStatus(new Date("2027-04-12T00:00:00.000Z"), verifiedOn)).toMatchObject({
      status: "unavailable",
      ageDays: OPENAI_PRICING_UNAVAILABLE_AFTER_DAYS + 1
    });
  });

  it("withholds estimates when the verification date is invalid", () => {
    expect(getOpenAiPricingStatus(new Date("2026-07-18T00:00:00.000Z"), "not-a-date")).toEqual({
      status: "unavailable",
      verifiedOn: "not-a-date"
    });
  });
});
