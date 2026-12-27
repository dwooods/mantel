/**
 * The Skylight fallback (David, 2026-12-26): a switch, off as shipped, that reads and writes the calendar in Google and
 * keeps meals in Mantel. Run in workerd against a fake Skylight, a fake Google and a fake Cloudflare Access. Nothing here
 * touches the real ones: whether a real family calendar can be shared with the service account is not proven here.
 *
 * Each test names the production change that would make it fail.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeGoogle, FakeSkylight, GOOGLE_CALENDAR, SERVICE_ACCOUNT_KEY, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const USER = "0b6f4c1e-1111-4222-8333-944445555666";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const FAMILY = "family_calendar@calendar.example.com";
const ENV: Record<string, string> = {
  SKYLIGHT_FRAME_ID: "1234567",
  SKYLIGHT_TIMEZONE: "America/Los_Angeles",
  ACCESS_TEAM_DOMAIN: ACCESS_HOST,
  ACCESS_AUD: AUD,
  GOOGLE_CALENDAR_ID: GOOGLE_CALENDAR,
  GOOGLE_READ_CALENDARS: FAMILY,
  GOOGLE_SERVICE_ACCOUNT_KEY: SERVICE_ACCOUNT_KEY,
  DISPLAY_CLIENT_ID: DISPLAY_ID,
  WRITE_BACKEND: "skylight",
};
const DAY = "2026-11-12"; // a Thursday
/** What the kitchen screen accepts (src/edits.ts, src/meal-edits.ts). */
const KITCHEN_ID = /^\d{1,20}$/;
const KITCHEN_VERSION = /^[0-9a-f]{8,64}$/;

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
let google: FakeGoogle;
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

const timed = (id: string, summary: string, start: string, end: string, more = {}) => ({ id, status: "confirmed", summary, start: { dateTime: start }, end: { dateTime: end }, updated: "2026-11-01T08:00:00.000Z", ...more });

/** Signed in to Skylight, people and meal kinds read once, as any normal day leaves it. */
async function boot(env: Record<string, string> = ENV): Promise<void> {
  fake = new FakeSkylight();
  fake.accessKeys = { keys: [keys.jwk] };
  fake.mealCategories = { data: ["Breakfast", "Dinner"].map((label, i) => ({ id: String(30 + i), type: "meal_category", attributes: { label } })) };
  google = new FakeGoogle();
  google.delayMs = 5;
  google.others[FAMILY] = [];
  logs = [];
  mf = start(built, { fake, google, bindings: env, sessionClass: "TestSession", logs });
  await call("seed", fake.credential(HOUR));
  await call("google:seed", google.token(HOUR));
  await call("profiles");
  await call("mealCategories");
}
/** The outage: Skylight refuses everything, and a person has turned the switch on. */
async function outage(env?: Record<string, string>): Promise<void> {
  await boot(env);
  await call("signOut");
  expect((await flip("on")).status).toBe(303);
  fake.seen.length = 0;
}
const skylightCalls = () => fake.seen.filter((s) => s.host !== ACCESS_HOST);

async function call<T = any>(op: string, ...args: unknown[]): Promise<T> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op, args }) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return (JSON.parse(text) as { result: T }).result;
}
async function accessToken(display = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const who = display ? { sub: "", common_name: DISPLAY_ID } : { sub: USER, email: "person@example.com" };
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...who }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}
async function send(method: string, path: string, opts: { display?: boolean; json?: unknown; form?: Record<string, string>; origin?: string } = {}) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await accessToken(opts.display) };
  if (method === "POST") headers["Origin"] = opts.origin ?? ORIGIN;
  if (opts.json) headers["Content-Type"] = "application/json";
  if (opts.form) headers["Content-Type"] = "application/x-www-form-urlencoded";
  const body = opts.json ? JSON.stringify(opts.json) : opts.form ? new URLSearchParams(opts.form).toString() : undefined;
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method, headers, body, redirect: "manual" });
  const text = await res.text();
  return { status: res.status, text, json: () => JSON.parse(text) };
}
const flip = (on: string, opts = {}) => send("POST", "/app/setup/fallback", { form: { on }, ...opts });
const refusal = (code: string) => ({ ok: false, error: { name: expect.any(String), code } });

