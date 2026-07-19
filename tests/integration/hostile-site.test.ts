import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HUGE_CONTENT_LENGTH, startHostileSiteFixture, type HostileSiteFixture } from "../fixtures/hostile-site";

describe("hostile local site fixture", () => {
  let fixture: HostileSiteFixture;

  beforeAll(async () => {
    fixture = await startHostileSiteFixture();
  });

  afterAll(async () => {
    await fixture.close();
  });

  it("provides normal pages, cross-origin redirects, and loop redirects without internet access", async () => {
    await expect((await fetch(`${fixture.origin}/normal`)).text()).resolves.toContain("fixture page");
    const publicRedirect = await fetch(`${fixture.origin}/redirect-public`, { redirect: "manual" });
    expect(publicRedirect.status).toBe(302);
    expect(publicRedirect.headers.get("location")).toBe(`${fixture.alternateOrigin}/normal`);
    const loopRedirect = await fetch(`${fixture.origin}/redirect-loop`, { redirect: "manual" });
    expect(loopRedirect.headers.get("location")).toBe(`${fixture.origin}/redirect-loop`);
  });

  it("provides declared and chunked oversized responses", async () => {
    const declared = await fetch(`${fixture.origin}/huge-content-length`);
    expect(Number(declared.headers.get("content-length"))).toBe(HUGE_CONTENT_LENGTH);
    await declared.body?.cancel();

    const chunked = await fetch(`${fixture.origin}/huge-chunked`);
    expect(chunked.headers.get("content-length")).toBeNull();
    expect((await chunked.text()).length).toBe(2 * 1024 * 1024);
  });

  it("provides deterministic cookie, robots, page-volume, and form-control cases", async () => {
    expect((await fetch(`${fixture.origin}/protected-asset`)).status).toBe(401);
    expect((await fetch(`${fixture.origin}/protected-asset`, { headers: { cookie: "fixture_auth=approved" } })).status).toBe(200);
    await expect((await fetch(`${fixture.origin}/robots.txt`)).text()).resolves.toContain("Disallow: /blocked");
    await expect((await fetch(`${fixture.origin}/many-links`)).text()).resolves.toContain("/page-1999");
    await expect((await fetch(`${fixture.origin}/form-controls`)).text()).resolves.toContain("Continue");
  });
});
