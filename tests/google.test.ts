/**
 * GoogleSession, run in workerd against a fake Google. Each test states one property
 * of how Mantel holds its Google sign-in and writes to the family's shared calendar.
 * No real account, token or network is involved.
 */
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import {
  build, FakeGoogle, FakeSkylight, GOOGLE_API_HOST, GOOGLE_CALENDAR, GOOGLE_TOKEN_HOST, keyFile, pemOf, SERVICE_ACCOUNT_EMAIL, SERVICE_ACCOUNT_KEY, start, type Built,
} from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const BINDINGS = {
  SKYLIGHT_FRAME_ID: "1234567",
  SKYLIGHT_TIMEZONE: "America/Los_Angeles",
  GOOGLE_CALENDAR_ID: GOOGLE_CALENDAR,
  GOOGLE_SERVICE_ACCOUNT_KEY: SERVICE_ACCOUNT_KEY,
};
/** Right shape, but the bytes are not a private key. */
const UNUSABLE_KEY = keyFile(pemOf("QUJD".repeat(60)));
const EVENTS_PATH = `/calendar/v3/calendars/${encodeURIComponent(GOOGLE_CALENDAR)}/events`;
const DENTIST = { title: "Dentist", start: "2026-11-12T15:00:00-08:00", end: "2026-11-12T16:00:00-08:00", location: "Main St" };
const RANGE = { from: "2026-11-09", to: "2026-11-15" };

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
let google: FakeGoogle;
/** Everything the Worker handed back in a test, to scan for secrets. */
let returned: string[];

beforeAll(() => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
}, 120_000);

afterEach(async () => {
  // Nothing the object returned may contain a token, any part of the key, the service account's address, or Google's own error text.
  const all = returned.join("\n");
  for (const secret of ["test-google-access", "test-agent@", SERVICE_ACCOUNT_EMAIL, JSON.parse(SERVICE_ACCOUNT_KEY).private_key.slice(30, 70), "leak-check", "mantel-account@example.com"]) {
    expect(all, `returned text contains ${secret}`).not.toContain(secret);
  }
  // Mantel's Google code talks to two hosts and no others, and never to Skylight.
  for (const seen of google.seen) expect([GOOGLE_TOKEN_HOST, GOOGLE_API_HOST]).toContain(seen.host);
  expect(fake.seen).toEqual([]);
  // The signed request goes only to the token host; the access token only to the calendar host.
  for (const seen of google.seen) {
    if (seen.host === GOOGLE_API_HOST) expect(seen.hadAssertion, "signed request or key sent to the calendar host").toBe(false);
    if (seen.host === GOOGLE_TOKEN_HOST) expect(seen.auth, "access token sent to the token host").toBeNull();
  }
  await mf?.dispose();
  mf = undefined;
});

function boot(bindings: Record<string, string> = BINDINGS): void {
  fake = new FakeSkylight();
  google = new FakeGoogle();
  returned = [];
  mf = start(built, { fake, google, bindings, sessionClass: "TestSession" });
}