describe("the switch", () => {
  it("is off as shipped: Skylight answers and the extra calendars are not read (fails if it shipped on)", async () => {
    await boot();
    expect(await call("fallback")).toBe(false);
    expect((await call("events", { from: "2026-11-09", to: "2026-11-09" })).data.map((e: any) => e.title)).toEqual(["Practice"]);
    expect(google.calendarCalls()).toEqual([]);
  });

  it("stays off when Skylight fails: only a person turns it on (fails if a failed read flipped it)", async () => {
    await boot();
    await call("signOut");
    expect((await call("events", { from: DAY, to: DAY })).ok).toBe(false);
    expect(await call("fallback")).toBe(false);
  });

  it("on, nothing asks Skylight, and off again brings Skylight's calendar back (fails if a page still read Skylight)", async () => {
    await boot();
    google.items = [timed("abc123", "Dentist", "2026-11-09T10:00:00-08:00", "2026-11-09T11:00:00-08:00")];
    expect((await flip("on")).status).toBe(303);
    fake.seen.length = 0;
    for (const path of ["/app/week?from=2026-11-09", "/app", "/app/calendar", "/app/meal-plan", "/app/add", "/app/setup?tab=calendars", "/app/setup?tab=skylight"]) expect((await send("GET", path)).status, path).toBeLessThan(400);
    expect(skylightCalls()).toEqual([]);
    expect((await call("events", { from: "2026-11-09", to: "2026-11-09" })).data.map((e: any) => e.title)).toEqual(["Dentist"]);
    expect((await flip("off")).status).toBe(303);
    expect((await call("events", { from: "2026-11-09", to: "2026-11-09" })).data.map((e: any) => e.title)).toEqual(["Practice"]);
  });

  it("won't turn on when any calendar it would show can't be read, and always turns off (fails without the check)", async () => {
    await boot();
    delete google.others[FAMILY];
    const res = await flip("on");
    expect(res.status).toBe(503);
    expect(res.text).toContain("Google Calendar can&#39;t be read".replace("&#39;", "'"));
    expect(await call("fallback")).toBe(false);
    google.others[FAMILY] = [];
    await flip("on");
    google.apiStatus = 500;
    expect((await flip("off")).status).toBe(303);
    expect(await call("fallback")).toBe(false);
  });

  it.each([
    ["no Google key", { GOOGLE_SERVICE_ACCOUNT_KEY: "" }],
    ["writes set to Google", { WRITE_BACKEND: "google" }],
    ["a malformed extra calendar", { GOOGLE_READ_CALENDARS: "not a calendar id" }],
  ])("won't turn on with %s", async (_name, env) => {
    await boot({ ...ENV, ...env });
    expect((await flip("on")).status).toBe(503);
    expect(await call("fallback")).toBe(false);
  });

  it("is a signed-in person's, from Mantel's own page (fails without either check)", async () => {
    await boot();
    expect((await flip("on", { display: true })).status).toBe(403);
    expect((await flip("on", { origin: "https://example.com" })).status).toBe(403);
    expect((await flip("maybe")).status).toBe(400);
    expect((await send("GET", "/app/setup/fallback")).status).toBe(405);
    expect(await call("fallback")).toBe(false);
  });

  it("Manage says it is ready, then that Skylight is turned off, and never calls that a fault (fails if signed out still showed red)", async () => {
    await boot();
    const before = (await send("GET", "/app/setup?tab=skylight")).text;
    expect(before).toContain("Google Calendar answers");
    expect(before).toMatch(/name="on" value="on"[^>]*aria-checked="false"[^>]*aria-label="Run without Skylight"/);
    await call("signOut");
    await flip("on");
    const after = (await send("GET", "/app/setup?tab=skylight")).text;
    expect(after).toMatch(/name="on" value="off"[^>]*aria-checked="true"[^>]*aria-label="Run without Skylight"/);
    expect(after).toContain("Mantel is running without it.");
    expect(after).not.toContain("Skylight: Signed out");
    expect(after).toContain("Google Calendar: Working");
  });

  it("the display's week comes from Google and Mantel's meals, once each, with people's colours (fails if Google's events doubled)", async () => {
    await outage();
    const [choice] = (await call("calendarChoices")).data.choices;
    await call("createEvent", { title: "Dentist", start: `${DAY}T10:00`, end: `${DAY}T11:00`, people: ["Parent One"], calendar: choice.key });
    google.others[FAMILY] = [timed("fam1", "Recital", `${DAY}T18:00:00-08:00`, `${DAY}T19:00:00-08:00`)];
    await call("createMeal", { title: "Tacos", date: DAY, category: "Dinner" });
    const week = (await send("GET", `/app/week?from=${DAY}&to=${DAY}`, { display: true })).json();
    expect(week.sources).toEqual({ skylight: "ok", google: "ok" });
    expect(week.events.status).toBe("ok");
    expect(week.events.items.map((e: any) => e.title)).toEqual(["Dentist", "Recital"]);
    expect(week.events.items[0].tags).toEqual([{ label: "Parent One", color: "#112233", person: true }]);
    expect(JSON.stringify(week.meals)).toContain("Tacos");
  });
});

