import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

function uniquePaths(paths: string[]): string[] {
  return [...new Set(paths.filter(Boolean))];
}

function firstExistingPath(paths: string[]): string | undefined {
  return paths.find((candidate) => existsSync(candidate));
}

export function getEnvCandidatePaths(appPath: string, userDataPath: string, isPackaged: boolean): string[] {
  if (isPackaged) {
    return [join(userDataPath, ".env.local"), join(userDataPath, ".env")];
  }

  const executableDirectory = dirname(process.execPath);
  return uniquePaths([
    join(userDataPath, ".env.local"),
    join(executableDirectory, ".env.local"),
    join(process.cwd(), ".env.local"),
    join(appPath, ".env.local"),
    join(userDataPath, ".env"),
    join(executableDirectory, ".env"),
    join(process.cwd(), ".env"),
    join(appPath, ".env")
  ]);
}

export function resolveBundledResourcePath(...segments: string[]): string {
  const executableDirectory = dirname(process.execPath);
  const resourceRoot = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
  const candidates = uniquePaths([
    resourceRoot ? join(resourceRoot, ...segments) : "",
    join(process.cwd(), ...segments),
    join(executableDirectory, ...segments)
  ]);
  return firstExistingPath(candidates) ?? candidates[0] ?? join(process.cwd(), ...segments);
}

export function resolveOptionalAppDocumentPath(fileName: string): string | undefined {
  const executableDirectory = dirname(process.execPath);
  const resourceRoot = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
  const candidates = uniquePaths([
    resourceRoot ? join(resourceRoot, fileName) : "",
    join(process.cwd(), fileName),
    join(executableDirectory, fileName)
  ]);
  return firstExistingPath(candidates);
}

export function resolveSqlJsFilePath(file: string): string {
  const resourceRoot = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
  let resolvedFromPackage: string | undefined;

  try {
    resolvedFromPackage = require.resolve(`sql.js/dist/${file}`);
  } catch {
    resolvedFromPackage = undefined;
  }

  const candidates = uniquePaths([
    resourceRoot ? join(resourceRoot, "app.asar.unpacked", "node_modules", "sql.js", "dist", file) : "",
    resolvedFromPackage ?? "",
    join(process.cwd(), "node_modules", "sql.js", "dist", file)
  ]);

  return firstExistingPath(candidates) ?? resolvedFromPackage ?? join(process.cwd(), "node_modules", "sql.js", "dist", file);
}

export function resolveSeleniumManagerPath(): string | undefined {
  let platformDirectory: string | undefined;
  switch (process.platform) {
    case "win32":
      platformDirectory = "windows";
      break;
    case "darwin":
      platformDirectory = "macos";
      break;
    case "linux":
      platformDirectory = "linux";
      break;
    default:
      platformDirectory = undefined;
  }

  if (!platformDirectory) {
    return undefined;
  }

  const binaryName = process.platform === "win32" ? "selenium-manager.exe" : "selenium-manager";
  let resolvedFromPackage: string | undefined;

  try {
    resolvedFromPackage = require.resolve(`selenium-webdriver/bin/${platformDirectory}/${binaryName}`);
  } catch {
    resolvedFromPackage = undefined;
  }

  const resourceRoot = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
  const candidates = uniquePaths([
    resourceRoot
      ? join(resourceRoot, "app.asar.unpacked", "node_modules", "selenium-webdriver", "bin", platformDirectory, binaryName)
      : "",
    resolvedFromPackage ?? "",
    join(process.cwd(), "node_modules", "selenium-webdriver", "bin", platformDirectory, binaryName)
  ]);

  return firstExistingPath(candidates) ?? resolvedFromPackage;
}
