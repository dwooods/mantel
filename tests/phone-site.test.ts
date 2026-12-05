/**
 * The phone site as one website: one frame on every page, actions with the data. Since 2026-12-05 there is no home
 * page (David: "drop it"): /app/ opens Calendar, and what needs attention shows at the top of Calendar and Meals.
 * Pages run in workerd against fake Skylight and fake Access; nothing real is read or written.
 *
 * What matters: every page a person opens has the same frame; only navigation is pinned; a failing connection is
 * named on the pages people land on; the Photos link only ever points at the home network.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { shortDate, uploadUrl } from "../worker/home-words";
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


describe("no home page: /app/ opens Calendar (David, 2026-12-05: \"drop it\")", () => {
  it("sends /app/ to the Calendar page", async () => {
    await boot();
    const res = await mf!.dispatchFetch(`${ORIGIN}/app/`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() }, redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/app/calendar");
  });
});

describe("what needs attention shows at the top of Calendar and Meals", () => {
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
    expect(ok.text).toMatch(/Skylight<\/span><span class="item-meta"><span class="dot ok"[^>]*><\/span><span class="state">Working\.<\/span> Signed in\.<\/span>/);
    expect(ok.text).not.toMatch(/Read today|\d s \(/);
    expect(ok.text).toContain('href="/app/calendar-links"');
    await mf!.dispose();
    await boot({ WRITE_BACKEND: "skylight" }, false);
    const out = await get("/app/setup");
    expect(out.text).toContain('<span class="state bad">Needs attention.</span> Signed out.');
    expect(out.text).toContain("attention.</p>");
  });

  it("a failed Skylight read is not called working", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    fake.events = "not json" as unknown as typeof fake.events;
    const res = await get("/app/setup");
    expect(res.text).not.toMatch(/Skylight<\/span><span class="item-meta"><span class="dot ok"/);
  });

  it("the wall shows as seen only after the display's own token has called", async () => {
    await boot({ WRITE_BACKEND: "skylight", DISPLAY_CLIENT_ID: DISPLAY_ID });
    expect((await get("/app/setup")).text).toContain("The wall</span><span class=\"item-meta\"><span class=\"dot off\"");
    await get("/app/week");
    expect((await get("/app/setup")).text).toContain("The wall</span><span class=\"item-meta\"><span class=\"dot off\"");
    await get("/app/week", true);
    expect((await get("/app/setup")).text).toContain("Last called just now.");
  });

  it("home control with nothing connected says Not set up, not Working", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const res = await get("/app/setup");
    expect(res.text).toMatch(/Thermostats \(Nest\)<\/span><span class="item-meta"><span class="dot off"[^>]*><\/span><span class="state">Not set up\.<\/span> Not connected\./);
    expect(res.text).toMatch(/Lights and plugs \(Smart Life\)<\/span><span class="item-meta"><span class="dot off"[^>]*><\/span><span class="state">Not set up\.<\/span> No keys saved\./);
  });
});

describe("one frame on every page (navigation redesign, David 2026-12-05)", () => {
  const SIDEBAR = ["/app/calendar", "/app/meal-plan", "/app/texts/people", "/app/house", "/app/setup"];
  const TABS = ["/app/calendar", "/app/meal-plan", "/app/house", "/app/more"];
  const links = (html: string, cls: string): string[] => [...html.matchAll(new RegExp(`<a class="${cls}" href="([^"]+)"`, "g"))].map((m) => m[1]!);
  const current = (html: string, cls: string): string[] => [...html.matchAll(new RegExp(`<a class="${cls}" href="([^"]+)" aria-current="page"`, "g"))].map((m) => m[1]!);

  it("every page has the sidebar and the tab bar, with every section one tap away and at most one marked", async () => {
    await boot({ WRITE_BACKEND: "skylight", TEXTS_MAILBOX: "wall@example.com", TEXTS_FORWARDER: "your.name@gmail.com", TEXTS_SENDERS: "+15550100=Name" });
    for (const path of ["/app/add", "/app/setup/skylight", "/app/setup/home", "/app/texts/people", "/app/calendar-links", "/app/calendar", "/app/meal-plan", "/app/meal-plan/add", "/app/setup", "/app/more"]) {
      const { status, text } = await get(path);
      expect(status, path).toBe(200);
      expect(text, path).toMatch(/<body><aside class="side"><a class="brand" href="\/app\/calendar">/);
      expect(links(text, "nav-link"), path).toEqual(SIDEBAR);
      expect(links(text, "tab"), path).toEqual(TABS);
      expect(text, path).toMatch(/<\/div><nav class="tabs" aria-label="Sections">.*<\/nav><\/body><\/html>$/);
      expect(current(text, "nav-link").length, path).toBeLessThanOrEqual(1);
      expect(current(text, "tab").length, path).toBeLessThanOrEqual(1);
      expect(text, path).toMatch(/<title>[^<]*Mantel<\/title>/);
    }
  });

  it("the section a page belongs to is the one marked; Texts and Set up are under More on a phone", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const cases: [string, string, string][] = [
      ["/app/calendar", "/app/calendar", "/app/calendar"],
      ["/app/meal-plan", "/app/meal-plan", "/app/meal-plan"],
      ["/app/setup/skylight", "/app/setup", "/app/more"],
      ["/app/setup", "/app/setup", "/app/more"],
      ["/app/texts/people", "/app/texts/people", "/app/more"],
    ];
    for (const [path, side, tab] of cases) {
      const text = (await get(path)).text;
      expect(current(text, "nav-link"), path).toEqual([side]);
      expect(current(text, "tab"), path).toEqual([tab]);
    }
    const more = (await get("/app/more")).text;
    expect(current(more, "tab")).toEqual(["/app/more"]);
    expect(current(more, "nav-link")).toEqual([]);
  });

  it("More lists everything that is not a tab", async () => {
    await boot({ WRITE_BACKEND: "skylight", PHOTOS_UPLOAD_URL: "http://192.168.1.50:8789/" });
    const { status, text } = await get("/app/more");
    expect(status, text).toBe(200);
    for (const href of ["/app/texts/people", "http://192.168.1.50:8789/", "/app/setup", "/app/setup/skylight", "/app/calendar-links", "/app/setup/home"]) expect(text, href).toContain(`<a class="item" href="${href}">`);
    const res = await mf!.dispatchFetch(`${ORIGIN}/app/more`, { method: "POST", headers: { "Cf-Access-Jwt-Assertion": await accessToken(), Origin: ORIGIN } });
    expect(res.status).toBe(405);
  });

  it("only navigation is pinned: the tab bar and the sidebar; actions sit with the page", () => {
    const rules = [...PAGE_STYLE.matchAll(/([^{}]+)\{[^}]*position:fixed/g)].map((m) => m[1]!.trim());
    expect(rules.sort()).toEqual([".side", ".tabs"]);
    expect(PAGE_STYLE).not.toMatch(/\.(bar|btn|acts|head)[^{]*\{[^}]*position:(fixed|sticky)/);
  });

  it("a list page's main action sits in the heading, before the list", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    const cal = (await get("/app/calendar")).text;
    expect(cal).toContain('<div class="head"><h1>Calendar</h1><div class="acts"><a class="btn main" href="/app/add">Add an event</a><a class="btn" href="/app/calendar-links">Subscribe to a calendar</a></div></div>');
    const meals = (await get("/app/meal-plan")).text;
    expect(meals).toContain('<div class="head"><h1>Meals</h1><div class="acts"><a class="btn main" href="/app/meal-plan/add">Add a meal</a></div></div>');
  });
});

describe("helpers", () => {
  it("writes short dates in the wall's words", () => {
    expect(shortDate("2027-01-02", 2026)).toBe("Jan 2, 2027");
    expect(shortDate("2026-12-19", 2026)).toBe("Dec 19");
    expect(shortDate("not a date", 2026)).toBe("not a date");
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