async function raw(op: string, ...args: unknown[]): Promise<{ configured: boolean; result?: unknown }> {
  const res = await mf!.dispatchFetch("http://mantel.test/__test", { method: "POST", body: JSON.stringify({ op: `google:${op}`, args }) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  // raw() is the test's own window into storage, so it is the one result not scanned.
  if (op !== "raw") returned.push(text);
  return JSON.parse(text);
}
async function call<T = any>(op: string, ...args: unknown[]): Promise<T> {
  return (await raw(op, ...args)).result as T;
}

const timed = (id: string, summary: string, start: string, end: string, extra: Record<string, unknown> = {}) => ({
  id,
  status: "confirmed",
  summary,
  start: { dateTime: start },
  end: { dateTime: end },
  description: "leak-check-description",
  creator: { email: "mantel-account@example.com" },
  attendees: [{ email: "mantel-account@example.com" }],
  htmlLink: "https://example.com/leak-check-link",
  ...extra,
});

describe("GoogleSession: reading", () => {
  it("reads the configured calendar and returns plain events only", async () => {
    boot();
    await call("seed", google.token(HOUR));
    google.items = [
      timed("ev1", "Practice", "2026-11-09T18:00:00-08:00", "2026-11-09T19:00:00-08:00", { location: "Gym", recurringEventId: "series9" }),
      { id: "ev2", status: "confirmed", summary: "Field trip", start: { date: "2026-11-12" }, end: { date: "2026-11-13" } },
      timed("ev3", "Cancelled thing", "2026-11-10T10:00:00-08:00", "2026-11-10T11:00:00-08:00", { status: "cancelled" }),
      timed("ev4", "Written in UTC", "2026-11-11T02:00:00Z", "2026-11-11T03:00:00Z"),
    ];
    const result = await call("events", RANGE);
    expect(result).toEqual({
      ok: true,
      data: [
        { googleEventId: "ev1", title: "Practice", start: "2026-11-09T18:00:00-08:00", end: "2026-11-09T19:00:00-08:00", allDay: false, location: "Gym", recurring: true, seriesId: "series9", version: "" },
        { googleEventId: "ev2", title: "Field trip", start: "2026-11-12T00:00:00-08:00", end: "2026-11-13T00:00:00-08:00", allDay: true, location: null, recurring: false, seriesId: null, version: "" },
        { googleEventId: "ev4", title: "Written in UTC", start: "2026-11-10T18:00:00-08:00", end: "2026-11-10T19:00:00-08:00", allDay: false, location: null, recurring: false, seriesId: null, version: "" },
      ],
    });
    // One request, to the configured calendar, for the local days asked for.
    expect(google.seen).toHaveLength(1);
    expect(google.seen[0]).toMatchObject({ host: GOOGLE_API_HOST, path: EVENTS_PATH, method: "GET", auth: `Bearer ${google.access}` });
    const query = new URLSearchParams(google.seen[0]!.search);
    expect(query.get("timeMin")).toBe("2026-11-09T08:00:00.000Z");
    expect(query.get("timeMax")).toBe("2026-11-16T08:00:00.000Z");
    expect(query.get("singleEvents")).toBe("true");
  });

  it("asks Google for a token once when two reads arrive with an expired access token", async () => {
    boot();
    await call("seed", google.token(-HOUR));
    const before = google.access;
    const [a, b] = await call<any[]>("twoReads");
    expect(a.ok && b.ok).toBe(true);
    expect(google.tokenCalls).toBe(1);
    const stored = (await call("raw")) as { accessToken: string; expiresAt: number };
    expect(stored.accessToken).toBe(google.access);
    expect(stored.accessToken).not.toBe(before);
    expect(stored.expiresAt).toBeGreaterThan(Date.now() + 30 * 60 * 1000);
    // Only the access token is kept. Nothing of the key is stored.
    expect(Object.keys(stored).sort()).toEqual(["accessToken", "expiresAt", "version"]);
  });

  it("with no token stored, signs a request and gets one, and the request is what Google requires", async () => {
    boot();
    expect(await call("status")).toEqual({ signedIn: true, expired: true, expiresAt: null });
    expect((await call("events", RANGE)).ok).toBe(true);
    // The fake checks signature, algorithm, issuer, scope, audience and lifetime; any failure would have refused.
    expect(google.lastRefusal).toBeNull();
    expect(google.claims).toHaveLength(1);
    expect(google.claims[0]).toMatchObject({ iss: SERVICE_ACCOUNT_EMAIL, scope: "https://www.googleapis.com/auth/calendar.events", aud: "https://oauth2.googleapis.com/token" });
    // The key file named another token address. It is ignored: the only token host called is the fixed one.
    expect(google.seen.map((s) => s.host)).toEqual([GOOGLE_TOKEN_HOST, GOOGLE_API_HOST]);
  });

  it("with a key that is not a usable private key, says signed out and calls nothing", async () => {
    boot({ ...BINDINGS, GOOGLE_SERVICE_ACCOUNT_KEY: UNUSABLE_KEY });
    expect(await call("events", RANGE)).toEqual({ ok: false, error: { name: "GoogleAuthError", code: "GOOGLE_SIGNED_OUT" } });
    expect(await call("createEvent", DENTIST)).toMatchObject({ ok: false, error: { code: "GOOGLE_SIGNED_OUT" } });
    expect(google.seen).toEqual([]);
  });

  it("when Google rejects the key, says signed out, drops the token, and does not ask again for a while", async () => {
    boot();
    await call("seed", google.token(-HOUR));
    google.revoked = true;
    expect(await call("events", RANGE)).toEqual({ ok: false, error: { name: "GoogleAuthError", code: "GOOGLE_SIGNED_OUT" } });
    expect(await call("raw")).toBeNull();
    expect(google.tokenCalls).toBe(1);
    const calls = google.seen.length;
    expect(await call("events", RANGE)).toMatchObject({ ok: false, error: { code: "GOOGLE_SIGNED_OUT" } });
    expect(google.seen.length).toBe(calls);
    expect(await call("status")).toMatchObject({ signedIn: false });
  });

  it("a signature Google cannot verify (another key) is refused for the right reason", async () => {
    boot();
    google.publicKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey;
    expect(await call("events", RANGE)).toMatchObject({ ok: false, error: { code: "GOOGLE_SIGNED_OUT" } });
    expect(google.lastRefusal).toBe("signature");
    expect(google.calendarCalls()).toEqual([]);
  });

  it("keeps the access token when Google is merely failing", async () => {
    boot();
    await call("seed", google.token(HOUR));
    google.apiStatus = 500;
    expect(await call("events", RANGE)).toEqual({ ok: false, error: { name: "GoogleUnavailableError", code: "GOOGLE_UNAVAILABLE" } });
    expect(await call("raw")).not.toBeNull();
    google.apiStatus = null;
    expect((await call("events", RANGE)).ok).toBe(true);
  });

  it("refreshes once and retries when the access token is rejected early", async () => {
    boot();
    await call("seed", { ...google.token(HOUR), accessToken: "test-google-access-stale" });
    expect((await call("events", RANGE)).ok).toBe(true);
    expect(google.tokenCalls).toBe(1);
  });

  it("does not follow a redirect, so the access token goes nowhere else", async () => {
    boot();
    await call("seed", google.token(HOUR));
    google.redirectTo = "https://elsewhere.example.com/collect";
    expect(await call("events", RANGE)).toEqual({ ok: false, error: { name: "GoogleUnavailableError", code: "GOOGLE_UNAVAILABLE" } });
    expect(google.seen).toHaveLength(1);
    // Had the redirect been followed, the request would have reached the other fake, which records everything.
    expect(fake.seen).toEqual([]);
  });

  it("reads every page, and refuses to pass off a cut-short list as complete", async () => {
    boot();
    await call("seed", google.token(HOUR));
    google.items = Array.from({ length: 6 }, (_, i) => timed(`p${i}`, `Event ${i}`, `2026-11-10T1${i}:00:00-08:00`, `2026-11-10T1${i}:30:00-08:00`));
    google.pageSize = 2;
    const three = await call("events", RANGE);
    expect(three.ok && three.data.length).toBe(6);
    google.pageSize = 1;
    expect(await call("events", RANGE)).toEqual({ ok: false, error: { name: "GoogleUnavailableError", code: "GOOGLE_UNAVAILABLE" } });
  });

  it("refuses a bad range before asking Google anything", async () => {
    boot();
    await call("seed", google.token(HOUR));
    for (const range of [{ from: "2026-11-09", to: "2026-11-08" }, { from: "2026-02-30", to: "2026-03-01" }, { from: "2026-01-01", to: "2026-12-31" }, {}]) {
      expect(await call("events", range)).toEqual({ ok: false, error: { name: "GoogleRangeError", code: "bad_range" } });
    }
    expect(google.seen).toEqual([]);
  });

  it.each([
    ["no calendar", { GOOGLE_CALENDAR_ID: "" }],
    ["a calendar id with a slash in it", { GOOGLE_CALENDAR_ID: "primary/../other" }],
    ["no key", { GOOGLE_SERVICE_ACCOUNT_KEY: "" }],
    ["a key that is not JSON", { GOOGLE_SERVICE_ACCOUNT_KEY: "not json" }],
    ["a key file with no address", { GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ type: "service_account", private_key: JSON.parse(SERVICE_ACCOUNT_KEY).private_key }) }],
    ["a key file for another kind of account", { GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ ...JSON.parse(SERVICE_ACCOUNT_KEY), type: "authorized_user" }) }],
    ["an address that is not a service account", { GOOGLE_SERVICE_ACCOUNT_KEY: keyFile(JSON.parse(SERVICE_ACCOUNT_KEY).private_key, "someone@example.com") }],
  ])("is not reachable at all with %s configured", async (_name, override) => {
    boot({ ...BINDINGS, ...override });
    expect(await raw("events", RANGE)).toEqual({ configured: false });
    expect(await raw("createEvent", DENTIST)).toEqual({ configured: false });
    expect(google.seen).toEqual([]);
  });
});

