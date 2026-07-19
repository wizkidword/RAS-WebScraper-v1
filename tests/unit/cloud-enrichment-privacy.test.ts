import { describe, expect, it } from "vitest";
import {
  cloudEnrichmentPermission,
  redactTextForCloudEnrichment
} from "../../src/shared/cloud-enrichment-privacy";
import type { CloudEnrichmentSettings } from "../../src/shared/types";

function settings(overrides: Partial<CloudEnrichmentSettings> = {}): CloudEnrichmentSettings {
  return {
    allowCloudEnrichment: false,
    allowedOrigins: [],
    redactAllQueryParameters: false,
    redactionPatterns: [],
    ...overrides
  };
}

describe("cloud enrichment privacy", () => {
  it("requires explicit consent and enforces an exact source-origin allowlist", () => {
    expect(cloudEnrichmentPermission(settings(), "https://portal.example.com/account")).toMatchObject({
      allowed: false,
      reason: expect.stringContaining("explicitly")
    });
    expect(
      cloudEnrichmentPermission(
        settings({ allowCloudEnrichment: true, allowedOrigins: ["https://portal.example.com"] }),
        "https://portal.example.com/account"
      )
    ).toEqual({ allowed: true });
    expect(
      cloudEnrichmentPermission(
        settings({ allowCloudEnrichment: true, allowedOrigins: ["https://portal.example.com"] }),
        "https://portal.example.com.evil.test/account"
      )
    ).toMatchObject({ allowed: false, reason: expect.stringContaining("origin") });
  });

  it("always removes credential material and applies optional text redaction before cloud use", () => {
    const redacted = redactTextForCloudEnrichment(
      "Open https://portal.example.com/report?token=top-secret&view=full Authorization: Bearer abcdefghijklmnop Contact alex@example.com on +1 (555) 123-4567.",
      settings({
        redactAllQueryParameters: true,
        redactionPatterns: ["email-address", "phone-number"]
      })
    );

    expect(redacted).not.toContain("top-secret");
    expect(redacted).not.toContain("abcdefghijklmnop");
    expect(redacted).not.toContain("alex@example.com");
    expect(redacted).not.toContain("555");
    expect(redacted).toContain("[REDACTED]");
    expect(redacted).toContain("[REDACTED EMAIL]");
    expect(redacted).toContain("[REDACTED PHONE]");
  });
});