describe("the calendar from Google", () => {
  const wish = async (more = {}) => ({ title: "Dentist", start: `${DAY}T15:00`, end: `${DAY}T16:00`, location: "Main St", people: ["Parent One"], calendar: (await call("calendarChoices")).data.choices[0].key, ...more });
  const list = async (day = DAY) => (await call("events", { from: day, to: day })).data;
  const refOf = async (title: string, day = DAY) => {
    const e = (await list(day)).find((x: any) => x.title === title);
    return { id: e.id, date: day, version: e.version };
  };

  it("offers one calendar, chosen already, and leaves Skylight's saved default alone (fails if either changed)", async () => {
    await boot();
    const normal = (await call("calendarChoices")).data;
    const pick = normal.choices.find((c: any) => c.kind === "google").key;
    await call("setDefaultCalendar", pick);
    await flip("on");
    const { data } = await call("calendarChoices");
    expect(data.choices).toEqual([{ key: expect.any(String), label: "Google Calendar", kind: "google" }]);
    expect(data).toMatchObject({ defaultKey: data.choices[0].key, defaultState: "set", noRepeats: true });
    expect(await call("setDefaultCalendar", data.choices[0].key)).toEqual(refusal("skylight_off"));
    // A calendar picked before the switch is refused, never sent to another one.
    expect(await call("createEvent", await wish({ calendar: pick }))).toEqual(refusal("unknown_calendar"));
    expect(google.inserts).toEqual([]);
    await flip("off");
    expect((await call("calendarChoices")).data.defaultKey).toBe(pick);
  });

  it("adds, changes and deletes an event, its people kept, in forms the kitchen screen accepts (fails if ids passed through as Google's)", async () => {
    await outage();
    expect((await call("previewCreateEvent", await wish())).data).toMatchObject({ title: "Dentist", start: `${DAY}T15:00:00-08:00`, calendar: "Google Calendar", profiles: ["Parent One"], repeat: null });
    expect(google.inserts).toEqual([]);
    expect(await call("createEvent", await wish())).toMatchObject({ ok: true, data: { confirmed: true } });
    const [made] = await list();
    expect(made).toMatchObject({ title: "Dentist", location: "Main St", profiles: ["Parent One"], profileIds: ["11"], editable: true, source: "google", recurring: false });
    expect(made.id).toMatch(KITCHEN_ID);
    expect(made.version).toMatch(KITCHEN_VERSION);

    const ref = await refOf("Dentist");
    const changed = await call("updateEvent", { ...ref, changes: { title: "Orthodontist" } });
    expect(changed.data.event).toMatchObject({ title: "Orthodontist", start: `${DAY}T15:00:00-08:00`, location: "Main St", profiles: ["Parent One"] });
    expect(await call("updateEvent", { ...ref, changes: { title: "Again" } })).toEqual(refusal("stale"));
    expect((await call("updateEvent", { ...(await refOf("Orthodontist")), changes: { people: [], location: "" } })).data.event).toMatchObject({ profiles: [], location: null });
    expect((await list())[0].profiles).toEqual([]);

    expect(await call("deleteEvent", await refOf("Orthodontist"))).toEqual({ ok: true, data: { deleted: true, scope: null } });
    expect(await list()).toEqual([]);
    expect(skylightCalls()).toEqual([]);
  });

  it("moves an all-day event of several days without shortening it (fails if a move made it one day)", async () => {
    await outage();
    google.items = [{ id: "trip", status: "confirmed", summary: "Trip", start: { date: DAY }, end: { date: "2026-11-15" }, updated: "2026-11-01T08:00:00.000Z" }];
    const res = await call("updateEvent", { ...(await refOf("Trip")), changes: { start: "2026-11-20" } });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    expect(google.items[0]).toMatchObject({ start: { date: "2026-11-20" }, end: { date: "2026-11-23" } });
  });

  it("an all-day event becomes a timed one and back (fails if a missing time were guessed)", async () => {
    await outage();
    await call("createEvent", await wish({ title: "Fair", start: DAY, end: DAY, allDay: true }));
    expect(await call("updateEvent", { ...(await refOf("Fair")), changes: { allDay: false } })).toEqual(refusal("invalid_time"));
    expect((await call("updateEvent", { ...(await refOf("Fair")), changes: { allDay: false, start: `${DAY}T09:00`, end: `${DAY}T10:00` } })).data.event).toMatchObject({ allDay: false, start: `${DAY}T09:00:00-08:00` });
    expect((await call("updateEvent", { ...(await refOf("Fair")), changes: { allDay: true, start: DAY } })).data.event.allDay).toBe(true);
  });

  it("shows the other shared calendars and repeating events, read only (fails if either could be written)", async () => {
    await outage();
    google.others[FAMILY] = [timed("fam1", "Recital", `${DAY}T18:00:00-08:00`, `${DAY}T19:00:00-08:00`)];
    google.items = [timed("ser1_20261112", "Piano", `${DAY}T08:00:00-08:00`, `${DAY}T09:00:00-08:00`, { recurringEventId: "ser1" })];
    expect((await list()).map((e: any) => [e.title, e.editable])).toEqual([["Piano", false], ["Recital", false]]);
    for (const title of ["Piano", "Recital"]) {
      expect(await call("deleteEvent", await refOf(title))).toEqual(refusal("not_editable"));
      expect(await call("updateEvent", { ...(await refOf(title)), changes: { title: "x" } })).toEqual(refusal("not_editable"));
    }
    expect(google.patches.length + google.deletes.length).toBe(0);
  });

  it("an invitation on two calendars shows once, as the one that can be changed", async () => {
    await outage();
    const same = [`${DAY}T18:00:00-08:00`, `${DAY}T19:00:00-08:00`] as const;
    google.items = [timed("mine", "Recital", ...same, { iCalUID: "uid-1" })];
    google.others[FAMILY] = [timed("theirs", "Recital", ...same, { iCalUID: "uid-1" })];
    expect((await list()).map((e: any) => e.editable)).toEqual([true]);
  });

  it("one calendar failing fails the read: a short list never passes for the whole one", async () => {
    await outage();
    google.items = [timed("abc", "Dentist", `${DAY}T10:00:00-08:00`, `${DAY}T11:00:00-08:00`)];
    delete google.others[FAMILY];
    expect(await call("events", { from: DAY, to: DAY })).toEqual(refusal("read_failed"));
  });

  it("reads more days than Google is asked for at once, each event once (fails at 45 days, or if a long event doubled)", async () => {
    await outage();
    google.items = [timed("long", "Visit", "2026-12-20T10:00:00-08:00", "2026-12-23T10:00:00-08:00"), timed("late", "Party", "2027-01-20T10:00:00-08:00", "2027-01-20T11:00:00-08:00")];
    expect((await call("events", { from: DAY, to: "2027-01-31" })).data.map((e: any) => e.title)).toEqual(["Visit", "Party"]);
  });

  it("refuses a repeating event and never makes a one-off instead, and the phone's form doesn't offer it", async () => {
    await outage();
    const repeat = { every: "week", interval: 1, until: "2026-12-11" };
    expect(await call("createEvent", await wish({ repeat }))).toEqual(refusal("repeat_unsupported"));
    expect(google.inserts).toEqual([]);
    const form = (await send("GET", "/app/add")).text;
    expect(form).toContain("Google Calendar");
    expect(form).not.toContain('name="repeat"');
    expect(form).not.toContain("No calendar");
  });

  it("an event already there is refused, also when two taps arrive together", async () => {
    await outage();
    const w = await wish();
    const both = await call("twoCreates", w);
    expect(both.map((r: any) => r.ok).sort()).toEqual([false, true]);
    expect(google.inserts.length).toBe(1);
  });

  it("a write that can't be read back is not called done, and a clear no is not called unknown (fails if either were mixed up)", async () => {
    await outage();
    google.getStatus = 500;
    expect(await call("createEvent", await wish())).toEqual(refusal("not_confirmed"));
    google.getStatus = null;
    google.apiStatus = 403;
    const res = await send("POST", "/app/events/commit", { display: true, json: { action: "create", title: "Swim", start: `${DAY}T10:00:00-08:00`, end: `${DAY}T11:00:00-08:00`, calendarKey: (await call("calendarChoices")).data.choices[0].key } });
    expect(res.json().error.code).toBe("read_failed");
    expect(logs.join()).not.toContain("leak-check");
  });

  it("the kitchen screen adds and deletes through the routes it uses today (fails if it needed new software)", async () => {
    await outage();
    const { choices } = (await send("GET", "/app/calendars", { display: true })).json();
    const add = { action: "create", title: "Swim", start: `${DAY}T10:00:00-08:00`, end: `${DAY}T11:00:00-08:00`, people: ["Parent One"], calendarKey: choices[0].key };
    expect((await send("POST", "/app/events/commit", { display: true, json: add })).status).toBe(200);
    const [item] = (await send("GET", `/app/events?from=${DAY}&to=${DAY}`, { display: true })).json().items;
    expect(item).toMatchObject({ title: "Swim", editable: true, profiles: ["Parent One"] });
    expect((await send("POST", "/app/events/commit", { display: true, json: { action: "delete", ref: { id: item.id, date: item.date, version: item.version } } })).status).toBe(200);
    expect(google.items).toEqual([]);
  });

  it("subscribed calendars can't be changed, and the page says why", async () => {
    await outage();
    expect(await send("POST", "/app/calendar-links/add/preview", { form: { link: "https://example.com/a.ics" } })).toMatchObject({ status: 409 });
    expect((await send("GET", "/app/setup?tab=calendars")).text).toContain("Mantel is running without it");
  });
});

