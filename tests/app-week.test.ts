/**
 * GET /app/week through the real Worker code, in workerd, against a fake Skylight and a
 * fake Cloudflare Access. The Access tokens are signed here with a key made for the test.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  ACCESS_HOST, build, FakeGoogle, FakeSkylight, GOOGLE_CALENDAR, keyFile, pemOf, PINNED_HOST, SERVICE_ACCOUNT_KEY, start, type Built,
} from "./helpers/workerd";
import { banner } from "../public/panel-render.mjs";
import { parseWeek } from "../src/week.js";

const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const TIMEZONE = "America/Los_Angeles";
const BINDINGS = {
  SKYLIGHT_FRAME_ID: "1234567",
  SKYLIGHT_TIMEZONE: TIMEZONE,
  ACCESS_TEAM_DOMAIN: ACCESS_HOST,
  ACCESS_AUD: AUD,
};
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
let google: FakeGoogle;
const GOOGLE_BINDINGS = { GOOGLE_CALENDAR_ID: GOOGLE_CALENDAR, GOOGLE_SERVICE_ACCOUNT_KEY: SERVICE_ACCOUNT_KEY };
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
let otherKeys: typeof keys;

const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");

async function makeKeys(kid: string): Promise<typeof keys> {
  const pair = await webcrypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = (await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  return { privateKey: pair.privateKey, jwk: { ...jwk, kid, alg: "RS256", use: "sig" } };
}

/** An Access token. Overrides let a test break exactly one thing. */
async function accessToken(
  claims: Record<string, unknown> = {},
  options: { header?: Record<string, unknown>; signWith?: typeof keys } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT", ...options.header }));
  const payload = b64url(
    JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, sub: "test-subject", ...claims }),
  );
  const signature = await webcrypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    (options.signWith ?? keys).privateKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
}

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  keys = await makeKeys("test-key-1");
  otherKeys = await makeKeys("test-key-1");
}, 120_000);

afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

async function boot(options: { bindings?: Record<string, string>; signedIn?: boolean; google?: "signed-in" | "signed-out" } = {}): Promise<void> {
  fake = new FakeSkylight();
  google = new FakeGoogle();
  fake.accessKeys = { keys: [keys.jwk] };
  // "Signed out" is a key that is configured but cannot be used.
  const googleBindings = options.google === "signed-out" ? { ...GOOGLE_BINDINGS, GOOGLE_SERVICE_ACCOUNT_KEY: keyFile(pemOf("QUJD".repeat(60))) } : GOOGLE_BINDINGS;
  const bindings = { ...(options.bindings ?? BINDINGS), ...(options.google ? googleBindings : {}) };
  mf = start(built, { fake, google, bindings, sessionClass: "TestSession" });
  if (options.google === "signed-in") {
    await mf.dispatchFetch("http://mantel.test/__test", {
      method: "POST",
      body: JSON.stringify({ op: "google:seed", args: [google.token(HOUR)] }),
    });
  }
  if (options.signedIn !== false && bindings.SKYLIGHT_FRAME_ID === BINDINGS.SKYLIGHT_FRAME_ID) {
    await mf.dispatchFetch("http://mantel.test/__test", {
      method: "POST",
      body: JSON.stringify({ op: "seed", args: [fake.credential(HOUR)] }),
    });
  }
}

