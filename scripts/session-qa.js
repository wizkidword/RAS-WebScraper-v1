const http = require("node:http");
const { mkdir, rm, writeFile } = require("node:fs/promises");
const { existsSync } = require("node:fs");
const { join } = require("node:path");

const { AppDatabase } = require("../dist-electron/main/services/app-database.js");
const { SessionStore } = require("../dist-electron/main/services/session-store.js");
const { SessionManager } = require("../dist-electron/main/services/session-manager.js");

const OUTPUT_ROOT = join(process.cwd(), "qa-output");
const REPORT_ROOT = join(process.cwd(), "qa-reports");

function timestampSlug() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function readBodyCookies(req) {
  const raw = req.headers.cookie || "";
  return raw.split(";").map((part) => part.trim()).filter(Boolean);
}

async function startCookieServer() {
  const server = http.createServer((req, res) => {
    if (!req.url) {
      res.writeHead(400);
      res.end("Missing URL");
      return;
    }

    if (req.url.startsWith("/set-session")) {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": "ras_session=active; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400"
      });
      res.end(`<!doctype html><html><body><h1>Session Set</h1><p>Cookie planted.</p></body></html>`);
      return;
    }

    if (req.url.startsWith("/check-session")) {
      const hasSession = readBodyCookies(req).some((cookie) => cookie.startsWith("ras_session="));
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8"
      });
      res.end(
        `<!doctype html><html><body><h1>Session Check</h1><p id="session-state">${hasSession ? "SESSION_PRESENT" : "SESSION_MISSING"}</p></body></html>`
      );
      return;
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><body><h1>QA Server</h1></body></html>");
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unable to determine QA server port.");
  }

  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`
  };
}

async function main() {
  await mkdir(OUTPUT_ROOT, { recursive: true });
  await mkdir(REPORT_ROOT, { recursive: true });

  const suiteSlug = `session-${timestampSlug()}`;
  const suiteRoot = join(OUTPUT_ROOT, suiteSlug);
  const profilesRoot = join(suiteRoot, "session-profiles");
  const dbPath = join(suiteRoot, "app.sqlite");
  const reportJsonPath = join(REPORT_ROOT, `${suiteSlug}.json`);
  const reportMarkdownPath = join(REPORT_ROOT, `${suiteSlug}.md`);

  await mkdir(suiteRoot, { recursive: true });
  await mkdir(profilesRoot, { recursive: true });

  const serverState = await startCookieServer();
  let sessionManager;
  const changeEvents = [];

  try {
    const database = await AppDatabase.create(dbPath, {
      runsPath: join(suiteRoot, "runs.json"),
      sessionsPath: join(suiteRoot, "sessions.json"),
      schedulesPath: join(suiteRoot, "schedules.json")
    });
    const sessionStore = new SessionStore(database);
    sessionManager = new SessionManager(sessionStore, profilesRoot, (profiles, state) => {
      changeEvents.push({
        at: new Date().toISOString(),
        profileCount: profiles.length,
        active: state.active,
        profileId: state.profileId
      });
    });

    const createdProfile = await sessionManager.openLoginSession({
      name: "Cookie Session QA",
      loginUrl: `${serverState.baseUrl}/set-session`
    });
    const firstDriver = sessionManager.activeDriver;
    if (!firstDriver) {
      throw new Error("Session window did not open a Chrome driver.");
    }
    await firstDriver.sleep(1200);
    const firstUrl = await firstDriver.getCurrentUrl();
    const profileDirExistsAfterCreate = existsSync(createdProfile.profileDir);
    const stateAfterOpen = sessionManager.getWindowState();
    await sessionManager.closeLoginSession();

    const profilesAfterClose = await sessionManager.listProfiles();
    const reopenedProfile = await sessionManager.openLoginSession({
      name: createdProfile.name,
      loginUrl: `${serverState.baseUrl}/check-session`,
      existingProfileId: createdProfile.id
    });
    const secondDriver = sessionManager.activeDriver;
    if (!secondDriver) {
      throw new Error("Reopened session did not have an active Chrome driver.");
    }
    await secondDriver.sleep(1200);
    const cookieState = await secondDriver.findElement({ css: "#session-state" }).getText();
    await sessionManager.closeLoginSession();

    const touchedProfile = await sessionManager.touchProfile(createdProfile.id);
    const deleted = await sessionManager.deleteProfile(createdProfile.id);
    const profilesAfterDelete = await sessionManager.listProfiles();
    const profileDirExistsAfterDelete = existsSync(createdProfile.profileDir);

    const assertions = [
      { label: "Profile directory created", passed: profileDirExistsAfterCreate },
      { label: "Session window reported active after open", passed: stateAfterOpen.active === true && stateAfterOpen.profileId === createdProfile.id },
      { label: "First navigation reached set-session page", passed: firstUrl.includes("/set-session") },
      { label: "Profile saved after close", passed: profilesAfterClose.some((profile) => profile.id === createdProfile.id) },
      { label: "Existing profile reopened", passed: reopenedProfile.id === createdProfile.id },
      { label: "Cookie persisted across reopen", passed: cookieState === "SESSION_PRESENT" },
      { label: "touchProfile updated lastUsedAt", passed: Boolean(touchedProfile?.lastUsedAt) },
      { label: "Profile delete succeeded", passed: deleted === true },
      { label: "Profile removed from store", passed: profilesAfterDelete.length === 0 },
      { label: "Profile directory removed on delete", passed: profileDirExistsAfterDelete === false }
    ];

    const report = {
      suiteSlug,
      suiteRoot,
      serverBaseUrl: serverState.baseUrl,
      createdProfileId: createdProfile.id,
      changeEvents,
      firstUrl,
      cookieState,
      assertions,
      passed: assertions.every((assertion) => assertion.passed)
    };

    await writeFile(reportJsonPath, JSON.stringify(report, null, 2), "utf8");
    await writeFile(
      reportMarkdownPath,
      [
        "# Session QA Report",
        "",
        `Generated: ${new Date().toISOString()}`,
        `Report path: ${reportMarkdownPath}`,
        `Suite output root: ${suiteRoot}`,
        `Cookie server: ${serverState.baseUrl}`,
        "",
        "## Assertions",
        "",
        ...assertions.map((assertion) => `- ${assertion.passed ? "PASS" : "FAIL"}: ${assertion.label}`),
        "",
        "## Notes",
        "",
        `- First navigation URL: ${firstUrl}`,
        `- Cookie state after reopen: ${cookieState}`,
        `- Session change events captured: ${changeEvents.length}`
      ].join("\n"),
      "utf8"
    );

    console.log(`JSON report: ${reportJsonPath}`);
    console.log(`Markdown report: ${reportMarkdownPath}`);

    if (!report.passed) {
      process.exitCode = 1;
    }
  } finally {
    if (sessionManager) {
      await sessionManager.closeLoginSession().catch(() => undefined);
    }
    await new Promise((resolve, reject) => serverState.server.close((error) => (error ? reject(error) : resolve())));
    await rm(suiteRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