describe("Mantel's own meals", () => {
  const list = async (from = DAY, to = from) => (await call("mealSittings", { from, to })).data;
  const refOf = async (title: string, date = DAY) => {
    const m = (await list(date)).find((x: any) => x.title === title);
    expect(m, `${title} on ${date}`).toBeTruthy();
    return { id: m.id, date, version: m.version };
  };
  /** Every day a meal shows, in the six weeks from DAY. */
  const days = async (title: string) => (await list(DAY, "2026-12-24")).filter((m: any) => m.title === title).flatMap((m: any) => m.dates).sort();
  const add = (more = {}) => call("createMeal", { title: "Tacos", date: DAY, category: "dinner", ...more });
  const WEEKLY = { every: "week", interval: 1, until: "2026-12-10" };
  const THURSDAYS = ["2026-11-12", "2026-11-19", "2026-11-26", "2026-12-03", "2026-12-10"];

  it("start empty when no copy was made yet, and nothing goes back to Skylight (fails if a meal added here were written there)", async () => {
    await boot();
    expect((await list("2026-11-10")).map((m: any) => m.title)).toEqual(["Tacos"]);
    await flip("on");
    expect(await list("2026-11-10")).toEqual([]);
    await add({ title: "Soup" });
    await flip("off");
    expect((await list("2026-11-01", "2026-11-30")).map((m: any) => m.title)).not.toContain("Soup");
    await flip("on");
    expect(await days("Soup")).toEqual([DAY]);
    expect(fake.seen.filter((s) => s.path.includes("/meals/") && s.method !== "GET")).toEqual([]);
  });

  it("adds, changes, moves and deletes a one-off, in forms the kitchen screen accepts", async () => {
    await outage();
    expect((await call("previewCreateMeal", { title: "Tacos", date: DAY, category: "Dinner", people: ["parent one"] })).data).toMatchObject({ category: "Dinner", profiles: ["Parent One"], repeat: null });
    expect(await list()).toEqual([]);
    expect(await add({ people: ["Parent One"], description: "Brown the beef.\nWarm the shells." })).toMatchObject({ ok: true, data: { confirmed: true } });
    const [m] = await list();
    expect(m).toMatchObject({ title: "Tacos", category: "Dinner", profiles: ["Parent One"], description: "Brown the beef.\nWarm the shells.", recurring: false, detached: false, repeat: null });
    expect(m.id).toMatch(KITCHEN_ID);
    expect(m.version).toMatch(KITCHEN_VERSION);
    expect(await add()).toEqual(refusal("duplicate"));
    const ref = await refOf("Tacos");
    expect((await call("updateMeal", { ...ref, changes: { title: "Fish tacos", date: "2026-11-14", description: "" } })).data.meal).toMatchObject({ title: "Fish tacos", description: null });
    expect(await list()).toEqual([]);
    const moved = await refOf("Fish tacos", "2026-11-14");
    expect(await call("deleteMeal", { ...moved, version: ref.version })).toEqual(refusal("stale"));
    expect((await call("deleteMeal", moved)).ok).toBe(true);
    expect(await list("2026-11-01", "2026-11-30")).toEqual([]);
  });

  it("two taps add one meal (fails without the queue)", async () => {
    await outage();
    const both = await call("twice", "createMeal", { title: "Tacos", date: DAY, category: "Dinner" });
    expect(both.map((r: any) => r.ok).sort()).toEqual([false, true]);
    expect((await list()).length).toBe(1);
  });

  it("refuses what Skylight's meals refuse, with the same names", async () => {
    await outage();
    await add({ repeat: WEEKLY });
    await add({ title: "Soup" });
    const series = await refOf("Tacos");
    const single = await refOf("Soup");
    expect(await call("deleteMeal", series)).toEqual(refusal("scope_required"));
    expect(await call("deleteMeal", { ...single, scope: "all" })).toEqual(refusal("scope_not_allowed"));
    expect(await call("updateMeal", { ...series, scope: "one", changes: { date: "2026-11-13" } })).toEqual(refusal("unsupported"));
    expect(await call("updateMeal", { ...single, changes: { title: "Soup" } })).toEqual(refusal("bad_input"));
    expect(await call("updateMeal", { ...single, changes: { title: " " } })).toEqual(refusal("invalid_title"));
    expect(await call("deleteMeal", { ...single, date: "2026-11-13" })).toEqual(refusal("not_found"));
    expect(await add({ title: "x", category: "Brunch" })).toEqual(refusal("unknown_meal_category"));
    expect(await add({ title: "x", people: ["Nobody"] })).toEqual(refusal("unknown_person"));
    expect(await days("Tacos")).toEqual(THURSDAYS);
  });

  it("changes one day, later days or all of a series, and nothing else (fails if a scope reached further)", async () => {
    await outage();
    await add({ repeat: WEEKLY });
    await call("updateMeal", { ...(await refOf("Tacos", "2026-11-19")), scope: "one", changes: { title: "Pizza" } });
    expect(await days("Pizza")).toEqual(["2026-11-19"]);
    expect((await list("2026-11-19"))[0]).toMatchObject({ detached: true, recurring: true, repeat: null });
    await call("updateMeal", { ...(await refOf("Tacos", "2026-12-03")), scope: "future", changes: { title: "Curry" } });
    expect(await days("Curry")).toEqual(["2026-12-03", "2026-12-10"]);
    expect(await days("Tacos")).toEqual(["2026-11-12", "2026-11-26"]);
    await call("updateMeal", { ...(await refOf("Tacos", "2026-11-26")), scope: "all", changes: { title: "Burritos" } });
    expect(await days("Burritos")).toEqual(["2026-11-12", "2026-11-26"]);
    expect(await days("Pizza")).toEqual(["2026-11-19"]);
  });

  it("deletes one day, later days or all of a series, and leaves nothing behind when no day is left", async () => {
    await outage();
    await add({ repeat: WEEKLY });
    await call("deleteMeal", { ...(await refOf("Tacos", "2026-11-19")), scope: "one" });
    await call("deleteMeal", { ...(await refOf("Tacos", "2026-12-10")), scope: "future" });
    expect(await days("Tacos")).toEqual(["2026-11-12", "2026-11-26", "2026-12-03"]);
    await call("deleteMeal", { ...(await refOf("Tacos", "2026-11-26")), scope: "future" });
    await call("deleteMeal", { ...(await refOf("Tacos")), scope: "one" });
    expect(await list("2026-11-01", "2027-06-01")).toEqual([]);
    await add({ repeat: "weekly" });
    await call("deleteMeal", { ...(await refOf("Tacos", "2026-11-26")), scope: "all" });
    expect(await list("2026-11-01", "2027-06-01")).toEqual([]);
  });

  it("an every-other-week series split later keeps its own weeks (fails if the split restarted the count)", async () => {
    await outage();
    await add({ repeat: { every: "week", interval: 2, weekdays: ["MO", "TH"], until: "2026-12-24" } });
    const before = await days("Tacos");
    expect(before).toEqual(["2026-11-12", "2026-11-23", "2026-11-26", "2026-12-07", "2026-12-10", "2026-12-21", "2026-12-24"]);
    await call("updateMeal", { ...(await refOf("Tacos", "2026-11-26")), scope: "future", changes: { title: "Curry" } });
    expect([...(await days("Tacos")), ...(await days("Curry"))]).toEqual(before);
  });

  it("works out the same dates and notices as the library, rule by rule (fails if any rule differed)", async () => {
    await boot();
    const rules = [
      ["2026-11-12", "weekly"],
      ["2026-11-12", { every: "day", interval: 3, until: "2026-12-20" }],
      ["2026-11-12", { every: "week", interval: 2, weekdays: ["SU", "TH", "SA"], until: "2027-01-31" }],
      ["2026-11-15", { every: "week", interval: 3 }],
      ["2027-01-31", { every: "month" }],
      ["2027-01-30", { every: "month", interval: 5, until: "2028-06-29" }],
      ["2026-12-29", { every: "month", monthlyOn: "weekday", until: "2027-12-29" }],
      ["2026-11-12", { every: "month", interval: 2, monthlyOn: "weekday" }],
      ["2028-02-29", { every: "year" }],
      ["2026-11-12", { every: "year", interval: 2, until: "2031-01-01" }],
      ["2026-11-12", { every: "day", until: "2026-11-12" }],
      ["2026-11-12", { every: "day", until: "2026-11-11" }],
      ["2026-11-12", { every: "week", weekdays: ["MO"] }],
      ["2026-11-12", { every: "week", weekdays: [] }],
      ["2026-11-12", { every: "day", weekdays: ["TH"] }],
      ["2026-11-12", { every: "week", monthlyOn: "date" }],
      ["2026-11-12", { every: "day", interval: 0 }],
      ["2026-11-12", { every: "day", interval: 100 }],
      ["2026-11-12", { every: "day", until: "2026-02-30" }],
    ] as const;
    const preview = async () => {
      const out: unknown[] = [];
      for (const [date, repeat] of rules) out.push(await call("previewCreateMeal", { title: "Parity", date, category: "Dinner", repeat }).then((r) => (r.ok ? r.data : r.error.code)));
      return out;
    };
    const library = await preview();
    expect(library.filter((r) => r === "invalid_repeat").length).toBe(8);
    await flip("on");
    expect(await preview()).toEqual(library);
  });

  it("a household that never read Skylight's meal kinds gets the usual four", async () => {
    await outage();
    expect((await call("mealCategories")).data.map((c: any) => c.name)).toEqual(["Breakfast", "Dinner"]);
    await mf!.dispose();
    mf = start(built, { fake, google, bindings: ENV, sessionClass: "TestSession", logs });
    await call("google:seed", google.token(HOUR));
    await call("setFallback", true);
    expect((await call("mealCategories")).data.map((c: any) => c.name)).toEqual(["Breakfast", "Lunch", "Dinner", "Snack"]);
  });
});

