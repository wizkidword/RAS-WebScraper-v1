import { isIP } from "node:net";
import { isAbsolute, relative, resolve } from "node:path";

function normalizeIpAddress(value: string): string {
  return value.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%", 1)[0] ?? "";
}

export function normalizeHostname(value: string): string | null {
  const candidate = value.trim();
  if (!candidate) {
    return null;
  }

  try {
    const parsed = new URL(candidate.includes("://") ? candidate : `http://${candidate}`);
    return parsed.hostname.toLowerCase().replace(/\.+$/, "") || null;
  } catch {
    return null;
  }
}

export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol) && Boolean(parsed.hostname) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function hostnameMatchesAllowedDomain(hostname: string, allowedDomain: string, includeSubdomains = true): boolean {
  const normalizedHostname = normalizeHostname(hostname);
  const normalizedDomain = normalizeHostname(allowedDomain);
  if (!normalizedHostname || !normalizedDomain) {
    return false;
  }

  return normalizedHostname === normalizedDomain || (includeSubdomains && normalizedHostname.endsWith(`.${normalizedDomain}`));
}

export function isTcdbHostname(hostname: string): boolean {
  return hostnameMatchesAllowedDomain(hostname, "tcdb.com", true);
}

export function isPathWithinRoot(rootPath: string, candidatePath: string): boolean {
  try {
    const absoluteRoot = resolve(rootPath);
    const absoluteCandidate = isAbsolute(candidatePath) ? resolve(candidatePath) : resolve(absoluteRoot, candidatePath);
    const relativePath = relative(absoluteRoot, absoluteCandidate);
    return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
  } catch {
    return false;
  }
}

export function neutralizeCsvCell(value: string | number | boolean | undefined | null): string {
  const text = String(value ?? "");
  return /^\s*[=+\-@]/.test(text) ? `'${text}` : text;
}

export function didDeleteRows(rowsChanged: number): boolean {
  return Number.isFinite(rowsChanged) && rowsChanged > 0;
}

export function isPrivateOrLoopbackIpAddress(value: string): boolean {
  const address = normalizeIpAddress(value);
  const version = isIP(address);
  if (version === 0) {
    return true;
  }

  if (version === 4) {
    const [first = 0, second = 0] = address.split(".").map(Number);
    return (
      first === 0 ||
      first === 10 ||
      first === 127 ||
      first >= 224 ||
      (first === 100 && second >= 64 && second <= 127) ||
      (first === 169 && second === 254) ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 198 && (second === 18 || second === 19))
    );
  }

  if (address.startsWith("::ffff:")) {
    return isPrivateOrLoopbackIpAddress(address.slice("::ffff:".length));
  }

  return (
    address === "::" ||
    address === "::1" ||
    address.startsWith("fc") ||
    address.startsWith("fd") ||
    address.startsWith("fe8") ||
    address.startsWith("fe9") ||
    address.startsWith("fea") ||
    address.startsWith("feb") ||
    address.startsWith("ff")
  );
}
