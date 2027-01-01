/**
 * Home (/app/), Family (/app/family) and Settings (/app/more) in workerd, against fake Skylight and fake Access, and
 * the pages for no sign-in and no connection. Nothing real is read or written.
 *
 * What matters: Home says what is next and leaves out what has nothing to say; one part failing never takes the page
 * down and is never shown as empty; an event's id is never in an address; family text is escaped; a phone with no
 * connection gets a page that says so, and a change is never sent again.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { toLocalIso } from "../worker/google-events";
import { greeting, untilText } from "../worker/home-words";
import { PUSH_WORKER_JS } from "../worker/push-script";
import { SHELL_JS } from "../worker/shell-script";
import { cameFrom } from "../worker/came-from";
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
const TEXTS = { TEXTS_MAILBOX: "wall@example.com", TEXTS_FORWARDER: "your.name@example.com", TEXTS_SENDERS: "" };
async function boot(over: Record<string, string> = {}): Promise<void> {
  sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  sky.categories = PEOPLE;
  logs = [];
  mf = start(built, { fake: sky, bindings: { ...BASE, ...over }, sessionClass: "TestSession", logs });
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
async function post(path: string, fields: Record<string, string | string[]>, who: Who = "sub-mom", origin = ORIGIN): Promise<{ status: number; html: string; location: string | null }> {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x);
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "Cf-Access-Jwt-Assertion": await accessToken(who), "Content-Type": "application/x-www-form-urlencoded", Origin: origin },
    body: body.toString(),
    redirect: "manual",
  });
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
const meal = (title: string) => ({ data: [{ id: "901", type: "meal_sitting", attributes: { summary: title, instances: [day(0)], recurring: false }, relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: null } } }] });

describe("the way back (David, 2026-12-23)", () => {
  /** The form that posts to `path`, as a browser would send it: its whole address and its hidden fields. */
  function formTo(html: string, path: string): { to: string; fields: Record<string, string> } {
    const f = new RegExp(`<form method="post" action="(${path}(?:\\?[^"]*)?)"[^>]*>(.*?)</form>`, "s").exec(html);
    if (!f) throw new Error(`no form to ${path} in ${html.slice(-1500)}`);
    const fields = Object.fromEntries([...f[2]!.matchAll(/type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
    return { to: f[1]!.replaceAll("&amp;", "&"), fields };
  }
  const link = (html: string, words: string): string | undefined => new RegExp(`<a class="btn[^"]*" href="([^"]*)">${words}</a>`).exec(html)?.[1]?.replaceAll("&amp;", "&");
  /** Where the way back at the top left goes: Back, or Cancel. */
  const up = (html: string): string | undefined => /<div class="nav-bar"><a class="up(?: cancel)?" href="([^"]*)"/.exec(html)?.[1]?.replaceAll("&amp;", "&");
  const step = async (html: string, path: string, more: Record<string, string> = {}): Promise<string> => {
    const f = formTo(html, path);
    const r = await post(f.to, { ...f.fields, ...more });
    expect(r.status, r.html).toBe(200);
    return r.html;
  };

  it("an event opened from a month keeps that month, day and person through every step (fails if one step dropped it)", async () => {
    await boot();
    const at = day(1);
    const month = `/app/calendar?view=month&date=${at}&who=1`;
    sky.events = { data: [event("720", "Dentist", 24 * 60, 24 * 60 + 5, {}, ["31"])] };
    const open = await step((await get(month)).html, "/app/calendar/event");
    expect(up(open)).toBe(month);
    const ask = await step(open, "/app/calendar/delete");
    // Back on a step goes one step back, and still knows the month.
    expect(up(await step(ask, "/app/calendar/event"))).toBe(month);
    const gone = await step(ask, "/app/calendar/delete/commit");
    expect(gone).toContain("Deleted Dentist");
    expect(link(gone, "View Calendar")).toBe(month);
    // The tab still means the calendar from the start.
    expect(gone).toMatch(/<a class="tab" href="\/app\/calendar"/);
    expect((await get(month)).status).toBe(200);
  });

  it("a change that is refused, or changes nothing, still knows the way back", async () => {
    await boot();
    sky.events = { data: [event("721", "Dentist", 24 * 60, 24 * 60 + 5)] };
    const week = `/app/calendar?view=week&date=${day(1)}`;
    const open = await step((await get(week)).html, "/app/calendar/event");
    const edit = await step(open, "/app/calendar/change");
    const f = formTo(edit, "/app/calendar/change/preview");
    const bad = await post(f.to, { ...f.fields, title: "Dentist", date2: "nonsense", startTime: "x" });
    expect(bad.status).toBe(400);
    expect(formTo(bad.html, "/app/calendar/change/preview").to).toBe(f.to);
    const stale = await post(f.to, { ...f.fields, version: "old" });
    expect(stale.status).toBe(409);
    expect(link(stale.html, "View Calendar")).toBe(week);
  });

  it("adding from a month ends at that month", async () => {
    await boot();
    sky.events = { data: [] };
    const month = `/app/calendar?view=month&date=${day(3)}`;
    const add = /class="round plus" href="([^"]+)"/.exec((await get(month)).html)![1]!.replaceAll("&amp;", "&");
    const form = (await get(add)).html;
    expect(form).toMatch(new RegExp(`name="date"[^>]*value="${day(3)}"`));
    const typed = { title: "Recital", date: day(3), startTime: "10:00", endTime: "11:00", repeat: "off" };
    const calendar = /name="calendar" value="([0-9a-f]+)"/.exec(form)?.[1] ?? "";
    const preview = await step(form, "/app/add/preview", { ...typed, calendar });
    expect(formTo(await step(preview, "/app/add/edit"), "/app/add/preview").to).toContain("view=month");
    const added = await step(preview, "/app/add/commit");
    expect(link(added, "View Calendar")).toBe(month);
    expect(link(added, "Add Another")).toContain("from=calendar");
  });

  it("dinner on Calendar opens that meal, and Back returns; from Home, Back goes Home", async () => {
    await boot();
    sky.events = { data: [event("722", "Dentist", 24 * 60, 24 * 60 + 5)] };
    sky.mealSittings = meal("Tacos");
    for (const [from, back] of [["/app/calendar", "/app/calendar"], ["/app/calendar?view=week", "/app/calendar?view=week"], ["/app/", "/app/"]] as const) {
      const { html } = await get(from);
      const open = await step(html, "/app/meal-plan/meal");
      expect(open, from).toContain("<dd>Tacos</dd>");
      expect(up(open), from).toBe(back);
      expect(html, from).not.toMatch(/href="[^"]*901/);
    }
    const event_ = await step((await get("/app/")).html, "/app/calendar/event");
    expect(up(event_)).toBe("/app/");
  });

  it("the way back is built from checked parts: nothing else in the address reaches the page", async () => {
    const at = (q: string) => cameFrom(new URL(`${ORIGIN}/app/calendar/event?${q}`));
    expect(at("")).toBeNull();
    expect(at("from=https://example.com")).toBeNull();
    expect(at("from=calendar&view=//example.com&at=2026-02-31&who=0")).toEqual({ carry: "from=calendar", back: "/app/calendar", name: "Calendar", calendar: "/app/calendar" });
    expect(at('from=calendar&view=month&at=2026-12-24&who=2&x="><script>')).toEqual({ carry: "from=calendar&view=month&at=2026-12-24&who=2", back: "/app/calendar?view=month&date=2026-12-24&who=2", name: "Calendar", calendar: "/app/calendar?view=month&date=2026-12-24&who=2" });
  });

  it("a title that looks like a link is left as the text it is", async () => {
    await boot();
    const title = '<a class="btn" href="/x">Back</a>';
    sky.events = { data: [event("723", title, 24 * 60, 24 * 60 + 5)] };
    const open = await step((await get("/app/calendar?view=week&date=" + day(1))).html, "/app/calendar/event");
    expect(open).toContain("&lt;a class=&quot;btn&quot; href=&quot;/x&quot;&gt;Back&lt;/a&gt;");
  });

  it("a note on Home opens Notes; on Family it is only a note", async () => {
    await boot(TEXTS);
    await post("/app/more/name", { name: "Mom" });
    expect((await post("/app/notes/send", { text: "Back <b>at</b> six" })).status).toBeLessThan(400);
    expect((await get("/app/")).html).toMatch(/<a class="wnote" href="\/app\/notes"><p>Back &lt;b&gt;at&lt;\/b&gt; six<\/p><small>Mom, [^<]+<\/small><\/a>/);
    expect((await get("/app/family")).html).toContain('<div class="wnote"><p>Back &lt;b&gt;at');
  });
});

