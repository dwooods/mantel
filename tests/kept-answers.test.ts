/**
 * The phone app's Home, Calendar and Meals keep Skylight's last answer for up to a minute (David, 2026-12-31: a change
 * made in the Skylight app may take that long to show, in return for quicker pages). Run in workerd against a fake
 * Skylight and a fake Cloudflare Access; nothing real is read or written.
 *
 * What matters: going back to a page asks Skylight nothing; a change made in Mantel shows on the next page whatever its
 * outcome; an answer asked for before a change is never shown after it; a failure is never kept; and nothing but these
 * three pages ever gets a kept answer, so no change, delete, preview or kitchen screen works from one.
 */
import { webcrypto } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { toLocalIso } from "../worker/google-events";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

/** A zone where it is about noon now, so an event an hour from now is always today. */
const shift = 12 - new Date().getUTCHours();
const ZONE = shift === 0 ? "Etc/GMT" : `Etc/GMT${shift > 0 ? "-" : "+"}${Math.abs(shift)}`;
const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const BASE: Record<string, string> = { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: ZONE, ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: "0123456789abcdef0123456789abcdef.access", SKYLIGHT_WRITE_CALENDAR: "21", WRITE_BACKEND: "skylight" };
const PAGES = ["/app/", "/app/calendar", "/app/meal-plan"];

let built: Built;
let mf: Miniflare | undefined;
let sky: FakeSkylight;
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

async function token(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, sub: "sub-mom" }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

const today = (): string => toLocalIso(Date.now(), ZONE).slice(0, 10);
const event = (id: string, title: string) => ({
  id,
  type: "calendar_event",
  attributes: { summary: title, starts_at: toLocalIso(Date.now() + HOUR, ZONE), ends_at: toLocalIso(Date.now() + 2 * HOUR, ZONE), all_day: false, location: null, recurring: false, editable: true, source: "skylight" },
  relationships: { categories: { data: [] } },
});
const dinner = (id: string, title: string) => ({
  id,
  type: "meal_sitting",
  attributes: { summary: title, instances: [today()], recurring: false, rrule: null, description: null, note: null },
  relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: null }, profiles: { data: [] } },
});