async function get(path: string, token?: string, init: { method?: string } = {}) {
  const res = await mf!.dispatchFetch(`http://mantel.test${path}`, {
    method: init.method ?? "GET",
    headers: token ? { "Cf-Access-Jwt-Assertion": token } : {},
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: res.status, text, body, headers: res.headers };
}

describe("GET /app/week", () => {
  it("keeps two meals on the same night and category as two entries", async () => {
    // Skylight added per-person meal assignment on 2026-11-12, so one night can now carry
    // a dinner for each person. Nothing may key meals by date and category.
    await boot();
    fake.mealSittings = {
      data: [
        { id: "701", type: "meal_sitting", attributes: { summary: "Tacos", instances: ["2026-11-10"], recurring: false }, relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: { id: "77" } } } },
        { id: "702", type: "meal_sitting", attributes: { summary: "Pasta", instances: ["2026-11-10"], recurring: false }, relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: null } } },
      ],
    };
    const { status, body, text } = await get("/app/week?from=2026-11-09&to=2026-11-15", await accessToken());
    expect(status, text).toBe(200);
    expect(body.meals).toEqual({
      status: "ok",
      items: [
        { dates: ["2026-11-10"], title: "Tacos", category: "Dinner", recurring: false, description: null, note: null, profiles: [], repeat: null },
        { dates: ["2026-11-10"], title: "Pasta", category: "Dinner", recurring: false, description: null, note: null, profiles: [], repeat: null },
      ],
    });
  });

  it("passes each meal's instructions, note and people through as text (library 1.27.0), and nothing else new", async () => {
    // The description and note are text a person wrote; links stay text. Ids and versions are
    // not sent: the wall only shows meals (writes are a later step).
    await boot();
    fake.mealSittings = {
      data: [{
        id: "701", type: "meal_sitting",
        attributes: { summary: "Tofu baked ziti", instances: ["2026-11-10"], recurring: true, description: "Boil the ziti.\nhttps://www.example.com/recipe", note: "Eat by 5:45." },
        relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: null }, profiles: { data: [{ id: "9001", type: "category" }] } },
      }],
      included: [{ id: "9001", type: "category", attributes: { label: "Alex" } }],
    };
    const { status, body, text } = await get("/app/week?from=2026-11-09&to=2026-11-15", await accessToken());
    expect(status, text).toBe(200);
    expect(body.meals.items).toEqual([
      { dates: ["2026-11-10"], title: "Tofu baked ziti", category: "Dinner", recurring: true, description: "Boil the ziti.\nhttps://www.example.com/recipe", note: "Eat by 5:45.", profiles: ["Alex"], repeat: null },
    ]);
    expect(text).not.toContain("9001");
    expect(text).not.toMatch(/"version"/);
  });

  it("returns the week in one response: profiles, events, meals, and chores for today only", async () => {
    await boot();
    const { status, body, text, headers } = await get("/app/week?from=2026-11-09&to=2026-11-15", await accessToken());
    expect(status, text).toBe(200);
    expect(headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(headers.get("Cache-Control")).toBe("no-store");
    expect(body.range).toEqual({ from: "2026-11-09", to: "2026-11-15" });
    expect(body.today).toBe(TODAY);
    expect(Number.isNaN(Date.parse(body.generatedAt))).toBe(false);
    expect(body.profiles).toEqual({ status: "ok", items: [{ label: "Parent One", color: "#112233" }] });
    expect(body.events).toEqual({
      status: "ok",
      items: [
        {
          title: "Practice",
          start: "2026-11-09T18:00:00-08:00",
          end: "2026-11-09T19:00:00-08:00",
          allDay: false,
          location: "Gym",
          profiles: ["Parent One"],
          labels: ["Sports"],
          // One entry per tag, people first, each with the colour found by id (case kept as Skylight stores it).
          tags: [
            { label: "Parent One", color: "#112233", person: true },
            { label: "Sports", color: "#AbCdEf", person: false },
          ],
          recurring: true,
          seriesId: "501",
          source: "skylight",
          editable: false,
        },
      ],
    });
    // Google is not configured in this test, and nothing was sent to it.
    expect(body.sources).toEqual({ skylight: "ok", google: "not_configured" });
    expect(google.seen).toEqual([]);
    expect(body.meals).toEqual({ status: "ok", items: [{ dates: ["2026-11-10"], title: "Tacos", category: "Dinner", recurring: false, description: null, note: null, profiles: [], repeat: null }] });
    expect(body.chores).toEqual({
      date: TODAY,
      status: "ok",
      items: [{ title: "Feed the dog", time: "07:30", done: false, profile: "Parent One", upForGrabs: false, points: 2 }],
    });

    const choreCalls = fake.skylightCalls().filter((s) => s.path.endsWith("/chores"));
    expect(choreCalls).toHaveLength(1);
    expect(choreCalls[0]!.search).toContain(`after=${TODAY}`);
    expect(choreCalls[0]!.search).toContain(`before=${TODAY}`);
  });

  it("produces a week the Pi's reader accepts whole (contract between Worker and Pi)", async () => {
    // The Pi reads this reply through src/week.ts. If the Worker's shape drifts, this fails
    // here instead of the panel going blank.
    await boot();
    const { body } = await get("/app/week?from=2026-11-09&to=2026-11-15", await accessToken());
    const { chores: _chores, ...shown } = body;
    expect(parseWeek(body)).toEqual(shown);
  });

  it("carries each meal's repeat rule to the Pi whole: a rule, a rule the library cannot describe, and none (library 1.28.0)", async () => {
    // A rule dropped on this path would turn a repeating meal into a one-off on the wall.
    await boot();
    const sitting = (id: string, summary: string, rrule: string | null) => ({
      id, type: "meal_sitting",
      attributes: { summary, instances: ["2026-11-10"], recurring: rrule !== null, rrule },
      relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: null }, profiles: { data: [] } },
    });
    fake.mealSittings = {
      data: [
        sitting("701", "Ziti", "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270317"),
        sitting("702", "Soup", "FREQ=MONTHLY;INTERVAL=1;BYSETPOS=2;BYDAY=TU"),
        sitting("703", "Stew", "FREQ=DAILY;COUNT=3"),
        sitting("704", "Tacos", null),
      ],
      included: [],
    };
    const { status, body, text } = await get("/app/week?from=2026-11-09&to=2026-11-15", await accessToken());
    expect(status, text).toBe(200);
    const byTitle = Object.fromEntries(body.meals.items.map((m: { title: string; repeat: unknown }) => [m.title, m.repeat]));
    expect(byTitle).toEqual({
      Ziti: { every: "week", interval: 2, weekdays: ["MO", "WE"], until: "2027-03-17" },
      Soup: { every: "month", interval: 1, monthlyOn: "weekday", until: null },
      Stew: { every: "other" },
      Tacos: null,
    });
    const { chores: _chores, ...shown } = body;
    expect(parseWeek(body)).toEqual(shown);
  });

  it("asks for today's chores even when the range starts on another day", async () => {
    await boot();
    const day = (offset: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + offset * 24 * HOUR).toISOString().slice(0, 10);
    const { status, body } = await get(`/app/week?from=${day(3)}&to=${day(9)}`, await accessToken());
    expect(status).toBe(200);
    expect(body.chores.date).toBe(TODAY);
    const choreCalls = fake.skylightCalls().filter((s) => s.path.endsWith("/chores"));
    expect(choreCalls).toHaveLength(1);
    expect(choreCalls[0]!.search).toContain(`after=${TODAY}`);
    expect(choreCalls[0]!.search).not.toContain(day(3));
  });

  it("returns no ids, no token material and nothing the library withholds", async () => {
    await boot();
    const { text, body } = await get("/app/week?from=2026-11-09&to=2026-11-15", await accessToken());
    expect(text).not.toMatch(/test-access-|test-refresh-|test-fingerprint|should-not-appear|example\.com/);
    // Record ids from the fixtures: event, chore, meal sitting, recipe, profile, meal category.
    expect(text).not.toMatch(/501-1794268800|"901"|"701"|"77"|"11"|"12"|"13"|"31"/);
    expect(text).not.toMatch(/profileIds|labelIds/);
    for (const part of ["profiles", "events", "meals", "chores"]) {
      for (const item of body[part].items) expect(item).not.toHaveProperty("id");
    }
  });

  it("defaults to seven days starting today", async () => {
    await boot();
    const { body } = await get("/app/week", await accessToken());
    const expectedTo = new Date(Date.parse(`${TODAY}T00:00:00Z`) + 6 * 24 * HOUR).toISOString().slice(0, 10);
    expect(body.range).toEqual({ from: TODAY, to: expectedTo });
  });

  it("keeps the rest when one section fails", async () => {
    await boot();
    fake.failing.add("/chores");
    const { status, body } = await get("/app/week?from=2026-11-09&to=2026-11-15", await accessToken());
    expect(status).toBe(200);
    expect(body.chores).toEqual({ date: TODAY, status: "unavailable" });
    expect(body.events.status).toBe("ok");
    expect(body.meals.status).toBe("ok");
    expect(body.profiles.status).toBe("ok");
  });

  it("says Skylight is unavailable when every section fails", async () => {
    await boot();
    for (const ending of ["/chores", "/categories", "/calendar_events", "/sittings"]) fake.failing.add(ending);
    const { status, body } = await get("/app/week?from=2026-11-09&to=2026-11-15", await accessToken());
    expect(status).toBe(502);
    expect(body).toEqual({ error: "skylight_unavailable" });
  });

  it("says signed out, with no data, when there is no sign-in", async () => {
    await boot({ signedIn: false });
    const { status, body } = await get("/app/week?from=2026-11-09&to=2026-11-15", await accessToken());
    expect(status).toBe(503);
    expect(body).toEqual({ error: "signed_out" });
    expect(fake.skylightCalls()).toEqual([]);
  });

  it("returns family-typed text as a JSON string, never as markup", async () => {
    await boot();
    const title = '<img src=x onerror="alert(1)"> & more';
    fake.events = { data: [{ id: "9", type: "calendar_event", attributes: { summary: title, starts_at: "2026-11-09T18:00:00-08:00", ends_at: null, all_day: false, source: "skylight" }, relationships: {} }] };
    const { body, headers } = await get("/app/week?from=2026-11-09&to=2026-11-15", await accessToken());
    expect(body.events.items[0].title).toBe(title);
    expect(headers.get("Content-Type")).toMatch(/^application\/json/);
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("refuses a bad range before asking Skylight anything", async () => {
    await boot();
    const token = await accessToken();
    for (const query of [
      "from=2026-11-15&to=2026-11-09",
      "from=2026-11-09&to=2026-11-23",
      "from=2026-02-30&to=2026-03-02",
      "from=11/09/2026&to=2026-11-15",
      "from=2026-11-09&to=",
    ]) {
      const { status, body } = await get(`/app/week?${query}`, token);
      expect(status, query).toBe(400);
      expect(body).toEqual({ error: "bad_range" });
    }
    expect(fake.skylightCalls()).toEqual([]);
  });

  it("allows only GET", async () => {
    await boot();
    const { status } = await get("/app/week", await accessToken(), { method: "POST" });
    expect(status).toBe(405);
    expect(fake.skylightCalls()).toEqual([]);
  });
});

