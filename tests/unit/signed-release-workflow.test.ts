import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("signed Windows release workflow", () => {
  it("keeps signing, checksum, and draft-release guards in the production workflow", async () => {
    const workflow = (await readFile(".github/workflows/signed-windows-release.yml", "utf8")).replace(/\r\n/g, "\n");
    const packageJson = JSON.parse(await readFile("package.json", "utf8")) as {
      scripts: Record<string, string>;
    };

    expect(workflow).toContain("environment:\n      name: production");
    expect(workflow).toContain("WIN_CSC_LINK");
    expect(workflow).toContain("WIN_CSC_KEY_PASSWORD");
    expect(workflow).toContain("npm run release:preflight");
    expect(workflow).toContain("npm run release:win");
    expect(workflow).toContain("npm run release:checksums");
    expect(workflow).toContain("npm run release:verify");
    expect(workflow).toContain("gh release create");
    expect(workflow).toContain("--draft");
    expect(workflow).toContain("Refusing to overwrite an already published release");

    expect(packageJson.scripts["release:win"]).toContain("-c.forceCodeSigning=true");
    expect(packageJson.scripts["release:win"]).toContain("-c.win.signAndEditExecutable=true");
    expect(packageJson.scripts["release:win"]).toContain("--publish never");
    expect(packageJson.scripts["release:checksums"]).toContain("pwsh.exe");
    expect(packageJson.scripts["release:verify"]).toContain("pwsh.exe");
  });

  it("fails before a release build when a required signing credential is absent", () => {
    const result = spawnSync(process.execPath, ["scripts/release-preflight.cjs", "v0.1.0"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {},
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("WIN_CSC_LINK is required for a signed Windows production release.");
    expect(result.stderr).not.toContain("undefined");
  });
});