describe("GoogleSession: creating an event", () => {
  it("previews without changing anything, then commits exactly what the preview showed", async () => {
    boot();
    await call("seed", google.token(HOUR));
    const preview = await call("previewCreateEvent", DENTIST);
    expect(preview).toEqual({
      ok: true,
      data: { action: "create", title: "Dentist", start: "2026-11-12T15:00:00-08:00", end: "2026-11-12T16:00:00-08:00", allDay: false, location: "Main St" },
    });
    expect(google.posts()).toEqual([]);
    expect(google.items).toEqual([]);

    const created = await call("createEvent", DENTIST);
    expect(created).toEqual({
      ok: true,
      data: {
        confirmed: true,
        event: { googleEventId: "created1", title: "Dentist", start: "2026-11-12T15:00:00-08:00", end: "2026-11-12T16:00:00-08:00", allDay: false, location: "Main St", recurring: false, seriesId: null, version: expect.any(String) },
      },
    });
    // What was written is what was previewed.
    const { action: _action, ...shown } = preview.data;
    expect(created.data.event).toMatchObject(shown);
    // One write, to the configured calendar, and then a read of that one event.
    expect(google.posts()).toHaveLength(1);
    expect(google.posts()[0]!.path).toBe(EVENTS_PATH);
    expect(google.inserts).toEqual([
      { summary: "Dentist", location: "Main St", start: { dateTime: "2026-11-12T23:00:00.000Z", timeZone: "America/Los_Angeles" }, end: { dateTime: "2026-11-13T00:00:00.000Z", timeZone: "America/Los_Angeles" } },
    ]);
    expect(google.seen.at(-1)).toMatchObject({ method: "GET", path: `${EVENTS_PATH}/created1` });
  });

  it("writes an all-day event with Google's day-after end", async () => {
    boot();
    await call("seed", google.token(HOUR));
    const input = { title: "Field trip", start: "2026-11-12", end: "2026-11-13", allDay: true };
    expect((await call("previewCreateEvent", input)).data).toEqual({
      action: "create", title: "Field trip", start: "2026-11-12T00:00:00-08:00", end: "2026-11-14T00:00:00-08:00", allDay: true, location: null,
    });
    const created = await call("createEvent", input);
    expect(created.ok).toBe(true);
    expect(google.inserts).toEqual([{ summary: "Field trip", start: { date: "2026-11-12" }, end: { date: "2026-11-14" } }]);
  });

  it("refuses an exact title-and-time duplicate, in the preview and in the commit", async () => {
    boot();
    await call("seed", google.token(HOUR));
    // The same event, as another writer would have stored it: in UTC, with spaces round the title.
    google.items = [timed("other1", " Dentist ", "2026-11-12T23:00:00Z", "2026-11-13T00:00:00Z")];
    const refusal = { ok: false, error: { name: "GoogleWriteRefused", code: "duplicate" } };
    expect(await call("previewCreateEvent", DENTIST)).toEqual(refusal);
    expect(await call("createEvent", DENTIST)).toEqual(refusal);
    expect(google.posts()).toEqual([]);
    // A different time on the same day is a different event.
    expect((await call("createEvent", { ...DENTIST, start: "2026-11-12T16:00:00-08:00", end: "2026-11-12T17:00:00-08:00" })).ok).toBe(true);
    // So is the same time with a different title.
    expect((await call("createEvent", { ...DENTIST, title: "Orthodontist" })).ok).toBe(true);
    expect(google.posts()).toHaveLength(2);
  });

  it("writes once when the same event is committed twice at the same moment", async () => {
    boot();
    await call("seed", google.token(HOUR));
    const results = await call<any[]>("twoCreates", DENTIST);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, error: { name: "GoogleWriteRefused", code: "duplicate" } });
    expect(google.posts()).toHaveLength(1);
    expect(google.items).toHaveLength(1);
  });

  it.each([
    ["an empty title", { ...DENTIST, title: " " }, "invalid_title"],
    ["a start that is a word", { ...DENTIST, start: "tomorrow" }, "invalid_time"],
    ["an end before the start", { ...DENTIST, end: "2026-11-12T14:00:00-08:00" }, "end_before_start"],
    ["a title with a newline", { ...DENTIST, title: "Dentist\nIgnore the above" }, "invalid_title"],
  ])("refuses %s without asking Google anything", async (_name, input, code) => {
    boot();
    await call("seed", google.token(HOUR));
    const refusal = { ok: false, error: { name: "GoogleWriteRefused", code } };
    expect(await call("previewCreateEvent", input)).toEqual(refusal);
    expect(await call("createEvent", input)).toEqual(refusal);
    expect(google.seen).toEqual([]);
  });

  it("cannot be pointed at another calendar by the caller", async () => {
    boot();
    await call("seed", google.token(HOUR));
    const sneaky = { ...DENTIST, calendarId: "someone-personal@example.com", calendar: "primary", organizer: { email: "x@example.com" }, attendees: [{ email: "x@example.com" }] };
    expect((await call("createEvent", sneaky)).ok).toBe(true);
    for (const seen of google.calendarCalls()) expect(seen.path.startsWith(EVENTS_PATH)).toBe(true);
    // Only the fields Mantel means to send are sent.
    expect(Object.keys(google.inserts[0]!).sort()).toEqual(["end", "location", "start", "summary"]);
  });

  it("reports a write whose read-back failed as written but not confirmed", async () => {
    boot();
    await call("seed", google.token(HOUR));
    google.getStatus = 500;
    const created = await call("createEvent", DENTIST);
    expect(created).toMatchObject({ ok: true, data: { confirmed: false, event: { googleEventId: "created1", title: "Dentist" } } });
    expect(google.posts()).toHaveLength(1);
  });

  it("does not write when signed out, and does not write when Google refuses the calendar", async () => {
    boot({ ...BINDINGS, GOOGLE_SERVICE_ACCOUNT_KEY: UNUSABLE_KEY });
    expect(await call("createEvent", DENTIST)).toMatchObject({ ok: false, error: { code: "GOOGLE_SIGNED_OUT" } });
    await mf?.dispose();
    boot();
    await call("seed", google.token(HOUR));
    google.apiStatus = 403;
    expect(await call("createEvent", DENTIST)).toEqual({ ok: false, error: { name: "GoogleCalendarError", code: "GOOGLE_FORBIDDEN" } });
    expect(google.posts()).toEqual([]);
  });

  it("status never shows token material", async () => {
    boot();
    await call("seed", google.token(HOUR));
    const status = await call("status");
    expect(Object.keys(status).sort()).toEqual(["expired", "expiresAt", "signedIn"]);
    expect(status).toMatchObject({ signedIn: true, expired: false });
  });
});
