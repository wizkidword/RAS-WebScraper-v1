import { describe, expect, it } from "vitest";
import { createPageIdentity, normalizePageTextForHash } from "../../src/main/services/page-identity";

function createInput() {
  return {
    requestedUrl: "https://example.test/start",
    finalUrl: "https://example.test/final",
    declaredCanonicalUrl: "https://example.test/canonical",
    normalizedUrlKey: "https://example.test/canonical",
    retrievedAt: "2026-07-18T12:00:00.000Z",
    httpStatus: 200,
    redirectCount: 1,
    title: "Example",
    text: "A  saved\npage",
    headings: ["Example", "Saved page"],
    metadata: { "og:title": "Example", description: "Fixture" },
    textFilePath: "C:\\run\\text\\001-example.md",
    metadataFilePath: "C:\\run\\metadata\\001-example.json",
    screenshotPath: "C:\\run\\screenshots\\001-example.png",
    robotsDecision: "allowed" as const,
    sessionProfileId: "profile-1"
  };
}

describe("page identity records", () => {
  it("records provenance, output paths, and browser navigation evidence", () => {
    const identity = createPageIdentity(createInput());

    expect(identity).toMatchObject({
      requestedUrl: "https://example.test/start",
      redirectChain: ["https://example.test/start", "https://example.test/final"],
      finalUrl: "https://example.test/final",
      declaredCanonicalUrl: "https://example.test/canonical",
      normalizedUrlKey: "https://example.test/canonical",
      httpStatus: 200,
      redirectCount: 1,
      robotsDecision: "allowed",
      sessionProfileId: "profile-1"
    });
    expect(identity.contentSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(identity.normalizedTextSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(identity.headingsSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("normalizes whitespace for comparison while retaining raw content in the content hash", () => {
    const first = createPageIdentity(createInput());
    const second = createPageIdentity({ ...createInput(), text: "A saved page", metadata: { description: "Fixture", "og:title": "Example" } });

    expect(normalizePageTextForHash("A  saved\npage")).toBe("A saved page");
    expect(first.normalizedTextSha256).toBe(second.normalizedTextSha256);
    expect(first.contentSha256).not.toBe(second.contentSha256);
  });

  it("normalizes heading whitespace before creating the heading fingerprint", () => {
    const first = createPageIdentity(createInput());
    const second = createPageIdentity({ ...createInput(), headings: [" Example ", "Saved\npage"] });
    const changed = createPageIdentity({ ...createInput(), headings: ["Example", "Changed heading"] });

    expect(first.headingsSha256).toBe(second.headingsSha256);
    expect(first.headingsSha256).not.toBe(changed.headingsSha256);
  });
});
