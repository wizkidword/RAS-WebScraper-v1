import { describe, expect, it } from "vitest";
import { createRunArtifactUrl, parseRunArtifactUrl } from "../../src/shared/run-artifacts";

describe("run artifact protocol URLs", () => {
  it("encodes and restores only a valid run-owned artifact request", () => {
    const url = createRunArtifactUrl("run-123", "page:page-1:screenshot");

    expect(url).toBe("ras-artifact://artifact/run-123/page%3Apage-1%3Ascreenshot");
    expect(parseRunArtifactUrl(url!)).toEqual({ runId: "run-123", artifactId: "page:page-1:screenshot" });
  });

  it("rejects malformed, escaped, or non-artifact URLs", () => {
    expect(parseRunArtifactUrl("file:///C:/secret.png")).toBeNull();
    expect(parseRunArtifactUrl("ras-artifact://artifact/run-123/..%2Fsecret.png")).toBeNull();
    expect(parseRunArtifactUrl("ras-artifact://other/run-123/page%3Apage-1%3Ascreenshot")).toBeNull();
    expect(createRunArtifactUrl("../run-123", "page:page-1:screenshot")).toBeUndefined();
  });
});
