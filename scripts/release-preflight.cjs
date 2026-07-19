const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");

function fail(message) {
  throw new Error(`Release preflight failed: ${message}`);
}

function verifyReleaseTag(tag, version) {
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(tag)) {
    fail("RELEASE_TAG must use the v<package-version> format, for example v1.2.3.");
  }
  if (tag !== `v${version}`) {
    fail(`RELEASE_TAG ${tag} does not match package.json version ${version}.`);
  }
}

function verifySigningCredentials(environment) {
  for (const name of ["WIN_CSC_LINK", "WIN_CSC_KEY_PASSWORD"]) {
    if (!environment[name]?.trim()) {
      fail(`${name} is required for a signed Windows production release.`);
    }
  }
}

function main() {
  const packageJson = JSON.parse(readFileSync(resolve(__dirname, "..", "package.json"), "utf8"));
  const tag = process.argv[2] ?? process.env.RELEASE_TAG ?? "";

  verifyReleaseTag(tag, packageJson.version);
  verifySigningCredentials(process.env);
  console.log(`Release preflight passed for ${tag}. Signing credentials are configured without printing them.`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

module.exports = { verifyReleaseTag, verifySigningCredentials };