/** A Skylight event as the frame's API returns it. */
function skylightEvent(id: string, summary: string, start: string, end: string, source: string, allDay = false) {
  return {
    id,
    type: "calendar_event",
    attributes: { summary, starts_at: start, ends_at: end, all_day: allDay, location: null, recurring: false, editable: true, source },
    relationships: { categories: { data: [] } },
  };
}
const googleEvent = (id: string, summary: string, start: string, end: string) => ({ id, status: "confirmed", summary, start: { dateTime: start }, end: { dateTime: end } });

describe("GET /app/week event colours", () => {
  const WEEK = "/app/week?from=2026-11-09&to=2026-11-15";
  const tagged = (id: string, summary: string, cats: string[]) => ({
    ...skylightEvent(id, summary, "2026-11-10T17:00:00-08:00", "2026-11-10T18:00:00-08:00", "ics_link"),
    relationships: { categories: { data: cats.map((c) => ({ id: c })) } },
  });

  it("finds a label's colour by id, so two labels with one name keep their own colours", async () => {
    await boot();
    fake.events = { data: [tagged("701", "Game A", ["12"]), tagged("702", "Game B", ["13"])] };
    const { body } = await get(WEEK, await accessToken());
    const tags = Object.fromEntries(body.events.items.map((e: any) => [e.title, e.tags]));
    expect(tags["Game A"]).toEqual([{ label: "Sports", color: "#AbCdEf", person: false }]);
    expect(tags["Game B"]).toEqual([{ label: "Sports", color: "#fdb305", person: false }]);
  });

  it("passes a colour only when it is six-digit hex, in either case", async () => {
    await boot();
    fake.events = { data: [tagged("703", "Odd one", ["14"])] };
    const { body } = await get(WEEK, await accessToken());
    expect(body.events.items[0].tags).toEqual([{ label: "Odd", color: null, person: false }]);
  });

  it("gives an event with no tags an empty list", async () => {
    await boot();
    fake.events = { data: [tagged("704", "Plain", [])] };
    const { body } = await get(WEEK, await accessToken());
    expect(body.events.items[0].tags).toEqual([]);
  });
});

