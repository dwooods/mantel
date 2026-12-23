/**
 * The calendar write routes (/app/events) and the add-event page (/app/add), through the real
 * Worker in workerd, against a fake Google and a fake Cloudflare Access. Nothing here touches
 * real Google; the first real write is made by David through the deployed page.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeGoogle, FakeSkylight, GOOGLE_CALENDAR, SERVICE_ACCOUNT_KEY, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const USER = "0b6f4c1e-1111-4222-8333-944445555666";
const BINDINGS = {
  SKYLIGHT_FRAME_ID: "1234567",
  SKYLIGHT_TIMEZONE: "America/Los_Angeles",
  ACCESS_TEAM_DOMAIN: ACCESS_HOST,
  ACCESS_AUD: AUD,
  GOOGLE_CALENDAR_ID: GOOGLE_CALENDAR,
  GOOGLE_SERVICE_ACCOUNT_KEY: SERVICE_ACCOUNT_KEY,
};
const V1 = "2026-11-01T00:00:00.000Z";

let built: Built;
let mf: Miniflare | undefined;
let google: FakeGoogle;
let logs: string[];
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  const pair = await webcrypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = (await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  keys = { privateKey: pair.privateKey, jwk: { ...jwk, kid: "test-key-1", alg: "RS256", use: "sig" } };
}, 120_000);

afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

/** A person's Access token, or a service token's (common_name, empty sub) when `service` is set. */
async function accessToken(service: boolean | Record<string, string> = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const who = typeof service === "object" ? service : service ? { sub: "", common_name: "pi-client-id.access" } : { sub: USER, email: "person@example.com" };
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...who }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

async function boot(items: Record<string, unknown>[] = [], extra: Record<string, string> = {}): Promise<void> {
  const fake = new FakeSkylight();
  fake.accessKeys = { keys: [keys.jwk] };
  google = new FakeGoogle();
  google.delayMs = 0;
  google.items = structuredClone(items);
  logs = [];
  mf = start(built, { fake, google, bindings: { ...BINDINGS, ...extra }, sessionClass: "TestSession", logs });
  await mf.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "google:seed", args: [google.token(HOUR)] }) });
}

interface Options {
  token?: string | null;
  service?: boolean | Record<string, string>;
  origin?: string | null;
  json?: unknown;
  form?: Record<string, string>;
  raw?: { type: string; body: string };
}

async function request(method: string, path: string, options: Options = {}) {
  const headers: Record<string, string> = {};
  const token = options.token === undefined ? await accessToken(options.service) : options.token;
  if (token) headers["Cf-Access-Jwt-Assertion"] = token;
  if (options.origin !== null && method === "POST") headers["Origin"] = options.origin ?? ORIGIN;
  let body: string | undefined;
  if (options.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.json);
  } else if (options.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(options.form).toString();
  } else if (options.raw) {
    headers["Content-Type"] = options.raw.type;
    body = options.raw.body;
  }
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method, headers, body });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: () => JSON.parse(text) };
}

const calendarCalls = () => google.seen.filter((s) => s.host !== "oauth2.googleapis.com");
const writes = () => google.seen.filter((s) => s.method !== "GET");
const event = (id: string, summary: string, start: string, end: string, extra: Record<string, unknown> = {}) => ({
  id, status: "confirmed", updated: V1, summary, start: { dateTime: start }, end: { dateTime: end }, ...extra,
});
const DENTIST = event("ev1", "Dentist", "2026-11-12T15:00:00-08:00", "2026-11-12T16:00:00-08:00", { location: "Main St" });
const NEW = { action: "create", title: "Book club", start: "2026-11-13T19:00:00-08:00", end: "2026-11-13T20:00:00-08:00" };
const audit = () => logs.filter((l) => l.includes("calendar-write")).map((l) => JSON.parse(l.slice(l.indexOf("{"))));