async function boot(bindings = BASE): Promise<void> {
  sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  sky.events = { data: [event("701", "Dentist")] };
  sky.mealSittings = { data: [dinner("801", "Tacos")] };
  mf = start(built, { fake: sky, bindings, sessionClass: "TestSession", logs: [] });
  await op("seed", sky.credential(HOUR));
}
async function op(name: string, ...args: unknown[]): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: name, args }) });
  return ((await res.json()) as { result: unknown }).result;
}
async function get(path: string): Promise<{ status: number; html: string }> {
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { headers: { "Cf-Access-Jwt-Assertion": await token() } });
  return { status: res.status, html: await res.text() };
}
/** How many times Skylight was asked for anything while this ran. */
async function asks(run: () => Promise<unknown>): Promise<number> {
  const before = sky.apiCalls().length;
  await run();
  return sky.apiCalls().length - before;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wish = async (title: string) => ({ calendar: (await op("calendarChoices")).data.choices[0].key, title, start: `${today()}T20:00`, end: `${today()}T21:00` });
const NEW_MEAL = (title: string) => ({ title, date: today(), category: "Dinner" });

describe("going back to a page", () => {
  it.each(PAGES)("%s asks Skylight once, and shows the same the second time", async (path) => {
    await boot();
    const first = await get(path);
    expect(first.status).toBe(200);
    expect(first.html).toContain(path === "/app/meal-plan" ? "Tacos" : "Dentist");
    let again = first;
    expect(await asks(async () => (again = await get(path)))).toBe(0);
    expect(again.status).toBe(200);
    expect(again.html).toContain(path === "/app/meal-plan" ? "Tacos" : "Dentist");
  });

  it("two phones opening it at once share one ask", async () => {
    await boot();
    await op("profiles");
    sky.readDelayMs = 300;
    const both = await Promise.all([get("/app/meal-plan"), get("/app/meal-plan")]);
    for (const { html } of both) expect(html).toContain("Tacos");
    expect(sky.apiCalls().filter((c) => c.path.endsWith("/meals/sittings"))).toHaveLength(1);
  });

  it("other days are other answers", async () => {
    await boot();
    await get("/app/calendar?view=week");
    expect(await asks(() => get("/app/calendar?view=month"))).toBeGreaterThan(0);
  });

  it("the answer is dropped when its time is up", async () => {
    await boot();
    await op("keepFor", 400);
    await get("/app/calendar");
    sky.events = { data: [event("702", "Concert")] };
    expect((await get("/app/calendar")).html).toContain("Dentist");
    await wait(600);
    expect((await get("/app/calendar")).html).toContain("Concert");
  });

  // Cloudflare drops an idle object's memory after 10 seconds unless a timer is set. Without one, a minute is 10 seconds.
  it("is still there after Cloudflare would have put the object to sleep", async () => {
    await boot();
    await get("/app/calendar");
    await wait(13_000);
    expect(await asks(() => get("/app/calendar"))).toBe(0);
  }, 30_000);

  it("a failed read is never kept: Try Again really tries", async () => {
    await boot();
    sky.failing.add("/calendar_events");
    sky.failing.add("/meals/sittings");
    expect((await get("/app/calendar")).status).toBe(503);
    expect((await get("/app/meal-plan")).status).toBe(503);
    sky.failing.clear();
    expect((await get("/app/calendar")).html).toContain("Dentist");
    expect((await get("/app/meal-plan")).html).toContain("Tacos");
  });
});

describe("a change made in Mantel", () => {
  it("an event added, changed and deleted each shows on the next page", async () => {
    await boot();
    for (const p of PAGES) await get(p);
    expect(await op("createEvent", await wish("Concert"))).toMatchObject({ ok: true });
    for (const p of ["/app/", "/app/calendar"]) expect((await get(p)).html, p).toContain("Concert");

    const find = async (title: string) => (await op("events", { from: today(), to: today() })).data.find((e: any) => e.title === title);
    const e = await find("Concert");
    expect(await op("updateEvent", { id: e.id, date: today(), version: e.version, changes: { title: "Recital" } })).toMatchObject({ ok: true });
    for (const p of ["/app/", "/app/calendar"]) expect((await get(p)).html, p).toContain("Recital");

    const r = await find("Recital");
    expect(await op("deleteEvent", { id: r.id, date: today(), version: r.version })).toMatchObject({ ok: true });
    for (const p of ["/app/", "/app/calendar"]) expect((await get(p)).html, p).not.toContain("Recital");
  });

  it("a meal added and removed each shows on the next page", async () => {
    await boot();
    for (const p of PAGES) await get(p);
    expect(await op("createMeal", NEW_MEAL("Ramen"))).toMatchObject({ ok: true });
    for (const p of PAGES) expect((await get(p)).html, p).toContain("Ramen");
    const m = (await op("mealSittings", { from: today(), to: today() })).data.find((x: any) => x.title === "Ramen");
    expect(await op("deleteMeal", { id: m.id, date: today(), version: m.version })).toMatchObject({ ok: true });
    for (const p of PAGES) expect((await get(p)).html, p).not.toContain("Ramen");
  });

  it("a write with no clear answer may still land, so nothing is kept for a while after it", async () => {
    await boot();
    await get("/app/calendar");
    sky.hideWritten = true;
    expect(await op("createEvent", await wish("Concert"))).toMatchObject({ ok: false, error: { code: "not_confirmed" } });
    expect((await get("/app/calendar")).html).not.toContain("Concert");
    sky.hideWritten = false;
    expect((await get("/app/calendar")).html).toContain("Concert");
  });

  it("a page asked for before the change, and answered after it, is not what the next page shows", async () => {
    await boot();
    sky.readDelayMs = 1500;
    const slow = get("/app/meal-plan");
    await wait(300);
    sky.readDelayMs = 0;
    expect(await op("createMeal", NEW_MEAL("Ramen"))).toMatchObject({ ok: true });
    expect((await slow).html).not.toContain("Ramen");
    expect((await get("/app/meal-plan")).html).toContain("Ramen");
  });

  it("signing out and turning the fallback on drop what is kept", async () => {
    await boot();
    await get("/app/calendar");
    await op("signOut");
    expect((await get("/app/calendar")).status).toBe(503);
    await op("seed", sky.credential(HOUR));
    expect((await get("/app/meal-plan")).html).toContain("Tacos");
    sky.mealSittings = { data: [dinner("802", "Soup")] };
    await op("setFallback", true);
    await op("setFallback", false);
    expect((await get("/app/meal-plan")).html).toContain("Soup");
  });
});

describe("who never gets a kept answer", () => {
  it("every other read is live, straight after the pages were drawn", async () => {
    await boot();
    for (const p of PAGES) await get(p);
    sky.events = { data: [event("703", "Concert")] };
    sky.mealSittings = { data: [dinner("803", "Ramen")] };
    const range = { from: today(), to: today() };
    expect((await op("events", range)).data.map((e: any) => e.title)).toEqual(["Concert"]);
    expect((await op("mealSittings", range)).data.map((m: any) => m.title)).toEqual(["Ramen"]);
    // The pages still show what they kept, so the lines above prove something.
    expect((await get("/app/calendar")).html).toContain("Dentist");
  });

  it("opening an event to change or delete it reads it again: one deleted elsewhere is refused", async () => {
    await boot();
    const { html } = await get("/app/calendar");
    const field = (n: string) => new RegExp(`name="${n}" value="([^"]+)"`).exec(html)![1]!;
    const ref = new URLSearchParams({ id: field("id"), date: field("date"), version: field("version") });
    sky.events = { data: [] };
    for (const step of ["change", "delete"]) {
      const res = await mf!.dispatchFetch(`${ORIGIN}/app/calendar/${step}`, { method: "POST", headers: { "Cf-Access-Jwt-Assertion": await token(), Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" }, body: ref.toString() });
      expect(res.status, step).toBeGreaterThanOrEqual(400);
      expect(await res.text(), step).not.toContain("Dentist");
    }
    expect((await get("/app/calendar")).html).toContain("Dentist");
  });

  it("opening a meal to change it reads it again, though Home keeps the same day's meals", async () => {
    await boot();
    await get("/app/");
    const { html } = await get("/app/meal-plan");
    const field = (n: string) => new RegExp(`name="${n}" value="([^"]+)"`).exec(html)![1]!;
    sky.mealSittings = { data: [] };
    const res = await mf!.dispatchFetch(`${ORIGIN}/app/meal-plan/change`, { method: "POST", headers: { "Cf-Access-Jwt-Assertion": await token(), Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ id: field("id"), date: field("date"), version: field("version") }).toString() });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await res.text()).not.toContain("Tacos");
  });

  it("only the three pages ask for a kept answer, once for each thing they draw", () => {
    const uses = readdirSync("worker").filter((f) => f.endsWith(".ts") && f !== "session.ts").flatMap((f) => [...readFileSync(`worker/${f}`, "utf8").matchAll(/\.(pageEvents|pageMeals)\(/g)].map((m) => `${f} ${m[1]}`));
    expect(uses.sort()).toEqual(["calendar-view.ts pageEvents", "calendar-view.ts pageMeals", "home-page.ts pageEvents", "home-page.ts pageMeals", "meals-page.ts pageMeals"]);
  });

  it("with changes going to Google, which Mantel's Skylight session never hears of, nothing is kept", async () => {
    await boot({ ...BASE, WRITE_BACKEND: "google" });
    await get("/app/");
    sky.events = { data: [event("704", "Concert")] };
    expect((await get("/app/")).html).toContain("Concert");
  });
});

describe("a page left open (David, 2027-01-01)", () => {
  it("Home, Calendar and Meals bring themselves up to date; a failed read is tried again sooner", async () => {
    await boot();
    for (const path of PAGES) {
      const { html } = await get(path);
      expect(html, path).toContain('<main data-refresh="600">');
      expect(html, path).toContain('<script src="/app/follow.js" defer></script>');
    }
    await op("keepFor", 0);
    sky.failing = new Set(["/calendar_events", "/meals/sittings"]);
    for (const path of PAGES) expect((await get(path)).html, path).toContain('<main data-refresh="60">');
  });

  it("a form never does: it would drop what is typed", async () => {
    await boot();
    for (const path of ["/app/add", "/app/meal-plan/add"]) expect((await get(path)).html, path).not.toContain("data-refresh");
  });
});
