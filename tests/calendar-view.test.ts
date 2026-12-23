/**
 * The Calendar page's three views and its filter by person (David's brief, 2026-12-22), in workerd against fake
 * Skylight and fake Access. Nothing real is read or written.
 *
 * What matters: a day that has events never looks free and a failed read never looks empty; an event over several days
 * is on each of them; the filter hides other people's events and says whose are shown; no name or id is in an address;
 * a bad address opens today.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { daysOf, monthFrom } from "../worker/calendar-days";
import { toLocalIso } from "../worker/google-events";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

/** A zone where it is about noon now, so "40 minutes from now" and "two hours ago" are always today. */
const shift = 12 - new Date().getUTCHours();
const ZONE = shift === 0 ? "Etc/GMT" : `Etc/GMT${shift > 0 ? "-" : "+"}${Math.abs(shift)}`;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const BASE = { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: ZONE, ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID, WRITE_BACKEND: "skylight" };
const PEOPLE = {
  data: [
    { id: "31", type: "category", attributes: { label: "Mom", color: "#1f4fd1", linked_to_profile: true } },
    { id: "32", type: "category", attributes: { label: "Gran", color: "#0b8f4a", linked_to_profile: true } },
    { id: "33", type: "category", attributes: { label: "Alex", color: "#a0306f", linked_to_profile: true } },
    { id: "36", type: "category", attributes: { label: "Family", color: "#444444", linked_to_profile: true } },
  ],
};

let built: Built;
let mf: Miniflare | undefined;
let logs: string[];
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

/** A person's Access user id, or the display. */
type Who = string;
const DISPLAY = "display";
async function accessToken(who: Who): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const claims = who === DISPLAY ? { sub: "", common_name: DISPLAY_ID } : { sub: who };
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...claims }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

let sky: FakeSkylight;
async function boot(): Promise<void> {
  sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  sky.categories = PEOPLE;
  logs = [];
  mf = start(built, { fake: sky, bindings: BASE, sessionClass: "TestSession", logs });
  await op("seed", [sky.credential(60 * 60 * 1000)]);
}

async function op(name: string, args: unknown[] = []): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: name, args }) });
  return ((await res.json()) as any).result;
}

