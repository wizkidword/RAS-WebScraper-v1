import type { RunManifest, SessionHealthCheck, SessionHealthState, SessionProfile } from "../../shared/types";

function comparablePathname(value: string): string {
  return value.length > 1 ? value.replace(/\/+$/, "") : value;
}

function sameOriginAndPath(left: string, right: string): boolean {
  try {
    const leftUrl = new URL(left);
    const rightUrl = new URL(right);
    return leftUrl.origin === rightUrl.origin && comparablePathname(leftUrl.pathname) === comparablePathname(rightUrl.pathname);
  } catch {
    return false;
  }
}

export function isSessionHealthCheckReady(check: SessionHealthCheck | undefined): check is SessionHealthCheck {
  return Boolean(check?.url && (check.expectedUrl || check.expectedSelector));
}

/** Evaluates only the navigation result; browser setup and selector lookup stay in SessionManager. */
export function evaluateSessionHealthNavigation(
  check: SessionHealthCheck,
  currentUrl: string,
  selectorFound: boolean
): SessionHealthState {
  if (check.expectedUrl && !sameOriginAndPath(check.expectedUrl, currentUrl)) {
    return {
      status: "expired",
      message: "The health-check page redirected somewhere other than the expected signed-in page."
    };
  }
  if (check.expectedSelector && !selectorFound) {
    return {
      status: "expired",
      message: "The expected signed-in page marker was not found."
    };
  }
  return {
    status: "healthy",
    message: "The configured signed-in page checks passed."
  };
}

/** A deliberately narrow guard against a scheduled scrape being counted as success after a login redirect. */
export function capturedOnlyConfiguredLoginPage(manifest: RunManifest, profile: SessionProfile): boolean {
  if (!profile.loginUrl || manifest.pages.length !== 1) {
    return false;
  }
  const onlyPage = manifest.pages[0];
  const finalUrl = onlyPage.identity?.finalUrl ?? onlyPage.url;
  return sameOriginAndPath(finalUrl, profile.loginUrl);
}