describe("Home (David's brief, 2026-12-22)", () => {
  it("puts the next event first, then the rest of today, and folds away what is over", async () => {
    await boot();
    sky.events = { data: [event("701", "Breakfast", -180, -120), event("702", "Dentist <b>", 40, 70, { location: "12 <i>Main" }, ["31"]), event("703", "Practice", 120, 180, {}, ["33"])] };
    const { status, html } = await get("/app/");
    expect(status).toBe(200);
    expect(html).toMatch(/<button type="submit" class="next"><small>Next, in (39|40) minutes<\/small><b>Dentist &lt;b&gt;<\/b>/);
    expect(html).toContain("12 &lt;i&gt;Main");
    expect(html).not.toContain("<i>Main");
    const at = (w: string) => html.indexOf(w);
    expect(at("Dentist")).toBeLessThan(at("<h2>Also today</h2>"));
    expect(at("<h2>Also today</h2>")).toBeLessThan(at("Practice"));
    expect(at("Practice")).toBeLessThan(at("<summary>Earlier today, 1</summary>"));
    expect(at("<summary>Earlier today, 1</summary>")).toBeLessThan(at("Breakfast"));
    expect(html).toMatch(/Breakfast<\/b><small>[^<]*\. Ended</);
  });

  it("opens an event by POST with its id, date and version, never in an address; a linked calendar's event opens nothing", async () => {
    await boot();
    sky.events = { data: [event("702", "Dentist", 40, 70), event("704", "School day", 90, 95, { source: "ics_link" })] };
    const { html } = await get("/app/");
    expect(html).toContain('action="/app/calendar/event?from=home"');
    expect(html).toContain('name="id" value="702"');
    expect(html).not.toMatch(/href="[^"]*70[24]/);
    expect(html).not.toContain('value="704"');
    expect(html).toContain("School day");
    const f = /name="id" value="702"><input type="hidden" name="date" value="([^"]+)"><input type="hidden" name="version" value="([^"]+)"/.exec(html)!;
    const open = await post("/app/calendar/event", { id: "702", date: f[1]!, version: f[2]! });
    expect(open.status, open.html).toBe(200);
    expect(open.html).toContain("Dentist");
  });

  it("an event under way is Now, and an all-day one is never next", async () => {
    await boot();
    sky.events = { data: [event("705", "Holiday", 0, 0, { all_day: true, starts_at: `${day(0)}T00:00:00Z`, ends_at: `${day(1)}T00:00:00Z` }), event("706", "Party", -30, 60)] };
    const { html } = await get("/app/");
    expect(html).toMatch(/class="next"><small>Now<\/small><b>Party/);
    expect(html).toMatch(/<b>Holiday<\/b><small>All day</);
  });

  it("a free day offers Add and an unplanned dinner offers Plan, both on today; parts with nothing to say are left out", async () => {
    await boot();
    sky.events = { data: [] };
    sky.mealSittings = { data: [] };
    const { html } = await get("/app/");
    expect(html).toContain(`<a class="ev plan" href="/app/add?date=${day(0)}"><span class="none">Nothing planned today</span><b>Add</b></a>`);
    expect(html).toContain(`<a class="ev plan" href="/app/meal-plan/add?date=${day(0)}&amp;kind=Dinner"><span class="none">Nothing planned</span><b>Plan</b></a>`);
    for (const none of ["<h2>Notes</h2>", "<h2>Open polls</h2>", "<h2>Coming up</h2>", "Trivia is on", "couldn't be read", "Couldn't read"]) expect(html, none).not.toContain(none);
  });

  it("puts each day once and in order, whatever order Skylight sends (fails if an evening event came after the next day's all-day one)", async () => {
    await boot();
    const allDay = (id: string, title: string, n: number) => event(id, title, 0, 0, { all_day: true, starts_at: `${day(n)}T00:00:00Z`, ends_at: `${day(n + 1)}T00:00:00Z` });
    const timed = (id: string, title: string, n: number, hour: string) => {
      const at = (min: string) => new Date(Date.parse(`${day(n)}T${hour}:${min}:00Z`) - shift * 3_600_000).toISOString();
      return event(id, title, 0, 0, { starts_at: at("00"), ends_at: at("30") });
    };
    sky.events = { data: [timed("722", "Morning game", 1, "09"), allDay("723", "Birthday", 2), timed("724", "Evening game", 1, "19"), allDay("721", "Holiday", 1)] };
    const { html } = await get("/app/");
    const ahead = html.slice(html.indexOf("<h2>Coming up</h2>"));
    expect(ahead.match(/<p class="when">/g)).toHaveLength(2);
    const at = ["Holiday", "Morning game", "Evening game", "Birthday"].map((w) => ahead.indexOf(w));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const cal = (await get("/app/calendar")).html;
    const there = ["Holiday", "Morning game", "Evening game", "Birthday"].map((w) => cal.indexOf(`<b>${w}`));
    expect(there).not.toContain(-1);
    expect(there).toEqual([...there].sort((a, b) => a - b));
  });

  it("shows tomorrow under its day, the nearest countdowns and an open poll", async () => {
    await boot();
    sky.events = { data: [event("710", "Concert", 24 * 60, 25 * 60)] };
    await post("/app/countdowns/add", { name: "Lake <trip", date: day(9), look: "trip", unit: "sleeps" });
    await post("/app/more/name", { name: "Mom" });
    const asked = await post("/app/polls/add", { question: "Pizza <or>?", choice: ["Yes", "No", "", "", "", ""], close: "tomorrow" });
    expect(asked.status, asked.html).toBe(303);
    const { html } = await get("/app/");
    expect(html).toMatch(/<h2>Coming up<\/h2><p class="when">Tomorrow<\/p>[^]*Concert/);
    expect(html).toContain("Lake &lt;trip");
    expect(html).toContain("9 sleeps, ");
    expect(html).toMatch(/<h2>Open polls<\/h2>[^]*Pizza &lt;or&gt;\?<\/span><span class="item-meta">0 of \d+ voted</);
    const family = (await get("/app/family")).html;
    for (const w of ["Lake &lt;trip", "Pizza &lt;or&gt;?", 'href="/app/house"']) expect(family, w).toContain(w);
    // Only what a phone can do: no wall-only games, and no trivia until the wall starts one (David, 2026-12-23).
    for (const w of ["Lightkeeper", "Duck Dash", "Chess", "Daily word", "Trivia"]) expect(family, w).not.toContain(w);
  });

  it("one part failing names itself and leaves the rest; it is never shown as an empty day (fails if one failed read took the page down)", async () => {
    await boot();
    // The test changes Skylight behind Mantel's back, so pages must not keep the last answer (kept-answers.test.ts).
    await op("keepFor", [0]);
    sky.mealSittings = meal("Tacos");
    sky.events = "not json" as unknown as typeof sky.events;
    let html = (await get("/app/")).html;
    expect(html).toContain("The calendar couldn't be read just now.");
    expect(html).not.toContain("Nothing planned today");
    expect(html).toContain("Tacos");
    sky.events = { data: [event("702", "Dentist", 40, 70)] };
    sky.failing.add("/meals/sittings");
    html = (await get("/app/")).html;
    expect(html).toContain("Dinner couldn't be read just now.");
    expect(html).not.toContain(">Nothing planned<");
    expect(html).toContain("Dentist");
  });

  it("greets by the name this phone picked, and the display's token gets no Home, Family or Settings", async () => {
    await boot();
    expect((await get("/app/")).html).toMatch(/<h1>Good afternoon<\/h1>|<h1>Good morning<\/h1>/);
    const named = await post("/app/more/name", { name: "Mom" });
    expect([named.status, named.location]).toEqual([303, "/app/more"]);
    expect((await get("/app/")).html).toMatch(/<h1>Good (afternoon|morning), Mom<\/h1>/);
    expect((await get("/app/more")).html).toContain('<span class="item-name">Mom</span>');
    expect((await get("/app/", "sub-other")).html).not.toContain("Mom<");
    for (const path of ["/app/", "/app/family", "/app/more", "/app/more/name"]) expect((await get(path, DISPLAY)).status, path).toBe(403);
  });

  it("a phone's name is one of Skylight's people, sent from this site", async () => {
    await boot();
    expect((await post("/app/more/name", { name: "<b>Nobody" })).status).toBe(400);
    expect((await post("/app/more/name", { name: "Mom" }, "sub-mom", "https://evil.example.com")).status).toBe(403);
    expect((await get("/app/more")).html).toContain("Who are you?");
  });

  it("words", () => {
    expect([3, 4, 11, 12, 16, 17, 23].map(greeting)).toEqual(["Good evening", "Good morning", "Good morning", "Good afternoon", "Good afternoon", "Good evening", "Good evening"]);
    expect([0, 1, 40, 60, 135].map(untilText)).toEqual(["Now", "Next, in 1 minute", "Next, in 40 minutes", "Next, in 1 hour", "Next, in 2 hours 15 minutes"]);
  });
});

