import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isHttpUrl } from "./input-policy";

export const MAIN_WINDOW_WEB_PREFERENCES = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webviewTag: false
} as const;

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "localhost" || normalized === "::1" || /^127(?:\.\d{1,3}){3}$/.test(normalized);
}

export function getAllowedDevelopmentRendererUrl(candidate: string | undefined): string | null {
  if (!candidate || !isHttpUrl(candidate)) {
    return null;
  }

  try {
    const parsed = new URL(candidate);
    return isLoopbackHostname(parsed.hostname) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function getBundledRendererUrl(appPath: string): string {
  return pathToFileURL(join(appPath, "dist", "index.html")).toString();
}

export function isApprovedRendererNavigation(targetUrl: string, approvedRendererUrl: string): boolean {
  try {
    const target = new URL(targetUrl);
    const approved = new URL(approvedRendererUrl);

    if (approved.protocol === "file:") {
      return target.protocol === "file:" && resolve(fileURLToPath(target)) === resolve(fileURLToPath(approved));
    }

    return target.protocol === approved.protocol && target.origin === approved.origin && !target.username && !target.password;
  } catch {
    return false;
  }
}

export function isApprovedIpcSender(
  senderUrl: string,
  approvedRendererUrl: string | null,
  isMainWindowSender: boolean
): boolean {
  return Boolean(approvedRendererUrl) && isMainWindowSender && isApprovedRendererNavigation(senderUrl, approvedRendererUrl!);
}

export function isSafeExternalHttpUrl(value: string): boolean {
  return isHttpUrl(value);
}