describe("who may write", () => {
  it("refuses every route without an Access token, before asking Google anything", async () => {
    await boot([DENTIST]);
    for (const [method, path] of [["GET", "/app/events"], ["POST", "/app/events/preview"], ["POST", "/app/events/commit"], ["GET", "/app/add"], ["POST", "/app/add/commit"]]) {
      const res = await request(method, path, { token: null, json: method === "POST" ? NEW : undefined });
      expect(res.status, path).toBe(401);
    }
    expect(calendarCalls()).toEqual([]);
  });

  it("lets a service token read but not preview, commit or open the add page", async () => {
    await boot([DENTIST]);
    expect((await request("GET", "/app/events?from=2026-11-12&to=2026-11-12", { service: true })).status).toBe(200);
    const before = calendarCalls().length;
    for (const path of ["/app/events/preview", "/app/events/commit"]) {
      const res = await request("POST", path, { service: true, json: NEW });
      expect(res.status).toBe(403);
      expect(res.json().error.code).toBe("person_required");
    }
    expect((await request("GET", "/app/add", { service: true })).status).toBe(403);
    expect((await request("POST", "/app/add/commit", { service: true, form: { title: "x", date: "2026-11-13", allDay: "on" } })).status).toBe(403);
    expect(calendarCalls().length).toBe(before);
    expect(audit()).toEqual([
      { mantel: "calendar-write", action: "create", backend: "google", outcome: "person_required", user: null },
      { mantel: "calendar-write", action: "create", backend: "google", outcome: "person_required", user: null },
    ]);
  });

  describe("the wall display", () => {
    // Shaped like a Client ID: 32 hex characters and ".access". Built from parts so it is plainly not a real one.
    const DISPLAY_ID = `${"ab".repeat(16)}.access`;
    const OTHER_ID = `${"cd".repeat(16)}.access`;
    const asDisplay = { sub: "", common_name: DISPLAY_ID };
    const WALL = { action: "create", title: "Book club", date: "2026-11-13", startTime: "19:00", endTime: "20:00" };

    it("may preview and add an event when its token is the one named, and the log says it was the display", async () => {
      await boot([], { DISPLAY_CLIENT_ID: DISPLAY_ID });
      const preview = await request("POST", "/app/events/preview", { service: asDisplay, json: NEW });
      expect(preview.status).toBe(200);
      expect(writes()).toEqual([]);
      const commit = await request("POST", "/app/events/commit", { service: asDisplay, json: NEW });
      expect(commit.status).toBe(200);
      expect(commit.json().data.confirmed).toBe(true);
      expect(writes()).toHaveLength(1);
      expect(audit()).toEqual([{ mantel: "calendar-write", action: "create", backend: "google", outcome: "ok", user: "display" }]);
    });

    it("may not edit or delete, only add", async () => {
      await boot([DENTIST], { DISPLAY_CLIENT_ID: DISPLAY_ID });
      for (const json of [
        { action: "update", eventId: "ev1", version: V1, title: "Changed", start: DENTIST.start.dateTime, end: DENTIST.end.dateTime },
        { action: "delete", eventId: "ev1", version: V1 },
      ]) {
        for (const path of ["/app/events/preview", "/app/events/commit"]) {
          const res = await request("POST", path, { service: asDisplay, json });
          expect(res.status, `${json.action} ${path}`).toBe(403);
          expect(res.json().error.code).toBe("person_required");
        }
      }
      expect(writes()).toEqual([]);
    });

    it("is refused when it is a different service token, or when none is named, or the name is malformed", async () => {
      for (const extra of [{ DISPLAY_CLIENT_ID: OTHER_ID }, {}, { DISPLAY_CLIENT_ID: "your_display_client_id" }, { DISPLAY_CLIENT_ID: "" }]) {
        await boot([], extra as Record<string, string>);
        const res = await request("POST", "/app/events/commit", { service: asDisplay, json: NEW });
        expect(res.status, JSON.stringify(extra)).toBe(403);
        expect(writes()).toEqual([]);
        await mf?.dispose();
        mf = undefined;
      }
      // A malformed name must not match a token that carries the same malformed text.
      await boot([], { DISPLAY_CLIENT_ID: "your_display_client_id" });
      const same = await request("POST", "/app/events/commit", { service: { sub: "", common_name: "your_display_client_id" }, json: NEW });
      expect(same.status).toBe(403);
    });

    it("still cannot open the add page, and still needs this Worker's own Origin", async () => {
      await boot([], { DISPLAY_CLIENT_ID: DISPLAY_ID });
      expect((await request("GET", "/app/add", { service: asDisplay })).status).toBe(403);
      for (const origin of ["https://evil.example.com", null]) {
        expect((await request("POST", "/app/events/commit", { service: asDisplay, json: NEW, origin })).status).toBe(403);
      }
      expect(writes()).toEqual([]);
    });

    it("takes the day and clock times as written on the wall, in the household's timezone", async () => {
      await boot([], { DISPLAY_CLIENT_ID: DISPLAY_ID });
      const preview = await request("POST", "/app/events/preview", { service: asDisplay, json: WALL });
      expect(preview.status).toBe(200);
      expect(Date.parse(preview.json().data.start)).toBe(Date.parse("2026-11-13T19:00:00-08:00"));
      expect(Date.parse(preview.json().data.end)).toBe(Date.parse("2026-11-13T20:00:00-08:00"));
      const allDay = await request("POST", "/app/events/preview", { service: asDisplay, json: { action: "create", title: "Trip", date: "2026-11-14", allDay: true } });
      expect(allDay.status).toBe(200);
      expect(allDay.json().data.allDay).toBe(true);
      for (const bad of [{ ...WALL, startTime: "7pm" }, { ...WALL, date: "tomorrow" }, { ...WALL, endTime: "" }]) {
        const res = await request("POST", "/app/events/commit", { service: asDisplay, json: bad });
        expect(res.status, JSON.stringify(bad)).toBe(400);
      }
      const backwards = await request("POST", "/app/events/commit", { service: asDisplay, json: { ...WALL, endTime: "18:00" } });
      expect(backwards.status).toBe(400);
      expect(backwards.json().error.code).toBe("end_before_start");
      expect(writes()).toEqual([]);
    });
  });

  it("treats any token with a common_name as a service token, even if it carries a sub", async () => {
    await boot([]);
    const res = await request("POST", "/app/events/commit", { service: { sub: USER, common_name: "pi-client-id.access" }, json: NEW });
    expect(res.status).toBe(403);
    expect(writes()).toEqual([]);
  });

  it("refuses a POST from another origin or with no origin, and a JSON route sent as a form", async () => {
    await boot([]);
    for (const origin of ["https://evil.example.com", "null", null]) {
      expect((await request("POST", "/app/events/commit", { origin, json: NEW })).status).toBe(403);
      expect((await request("POST", "/app/add/commit", { origin, form: { title: "x", date: "2026-11-13", allDay: "on" } })).status).toBe(403);
    }
    expect((await request("POST", "/app/events/commit", { raw: { type: "text/plain", body: JSON.stringify(NEW) } })).status).toBe(415);
    expect((await request("POST", "/app/events/commit", { form: { action: "create", title: "x" } })).status).toBe(415);
    expect(writes()).toEqual([]);
  });

  it("refuses a body over 4 KB", async () => {
    await boot([]);
    expect((await request("POST", "/app/events/commit", { json: { ...NEW, location: "x".repeat(5000) } })).status).toBe(413);
    expect(writes()).toEqual([]);
  });

  it("refuses GET on a commit route and POST on the list", async () => {
    await boot([]);
    expect((await request("GET", "/app/events/commit")).status).toBe(405);
    expect((await request("POST", "/app/events", { json: NEW })).status).toBe(405);
    expect(writes()).toEqual([]);
  });
});