describe("GET /app/week with the shared Google calendar", () => {
  const WEEK = "/app/week?from=2026-11-09&to=2026-11-15";

  it("takes the shared calendar from Google and drops Skylight's synced copy of it", async () => {
    await boot({ google: "signed-in" });
    google.items = [googleEvent("g1", "Dentist", "2026-11-12T15:00:00-08:00", "2026-11-12T16:00:00-08:00")];
    fake.events = {
      data: [
        // Skylight's copy of the same event, as its sync stored it.
        { ...skylightEvent("601", "Dentist", "2026-11-12T23:00:00Z", "2026-11-13T00:00:00Z", "google"), relationships: { categories: { data: [{ id: "12" }] } } },
        // From a different Google calendar linked to the frame: same day, not on the shared calendar.
        skylightEvent("602", "Book club", "2026-11-12T19:00:00-08:00", "2026-11-12T20:00:00-08:00", "google"),
        // From a subscribed feed.
        skylightEvent("603", "Game", "2026-11-10T17:00:00-08:00", "2026-11-10T18:00:00-08:00", "ics_link"),
      ],
    };
    const { status, body, text } = await get(WEEK, await accessToken());
    expect(status, text).toBe(200);
    expect(body.sources).toEqual({ skylight: "ok", google: "ok" });
    expect(body.events.status).toBe("ok");
    expect(body.events.items.map((e: any) => [e.title, e.source, e.editable])).toEqual([
      ["Game", "feed", false],
      ["Dentist", "google", true],
      ["Book club", "google", false],
    ]);
    // The shared-calendar event is shown as Skylight shows it: with the tags of Skylight's dropped copy.
    const dentist = body.events.items.find((e: any) => e.title === "Dentist");
    expect(dentist.tags).toEqual([{ label: "Sports", color: "#AbCdEf", person: false }]);
    expect(body.events.items.find((e: any) => e.title === "Book club").tags).toEqual([]);
    // Still no ids of either kind in what the display receives.
    expect(text).not.toContain("g1");
    expect(text).not.toContain("googleEventId");
  });

  it("shows Skylight's list untouched when Google is signed out, and says so", async () => {
    await boot({ google: "signed-out" });
    fake.events = { data: [skylightEvent("601", "Dentist", "2026-11-12T15:00:00-08:00", "2026-11-12T16:00:00-08:00", "google")] };
    const { status, body } = await get(WEEK, await accessToken());
    expect(status).toBe(200);
    expect(body.sources).toEqual({ skylight: "ok", google: "signed_out" });
    expect(body.events.items.map((e: any) => [e.title, e.editable])).toEqual([["Dentist", false]]);
    expect(google.seen).toEqual([]);
  });

  it("shows Skylight's list untouched when Google is failing", async () => {
    await boot({ google: "signed-in" });
    google.apiStatus = 500;
    fake.events = { data: [skylightEvent("601", "Dentist", "2026-11-12T15:00:00-08:00", "2026-11-12T16:00:00-08:00", "google")] };
    const { body } = await get(WEEK, await accessToken());
    expect(body.sources).toEqual({ skylight: "ok", google: "unavailable" });
    expect(body.events.items).toHaveLength(1);
  });

  it("says some events are missing when only Skylight's events fail, and the wall shows it", async () => {
    await boot({ google: "signed-in" });
    google.items = [googleEvent("g1", "Dentist", "2026-11-12T15:00:00-08:00", "2026-11-12T16:00:00-08:00")];
    fake.failing.add("/calendar_events");
    const { status, body, text } = await get(WEEK, await accessToken());
    expect(status, text).toBe(200);
    expect(body.sources).toEqual({ skylight: "ok", google: "ok" });
    expect(body.events.status).toBe("partial");
    expect(body.events.items.map((e: any) => e.title)).toEqual(["Dentist"]);
    // The Pi keeps the reply, and the wall says what is missing.
    const data = parseWeek(body);
    expect(data?.events.items.map((e) => e.title)).toEqual(["Dentist"]);
    expect(banner({ state: "ok", fetchedAt: null, data })).toContain("Some events could not be read just now.");
  });

  it("sends no event list when Skylight's events fail and there is no Google calendar, so the wall keeps its last good week", async () => {
    await boot();
    fake.failing.add("/calendar_events");
    const { status, body, text } = await get(WEEK, await accessToken());
    expect(status, text).toBe(200);
    expect(body.events).toEqual({ status: "unavailable" });
    expect(parseWeek(body)).toBeNull();
  });

  it("still shows the shared calendar when Skylight is signed out", async () => {
    await boot({ google: "signed-in", signedIn: false });
    google.items = [googleEvent("g1", "Dentist", "2026-11-12T15:00:00-08:00", "2026-11-12T16:00:00-08:00")];
    const { status, body, text } = await get(WEEK, await accessToken());
    expect(status, text).toBe(200);
    expect(body.sources).toEqual({ skylight: "signed_out", google: "ok" });
    expect(body.events.items.map((e: any) => e.title)).toEqual(["Dentist"]);
    expect(body.profiles).toEqual({ status: "unavailable" });
    expect(body.meals).toEqual({ status: "unavailable" });
  });

  it("says signed out, with no data, when neither can be read", async () => {
    await boot({ google: "signed-out", signedIn: false });
    const { status, body } = await get(WEEK, await accessToken());
    expect(status).toBe(503);
    expect(body).toEqual({ error: "signed_out" });
  });

  it("reads the shared calendar when Skylight is not set up at all, and says Skylight is not configured", async () => {
    // The first real deploy: Skylight sign-in is not built, so the frame id is still the template placeholder.
    await boot({ google: "signed-in", bindings: { ...BINDINGS, SKYLIGHT_FRAME_ID: "your_frame_id" } });
    google.items = [googleEvent("g1", "Dentist", "2026-11-12T15:00:00-08:00", "2026-11-12T16:00:00-08:00")];
    const { status, body, text } = await get(WEEK, await accessToken());
    expect(status, text).toBe(200);
    expect(body.sources).toEqual({ skylight: "not_configured", google: "ok" });
    expect(body.events.items.map((e: any) => [e.title, e.source, e.editable])).toEqual([["Dentist", "google", true]]);
    // Google is the whole calendar here, so nothing is missing.
    expect(body.events.status).toBe("ok");
    expect(body.profiles).toEqual({ status: "unavailable" });
    expect(body.meals).toEqual({ status: "unavailable" });
    expect(body.chores).toEqual({ date: TODAY, status: "unavailable" });
    // Nothing was sent to Skylight, with or without a credential.
    expect(fake.skylightCalls()).toEqual([]);
  });

  it("says not configured, and asks nobody anything, when neither Skylight nor Google is set up", async () => {
    await boot({ bindings: { ...BINDINGS, SKYLIGHT_FRAME_ID: "your_frame_id" } });
    const { status, body } = await get(WEEK, await accessToken());
    expect(status).toBe(503);
    expect(body).toEqual({ error: "not_configured" });
    expect(fake.skylightCalls()).toEqual([]);
    expect(google.seen).toEqual([]);
  });

  it("says signed out, with no data, when Skylight is not set up and Google is signed out", async () => {
    await boot({ google: "signed-out", bindings: { ...BINDINGS, SKYLIGHT_FRAME_ID: "your_frame_id" } });
    const { status, body } = await get(WEEK, await accessToken());
    expect(status).toBe(503);
    expect(body).toEqual({ error: "signed_out" });
    expect(fake.skylightCalls()).toEqual([]);
  });

  it("says Google is unavailable, with no data, when Skylight is not set up and Google is failing", async () => {
    await boot({ google: "signed-in", bindings: { ...BINDINGS, SKYLIGHT_FRAME_ID: "your_frame_id" } });
    google.apiStatus = 500;
    const { status, body } = await get(WEEK, await accessToken());
    expect(status).toBe(502);
    expect(body).toEqual({ error: "google_unavailable" });
  });

  it("does not ask Google anything before the Access check passes", async () => {
    await boot({ google: "signed-in" });
    expect((await get(WEEK)).status).toBe(401);
    expect(google.seen).toEqual([]);
  });
});