describe("the copy of Skylight's meals", () => {
  /** Days from today, on the clock the Worker itself uses. */
  const T = (n: number): string => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    return new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  };
  const CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
  const code = (day: string) => CODES[new Date(`${day}T00:00:00Z`).getUTCDay()]!;
  const meal = (id: string, summary: string, instances: string[], rrule: string | null = null, more = {}) => ({
    id, type: "meal_sitting",
    attributes: { summary, instances, recurring: rrule !== null, rrule, description: null, note: null, ...more },
    relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: null }, profiles: { data: [{ id: "11", type: "category" }] } },
  });
  /** Skylight's meals: a one-off, and a weekly one with its third day taken out. */
  const weekly = () => meal("802", "Oatmeal", [T(2), T(9), T(23), T(30), T(37), T(44), T(51)], `FREQ=WEEKLY;INTERVAL=1;WKST=SU;BYDAY=${code(T(2))}`);
  const oneOff = () => meal("801", "Tacos", [T(1)], null, { description: "Brown the beef.\nhttps://www.example.com/tacos", note: "Mild" });
  const setMeals = (...data: unknown[]) => void (fake.mealSittings = { data });
  const list = async (from: string, to = from) => (await call("mealSittings", { from, to })).data;
  const days = async (title: string, to = T(56)) => (await list(T(-7), to)).filter((m: any) => m.title === title).flatMap((m: any) => m.dates).sort();
  const copied = async () => {
    await boot();
    setMeals(oneOff(), weekly());
    await call("copyNow");
  };

  it("makes itself on an alarm that any good read of meals starts, then every hour (fails if it waited for a screen)", async () => {
    await boot();
    expect(await call("alarmAt")).toBeNull();
    await list(T(0));
    const first = (await call("alarmAt")) - Date.now();
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThanOrEqual(60_000);
    fake.seen.length = 0;
    await call("copyNow");
    expect(skylightCalls().length).toBeGreaterThan(0);
    const next = (await call("alarmAt")) - Date.now();
    expect(next).toBeGreaterThan(59 * 60_000);
    expect(next).toBeLessThanOrEqual(HOUR);
    expect((await call("mealCopy")).at).toBeGreaterThan(Date.now() - 60_000);
  });

  it("is not made where the switch could never be used (fails if every household were read hourly)", async () => {
    await boot({ ...ENV, GOOGLE_SERVICE_ACCOUNT_KEY: "" });
    await list(T(0));
    expect(await call("alarmAt")).toBeNull();
  });

  it("never shows while Skylight is used, and is what meals start from once the switch is on (fails if it showed early or not at all)", async () => {
    await copied();
    setMeals();
    expect(await list(T(-7), T(56))).toEqual([]);
    await call("signOut");
    await flip("on");
    fake.seen.length = 0;
    const [tacos] = await list(T(1));
    expect(tacos).toMatchObject({ title: "Tacos", dates: [T(1)], category: "Dinner", description: "Brown the beef.\nhttps://www.example.com/tacos", note: "Mild", repeat: null, recurring: false, profileIds: ["11"] });
    expect(tacos.profiles).toHaveLength(1);
    expect(tacos.id).toMatch(KITCHEN_ID);
    expect(tacos.id).not.toBe("801");
    expect(tacos.version).toMatch(KITCHEN_VERSION);
    expect(await days("Oatmeal")).toEqual([T(2), T(9), T(23), T(30), T(37), T(44), T(51)]);
    // A series goes on after the days that were copied.
    expect(await days("Oatmeal", T(60))).toContain(T(58));
    expect(skylightCalls()).toEqual([]);
  });

  it("copied meals change and delete like any other, a series by scope", async () => {
    await copied();
    await flip("on");
    const ref = async (title: string, date: string) => {
      const m = (await list(date)).find((x: any) => x.title === title);
      return { id: m.id, date, version: m.version };
    };
    expect((await call("updateMeal", { ...(await ref("Tacos", T(1))), changes: { title: "Fish tacos" } })).ok).toBe(true);
    expect((await call("deleteMeal", { ...(await ref("Oatmeal", T(9))), scope: "future" })).ok).toBe(true);
    expect(await days("Fish tacos")).toEqual([T(1)]);
    expect(await days("Tacos")).toEqual([]);
    expect(await days("Oatmeal")).toEqual([T(2)]);
  });

  it("a rule Mantel can't work out keeps the days Skylight gave (fails if they were dropped or guessed)", async () => {
    await boot();
    setMeals(meal("803", "Pizza", [T(3), T(4), T(20)], "FREQ=WEEKLY;COUNT=3"), meal("804", "Curry", [T(3), T(4)], `FREQ=WEEKLY;INTERVAL=1;WKST=SU;BYDAY=${code(T(3))}`));
    await call("copyNow");
    await flip("on");
    expect(await days("Pizza", T(80))).toEqual([T(3), T(4), T(20)]);
    // A rule that doesn't fit the days Skylight gave with it.
    expect(await days("Curry", T(80))).toEqual([T(3), T(4)]);
  });

  it("a failed read or an empty answer keeps the last copy, and it tries again (fails if either wiped it)", async () => {
    await copied();
    const before = await call("mealCopy");
    expect(before.meals).toBe(2);
    setMeals();
    await call("copyNow");
    expect(await call("mealCopy")).toEqual(before);
    await call("signOut");
    await call("copyNow");
    expect(await call("mealCopy")).toEqual(before);
    expect((await call("alarmAt")) - Date.now()).toBeGreaterThan(59 * 60_000);
  });

  it("off and on again brings nothing in twice and nothing deleted back (fails if each turn copied again)", async () => {
    await copied();
    await flip("on");
    const tacos = (await list(T(1))).find((m: any) => m.title === "Tacos");
    await call("deleteMeal", { id: tacos.id, date: T(1), version: tacos.version });
    await flip("off");
    await flip("on");
    await flip("on");
    expect(await days("Tacos")).toEqual([]);
    expect(await days("Oatmeal")).toHaveLength(7);
  });

  it("a second outage starts from the newer copy, and keeps what a person added (fails if either were lost or doubled)", async () => {
    await copied();
    await flip("on");
    for (const [title, date] of [["Soup", T(5)], ["Stew", T(6)]]) expect((await call("createMeal", { title, date, category: "dinner" })).ok).toBe(true);
    const tacos = (await list(T(1))).find((m: any) => m.title === "Tacos");
    expect((await call("updateMeal", { id: tacos.id, date: T(1), version: tacos.version, changes: { title: "Fish tacos" } })).ok).toBe(true);
    await flip("off");
    // Skylight works again: Tacos moved, and somebody retyped Soup there.
    setMeals(meal("901", "Tacos", [T(4)]), meal("902", "soup", [T(5)]));
    await call("copyNow");
    await flip("on");
    expect((await list(T(-7), T(56))).map((m: any) => `${m.title} ${m.dates}`).sort()).toEqual([`Fish tacos ${T(1)}`, `Soup ${T(5)}`, `Stew ${T(6)}`, `Tacos ${T(4)}`]);
  });

  it("nothing is read from Skylight while the switch is on, and copying starts again after it", async () => {
    await copied();
    await flip("on");
    fake.seen.length = 0;
    await call("copyNow");
    expect(skylightCalls()).toEqual([]);
    expect(await call("alarmAt")).toBeNull();
    await flip("off");
    expect(await call("alarmAt")).not.toBeNull();
  });

  it("Manage says how fresh the copy is, or that there is none", async () => {
    await boot();
    expect((await send("GET", "/app/setup?tab=skylight")).text).toContain("meals would start empty");
    await list(T(0));
    await call("copyNow");
    expect((await send("GET", "/app/setup?tab=skylight")).text).toMatch(/Meals start from a copy of the next eight weeks in Skylight, last made \w{3}, \w{3} \d+, \d+:\d\d [AP]M\./);
  });
});