describe("JSON routes", () => {
  it("lists events with their id, version and whether they can be edited, and nothing else", async () => {
    await boot([DENTIST, event("ev2", "Practice", "2026-11-12T17:00:00-08:00", "2026-11-12T18:00:00-08:00", { recurringEventId: "s1", description: "private", attendees: [{ email: "a@example.com" }] })]);
    const res = await request("GET", "/app/events?from=2026-11-12&to=2026-11-12");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.json()).toEqual({
      status: "ok",
      from: "2026-11-12",
      to: "2026-11-12",
      items: [
        { googleEventId: "ev1", version: V1, title: "Dentist", start: "2026-11-12T15:00:00-08:00", end: "2026-11-12T16:00:00-08:00", allDay: false, location: "Main St", editable: true },
        { googleEventId: "ev2", version: V1, title: "Practice", start: "2026-11-12T17:00:00-08:00", end: "2026-11-12T18:00:00-08:00", allDay: false, location: null, editable: false },
      ],
    });
  });

  it("refuses a bad or too-long range", async () => {
    await boot([]);
    for (const q of ["from=2026-02-30", "from=2026-11-12&to=2026-11-11", "from=2026-11-01&to=2026-12-15", "from=x"]) {
      expect((await request("GET", `/app/events?${q}`)).status, q).toBe(400);
    }
  });

  it("a preview changes nothing; a commit writes, and the audit line has the user and outcome but no event text", async () => {
    await boot([]);
    const preview = await request("POST", "/app/events/preview", { json: NEW });
    expect(preview.status).toBe(200);
    expect(preview.json()).toMatchObject({ ok: true, data: { action: "create", title: "Book club" } });
    expect(writes()).toEqual([]);
    expect(audit()).toEqual([]);

    const commit = await request("POST", "/app/events/commit", { json: NEW });
    expect(commit.status).toBe(200);
    expect(commit.json()).toMatchObject({ ok: true, data: { confirmed: true, event: { title: "Book club" } } });
    expect(writes()).toHaveLength(1);
    expect(audit()).toEqual([{ mantel: "calendar-write", action: "create", backend: "google", outcome: "ok", user: USER }]);
    const all = logs.join("\n");
    for (const secret of ["Book club", "2026-11-13", "person@example.com", google.access]) expect(all).not.toContain(secret);
  });

  it("fields other than the event's own never reach Google (routes pick them, and GoogleSession builds its own body)", async () => {
    await boot([]);
    const res = await request("POST", "/app/events/commit", { json: { ...NEW, calendarId: "someone-else", description: "x", attendees: [{ email: "a@example.com" }] } });
    expect(res.status).toBe(200);
    expect(google.inserts[0]).toEqual({
      summary: "Book club",
      start: { dateTime: "2026-11-14T03:00:00.000Z", timeZone: "America/Los_Angeles" },
      end: { dateTime: "2026-11-14T04:00:00.000Z", timeZone: "America/Los_Angeles" },
    });
  });

  it("an edit from a stale version is a 409 and writes nothing; a current one goes through", async () => {
    await boot([DENTIST]);
    const edit = { action: "update", eventId: "ev1", title: "Dentist", start: "2026-11-12T16:00:00-08:00", end: "2026-11-12T17:00:00-08:00" };
    const stale = await request("POST", "/app/events/commit", { json: { ...edit, version: "1999-01-01T00:00:00.000Z" } });
    expect(stale.status).toBe(409);
    expect(stale.json().error.code).toBe("stale");
    expect(writes()).toEqual([]);
    const ok = await request("POST", "/app/events/commit", { json: { ...edit, version: V1 } });
    expect(ok.status).toBe(200);
    expect(audit().map((a) => [a.action, a.outcome])).toEqual([["update", "stale"], ["update", "ok"]]);
  });

  it("deletes a one-off event and refuses a recurring one", async () => {
    await boot([DENTIST, event("ev2", "Practice", "2026-11-12T17:00:00-08:00", "2026-11-12T18:00:00-08:00", { recurringEventId: "s1" })]);
    expect((await request("POST", "/app/events/commit", { json: { action: "delete", eventId: "ev2", version: V1 } })).status).toBe(409);
    const res = await request("POST", "/app/events/commit", { json: { action: "delete", eventId: "ev1", version: V1 } });
    expect(res.status).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, data: { confirmed: true, event: null } });
    expect(google.deletes).toEqual(["ev1"]);
  });

  it("refuses an unknown action and a body that is not an object", async () => {
    await boot([]);
    for (const json of [{ ...NEW, action: "move" }, [NEW], "create"]) expect((await request("POST", "/app/events/commit", { json })).status).toBe(400);
    expect((await request("POST", "/app/events/commit", { raw: { type: "application/json", body: "{not json" } })).status).toBe(400);
    expect(writes()).toEqual([]);
  });
});

