import { lstat, mkdir, realpath, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { isPathWithinRoot } from "../security/input-policy";

export const SESSION_PROFILE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;

export function isValidSessionProfileId(profileId: string | undefined): profileId is string {
  return typeof profileId === "string" && SESSION_PROFILE_ID_PATTERN.test(profileId);
}

/**
 * Returns the only directory owned by a profile: a direct child of the
 * application-controlled profiles root. Persisted profile paths are never an
 * authority for filesystem access.
 */
export function getSessionProfileDirectory(profilesRootDir: string, profileId: string | undefined): string | undefined {
  if (!isValidSessionProfileId(profileId)) {
    return undefined;
  }

  const root = resolve(profilesRootDir);
  const profileDir = resolve(root, profileId);
  return dirname(profileDir) === root && isPathWithinRoot(root, profileDir) ? profileDir : undefined;
}

async function assertOwnedDirectory(profilesRootDir: string, profileDir: string): Promise<void> {
  const metadata = await lstat(profileDir);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new Error("Saved-session profile directory is not a safe directory.");
  }

  const [realRoot, realProfileDir] = await Promise.all([realpath(profilesRootDir), realpath(profileDir)]);
  if (!isPathWithinRoot(realRoot, realProfileDir) || dirname(realProfileDir) !== realRoot) {
    throw new Error("Saved-session profile directory resolves outside the profile root.");
  }
}

export async function ensureSessionProfileDirectory(profilesRootDir: string, profileId: string): Promise<string> {
  const profileDir = getSessionProfileDirectory(profilesRootDir, profileId);
  if (!profileDir) {
    throw new Error("Saved-session profile ID is invalid.");
  }

  await mkdir(profilesRootDir, { recursive: true });
  try {
    await mkdir(profileDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
  await assertOwnedDirectory(profilesRootDir, profileDir);
  return profileDir;
}

/** Verifies an existing application-owned profile directory without creating a replacement. */
export async function verifySessionProfileDirectory(profilesRootDir: string, profileId: string): Promise<string> {
  const profileDir = getSessionProfileDirectory(profilesRootDir, profileId);
  if (!profileDir) {
    throw new Error("Saved-session profile ID is invalid.");
  }
  await assertOwnedDirectory(profilesRootDir, profileDir);
  return profileDir;
}

/**
 * Deletes only a verified direct child of the controlled profile root. A
 * missing directory is already cleaned up; a link or escape is rejected.
 */
export async function removeSessionProfileDirectory(profilesRootDir: string, profileId: string): Promise<boolean> {
  const profileDir = getSessionProfileDirectory(profilesRootDir, profileId);
  if (!profileDir) {
    throw new Error("Saved-session profile ID is invalid.");
  }

  try {
    await assertOwnedDirectory(profilesRootDir, profileDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }

  // Re-check immediately before removal to reduce a replacement race.
  await assertOwnedDirectory(profilesRootDir, profileDir);
  await rm(profileDir, { recursive: true, force: true, maxRetries: 2 });
  return true;
}
