const { existsSync, readFileSync } = require("node:fs");
const { resolve } = require("node:path");

const projectRoot = resolve(__dirname, "..");
const packagePath = resolve(projectRoot, "package.json");
const lockfilePath = resolve(projectRoot, "package-lock.json");
const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));

function fail(message) {
  throw new Error(`Package preflight failed: ${message}`);
}

function resourceFrom(source) {
  return packageJson.build?.extraResources?.find((resource) => resource && typeof resource === "object" && resource.from === source);
}

if (!existsSync(lockfilePath)) {
  fail("package-lock.json is required so Node dependencies can be installed with npm ci.");
}

for (const source of ["RELEASE_NOTES.md", "scripts/local_enrich.py", "scripts/requirements-local-enrichment.txt"]) {
  if (!existsSync(resolve(projectRoot, source))) {
    fail(`required packaged resource is missing: ${source}`);
  }
  const resource = resourceFrom(source);
  if (!resource || resource.to !== source) {
    fail(`${source} must be copied to the same relative resource path.`);
  }
}

const packagedScriptSources = (packageJson.build?.extraResources ?? [])
  .filter((resource) => resource && typeof resource === "object" && typeof resource.from === "string")
  .map((resource) => resource.from)
  .filter((source) => source.startsWith("scripts/"));
if (packagedScriptSources.some((source) => source !== "scripts/local_enrich.py" && source !== "scripts/requirements-local-enrichment.txt")) {
  fail("only the local enrichment helper and its pinned requirements may be shipped from scripts/.");
}

const requirements = readFileSync(resolve(projectRoot, "scripts/requirements-local-enrichment.txt"), "utf8");
for (const requirement of ["faster-whisper==1.2.1", "rapidocr-onnxruntime==1.4.4"]) {
  if (!requirements.includes(requirement)) {
    fail(`missing pinned local-enrichment requirement: ${requirement}`);
  }
}

console.log("Package preflight passed: packaged runtime resources and dependency lock are ready.");