async function get(path: string, who: Who = "sub-mom"): Promise<{ status: number; html: string; location: string | null }> {
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken(who) }, redirect: "manual" });
  return { status: res.status, html: await res.text(), location: res.headers.get("Location") };
}
const MIN = 60_000;
const event = (id: string, title: string, fromMin: number, toMin: number, extra: Record<string, unknown> = {}, cats: string[] = []) => ({
  id,
  type: "calendar_event",
  attributes: { summary: title, starts_at: toLocalIso(Date.now() + fromMin * MIN, ZONE), ends_at: toLocalIso(Date.now() + toMin * MIN, ZONE), all_day: false, location: null, recurring: false, editable: true, source: "skylight", ...extra },
  relationships: { categories: { data: cats.map((c) => ({ id: c })) } },
});
function day(n: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
const dayPart = (html: string, d: string): string => html.slice(html.indexOf(`id="day-${d}"`)).split('<p class="day')[0]!;
const cell = (html: string, d: string): string => new RegExp(`<a class="cell[^>]*aria-label="[^"]*${words(d)}, [^"]*"[^>]*>.*?</span></a>`).exec(html)?.[0] ?? "";
const words = (d: string): string => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${d}T12:00:00Z`));

describe("the days a view draws", () => {
  it("weeks run Sunday to Saturday and a month fills whole weeks, over a year's end and a leap day too", () => {
    expect(daysOf("week", "2026-12-23")).toEqual(["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"]);
    expect(daysOf("week", "2026-12-20")[0]).toBe("2026-12-20");
    for (const [d, first, last, n] of [["2026-12-23", "2026-11-29", "2027-01-02", 35], ["2026-02-10", "2026-02-01", "2026-02-28", 28], ["2027-05-31", "2027-04-25", "2027-06-05", 42], ["2028-02-29", "2028-01-30", "2028-03-04", 35]] as const) {
      const days = daysOf("month", d);
      expect([days[0], days[days.length - 1], days.length], d).toEqual([first, last, n]);
    }
    expect(daysOf("list", "2026-12-23")).toHaveLength(14);
    expect([monthFrom("2026-12-31", 1), monthFrom("2027-01-31", -1), monthFrom("2027-03-31", -1)]).toEqual(["2027-01-01", "2026-12-01", "2027-02-01"]);
  });
});

describe("Week and Month", () => {
  it("marks each day's events in the grid, in words too, and lists the picked day's under it", async () => {
    await boot();
    sky.events = { data: [event("701", "Dentist", 60, 90, {}, ["31", "33"]), event("702", "Concert <b>", 24 * 60, 25 * 60, {}, ["32"])] };
    for (const view of ["week", "month"]) {
      const { status, html } = await get(`/app/calendar?view=${view}`);
      expect(status, view).toBe(200);
      const now = cell(html, day(0));
      expect(now, view).toContain('aria-current="date"');
      expect(now, view).toContain(`aria-label="Today, ${words(day(0))}, 1 event"`);
      // One dot for each person, not one for the event.
      expect(now.match(/<i style="--c:#(1f4fd1|a0306f)">/g), view).toHaveLength(2);
      expect(html, view).toMatch(/<b>Dentist<\/b>/);
      expect(html, view).not.toContain("Concert");
      const next = await get(`/app/calendar?view=${view}&date=${day(1)}`);
      expect(next.html, view).toContain("Concert &lt;b&gt;");
      expect(next.html, view).not.toContain("<b>Dentist</b>");
      expect(next.html, view).toContain(`<a class="round plus" href="/app/add?date=${day(1)}&amp;from=calendar&amp;view=${view}&amp;at=${day(1)}"`);
      expect(next.html, view).toContain(`<a href="/app/calendar?view=${view}">Today</a>`);
    }
  });

  it("an event over several days is on each of them, in the list as well", async () => {
    await boot();
    sky.events = { data: [event("703", "Camp", 0, 0, { all_day: true, starts_at: `${day(1)}T00:00:00Z`, ends_at: `${day(4)}T00:00:00Z` })] };
    const { html } = await get("/app/calendar");
    expect([0, 1, 2, 3, 4].map((n) => dayPart(html, day(n)).includes("Camp"))).toEqual([false, true, true, true, false]);
    // Whichever day it is opened from, it is looked up on its first day.
    expect([...html.matchAll(/name="id" value="703"><input type="hidden" name="date" value="([^"]+)"/g)].map((m) => m[1])).toEqual([day(1), day(1), day(1)]);
  });

  it("a day that is over offers no Add, and a free one ahead does", async () => {
    await boot();
    sky.events = { data: [] };
    const past = (await get(`/app/calendar?view=month&date=${day(-1)}`)).html;
    expect(past).toContain('<p class="note">Nothing planned.</p>');
    expect(past).not.toContain(`/app/add?date=${day(-1)}`);
    expect((await get(`/app/calendar?view=month&date=${day(2)}`)).html).toContain(`<a class="ev plan" href="/app/add?date=${day(2)}&amp;from=calendar&amp;view=month&amp;at=${day(2)}">`);
  });

  it("a failed read says so in every view, with no grid that looks free (fails if a failed read drew empty days)", async () => {
    await boot();
    sky.events = "not json" as unknown as typeof sky.events;
    for (const view of ["list", "week", "month"]) {
      const { status, html } = await get(`/app/calendar?view=${view}`);
      expect(status, view).toBe(503);
      expect(html, view).toContain("The calendar couldn't be read right now.");
      expect(html, view).not.toMatch(/class="cell|Nothing planned/);
    }
  });

  it("an address that makes no sense opens today, and the list never opens in the past", async () => {
    await boot();
    for (const bad of ["2026-02-31", "x", "1999-01-01", "2099-01-01", "<script>"]) {
      const { status, html } = await get(`/app/calendar?view=week&date=${encodeURIComponent(bad)}`);
      expect(status, bad).toBe(200);
      expect(html, bad).toContain(`id="day-${day(0)}"`);
      expect(html, bad).not.toContain("<script>");
    }
    expect((await get(`/app/calendar?date=${day(-3)}`)).html).toContain(`id="day-${day(0)}"`);
    expect((await get("/app/calendar?view=nope")).html).toContain('<a class="seg-btn" href="/app/calendar" aria-current="true">List</a>');
  });
});

describe("whose events", () => {
  it("shows one person's events, keeps the choice across views and days, and puts no name in an address", async () => {
    await boot();
    sky.events = { data: [event("701", "Dentist", 60, 90, {}, ["31", "33"]), event("702", "Practice", 120, 150, {}, ["32"]), event("704", "Bin day", 160, 170)] };
    const all = (await get("/app/calendar")).html;
    // One button beside List, Week and Month says whose events show, and opens the family's names (David, 2026-12-23).
    expect(all).toMatch(/<\/nav><button type="button" class="chip filter" popovertarget="whose" aria-label="Whose events: Everyone">/);
    const names = [...all.matchAll(/<a class="item" href="([^"]+)"[^>]*>(?:<i[^>]*><\/i>)?<span class="item-text"><span class="item-name">([^<]+)</g)].map((m) => [m[1], m[2]]);
    expect(names).toEqual([["/app/calendar", "Everyone"], ["/app/calendar?who=1", "Mom"], ["/app/calendar?who=2", "Gran"], ["/app/calendar?who=3", "Alex"]]);
    const one = (await get("/app/calendar?view=week&who=3")).html;
    expect(one).toContain("<b>Dentist</b>");
    expect(one).not.toMatch(/Practice|Bin day/);
    expect(one).toMatch(/<a class="item" href="\/app\/calendar\?view=week&amp;who=3" aria-current="true">/);
    expect(one).toMatch(/class="chip filter on" popovertarget="whose" aria-label="Whose events: Alex">/);
    // Every link that stays in the calendar's views keeps the person, but for Everyone and the other people.
    const cells = [...one.matchAll(/<a class="cell[^"]*" href="([^"]+)"/g)].map((m) => m[1]!);
    expect(cells).toHaveLength(7);
    for (const href of cells) expect(href).toContain("who=3");
    expect(one).not.toMatch(/href="[^"]*(Mom|Gran|Alex|=33)/);
    const free = (await get(`/app/calendar?view=week&who=3&date=${day(1)}`)).html;
    expect(free).toContain("Nothing for Alex");
  });

  it("a person who can't be found shows everyone and says so, never an empty calendar", async () => {
    await boot();
    sky.events = { data: [event("701", "Dentist", 60, 90, {}, ["31"])] };
    const { html } = await get("/app/calendar?who=9");
    expect(html).toContain("Showing everyone. That person couldn't be found just now.");
    expect(html).toContain("<b>Dentist</b>");
  });
});