describe("no sign-in and no connection", () => {
  it("a phone whose sign-in ended gets a page with a way back in; anything else still gets JSON", async () => {
    await boot();
    const page = await mf!.dispatchFetch(`${ORIGIN}/app/calendar`, { headers: { Accept: "text/html,application/xhtml+xml" }, redirect: "manual" });
    const html = await page.text();
    expect([page.status, page.headers.get("Location")]).toEqual([401, null]);
    expect(html).toContain('<a href="/app/">Sign In</a>');
    expect(html).not.toMatch(/<script|<nav/);
    const api = await mf!.dispatchFetch(`${ORIGIN}/app/week`);
    expect(api.status).toBe(401);
    expect(api.headers.get("Content-Type")).toContain("application/json");
    const send = await mf!.dispatchFetch(`${ORIGIN}/app/add/preview`, { method: "POST", headers: { Accept: "text/html", Origin: ORIGIN }, body: "x" });
    // A form too: raw JSON would leave the Home Screen app with nowhere to go.
    expect(send.status).toBe(401);
    expect(await send.text()).toContain('<a href="/app/">Sign In</a>');
  });

  type Handler = (e: any) => void;
  function worker(fetchFn: () => Promise<Response>): Handler {
    const on: Record<string, Handler> = {};
    const self = { addEventListener: (n: string, f: Handler) => (on[n] = f), location: { origin: ORIGIN } };
    new Function("self", "fetch", "Response", PUSH_WORKER_JS)(self, fetchFn, Response);
    return on["fetch"]!;
  }
  const opening = (method: string, mode = "navigate") => {
    let answer: Promise<Response> | undefined;
    return { event: { request: { method, mode }, respondWith: (p: Promise<Response>) => (answer = p) }, answer: () => answer };
  };

  it("opening a page with no connection says so, with no family data; the network's own answer passes untouched", async () => {
    const gone = opening("GET");
    worker(() => Promise.reject(new TypeError("offline")))(gone.event);
    const res = await gone.answer()!;
    expect(res.status).toBe(503);
    const html = await res.text();
    expect(html).toContain("<h1>No connection</h1>");
    expect(html).toContain("Try Again");
    const ok = opening("GET");
    const real = new Response("server error", { status: 500 });
    worker(() => Promise.resolve(real))(ok.event);
    expect(await ok.answer()).toBe(real);
  });

  it("a change being sent is left alone: never answered for, never sent again (fails if the worker handled a POST)", () => {
    let calls = 0;
    for (const e of [opening("POST"), opening("GET", "cors")]) {
      worker(() => (calls++, Promise.reject(new Error("no"))))(e.event);
      expect(e.answer()).toBeUndefined();
    }
    expect(calls).toBe(0);
  });

  it("with no connection a form is not sent and says so, once however often it is tapped; with one it goes as before", () => {
    const said: Record<string, any>[] = [];
    const button = { disabled: false, classList: { add: () => undefined }, insertAdjacentElement: (_at: string, el: Record<string, any>) => said.push({ ...el, live: el, remove: undefined }) };
    const attrs = new Map<string, string>();
    const form = {
      method: "post", lastElementChild: button, contains: () => true,
      setAttribute: (k: string, v: string) => attrs.set(k, v), removeAttribute: (k: string) => attrs.delete(k),
      querySelector: () => said[0]?.live ?? null, querySelectorAll: () => [button],
    };
    const on: Record<string, (e: unknown) => void> = {};
    const nav = { onLine: false };
    const document = { addEventListener: (k: string, f: (e: unknown) => void) => { on[k] = f; }, createElement: () => ({ setAttribute: () => undefined, remove: () => { said.length = 0; } }), querySelectorAll: () => [] };
    new Function("navigator", "document", "window", "setTimeout", "location", SHELL_JS)(nav, document, { addEventListener: () => undefined }, (f: () => void) => f(), { pathname: "/app/notes" });
    let stopped = 0;
    const send = () => on.submit!({ target: form, submitter: button, defaultPrevented: false, preventDefault: () => stopped++ });
    send();
    send();
    expect(stopped).toBe(2);
    expect(said).toHaveLength(1);
    expect(said[0]!.live.textContent).toBe("No connection. Nothing was sent. Try again once you are back online.");
    expect([button.disabled, attrs.size]).toEqual([false, 0]);
    nav.onLine = true;
    send();
    expect(stopped).toBe(2);
    expect(said).toHaveLength(0);
    expect([button.disabled, attrs.get("aria-busy")]).toEqual([true, "true"]);
  });

  it("the shell script only registers the worker and rests a sent form: no reads, no storage, no markup", () => {
    expect(SHELL_JS).not.toMatch(/fetch\(|XMLHttpRequest|localStorage|indexedDB|innerHTML|insertAdjacentHTML/);
  });
});