describe("/app/add", () => {
  const FORM = { title: "Book club", date: "2026-11-13", startTime: "19:00", endTime: "20:00", location: "" };

  it("shows a form with no inline script, a strict CSP and same-origin referrer", async () => {
    await boot([]);
    const res = await request("GET", "/app/add");
    expect(res.status).toBe(200);
    expect(res.text).toContain('action="/app/add/preview"');
    // The site's own shell script only, by address (redesign, 2026-12-22).
    expect(res.text.match(/<script[^>]*>[^<]*/g)).toEqual(['<script src="/app/shell.js" defer>']);
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'; script-src 'self'; connect-src 'self'; style-src");
    expect(res.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("lets date and time fields shrink to a phone's width (iOS gives them a wide built-in minimum)", async () => {
    // A guard only: the overflow itself was checked in a real browser with a WebKit-like minimum
    // width injected (old styles: fields to 868px on a 390px screen; new: none past the edge).
    await boot([]);
    const res = await request("GET", "/app/add");
    expect(res.text).toMatch(/input\[type=text\],input\[type=password\],input\[type=date\],input\[type=time\][^{]*\{[^}]*min-width:0/);
    expect(res.text).toContain(".row>*{flex:1;min-width:0}");
  });

  it("previews without writing, escaping what was typed", async () => {
    await boot([]);
    const res = await request("POST", "/app/add/preview", { form: { ...FORM, title: `<img src=x onerror=alert(1)> "quoted"`, location: "<b>Hall</b>" } });
    expect(res.status).toBe(200);
    expect(res.text).toContain("&lt;img src=x onerror=alert(1)&gt; &quot;quoted&quot;");
    expect(res.text).toContain("<dt>Where</dt><dd>&lt;b&gt;Hall&lt;/b&gt;</dd>");
    expect(res.text).not.toContain("Location");
    expect(res.text).not.toContain("<img");
    expect(res.text).not.toContain("<b>Hall");
    expect(res.text).toContain("Fri, Nov 13, 7 \u2013 8 PM");
    expect(res.text).toContain('action="/app/add/commit"');
    expect(writes()).toEqual([]);
  });

  it("adds the event at the local time typed, once, and a second tap is refused as a duplicate", async () => {
    await boot([]);
    const first = await request("POST", "/app/add/commit", { form: FORM });
    expect(first.status).toBe(200);
    expect(first.text).toContain('<p class="done">Added ');
    expect(google.inserts[0]).toMatchObject({ summary: "Book club", start: { dateTime: "2026-11-14T03:00:00.000Z" }, end: { dateTime: "2026-11-14T04:00:00.000Z" } });
    expect(google.inserts[0]).not.toHaveProperty("location");
    const second = await request("POST", "/app/add/commit", { form: FORM });
    expect(second.status).toBe(409);
    expect(second.text).toContain("already on the calendar");
    expect(google.posts()).toHaveLength(1);
    expect(audit().map((a) => [a.outcome, a.user])).toEqual([["ok", USER], ["duplicate", USER]]);
  });

  it("adds an all-day event with Google's day-after end", async () => {
    await boot([]);
    const res = await request("POST", "/app/add/commit", { form: { title: "Holiday", date: "2026-11-26", allDay: "on", startTime: "", endTime: "" } });
    expect(res.status).toBe(200);
    expect(google.inserts[0]).toMatchObject({ start: { date: "2026-11-26" }, end: { date: "2026-11-27" } });
  });

  it("shows the form again with a fixed message for bad input, and writes nothing", async () => {
    await boot([]);
    const noTime = await request("POST", "/app/add/preview", { form: { ...FORM, startTime: "" } });
    expect(noTime.status).toBe(400);
    expect(noTime.text).toContain("Check the date and times.");
    const backwards = await request("POST", "/app/add/commit", { form: { ...FORM, endTime: "18:00" } });
    expect(backwards.status).toBe(400);
    expect(backwards.text).toContain("The end is before the start.");
    expect(backwards.text).toContain('value="Book club"');
    expect(writes()).toEqual([]);
  });

  it("'Back' shows the form with what was typed and writes nothing", async () => {
    await boot([]);
    const res = await request("POST", "/app/add/edit", { form: { ...FORM, title: 'A "B"' } });
    expect(res.status).toBe(200);
    expect(res.text).toContain('value="A &quot;B&quot;"');
    expect(calendarCalls()).toEqual([]);
  });
});
