import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("Windows CI workflow", () => {
  it("keeps the required safety, test, build, and package checks in the Windows job", async () => {
    const workflow = await readFile(".github/workflows/windows-ci.yml", "utf8");

    expect(workflow).toContain("runs-on: windows-latest");
    expect(workflow).toContain("node-version: 22.12.0");
    expect(workflow).toContain("npm ci");
    expect(workflow).toContain("npm audit --audit-level=high");
    expect(workflow).toContain("npm run package:preflight");
    expect(workflow).toContain("npm run typecheck");
    expect(workflow).toContain("npm run test:unit");
    expect(workflow).toContain("npm run test:integration");
    expect(workflow).toContain("npm run build");
    expect(workflow).toContain("npm run pack");
    expect(workflow).toContain("requirements-local-enrichment.txt");
  });
});
