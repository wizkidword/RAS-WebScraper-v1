const BASE_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: ras-artifact:",
  "media-src 'self' blob: ras-artifact:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "form-action 'none'"
];

export const PRODUCTION_RENDERER_CSP = [...BASE_DIRECTIVES, "connect-src 'self'"].join("; ");

export const DEVELOPMENT_RENDERER_CSP = [
  ...BASE_DIRECTIVES,
  "connect-src 'self' ws://localhost:* ws://127.0.0.1:* ws://[::1]:*"
].join("; ");

export function getRendererCsp(isDevelopment: boolean): string {
  return isDevelopment ? DEVELOPMENT_RENDERER_CSP : PRODUCTION_RENDERER_CSP;
}
