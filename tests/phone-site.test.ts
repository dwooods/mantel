/**
 * The phone site as one website: one frame on every page, five tabs, settings behind the profile button (David's
 * brief, 2026-12-22). Home's own tests are in home-page.test.ts.
 * Pages run in workerd against fake Skylight and fake Access; nothing real is read or written.
 *
 * What matters: every page a person opens has the same frame; only navigation and Add are pinned; a list that can't be
 * read says why; the Photos link only ever points at the home network.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { repeatWords, shortDate, uploadUrl } from "../worker/home-words";
import { PAGE_STYLE } from "../worker/page-style";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const TIMEZONE = "America/Los_Angeles";
const BASE = { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: TIMEZONE, ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD };

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = (await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  keys = { privateKey: pair.privateKey, jwk: { ...jwk, kid: "test-key-1", alg: "RS256", use: "sig" } };
}, 120_000);

afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
async function accessToken(display = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const who = display ? { sub: "", common_name: DISPLAY_ID } : { sub: "person-1", email: "person@example.com" };
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...who }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

async function boot(bindings: Record<string, string> = {}, signedIn = true): Promise<void> {
  fake = new FakeSkylight();
  fake.accessKeys = { keys: [keys.jwk] };
  mf = start(built, { fake, bindings: { ...BASE, ...bindings }, sessionClass: "TestSession" });
  if (signedIn) await mf.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "seed", args: [fake.credential(HOUR)] }) });
}

async function get(path: string, display = false): Promise<{ status: number; text: string; headers: Headers }> {
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken(display) } });
  return { status: res.status, text: await res.text(), headers: res.headers };
}


describe("the short addresses open Home", () => {
  it("sends the bare host and /app to Home, but only with an Access token (David, 2026-12-17)", async () => {
    await boot();
    for (const path of ["/", "/app"]) {
      const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() }, redirect: "manual" });
      expect(res.status, path).toBe(302);
      expect(res.headers.get("Location"), path).toBe("/app/");
      const bare = await mf!.dispatchFetch(`${ORIGIN}${path}`, { redirect: "manual" });
      expect(bare.status, path).toBe(401);
      expect(bare.headers.get("Location"), path).toBeNull();
    }
    const other = await mf!.dispatchFetch(`${ORIGIN}/apps`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() }, redirect: "manual" });
    expect(other.status).toBe(404);
  });
});

describe("the phone site as a Home Screen app (David, 2026-12-22)", () => {
  /** A PNG's size and whether it can be see-through, read from its own bytes. */
  function pngFacts(src: string): { size: string; seeThrough: boolean } {
    const b64 = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(src)?.[1];
    if (!b64) throw new Error(`not a PNG inside the page: ${src.slice(0, 60)}`);
    const bytes = Buffer.from(b64, "base64");
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    const colourType = bytes[25]!;
    return { size: `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, seeThrough: colourType === 4 || colourType === 6 || bytes.includes("tRNS") };
  }

  it("every page asks for the manifest with the Access cookie and carries the iPhone icon inside itself", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    for (const path of ["/app/calendar", "/app/meal-plan", "/app/more", "/app/setup", "/app/add", "/app/countdowns"]) {
      const { text, headers } = await get(path);
      const head = text.slice(0, text.indexOf("</head>"));
      // Without use-credentials the browser leaves the cookie out and Access answers with its sign-in page.
      expect(head, path).toContain('<link rel="manifest" href="/app/manifest.webmanifest" crossorigin="use-credentials">');
      // An iPhone fetches an icon file with no cookie: it must never be an address.
      const icons = [...head.matchAll(/<link rel="apple-touch-icon"[^>]*href="([^"]*)"/g)].map((m) => m[1]!);
      expect(icons, path).toHaveLength(1);
      expect(pngFacts(icons[0]!), path).toEqual({ size: "180x180", seeThrough: false });
      expect(head, path).toContain('<meta name="apple-mobile-web-app-title" content="Mantel">');
      expect(head, path).toContain("viewport-fit=cover");
      const csp = headers.get("Content-Security-Policy")!;
      expect(csp, path).toContain("manifest-src 'self'");
      // data: only, so a page still can't load a picture from anywhere.
      expect(csp, path).toContain("img-src data:;");
    }
  });

  it("the manifest opens Home full screen, and Access's way back after a sign-in stays inside the app", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const { status, text, headers } = await get("/app/manifest.webmanifest");
    expect(status).toBe(200);
    expect(headers.get("Content-Type")).toContain("application/manifest+json");
    const m = JSON.parse(text) as { name: string; start_url: string; scope: string; display: string; icons: { src: string; sizes: string; purpose: string }[] };
    expect(m.name).toBe("Mantel");
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/app/");
    expect((await get(m.start_url)).status).toBe(200);
    for (const inside of [m.start_url, "/app/more", "/cdn-cgi/access/authorized"]) expect(inside.startsWith(m.scope), inside).toBe(true);
    expect(m.icons.map((i) => `${i.sizes} ${i.purpose}`)).toEqual(["192x192 any", "512x512 any", "512x512 maskable"]);
    for (const i of m.icons) expect(pngFacts(i.src)).toEqual({ size: i.sizes, seeThrough: false });
  });

  it("the manifest is behind Access like everything else, and read only", async () => {
    await boot();
    expect((await mf!.dispatchFetch(`${ORIGIN}/app/manifest.webmanifest`)).status).toBe(401);
    const post = await mf!.dispatchFetch(`${ORIGIN}/app/manifest.webmanifest`, { method: "POST", headers: { "Cf-Access-Jwt-Assertion": await accessToken() } });
    expect(post.status).toBe(405);
  });
});

describe("a list that can't be read says why", () => {
  it("names a failing check and links to Set up when Skylight is signed out", async () => {
    await boot({ WRITE_BACKEND: "skylight" }, false);
    for (const path of ["/app/calendar", "/app/meal-plan"]) {
      // 503: the list itself can't be read; the strip says why, above the error.
      const { status, text } = await get(path);
      expect(status, path).toBe(503);
      expect(text, path).toMatch(/<a class="alert" href="\/app\/setup"><b>1 thing needs attention<\/b><ul><li>Skylight: Signed out\./);
    }
  });

  it("shows no strip when nothing needs attention", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    for (const path of ["/app/calendar", "/app/meal-plan"]) expect((await get(path)).text, path).not.toContain('class="alert"');
  });
});

describe("Set up checks every connection (design review finding 1)", () => {
  it("says Skylight works only after a real read, and says signed out plainly", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const ok = await get("/app/setup");
    expect(ok.status, ok.text).toBe(200);
    // One row of square tiles (David, 2026-12-05): colour, symbol and short name, with the full words for screen readers.
    expect(ok.text).toContain('<li class="tile ok" title="Skylight: Working. Signed in."><span class="sym" aria-hidden="true">✓</span><span class="nm" aria-hidden="true">Skylight</span><span class="st-sr">Skylight: Working. Signed in.</span></li>');
    expect(ok.text).not.toMatch(/Read today|\d s \(/);
    // Status is a display: no row opens anything (David, 2026-12-05: "Status should be a display").
    // Status and Refresh share one box (David, 2026-12-06); Refresh is the box's only link.
    const status = ok.text.slice(ok.text.indexOf('<section class="card st-box">'), ok.text.indexOf('<div class="st-tabs">'));
    expect(status).toContain('<div class="st-top"><h2>Status</h2><a class="btn" href="/app/setup">Refresh</a></div><ul class="tiles">');
    expect(status).toContain("Skylight");
    expect(status.match(/<a /g)).toHaveLength(1);
    expect(status).toMatch(/<\/section>$/);
    expect(ok.text).not.toContain('<div class="acts"><a class="btn" href="/app/setup">Refresh</a>');
    await mf!.dispose();
    await boot({ WRITE_BACKEND: "skylight" }, false);
    const out = await get("/app/setup");
    // A problem is spelled out under the tiles, not left to colour.
    expect(out.text).toContain('<li class="tile bad" title="Skylight: Needs attention. Signed out.');
    expect(out.text).toContain('<span class="state bad">Needs attention.</span> Skylight: Signed out.');
  });

  it("a failed Skylight read is not called working", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    fake.events = "not json" as unknown as typeof fake.events;
    const res = await get("/app/setup");
    expect(res.text).not.toContain('<li class="tile ok" title="Skylight:');
  });

  it("the wall shows as seen only after the display's own token has called", async () => {
    await boot({ WRITE_BACKEND: "skylight", DISPLAY_CLIENT_ID: DISPLAY_ID });
    // Its sign-in is set, so a wall that has never called needs attention (not "not set up").
    expect((await get("/app/setup")).text).toContain('<span class="state bad">Needs attention.</span> Mantel: Not seen yet.');
    await get("/app/week");
    expect((await get("/app/setup")).text).toContain("Not seen yet.");
    await get("/app/week", true);
    expect((await get("/app/setup")).text).toContain("Last called just now.");
  });

  it("home control with nothing connected says Not set up, not Working", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const res = await get("/app/setup");
    expect(res.text).toContain('<li class="tile off" title="Thermostats (Nest): Not set up. Not connected.">');
    expect(res.text).toContain('<span class="state">Not set up.</span> Lights and plugs (Smart Life): No keys saved.');
    // Needs attention is listed before Not set up.
    expect(res.text.indexOf("Needs attention.</span>") === -1 || res.text.indexOf("Needs attention.</span>") < res.text.indexOf("Not set up.</span>")).toBe(true);
  });
});

describe("the wall reports its own health; Manage's Wall and Photos tiles read it (David, 2026-12-09)", () => {
  const reads = { calls: 12, failed: 0, slowestMs: 700, okAgoMs: 2000, failAgoMs: null, lastFail: null };
  async function post(body: unknown, display = true): Promise<number> {
    const res = await mf!.dispatchFetch(`${ORIGIN}/app/wall-health`, {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": await accessToken(display), "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    await res.text();
    return res.status;
  }
  const tiles = (html: string) => html.slice(html.indexOf('<ul class="tiles">'), html.indexOf("</ul>", html.indexOf('<ul class="tiles">')));

  it("only the display may report, and only in the wall's exact shape", async () => {
    await boot({ WRITE_BACKEND: "skylight", DISPLAY_CLIENT_ID: DISPLAY_ID });
    expect(await post({ v: 1, reads, photos: null }, false)).toBe(403);
    expect(await post("not json")).toBe(400);
    expect(await post({ v: 1, reads: { ...reads, token: "x" }, photos: null })).toBe(400);
    expect(await post({ v: 1, reads, photos: null })).toBe(204);
  });

  it("a slow wall is amber, with why in words; a wall with failing calls is red and named on Home", async () => {
    await boot({ WRITE_BACKEND: "skylight", DISPLAY_CLIENT_ID: DISPLAY_ID });
    await post({ v: 1, reads, photos: null });
    expect(tiles((await get("/app/setup")).text)).toContain('<li class="tile ok" title="Mantel: Working. Reported just now. Slowest call in the last 5 minutes: 0.7 s.">');
    await post({ v: 1, reads: { ...reads, slowestMs: 12_400 }, photos: null });
    const slow = (await get("/app/setup")).text;
    expect(tiles(slow)).toContain('<li class="tile warn" title="Mantel: Having trouble. Slow: a call to Cloudflare took 12 s in the last 5 minutes.">');
    expect(tiles(slow)).toContain('<span class="sym" aria-hidden="true">~</span>');
    expect(slow).toContain('<span class="state">Having trouble.</span> Mantel: Slow: a call to Cloudflare took 12 s');
    expect(slow).toContain("1 thing is having trouble.");
    expect((await get("/app/")).text).not.toContain('class="alert"');
    await post({ v: 1, reads: { ...reads, calls: 6, failed: 5, lastFail: "timeout" }, photos: null });
    expect(tiles((await get("/app/setup")).text)).toContain('<li class="tile bad" title="Mantel: Needs attention. 5 of 6 calls to Cloudflare failed in the last 5 minutes (last: timed out).">');
    expect((await get("/app/")).text).toContain("<li>Mantel: 5 of 6 calls to Cloudflare failed");
  });

  it("Photos shows the NAS when the wall has one, and is unchanged with none", async () => {
    await boot({ WRITE_BACKEND: "skylight", DISPLAY_CLIENT_ID: DISPLAY_ID });
    await post({ v: 1, reads, photos: { agoMs: 60_000, nas: "none", nasOkAgoMs: null, failed: 0 } });
    expect(tiles((await get("/app/setup")).text)).toContain('title="Photo backup: Not set up.');
    await post({ v: 1, reads, photos: { agoMs: 60_000, nas: "unreachable", nasOkAgoMs: 70 * 60_000, failed: 0 } });
    let t = tiles((await get("/app/setup")).text);
    // No cloud backup here, so the NAS alone sets the colour.
    expect(t).toContain('<li class="tile warn" title="Photos: Having trouble. The NAS wasn&#39;t reached on the last run, 1 min ago. Backup: No backup storage is connected yet.">');
    await post({ v: 1, reads, photos: { agoMs: 60_000, nas: "empty", nasOkAgoMs: 70 * 60_000, failed: 0 } });
    t = tiles((await get("/app/setup")).text);
    expect(t).toContain('<li class="tile bad" title="Photos: Needs attention. The NAS photo folder listed no photos');
  });
});

describe("one frame on every page (navigation redesign, David 2026-12-05)", () => {
  const TABS = ["/app/", "/app/calendar", "/app/meal-plan", "/app/photos", "/app/family"];
  const SIDEBAR = ["/app/", "/app/calendar", "/app/meal-plan", "/app/photos", "/app/notes", "/app/polls", "/app/countdowns", "/app/house", "/app/guide", "/app/more"];
  const links = (html: string, cls: string): string[] => [...html.matchAll(new RegExp(`<a class="${cls}" href="([^"]+)"`, "g"))].map((m) => m[1]!);
  const current = (html: string, cls: string): string[] => [...html.matchAll(new RegExp(`<a class="${cls}" href="([^"]+)" aria-current="page"`, "g"))].map((m) => m[1]!);

  it("every page has the sidebar and the tab bar, with every section one tap away and at most one marked", async () => {
    await boot({ WRITE_BACKEND: "skylight", TEXTS_MAILBOX: "wall@example.com", TEXTS_FORWARDER: "your.name@gmail.com", TEXTS_SENDERS: "+15550100=Name" });
    for (const path of ["/app/", "/app/family", "/app/more/name", "/app/add", "/app/setup/skylight", "/app/setup/new-events", "/app/setup/home", "/app/texts/people", "/app/calendar-links", "/app/calendar", "/app/meal-plan", "/app/meal-plan/add", "/app/setup", "/app/more"]) {
      const { status, text } = await get(path);
      expect(status, path).toBe(200);
      // Adding is a job with an end: Cancel at the top left, and no tabs to lose it by.
      const job = path.endsWith("/add");
      expect(text.includes('<body class="task">'), path).toBe(job);
      expect(/<div class="nav-bar"><a class="up cancel" href="[^"]+">Cancel<\/a>/.test(text), path).toBe(job);
      expect(text, path).toMatch(/<body(?: class="task")?><aside class="side"><a class="brand" href="\/app\/">/);
      expect(links(text, "nav-link"), path).toEqual(SIDEBAR);
      expect(links(text, "tab"), path).toEqual(job ? [] : TABS);
      expect(text, path).toMatch(job ? /<\/main><\/div><\/body><\/html>$/ : /<\/main><\/div><nav class="tabs" aria-label="Sections">.*<\/nav><\/body><\/html>$/);
      expect(current(text, "nav-link").length, path).toBeLessThanOrEqual(1);
      expect(current(text, "tab").length, path).toBeLessThanOrEqual(1);
      expect(text, path).toMatch(/<title>(?:[^<]+ · )?Mantel<\/title>/);
    }
  });

  it("the section a page belongs to is the one marked; a phone marks Family for its activities and no tab for settings, which have a way up instead", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const cases: [string, string | null, string[], string | null][] = [
      ["/app/", "/app/", ["/app/"], null],
      ["/app/calendar", "/app/calendar", ["/app/calendar"], null],
      ["/app/meal-plan", "/app/meal-plan", ["/app/meal-plan"], null],
      ["/app/family", null, ["/app/family"], null],
      ["/app/polls", "/app/polls", ["/app/family"], "/app/family"],
      ["/app/trivia", null, ["/app/family"], "/app/family"],
      ["/app/countdowns", "/app/countdowns", ["/app/family"], "/app/family"],
      ["/app/house", "/app/house", ["/app/family"], "/app/family"],
      ["/app/guide", "/app/guide", ["/app/family"], "/app/family"],
      ["/app/photos", "/app/photos", ["/app/photos"], null],
      ["/app/more", "/app/more", [], null],
      ["/app/notifications", "/app/more", [], "/app/more"],
      ["/app/setup", "/app/more", [], "/app/more"],
      ["/app/setup/skylight", "/app/more", [], "/app/more"],
      ["/app/texts/people", "/app/more", [], "/app/more"],
      ["/app/setup/home", "/app/more", [], "/app/more"],
      ["/app/calendar-links", "/app/more", [], "/app/more"],
    ];
    for (const [path, side, tab, up] of cases) {
      const text = (await get(path)).text;
      expect(current(text, "nav-link"), path).toEqual(side ? [side] : []);
      expect(current(text, "tab"), path).toEqual(tab);
      expect(links(text, "up"), path).toEqual(up ? [up] : []);
      // Settings are one tap away: the profile button, except where the page is already under them or has a way up.
      expect(text.includes('<a class="round" href="/app/more" aria-label="You and settings">'), path).toBe(up === null && path !== "/app/more");
    }
  });

  it("the sidebar is grouped by subject, and no heading names a page in its own group (David, 2026-12-28)", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const nav = /<nav aria-label="Site">(.*?)<\/nav>/s.exec((await get("/app/")).text)![1]!;
    const words = [...nav.matchAll(/<p class="nav-grp">([^<]+)<\/p>|<span>([^<]+)<\/span>|class="nav-(gap)"/g)].map((m) => (m[1] ? `# ${m[1]}` : m[2] ?? "-"));
    expect(words).toEqual(["Home", "Calendar", "Meals", "# Family", "Photos", "Notes", "Polls", "Countdowns", "# House", "Lights and heat", "House guide", "-", "Settings"]);
  });

  it("a wide screen drops the way up to Family where the sidebar lists the page, and keeps it for pages inside Settings", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    for (const path of ["/app/notes", "/app/polls", "/app/countdowns", "/app/house", "/app/guide"]) expect((await get(path)).text, path).toContain('<div class="nav-bar listed"><a class="up" href="/app/family">');
    for (const path of ["/app/notifications", "/app/setup", "/app/trivia"]) expect((await get(path)).text, path).toContain('<div class="nav-bar"><a class="up"');
    const { text } = await get("/app/notes");
    expect(text.indexOf(".nav-bar.listed{display:none}")).toBeGreaterThan(text.indexOf("@media (min-width:60rem){"));
  });

  it("the shell script is on every page but the settings pages, where keys are typed and no script may run", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    for (const path of ["/app/", "/app/calendar", "/app/family", "/app/more", "/app/add"]) {
      const { text, headers } = await get(path);
      expect(text, path).toContain('<script src="/app/shell.js" defer></script>');
      expect(text, path).not.toMatch(/<script(?! src="\/app\/[a-z-]+\.js" defer><)/);
      expect(headers.get("Content-Security-Policy"), path).not.toMatch(/script-src[^;]*(unsafe|https?:)/);
    }
    for (const path of ["/app/setup", "/app/setup?tab=skylight", "/app/setup?tab=home"]) {
      const { text, headers } = await get(path);
      expect(text, path).not.toContain("<script");
      expect(headers.get("Content-Security-Policy"), path).toMatch(/^default-src 'none'; style-src/);
    }
    const js = await get("/app/shell.js");
    expect([js.status, js.headers.get("Content-Type")]).toEqual([200, "text/javascript; charset=utf-8"]);
    expect(() => new Function(js.text)).not.toThrow();
  });

  it("the settings page is called Manage everywhere a person reads it; its address stays /app/setup (David, 2026-12-07)", async () => {
    await boot({ WRITE_BACKEND: "skylight", PHOTOS_UPLOAD_URL: "http://192.168.1.50:8789/" });
    const setup = (await get("/app/setup")).text;
    expect(setup).toContain("<title>Manage");
    expect(setup).toMatch(/<h1[^>]*>Manage<\/h1>/);
    for (const path of ["/app/setup", "/app/more", "/app/", "/app/calendar", "/app/house"]) {
      const text = (await get(path)).text;
      expect(text, path).not.toMatch(/Set up/);
    }
    // Settings is the way in to it, on a phone and in the sidebar.
    expect((await get("/app/more")).text).toMatch(/<a class="item" href="\/app\/setup"[^>]*>(?:<svg.*?<\/svg>)?(?:<[^>]+>)*Manage/);
  });

  it("every setting sits in a Set up tab; the old addresses open their tab; Settings leads to them and out", async () => {
    await boot({ WRITE_BACKEND: "skylight", PHOTOS_UPLOAD_URL: "http://192.168.1.50:8789/", TEXTS_MAILBOX: "wall@example.com", TEXTS_FORWARDER: "your.name@gmail.com", TEXTS_SENDERS: "+15550100=Name" });
    const { status, text } = await get("/app/more");
    expect(status, text).toBe(200);
    expect(links(text, "item")).toEqual(["/app/more/name", "/app/notifications", "/app/setup?tab=calendars", "/app/setup?tab=texts", "/app/setup"]);
    expect(text).toContain('<a class="btn" href="/cdn-cgi/access/logout">Sign Out</a>');
    const family = (await get("/app/family")).text;
    expect(links(family, "item")).toEqual(["/app/house", "/app/guide", "/app/notes", "/app/polls", "/app/countdowns"]);
    const setup = (await get("/app/setup")).text;
    expect([...setup.matchAll(/<label for="tab-([a-z]+)">([^<]+)<\/label>/g)].map((m) => m[2])).toEqual(["Home", "Skylight", "Photos"]);
    // The first tab is open unless the address names another; exactly one is.
    expect(setup.match(/ checked>/g)?.length).toBeGreaterThan(0);
    expect(setup).toMatch(/id="tab-home" value="home" checked>/);
    const tabs: [string, string][] = [["/app/setup/skylight", "skylight"], ["/app/setup/new-events", "calendars"], ["/app/setup/home", "home"], ["/app/calendar-links", "calendars"], ["/app/texts/people", "texts"]];
    for (const [href, tab] of tabs) {
      expect(setup, href).not.toContain(`href="${href}"`);
      expect(links(text, "item"), href).not.toContain(href);
      const res = await mf!.dispatchFetch(`${ORIGIN}${href}`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() }, redirect: "manual" });
      expect(res.status, href).toBe(302);
      expect(res.headers.get("Location"), href).toBe(`/app/setup?tab=${tab}`);
      const page = (await get(`/app/setup?tab=${tab}`)).text;
      if (tab === "calendars" || tab === "texts") {
        // The family's own settings are pages: no status, no tabs, no field for a key or a sign-in (the brief, 2026-12-22).
        expect(page, href).toContain(tab === "calendars" ? ">Calendars</h1>" : ">Who can send texts</h1>");
        for (const no of ["tab-strip", "st-box", "/app/setup/home", "/app/setup/skylight", 'type="password"', "Worker build"]) expect(page, `${href} ${no}`).not.toContain(no);
      } else {
        expect(page, href).toMatch(new RegExp(`id="tab-${tab}" value="${tab}" checked>`));
        expect(page.match(/value="[a-z]+" checked>/g), href).toHaveLength(1);
      }
      expect(current(page, "tab"), href).toEqual([]);
      expect(current(page, "nav-link"), href).toEqual(["/app/more"]);
    }
    // A Home result code rides along to the tab; anything else in it is dropped.
    const home = await mf!.dispatchFetch(`${ORIGIN}/app/setup/home?m=tuya_saved`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() }, redirect: "manual" });
    expect(home.headers.get("Location")).toBe("/app/setup?tab=home&m=tuya_saved");
    const odd = await mf!.dispatchFetch(`${ORIGIN}/app/setup/home?m=%3Cb%3E`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() }, redirect: "manual" });
    expect(odd.headers.get("Location")).toBe("/app/setup?tab=home");
    // An unknown tab opens the first one.
    expect((await get("/app/setup?tab=nope")).text).toMatch(/id="tab-home" value="home" checked>/);
    // Set up holds settings forms: the display's service token never opens it.
    expect((await get("/app/setup", true)).status).toBe(403);
    // Nor is it sent there from an old address: the old page refuses it, as before.
    for (const [href] of tabs) {
      const res = await mf!.dispatchFetch(`${ORIGIN}${href}`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken(true) }, redirect: "manual" });
      expect(res.status, href).not.toBe(302);
    }
    const res = await mf!.dispatchFetch(`${ORIGIN}/app/more`, { method: "POST", headers: { "Cf-Access-Jwt-Assertion": await accessToken(), Origin: ORIGIN } });
    expect(res.status).toBe(405);
  });

  it("only navigation is pinned; actions sit with the page", () => {
    const rules = [...PAGE_STYLE.matchAll(/([^{}]+)\{[^}]*position:fixed/g)].map((m) => m[1]!.trim());
    expect(rules.sort()).toEqual([".loading", ".side", ".tabs"]);
    expect(PAGE_STYLE).not.toMatch(/\.(bar|btn|acts)[^{]*\{[^}]*position:(fixed|sticky)/);
  });

  it("a view has one filled button at most; the rest are outlined, and a delete is red (redesign, 2026-12-22)", async () => {
    const btn = PAGE_STYLE.match(/(?:^|[}`])\.btn\{([^}]*)\}/)![1]!;
    expect(btn).not.toContain("var(--fill)");
    expect(PAGE_STYLE).toMatch(/\.btn\.main\{[^}]*background:var\(--fill\)/);
    // Red words on a tint, never the solid fill: Apple never gives a destructive action the prominent style.
    expect(PAGE_STYLE).toMatch(/\.btn\.main\.danger\{[^}]*color:var\(--bad\)/);
    expect(PAGE_STYLE).not.toMatch(/\.btn\.main\.danger\{[^}]*background:var\(--bad-fill\)/);
    await boot({ WRITE_BACKEND: "skylight" });
    for (const path of ["/app/", "/app/calendar", "/app/meal-plan", "/app/family", "/app/more", "/app/add", "/app/meal-plan/add", "/app/polls", "/app/countdowns"]) {
      expect(((await get(path)).text.match(/class="btn main[^"]*"/g) ?? []).length, path).toBeLessThanOrEqual(1);
    }
  });

  it("a list's Add is a round button on a phone and a named one by the heading on a wide screen", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    for (const [path, href, label] of [["/app/", "/app/add", "Add Event"], ["/app/calendar", "/app/add?from=calendar", "Add Event"], ["/app/meal-plan", "/app/meal-plan/add", "Add Meal"]]) {
      const { text } = await get(path!);
      expect(text, path).toContain(`<a class="btn main wide-add" href="${href}">${label}</a>`);
      expect(text, path).toContain(`<a class="round plus" href="${href}" aria-label="${label}">`);
    }
  });
});

describe("helpers", () => {
  it("writes short dates in the wall's words", () => {
    expect(shortDate("2027-01-02", 2026)).toBe("Jan 2, 2027");
    expect(shortDate("2026-12-19", 2026)).toBe("Dec 19");
    expect(shortDate("not a date", 2026)).toBe("not a date");
  });

  it("says a meal's repeat rule from the library's parts, and nothing it was not given", () => {
    expect(repeatWords({ every: "week", interval: 1, weekdays: ["TH"], until: null })).toBe("Every week on Thu");
    expect(repeatWords({ every: "week", interval: 2, weekdays: ["MO", "WE"], until: "2027-01-02" })).toBe("Every 2 weeks on Mon, Wed until Sat, Jan 2");
    expect(repeatWords({ every: "day", interval: 1, until: "2026-12-31" })).toBe("Every day until Thu, Dec 31");
    expect(repeatWords({ every: "month", interval: 1, monthlyOn: "weekday", until: null })).toBe("Every month, same weekday");
    expect(repeatWords({ every: "year", interval: 1, until: null })).toBe("Every year");
    // A rule the library can't describe, a missing one, or a bad end date: no made-up words.
    expect(repeatWords({ every: "other" })).toBe("Yes, on a rule set in the Skylight app");
    expect(repeatWords(null)).toBe("Yes, on a rule set in the Skylight app");
    expect(repeatWords({ every: "week", interval: 1, until: "2026-13-40" })).toBe("Every week");
  });

  it("accepts only plain http to a private address or a .local name for the upload page", () => {
    expect(uploadUrl("http://192.168.1.50:8789/")).toBe("http://192.168.1.50:8789/");
    expect(uploadUrl("http://10.0.0.4:8789")).toBe("http://10.0.0.4:8789/");
    expect(uploadUrl("http://172.20.1.2:8789/")).toBe("http://172.20.1.2:8789/");
    expect(uploadUrl("http://mantel.local:8789/")).toBe("http://mantel.local:8789/");
    for (const bad of [undefined, "", "https://192.168.1.50:8789/", "http://8.8.8.8/", "http://172.32.0.1/", "http://192.168.1.50/x", "http://example.com/", "http://192.168.1.300/", "javascript:alert(1)"]) {
      expect(uploadUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe("Calendar shows who and every day (rubric re-score 2026-12-05)", () => {
  const ymd = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offset * 86_400_000));
  const people = {
    data: [
      { id: "11", type: "category", attributes: { label: "Alex", color: "#2F6FB0", linked_to_profile: true } },
      { id: "15", type: "category", attributes: { label: "<i>Sam", color: "red;background:url(x)", linked_to_profile: true } },
      { id: "17", type: "category", attributes: { label: "Team", color: "#fdb305", linked_to_profile: false } },
    ],
  };
  const event = (id: string, day: number, title: string, cats: string[]) => ({
    id,
    type: "calendar_event",
    attributes: { summary: title, starts_at: `${ymd(day)}T23:00:00-08:00`, ends_at: `${ymd(day)}T23:30:00-08:00`, all_day: false, location: null, recurring: false, editable: true, source: "skylight" },
    relationships: { categories: { data: cats.map((c) => ({ id: c })) } },
  });

  it("puts each person's initial on their own colour, never a label, and a bad colour never reaches a style", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    fake.categories = people;
    fake.events = { data: [event("700", 0, "Dentist", ["11", "15", "17"])] };
    const { text } = await get("/app/calendar");
    expect(text).toContain('<span class="who"><i style="--c:#2f6fb0;--t:#ffffff" aria-hidden="true">A</i><i style="--c:#8a8f98;--t:#1d2129" aria-hidden="true">&lt;</i><span class="sr">For Alex, &lt;i&gt;Sam</span></span>');
    expect(text).not.toContain("url(x)");
    expect(text).not.toMatch(/>T<\/i>/);
  });

  it("lists all fourteen days; an empty day says Nothing planned and opens Add an event on that day", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    fake.events = { data: [event("701", 2, "Swim", [])] };
    const { text } = await get("/app/calendar");
    expect(text.match(/<p class="day(?: now)?" id/g)).toHaveLength(14);
    expect(text.match(/class="ev plan"/g)).toHaveLength(13);
    expect(text).toContain(`<a class="ev plan" href="/app/add?date=${ymd(1)}&amp;from=calendar"><span class="none">Nothing planned</span><b>Add</b></a>`);
    expect(text).not.toContain(`href="/app/add?date=${ymd(2)}"`);
    expect(text).not.toContain("Nothing planned in the next two weeks");
    const add = await get(`/app/add?date=${ymd(1)}`);
    expect(add.text).toMatch(new RegExp(`id="date" name="date"[^>]*value="${ymd(1)}"`));
    // A day in the past, a year out or not a date is ignored: the form opens on today.
    for (const bad of [ymd(-1), ymd(400), "2026-02-31", "x"]) expect((await get(`/app/add?date=${bad}`)).text, bad).toMatch(new RegExp(`id="date" name="date"[^>]*value="${ymd(0)}"`));
  });

  it("Today ends with tonight's dinner, as the wall pins it: the meal, or Plan when none, or nothing if meals can't be read", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    // The test changes Skylight behind Mantel's back, so pages must not keep the last answer (kept-answers.test.ts).
    await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "keepFor", args: [0] }) });
    fake.events = { data: [event("701", 0, "Swim", [])] };
    fake.mealSittings = {
      data: [
        { id: "901", type: "meal_sitting", attributes: { summary: "<b>Tacos</b>", instances: [ymd(0)], recurring: false }, relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: null } } },
        { id: "902", type: "meal_sitting", attributes: { summary: "Tomorrow's chili", instances: [ymd(1)], recurring: false }, relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: null } } },
      ],
    };
    let text = (await get("/app/calendar")).text;
    expect(text).toMatch(/action="\/app\/meal-plan\/meal\?from=calendar"[^>]*><input type="hidden" name="id" value="901">.*?<button type="submit" class="ev meal">.*?<b>&lt;b&gt;Tacos&lt;\/b&gt;<\/b><small>Dinner<\/small><\/span><\/button>/);
    expect(text.indexOf("Swim")).toBeLessThan(text.indexOf('class="ev meal"'));
    expect(text.indexOf('class="ev meal"')).toBeLessThan(text.indexOf(`<p class="day" `, text.indexOf("Today,") + 1));
    expect(text).not.toContain("chili");
    fake.mealSittings = { data: [] };
    text = (await get("/app/calendar")).text;
    expect(text).toContain(`<a class="ev plan dinner" href="/app/meal-plan/add?date=${ymd(0)}&amp;kind=Dinner"><span class="none">Dinner: nothing planned</span><b>Plan</b></a>`);
    fake.failing.add("/meals/sittings");
    text = (await get("/app/calendar")).text;
    expect(text).toContain("Swim");
    expect(text).not.toMatch(/>Dinner[<:]/);
  });

  it("an event that has ended says Ended in words", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const early = { ...event("702", 0, "Breakfast run", []), attributes: { ...event("702", 0, "x", []).attributes, summary: "Breakfast run", starts_at: `${ymd(0)}T00:00:00-08:00`, ends_at: `${ymd(0)}T00:01:00-08:00` } };
    // Tomorrow, so it is never over: today's 11 to 11:30 PM had this fail for the last half hour of every day.
    fake.events = { data: [early, event("703", 1, "Later", [])] };
    const { text } = await get("/app/calendar");
    expect(text).toMatch(/class="ev past"><span class="ev-text"><b>Breakfast run<\/b><small>12 to 12:01 AM\. Ended<\/small>/);
    expect(text).toMatch(/<b>Later<\/b><small>11 to 11:30 PM<\/small>/);
  });

  it("Set up's headline never says everything works when something isn't set up", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const { text } = await get("/app/setup");
    expect(text).toMatch(/<p class="checked">Everything set up is working\. 4 things are not set up\. Checked [^<]+\.<\/p>/);
    // Settings are tabs under the status (David's card, 2026-12-05: "Tabs").
    expect(text).toContain('<div class="tab-strip"><label for="tab-home">Home</label>');
    expect(text).toContain('<a class="btn" href="/app/setup">Refresh</a>');
    expect(text).not.toContain("Check again");
  });
});

describe("no dead ends in an app with no address bar (David's brief, 2026-12-22)", () => {
  const page = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}, signedIn = true) => {
    const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { ...init, redirect: "manual", headers: { Accept: "text/html,application/xhtml+xml", ...(signedIn ? { "Cf-Access-Jwt-Assertion": await accessToken() } : {}), ...init.headers } });
    return { status: res.status, type: res.headers.get("Content-Type") ?? "", text: await res.text() };
  };

  it("a person who opens an address that isn't there, or a form's own address, gets a page with the way Home", async () => {
    await boot();
    for (const [path, status] of [["/app/nope", 404], ["/app/calendar/change/commit", 405], ["/app/week/x", 404]] as const) {
      const got = await page(path);
      expect(got.status, path).toBe(status);
      expect(got.type, path).toMatch(/^text\/html/);
      expect(got.text, path).toContain('<a class="btn main" href="/app/">Go Home</a>');
      expect(got.text, path).toContain('<nav class="tabs"');
    }
  });

  it("a script or the wall still gets the short answer, and nobody without a sign-in learns which pages exist", async () => {
    await boot();
    expect(await get("/app/nope")).toMatchObject({ status: 404, text: "Not found" });
    expect(await get("/app/nope", true)).toMatchObject({ status: 404, text: "Not found" });
    for (const path of ["/app/nope", "/app/calendar"]) {
      const got = await page(path, {}, false);
      expect(got.status, path).toBe(401);
      expect(got.text, path).toContain("Your sign-in has ended.");
      expect(got.text, path).not.toContain("<nav");
    }
  });

  it("a form sent after the sign-in ended gets the Sign In page, and nothing is saved", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const got = await page("/app/polls/add", { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" }, body: "question=Pizza%3F&choice=Yes&choice=No&closes=all" }, false);
    expect(got.status).toBe(401);
    expect(got.text).toContain('<a href="/app/">Sign In</a>');
    expect((await get("/app/polls")).text).not.toContain("Pizza?");
  });

  it("a page that breaks says so with a way out, never what broke, and after a save never claims nothing was saved", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const broken = { "X-Test-Break": "ROOM" };
    const got = await page("/app/polls", { headers: broken });
    expect(got.status).toBe(500);
    expect(got.type).toMatch(/^text\/html/);
    expect(got.text).toContain("<h1>Something went wrong</h1>");
    expect(got.text).toContain('href="/app/"');
    expect(got.text).not.toMatch(/family words|RangeError|saved/);
    const save = await page("/app/polls/add", { method: "POST", headers: { ...broken, Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" }, body: "question=Pizza%3F&choice=Yes&choice=No&closes=all" });
    expect(save.status, save.text).toBe(500);
    expect(save.text).toContain("This may or may not have been saved. Look for it before you try again.");
    expect(save.text).not.toMatch(/family words|RangeError/);
  });
});