describe("Cloudflare Access check on /app/*", () => {
  it("refuses every request that does not carry a valid Access token, and asks Skylight nothing", async () => {
    await boot();
    const past = Math.floor(Date.now() / 1000) - 60;
    const good = await accessToken();
    const [h, p, s] = good.split(".") as [string, string, string];
    const tampered = `${h}.${b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: past + 6000 }))}.${s}`;
    const unsigned = `${b64url(JSON.stringify({ alg: "none", kid: "test-key-1" }))}.${p}.`;
    const cases: Record<string, string | undefined> = {
      "no token": undefined,
      "not a token": "not-a-token",
      "signed by another key": await accessToken({}, { signWith: otherKeys }),
      "payload changed after signing": tampered,
      "alg none": unsigned,
      "HS256 header": await accessToken({}, { header: { alg: "HS256" } }),
      "unknown key id": await accessToken({}, { header: { kid: "test-key-2" } }),
      "wrong audience": await accessToken({ aud: ["another-app"] }),
      "wrong issuer": await accessToken({ iss: "https://other-team.cloudflareaccess.com" }),
      expired: await accessToken({ exp: past }),
      "no expiry": await accessToken({ exp: undefined }),
      "not yet valid": await accessToken({ nbf: past + 6000 }),
    };
    for (const [name, token] of Object.entries(cases)) {
      const { status, body } = await get("/app/week?from=2026-11-09&to=2026-11-15", token);
      expect(status, name).toBe(401);
      expect(body, name).toEqual({ error: "access_required" });
    }
    expect(fake.skylightCalls()).toEqual([]);
    // The control: the same request with a good token works, so the refusals above mean something.
    expect((await get("/app/week?from=2026-11-09&to=2026-11-15", good)).status).toBe(200);
  });

  it("fails closed when Access is not configured", async () => {
    for (const drop of ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD"] as const) {
      const bindings: Record<string, string> = { ...BINDINGS };
      delete bindings[drop];
      await boot({ bindings });
      const { status, body } = await get("/app/week", await accessToken());
      expect(status, drop).toBe(503);
      expect(body).toEqual({ error: "access_not_configured" });
      expect(fake.skylightCalls()).toEqual([]);
      await mf!.dispose();
      mf = undefined;
    }
    await boot({ bindings: { ...BINDINGS, ACCESS_TEAM_DOMAIN: "evil.example.com" } });
    expect((await get("/app/week", await accessToken())).status).toBe(503);
    expect(fake.seen.filter((s) => s.host === "evil.example.com")).toEqual([]);
  });

  it("checks Access before saying whether a route exists", async () => {
    await boot();
    expect((await get("/app/nothing-here")).status).toBe(401);
    expect((await get("/app/nothing-here", await accessToken())).status).toBe(404);
    expect((await get("/elsewhere")).status).toBe(404);
  });

  it("sends the Skylight token only to Skylight, and nothing secret to Access", async () => {
    await boot();
    await get("/app/week?from=2026-11-09&to=2026-11-15", await accessToken());
    const hosts = new Set(fake.seen.map((s) => s.host));
    expect([...hosts].sort()).toEqual([PINNED_HOST, ACCESS_HOST].sort());
    for (const call of fake.seen.filter((s) => s.host === ACCESS_HOST)) expect(call.auth).toBeNull();
  });
});
