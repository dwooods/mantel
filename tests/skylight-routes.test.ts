/**
 * The write routes with WRITE_BACKEND set: /app/events/*, /app/add and the setup page's list of
 * writable calendars, through the real Worker in workerd against a fake Skylight, a fake Google
 * and a fake Cloudflare Access. Nothing here touches real Skylight or Google.
 *
 * Each test names the production change that would make it fail.
 */
import { LIGHT } from "../worker/design-tokens";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, CATEGORIES, FakeGoogle, FakeSkylight, GOOGLE_CALENDAR, SERVICE_ACCOUNT_KEY, SOURCE_CALENDARS, start, type Built } from "./helpers/workerd";
import fixture from "./fixtures/worker-create-preview.json";
import calendarsFixture from "./fixtures/worker-calendars.json";
// @ts-expect-error plain .mjs module without types
import * as R from "../public/panel-render.mjs";

const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const USER = "0b6f4c1e-1111-4222-8333-944445555666";
const DISPLAY_ID = "bbbbbbbbbbbbbbbbbbbbbbbb89abcdef.access";
const BASE = {
  SKYLIGHT_FRAME_ID: "1234567",
  SKYLIGHT_TIMEZONE: "America/Los_Angeles",
  ACCESS_TEAM_DOMAIN: ACCESS_HOST,
  ACCESS_AUD: AUD,
  GOOGLE_CALENDAR_ID: GOOGLE_CALENDAR,
  GOOGLE_SERVICE_ACCOUNT_KEY: SERVICE_ACCOUNT_KEY,
  SKYLIGHT_WRITE_CALENDAR: "21",
  DISPLAY_CLIENT_ID: DISPLAY_ID,
};
const SKY = { ...BASE, WRITE_BACKEND: "skylight" };

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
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

async function accessToken(display = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const who = display ? { sub: "", common_name: DISPLAY_ID } : { sub: USER, email: "person@example.com" };
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...who }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

async function boot(bindings: Record<string, string>, setup?: (f: FakeSkylight) => void, signedIn = true): Promise<void> {
  fake = new FakeSkylight();
  fake.accessKeys = { keys: [keys.jwk] };
  setup?.(fake);
  google = new FakeGoogle();
  google.delayMs = 0;
  logs = [];
  mf = start(built, { fake, google, bindings, sessionClass: "TestSession", logs });
  if (signedIn) await mf.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "seed", args: [fake.credential(HOUR)] }) });
  await mf.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "google:seed", args: [google.token(HOUR)] }) });
}

/**
 * A create names its calendar by key. A request that gives none gets the example calendar's key (read from the
 * Worker like a form would), unless it sets one itself, even to "". No picker on Google: nothing is added.
 */
type Form = Record<string, string | string[]>;
async function withKey(method: string, path: string, opts: { json?: unknown; form?: Form }) {
  if (method !== "POST") return opts;
  const json = opts.json as Record<string, unknown> | undefined;
  const wantsKey = (json && /^\/app\/events\/(preview|commit)$/.test(path) && json.action === "create" && !("calendarKey" in json)) || (opts.form && /^\/app\/add\/(preview|commit)$/.test(path) && !("calendar" in opts.form));
  if (!wantsKey) return opts;
  const listed = await send("GET", "/app/calendars", { noKey: true });
  const choices = listed.status === 200 ? (listed.json().choices as { key: string; label: string }[] | undefined) : undefined;
  const key = choices?.find((c) => c.label === "Mantel example calendar")?.key;
  if (!key) return opts;
  return json ? { ...opts, json: { ...json, calendarKey: key } } : { ...opts, form: { ...opts.form!, calendar: key } };
}

async function send(method: string, path: string, given: { display?: boolean; json?: unknown; form?: Form; noKey?: boolean } = {}) {
  const opts = given.noKey ? given : await withKey(method, path, given);
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await accessToken(opts.display) };
  let body: string | undefined;
  if (method === "POST") headers["Origin"] = ORIGIN;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    // A repeated field (the weekday chips) goes once per value, as a browser sends it.
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.form)) for (const one of Array.isArray(v) ? v : [v]) params.append(k, one);
    body = params.toString();
  }
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method, headers, body });
  const text = await res.text();
  return { status: res.status, text, json: () => JSON.parse(text) };
}

const googleWrites = () => google.seen.filter((s) => s.method !== "GET" && s.host !== "oauth2.googleapis.com");
const audit = () => logs.filter((l) => l.includes("calendar-write")).map((l) => JSON.parse(l.slice(l.indexOf("{"))));
const TIMED = { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", location: "Main St", people: ["Parent One"] };

/** The new-events part of Set up's Calendars tab: from its heading to the end of its form. */
function newEventsPart(html: string): string {
  const from = html.indexOf("<h2>New events go to</h2>");
  return from === -1 ? html : html.slice(from, html.indexOf("</form>", from) + 7);
}

describe("which backend", () => {
  it("unset means Google, and Skylight is never written (fails if the default became skylight)", async () => {
    await boot(BASE);
    const res = await send("POST", "/app/events/commit", { json: { action: "create", ...TIMED, people: undefined } });
    expect(res.status).toBe(200);
    expect(googleWrites().length).toBe(1);
    expect(fake.creates).toEqual([]);
  });

  it("skylight sends the create to Skylight and never to Google (fails if the switch were ignored)", async () => {
    await boot(SKY);
    const res = await send("POST", "/app/events/commit", { json: { action: "create", ...TIMED } });
    expect(res.status, res.text).toBe(200);
    expect(res.json()).toEqual({ ok: true, data: { event: { title: "Dentist", start: "2026-11-20T15:00:00.000-08:00", end: "2026-11-20T16:00:00.000-08:00", allDay: false, location: "Main St", profiles: ["Parent One"], calendar: "Mantel example calendar" }, confirmed: true } });
    expect(fake.creates.length).toBe(1);
    expect(google.seen.filter((s) => s.host !== "oauth2.googleapis.com")).toEqual([]);
  });

  it("a backend value it does not know refuses every write, to both services (fails if unknown meant google)", async () => {
    await boot({ ...BASE, WRITE_BACKEND: "skylyte" });
    const res = await send("POST", "/app/events/commit", { json: { action: "create", ...TIMED, people: undefined } });
    expect(res.status).toBe(503);
    expect(res.json()).toEqual({ ok: false, error: { name: "MantelWriteError", code: "not_configured" } });
    expect(fake.creates).toEqual([]);
    expect(googleWrites()).toEqual([]);
  });
});

describe("a repeating event through the route (2026-11-28)", () => {
  const REPEAT = { every: "week", interval: 1, until: "2026-12-11" };

  it("Google never writes a series, and never a one-off in its place (fails if the Google path dropped the repeat)", async () => {
    await boot(BASE);
    for (const step of ["preview", "commit"]) {
      const res = await send("POST", `/app/events/${step}`, { display: true, json: { action: "create", ...TIMED, people: undefined, repeat: REPEAT } });
      expect(res.status).toBe(400);
      expect(res.json().error.code).toBe("repeat_unsupported");
    }
    expect(googleWrites()).toEqual([]);
  });

  it("on Skylight the display's repeat reaches the library and the preview carries its dates (fails if the route dropped it)", async () => {
    await boot(SKY);
    const res = await send("POST", "/app/events/preview", { display: true, json: { action: "create", ...TIMED, repeat: REPEAT } });
    expect(res.status, res.text).toBe(200);
    expect(res.json().data.repeat).toEqual({ first: ["2026-11-20", "2026-11-27", "2026-12-04", "2026-12-11"], last: "2026-12-11", skipped: [] });
    const made = await send("POST", "/app/events/commit", { display: true, json: { action: "create", ...TIMED, repeat: REPEAT } });
    expect(made.status, made.text).toBe(200);
    expect((fake.creates[0]!.rrule as string[]).join(";")).toContain("FREQ=WEEKLY");
  });

  it("a malformed repeat is refused, never dropped into a one-off (fails if the route filtered it out)", async () => {
    await boot(SKY);
    const res = await send("POST", "/app/events/commit", { display: true, json: { action: "create", ...TIMED, repeat: "weekly" } });
    expect(res.status).toBe(400);
    expect(res.json().error.code).toBe("invalid_repeat");
    expect(fake.creates).toEqual([]);
  });
});

describe("skylight backend: who and what", () => {
  it("the display token may create (fails if display creates were refused here)", async () => {
    await boot(SKY);
    const res = await send("POST", "/app/events/commit", { display: true, json: { action: "create", ...TIMED, people: undefined } });
    expect(res.status, res.text).toBe(200);
    expect(fake.creates.length).toBe(1);
  });

  it.each(["update", "delete"])("the display's %s stays refused on Google (fails if the display's stage 2 reached the Google backend)", async (action) => {
    await boot(BASE);
    const res = await send("POST", "/app/events/commit", { display: true, json: { action, eventId: "x", version: "y" } });
    expect(res.status).toBe(403);
    expect(res.json().error.code).toBe("person_required");
    expect(googleWrites()).toEqual([]);
  });

  it.each([
    ["unknown_person", { people: ["Nobody"] }, 400],
    ["bad_input", { title: 5 }, 400],
    ["duplicate", {}, 409],
  ])("maps %s to its HTTP status (fails if the table lost it)", async (code, patch, status) => {
    await boot(SKY);
    if (code === "duplicate") await send("POST", "/app/events/commit", { json: { action: "create", ...TIMED } });
    const res = await send("POST", "/app/events/commit", { json: { action: "create", ...TIMED, ...patch } });
    expect(res.status, res.text).toBe(status);
    expect(res.json().error.code).toBe(code === "bad_input" ? "invalid_title" : code);
    expect(fake.creates.length).toBe(code === "duplicate" ? 1 : 0);
  });

  it("the audit line names the backend and nothing typed (fails if the title, person or backend were missing or leaked)", async () => {
    await boot(SKY);
    await send("POST", "/app/events/commit", { json: { action: "create", ...TIMED } });
    expect(audit()).toEqual([{ mantel: "calendar-write", action: "create", backend: "skylight", outcome: "ok", user: USER }]);
    expect(logs.join("\n")).not.toContain("Dentist");
    expect(logs.join("\n")).not.toContain("Parent One");
  });

  it("signed out answers 503 with a fixed code and posts nothing (fails if the signed-out mapping were lost)", async () => {
    await boot(SKY, undefined, false);
    // A key from before the sign-out: it cannot be checked, so the answer is signed out, not "unknown calendar".
    const res = await send("POST", "/app/events/commit", { json: { action: "create", ...TIMED, people: undefined, calendarKey: "bbbbbbbbbbbbbbbbbbbbbbbb" } });
    expect(res.status).toBe(503);
    expect(res.json()).toEqual({ ok: false, error: { name: "AuthenticationError", code: "SKYLIGHT_SIGNED_OUT" } });
    expect(fake.creates).toEqual([]);
  });

  it("an all-day event goes to Skylight as one day (fails if all-day times were converted as clock times)", async () => {
    await boot(SKY);
    const res = await send("POST", "/app/events/commit", { json: { action: "create", title: "Holiday", date: "2026-11-26", allDay: true } });
    expect(res.status, res.text).toBe(200);
    expect(res.json().data.event).toMatchObject({ allDay: true, start: "2026-11-26" });
  });

  it("an unconfirmed or unknown outcome is an error that says to check the calendar (fails if it were reported as success)", async () => {
    await boot(SKY, (f) => (f.hideWritten = true));
    const res = await send("POST", "/app/events/commit", { json: { action: "create", ...TIMED, people: undefined } });
    expect(res.status).toBe(502);
    expect(res.json().error.code).toBe("not_confirmed");
  });
});

describe("skylight backend: an uncertain commit", () => {
  it("a create that lands but whose read-back fails is not_confirmed (library 1.27.1), never 'nothing added', with no Skylight text", async () => {
    await boot(SKY, (f) => (f.failReadsAfterWrite = true));
    const res = await send("POST", "/app/events/commit", { json: { action: "create", ...TIMED, people: undefined } });
    expect(fake.creates.length).toBe(1);
    expect(res.status).toBe(502);
    expect(res.json()).toEqual({ ok: false, error: { name: "SkylightWriteError", code: "not_confirmed" } });
    expect(res.text).not.toContain("readback-leak-check");
    expect(audit().at(-1)).toMatchObject({ outcome: "not_confirmed" });
  });

  it("a commit whose session call throws is outcome_unknown, with nothing of the error passed on", async () => {
    await boot(SKY);
    await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "breakCommits" }) });
    const res = await send("POST", "/app/events/commit", { json: { action: "create", ...TIMED, people: undefined } });
    expect(res.status).toBe(502);
    expect(res.json()).toEqual({ ok: false, error: { name: "Error", code: "outcome_unknown" } });
    expect(res.text).not.toContain("rpc-leak-check");
  });

  it("a preview that fails is still plain unavailable: nothing was written (fails if every failure became outcome_unknown)", async () => {
    await boot(SKY, (f) => f.failing.add("/calendar_events"));
    const res = await send("POST", "/app/events/preview", { json: { action: "create", ...TIMED, people: undefined } });
    expect(res.status).toBe(503);
    expect(res.json().error.code).not.toBe("outcome_unknown");
  });
});

describe("/app/add on skylight", () => {
  it("lists people as checkboxes and escapes their names (fails if a name were put in raw)", async () => {
    await boot(SKY, (f) => {
      f.categories = { data: [...CATEGORIES.data, { id: "14", type: "category", attributes: { label: "<b>Kid</b> & co", color: "#445566", linked_to_profile: true } }] };
    });
    const page = await send("GET", "/app/add");
    expect(page.status).toBe(200);
    expect(page.text).toContain('name="people"');
    expect(page.text).toContain('value="Parent One"');
    expect(page.text).toContain("&lt;b&gt;Kid&lt;/b&gt; &amp; co");
    expect(page.text).not.toContain("<b>Kid</b>");
    expect(page.text).not.toContain("Sports");
  });

  it("previews with the people and then adds the event to Skylight (fails if people were dropped on the way)", async () => {
    await boot(SKY);
    const form = { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", location: "", people: "Parent One" };
    const preview = await send("POST", "/app/add/preview", { form });
    expect(preview.status, preview.text).toBe(200);
    expect(preview.text).toContain("<dt>For</dt><dd>Parent One</dd>");
    expect(fake.creates).toEqual([]);
    const commit = await send("POST", "/app/add/commit", { form });
    expect(commit.status, commit.text).toBe(200);
    expect(commit.text).toContain('<p class="done">Added Dentist</p>');
    expect(fake.creates.length).toBe(1);
    expect(googleWrites()).toEqual([]);
  });

  it("an add that may have landed sends the person to the calendar, not back to the filled form with Preview (fix 4)", async () => {
    await boot(SKY);
    await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "breakCommits" }) });
    const form = { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", location: "", people: "Parent One" };
    const res = await send("POST", "/app/add/commit", { form });
    expect(res.status).toBe(502);
    expect(res.text).toContain("<h1>Not sure it was added</h1>");
    expect(res.text).toContain('<a class="btn main" href="/app/calendar">View Calendar</a>');
    expect(res.text).not.toContain(">Preview<");
  });

  it("the preview page hands the people to the commit button (fails if the hidden fields dropped them)", async () => {
    await boot(SKY);
    const form = { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", location: "", people: "Parent One" };
    const preview = await send("POST", "/app/add/preview", { form });
    const commitForm = /<form method="post" action="\/app\/add\/commit">(.*?)<\/form>/s.exec(preview.text)![1]!;
    const fields: Record<string, string> = {};
    for (const m of commitForm.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) fields[m[1]!] = m[2]!;
    expect(fields.people).toBe("Parent One");
    const commit = await send("POST", "/app/add/commit", { form: fields });
    expect(commit.status, commit.text).toBe(200);
    expect(fake.creates[0]!.category_ids).toEqual(["11"]);
  });

  it.each([
    ["skylight", SKY],
    ["google", BASE],
  ])("on %s the form, preview and result carry no plumbing words, and the preview goes Back, not 'Change it'", async (_name, bindings) => {
    await boot(bindings);
    const form = { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", location: "" };
    const pages = [(await send("GET", "/app/add")).text, (await send("POST", "/app/add/preview", { form })).text, (await send("POST", "/app/add/commit", { form })).text];
    for (const page of pages) expect(page).not.toMatch(/within a few minutes|Adds one event to the|shows on Skylight|Skylight shows it/);
    expect(pages[1]).toMatch(/<div class="nav-bar"><form method="post" action="\/app\/add\/edit">.*?<button type="submit" class="up">.*?<span>Edit<\/span><\/button><\/form>/);
    expect(pages[1]).not.toContain("Change it");
  });

  // Every preview names its calendar (David, 2026-11-22): the phone's preview does.
  it("on skylight the preview page names the calendar", async () => {
    await boot(SKY);
    const form = { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", location: "" };
    expect((await send("POST", "/app/add/preview", { form })).text).toContain("<dt>Calendar</dt><dd>Mantel example calendar</dd>");
  });

  // The wall's add sheet needs the calendar's name from this JSON reply (David's 11-23 bug: a hop
  // dropped it). The reply's fields must match the fixture the Pi's end-to-end test feeds in.
  it("the JSON preview names the calendar, in the shape the Pi's end-to-end test uses", async () => {
    await boot(SKY);
    const res = await send("POST", "/app/events/preview", { json: { action: "create", ...TIMED } });
    expect(res.status, res.text).toBe(200);
    const body = res.json();
    expect(body.data.calendar).toBe("Mantel example calendar");
    expect(Object.keys(body.data).sort()).toEqual(Object.keys(fixture.data).sort());
  });

  it("on Google the page has no people picker (fails if the picker showed for the old backend)", async () => {
    await boot(BASE);
    const page = await send("GET", "/app/add");
    expect(page.text).not.toContain('name="people"');
  });
});

describe("the new-events default page (its own row on Set up, David's card 2026-12-05)", () => {
  it("escapes a calendar's name (fails if the label were put in raw)", async () => {
    await boot(SKY, (f) => {
      const data = structuredClone((f.sourceCalendars as { data: any[] }).data);
      data[0].attributes.label = "<i>Mine</i> & co";
      f.sourceCalendars = { data };
    });
    const page = await send("GET", "/app/setup/new-events");
    expect(page.text).toContain("&lt;i&gt;Mine&lt;/i&gt; &amp; co");
    expect(page.text).not.toContain("<i>Mine</i>");
  });

  it("draws each choice as a chip, the default filled, with no list bullets (David, 2026-12-02: the same look as the phone page)", async () => {
    await boot(SKY);
    const html = (await send("GET", "/app/setup/new-events")).text;
    // The full-width input rule is for text fields only: a bare input{...width:100%} stretched every radio.
    expect(html).not.toMatch(/[}>]input\{/);
    expect(html).toMatch(/input\[type=password\][^{]*\{[^}]*width:100%/);
    expect(html).toContain(`--accent:${LIGHT.accent}`);
    expect(html).toContain('src:url("/app/font/400.woff2")');
    const form = newEventsPart(html);
    expect(form).not.toMatch(/<ul|<li/);
    const rows = [...form.matchAll(/<label class="chip"><input type="radio" name="calendar" value="[^"]+"(?: data-kind="skylight")?( checked)? required>([^<]+)/g)].map((m) => [m[2], Boolean(m[1])]);
    expect(rows).toEqual([["Mantel example calendar", true], ["No calendar", false]]);
    expect(form).toContain('<button type="submit" class="btn main">Save</button>');
  });

  it("lists the calendars Mantel can add to and No calendar, with no id, and not the others (fails if non-writable ones were listed or an id shown)", async () => {
    await boot(SKY);
    const got = await send("GET", "/app/setup/new-events");
    expect(got.status).toBe(200);
    const page = { text: newEventsPart(got.text) };
    expect(page.text).toMatch(/name="calendar"[^>]*checked[^>]*>Mantel example calendar</);
    expect(page.text).toContain("No calendar");
    expect(page.text).toContain("kept in Skylight only");
    expect(page.text).not.toMatch(/\b21\b|\b31\b|SKYLIGHT_WRITE_CALENDAR/);
    expect(page.text).not.toContain("Team schedule");
    expect(page.text).not.toContain("Shared with us");
    expect(page.text).not.toContain("example.com");
  });

  const defaultKeys = async () => {
    const listed = (await send("GET", "/app/calendars", { noKey: true })).json();
    return { listed, key: (listed.choices as { key: string; label: string }[]).find((c) => c.label === "Mantel example calendar")!.key };
  };

  it("with no default (a new install) says so and marks nothing", async () => {
    await boot({ ...SKY, SKYLIGHT_WRITE_CALENDAR: "" });
    const page = await send("GET", "/app/setup/new-events");
    expect(page.text).toContain("No default is set");
    expect(page.text).not.toMatch(/name="calendar"[^>]*checked/);
  });

  it("saves a default by key, behind the Origin check, and a forged key saves nothing", async () => {
    await boot({ ...SKY, SKYLIGHT_WRITE_CALENDAR: "" });
    const { key } = await defaultKeys();
    const noOrigin = await mf!.dispatchFetch(`${ORIGIN}/app/setup/new-events`, { method: "POST", headers: { "Cf-Access-Jwt-Assertion": await accessToken(), "Content-Type": "application/x-www-form-urlencoded" }, body: `calendar=${key}` });
    expect(noOrigin.status).toBe(403);
    expect((await defaultKeys()).listed.defaultState).toBe("unset");
    const forged = await send("POST", "/app/setup/new-events", { noKey: true, form: { calendar: "bbbbbbbbbbbbbbbbbbbbbbbb" } });
    expect(forged.status).toBe(409);
    expect((await defaultKeys()).listed.defaultState).toBe("unset");
    const saved = await send("POST", "/app/setup/new-events", { noKey: true, form: { calendar: key } });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.text).toContain("Default calendar saved.");
    expect((await defaultKeys()).listed).toMatchObject({ defaultState: "set", defaultKey: key });
    // The page names what is saved, so a tap on another calendar is not read as saved (Gemini review, 2026-12-05).
    const label = (await defaultKeys()).listed.choices.find((c: any) => c.key === key).label;
    expect(saved.text).toContain(`Saved: ${label}. To change it, tap another, then Save default.`);
    expect(saved.text).not.toContain("saved now");
  });

  it("sits on the Calendars page, apart from the Skylight sign-in; Where changes go opens nothing (David's card, 2026-12-05: Tabs)", async () => {
    await boot(SKY);
    const setup = (await send("GET", "/app/setup")).text;
    const panel = (id: string) => setup.slice(setup.indexOf(`<section class="panel panel-${id}"`), setup.indexOf("</section>", setup.indexOf(`<section class="panel panel-${id}"`)));
    const calendars = (await send("GET", "/app/setup?tab=calendars")).text;
    expect(calendars).toContain("<h2>New events go to</h2>");
    expect(setup).not.toContain("New events go to");
    expect(calendars).toMatch(/name="calendar"[^>]*checked[^>]*>Mantel example calendar</);
    expect(setup).toContain('<li class="tile ok" title="Where changes go: Working.');
    expect(setup).not.toMatch(/href="\/app\/setup\/(skylight|new-events)"/);
    expect(panel("skylight")).toContain("Start Sign-in");
    expect(panel("skylight")).not.toContain('name="calendar"');
    expect(panel("skylight")).not.toContain("New events go to");
    expect((await send("POST", "/app/setup/skylight/default", { noKey: true, form: { calendar: "x" } })).status).toBe(404);
  });

  it("a saved default that is deleted in Skylight is called gone, and marks no other calendar", async () => {
    await boot(SKY);
    await send("GET", "/app/calendars", { noKey: true });
    fake.sourceCalendars = { data: SOURCE_CALENDARS.data.filter((c) => c.id !== "21") };
    const page = await send("GET", "/app/setup/new-events");
    expect(page.text).toContain("The saved default is gone from Skylight");
    expect(page.text).not.toMatch(/name="calendar"[^>]*checked/);
  });
});

describe("the calendar choices route", () => {
  it("answers key, label and kind and the default, to a person and to the display, with no id or address in the reply", async () => {
    await boot(SKY);
    for (const display of [false, true]) {
      const res = await send("GET", "/app/calendars", { noKey: true, display });
      expect(res.status, res.text).toBe(200);
      const body = res.json();
      expect(body).toMatchObject({ status: "ok", defaultState: "set", sameLabels: false });
      expect(body.choices).toHaveLength(2);
      expect(res.text).not.toMatch(/"id"|"21"|"31"|your_calendar_id|calendar\.example\.com/);
      expect(Object.keys(body).sort()).toEqual(Object.keys(calendarsFixture).sort());
      expect(Object.keys(body.choices[0]).sort()).toEqual(Object.keys(calendarsFixture.choices[0]!).sort());
    }
  });

  it("on Google there is no picker, and Skylight unreadable means no list (fails if an unreadable list became an empty one)", async () => {
    await boot(BASE);
    expect((await send("GET", "/app/calendars", { noKey: true })).json()).toEqual({ status: "no_picker" });
    await mf?.dispose();
    await boot(SKY, (f) => f.failing.add("/source_calendars"));
    const res = await send("GET", "/app/calendars", { noKey: true });
    expect(res.status).toBe(503);
    expect(res.json()).toEqual({ status: "unavailable" });
  });

  it("is GET only", async () => {
    await boot(SKY);
    expect((await send("POST", "/app/calendars", { noKey: true, json: {} })).status).toBe(405);
  });

  it("an add with no key is refused calendar_required (400), nothing is sent, on the JSON route and the phone page", async () => {
    await boot(SKY);
    const json = await send("POST", "/app/events/commit", { json: { action: "create", ...TIMED, calendarKey: "" } });
    expect(json.status).toBe(400);
    expect(json.json().error.code).toBe("calendar_required");
    const phone = await send("POST", "/app/add/commit", { form: { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", location: "", calendar: "" } });
    expect(phone.status).toBe(400);
    expect(phone.text).toContain("Pick a calendar for this event.");
    expect(fake.creates).toEqual([]);
  });

  it("a forged key is 409 unknown_calendar on the JSON route", async () => {
    await boot(SKY);
    const res = await send("POST", "/app/events/preview", { json: { action: "create", ...TIMED, calendarKey: "bbbbbbbbbbbbbbbbbbbbbbbb" } });
    expect(res.status).toBe(409);
    expect(res.json().error.code).toBe("unknown_calendar");
  });
});

describe("the phone page's calendar choice", () => {
  const radios = (html: string) => [...html.matchAll(/<label class="chip"><input type="radio" name="calendar" value="([^"]+)"(?: data-kind="skylight")?( checked)? required>([^<]+)/g)].map((m) => ({ key: m[1]!, checked: Boolean(m[2]), label: m[3]! }));

  it("opens on the default, lists No calendar with its note, and shows no id", async () => {
    await boot(SKY);
    const html = (await send("GET", "/app/add")).text;
    const rows = radios(html);
    expect(rows.map((r) => [r.label, r.checked])).toEqual([["Mantel example calendar", true], ["No calendar", false]]);
    expect(html).toContain("Stays in Skylight only. It does not reach Google.");
    expect(html).not.toMatch(/value="21"|your_calendar_id|calendar\.example\.com/);
  });

  it("says Where, as the wall does, and shows No calendar's note only while No calendar is picked (2026-11-28)", async () => {
    await boot(SKY);
    const html = (await send("GET", "/app/add")).text;
    expect(html).toContain('<span class="field-label">Where (optional)</span>');
    expect(html).not.toContain("Location");
    // The note sits right after the calendar chips, and the page hides it unless No calendar's chip is checked.
    expect(html).toMatch(/data-kind="skylight"(?: checked)? required>No calendar<\/label><\/div><p class="note cal-note">Stays in Skylight only\. It does not reach Google\.<\/p>/);
    expect(html).toContain(".chips:not(:has(input[data-kind=skylight]:checked))+.cal-note{display:none}");
  });

  it("with no default, nothing is checked and the note says to pick", async () => {
    await boot({ ...SKY, SKYLIGHT_WRITE_CALENDAR: "" });
    const html = (await send("GET", "/app/add")).text;
    expect(radios(html).some((r) => r.checked)).toBe(false);
    expect(html).toContain("No default calendar is set. Pick one for this event");
  });

  it("with the default deleted in Skylight, nothing is checked, with the gone note", async () => {
    await boot(SKY);
    await send("GET", "/app/add");
    fake.sourceCalendars = { data: SOURCE_CALENDARS.data.filter((c) => c.id !== "21") };
    const html = (await send("GET", "/app/add")).text;
    expect(radios(html).some((r) => r.checked)).toBe(false);
    expect(html).toContain("The default calendar is gone. Pick one for this event, and set a new default on the setup page.");
  });

  it("opens on the default every time, not on the last pick, and a pick never changes the default", async () => {
    await boot(SKY);
    const before = radios((await send("GET", "/app/add")).text);
    const none = before.find((r) => r.label === "No calendar")!;
    const form = { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", location: "", calendar: none.key };
    expect((await send("POST", "/app/add/commit", { form })).status).toBe(200);
    expect(radios((await send("GET", "/app/add")).text).find((r) => r.checked)!.label).toBe("Mantel example calendar");
  });

  it("the preview page carries the pick to the commit button, and Back keeps it", async () => {
    await boot(SKY);
    const none = radios((await send("GET", "/app/add")).text).find((r) => r.label === "No calendar")!;
    const form = { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", location: "", calendar: none.key };
    const preview = await send("POST", "/app/add/preview", { form });
    expect(preview.text).toContain("<dt>Calendar</dt><dd>No calendar (Skylight only)</dd>");
    expect(preview.text).toContain(`<input type="hidden" name="calendar" value="${none.key}">`);
    const back = /<form method="post" action="\/app\/add\/edit">(.*?)<\/form>/s.exec(preview.text)![1]!;
    const fields: Record<string, string> = {};
    for (const m of back.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) fields[m[1]!] = m[2]!;
    const again = await send("POST", "/app/add/edit", { form: fields });
    expect(radios(again.text).find((r) => r.checked)!.label).toBe("No calendar");
  });

  it("when Skylight cannot be read the page says so and has no Preview button", async () => {
    await boot(SKY, (f) => f.failing.add("/source_calendars"));
    const html = (await send("GET", "/app/add")).text;
    expect(html).toContain("read your calendar list right now, so nothing can be added");
    expect(html).not.toMatch(/<button type="submit"[^>]*>Preview<\/button>/);
  });

  it("on Google there is no calendar choice", async () => {
    await boot(BASE);
    expect((await send("GET", "/app/add")).text).not.toContain('name="calendar"');
  });
});

/** A one-off on the calendar, written by Skylight, with Parent One on it. */
const LUNCH = {
  id: "700",
  type: "calendar_event",
  attributes: { summary: "Lunch", starts_at: "2026-11-12T12:00:00-08:00", ends_at: "2026-11-12T13:00:00-08:00", all_day: false, location: "Cafe", recurring: false, editable: true, source: "skylight" },
  relationships: { categories: { data: [{ id: "11" }] } },
};
const withLunch = (f: FakeSkylight) => f.written.push(LUNCH);
const SERIES = "501-1794268800";

/** The list a screen reads, then the item for one event: what an edit or delete must name. */
async function item(id: string, date: string, display = false) {
  const res = await send("GET", `/app/events?from=${date}&to=${date}`, { display });
  expect(res.status, res.text).toBe(200);
  const found = res.json().items.find((e: any) => e.id === id);
  expect(found, res.text).toBeTruthy();
  return found;
}
const refOf = (e: { id: string; date: string; version: string }) => ({ id: e.id, date: e.date, version: e.version });

describe("skylight backend: the list follows the backend", () => {
  it("lists Skylight's events with what an edit needs and reads nothing from Google (fails if the list still read Google)", async () => {
    await boot(SKY, withLunch);
    const lunch = await item("700", "2026-11-12");
    expect(lunch).toEqual({
      id: "700", date: "2026-11-12", version: expect.stringMatching(/^[0-9a-f]{16}$/), title: "Lunch",
      start: "2026-11-12T12:00:00-08:00", end: "2026-11-12T13:00:00-08:00", allDay: false, location: "Cafe",
      profiles: ["Parent One"], recurring: false, repeat: null, editable: true,
    });
    expect(google.seen.filter((s) => s.host !== "oauth2.googleapis.com")).toEqual([]);
  });

  it("gives an occurrence of a repeating event its own date and marks it repeating (fails if date came from UTC)", async () => {
    await boot(SKY);
    const res = await send("GET", "/app/events?from=2026-11-09&to=2026-11-09");
    const practice = res.json().items.find((e: any) => e.id === SERIES);
    expect(practice).toMatchObject({ date: "2026-11-09", recurring: true, editable: true });
  });

  it("a feed's event is listed but not editable (fails if editable ignored the source)", async () => {
    await boot(SKY, (f) => f.written.push({ ...LUNCH, id: "701", attributes: { ...LUNCH.attributes, source: "feed" } }));
    expect((await item("701", "2026-11-12")).editable).toBe(false);
  });
});

describe("skylight backend: edit and delete", () => {
  it("a person's edit goes to Skylight, with wall-clock times and people by name (fails if the route still answered unsupported)", async () => {
    await boot(SKY, withLunch);
    const lunch = await item("700", "2026-11-12");
    const changes = { title: "Late lunch", start: "2026-11-12T13:00", end: "2026-11-12T14:00", people: [] };
    const preview = await send("POST", "/app/events/preview", { json: { action: "update", ref: refOf(lunch), changes } });
    expect(preview.status, preview.text).toBe(200);
    expect(preview.json().data).toMatchObject({ event: { title: "Lunch" }, changes: { title: "Late lunch", profiles: [] } });
    expect(fake.updates).toEqual([]);
    const res = await send("POST", "/app/events/commit", { json: { action: "update", ref: refOf(lunch), changes } });
    expect(res.status, res.text).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, data: { event: { title: "Late lunch" }, confirmed: true } });
    expect(fake.updates).toHaveLength(1);
    expect(fake.updates[0]!.body).toMatchObject({ summary: "Late lunch", starts_at: "2026-11-12T13:00:00.000-08:00", ends_at: "2026-11-12T14:00:00.000-08:00", category_ids: [] });
    expect(googleWrites()).toEqual([]);
  });

  it.each(["update", "delete"])("the display may %s on Skylight (fails if the display were still create-only there)", async (action) => {
    await boot(SKY, withLunch);
    const lunch = await item("700", "2026-11-12", true);
    const json = action === "update" ? { action, ref: refOf(lunch), changes: { title: "Moved" } } : { action, ref: refOf(lunch) };
    const res = await send("POST", "/app/events/commit", { display: true, json });
    expect(res.status, res.text).toBe(200);
    expect(action === "update" ? fake.updates.length : fake.deletes.length).toBe(1);
    expect(audit()).toEqual([{ mantel: "calendar-write", action, backend: "skylight", outcome: "ok", user: "display" }]);
    expect(logs.join("\n")).not.toContain("Lunch");
  });

  it("a repeating event needs a scope, and the scope given is the scope sent (fails if a scope were guessed)", async () => {
    await boot(SKY);
    const practice = await item(SERIES, "2026-11-09");
    const none = await send("POST", "/app/events/commit", { json: { action: "delete", ref: refOf(practice) } });
    expect(none.status).toBe(409);
    expect(none.json().error.code).toBe("scope_required");
    expect(fake.deletes).toEqual([]);
    const all = await send("POST", "/app/events/commit", { json: { action: "delete", ref: refOf(practice), scope: "all" } });
    expect(all.status, all.text).toBe(200);
    expect(fake.deletes).toEqual([{ id: SERIES, applyTo: "all" }]);
  });

  it.each([
    ["stale", 409],
    ["not_found", 404],
    ["bad_input", 400],
  ])("maps %s to its HTTP status and writes nothing (fails if the table lost it)", async (code, status) => {
    await boot(SKY, withLunch);
    const lunch = await item("700", "2026-11-12");
    const ref = code === "stale" ? { ...refOf(lunch), version: "0000000000000000" } : code === "not_found" ? { ...refOf(lunch), id: "799" } : refOf(lunch);
    const changes = code === "bad_input" ? { notes: "not offered" } : { title: "x" };
    const res = await send("POST", "/app/events/commit", { json: { action: "update", ref, changes } });
    expect(res.status, res.text).toBe(status);
    expect(res.json().error.code).toBe(code);
    expect(fake.updates).toEqual([]);
  });

  it("an edit without a ref is a bad request, not a write (fails if a missing ref reached the library)", async () => {
    await boot(SKY, withLunch);
    const res = await send("POST", "/app/events/commit", { json: { action: "update", eventId: "700", version: "y", changes: { title: "x" } } });
    expect(res.status).toBe(400);
    // Refused by Mantel before Skylight is asked anything.
    expect(res.json().error.code).toBe("bad_request");
    expect(fake.apiCalls().filter((c) => c.path.endsWith("/calendar_events"))).toEqual([]);
    expect(fake.updates).toEqual([]);
  });
});

describe("the phone's Calendar page (/app/calendar, David 2026-12-04)", () => {
  const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const lunchRef = async () => refOf(await item("700", "2026-11-12"));
  const form = (ref: { id: string; date: string; version: string }, more: Record<string, string> = {}) => ({ ...ref, ...more });

  it("lists the next two weeks with Add above; an event opens by POST, its id never in an address", async () => {
    await boot(SKY, (f) => f.written.push({ ...LUNCH, id: "702", attributes: { ...LUNCH.attributes, summary: "Soccer <b>", starts_at: `${TODAY}T12:00:00-08:00`, ends_at: `${TODAY}T13:00:00-08:00` } }));
    const res = await send("GET", "/app/calendar");
    expect(res.status, res.text).toBe(200);
    expect(res.text).toContain("Soccer &lt;b&gt;");
    expect(res.text.indexOf(">Add Event<")).toBeLessThan(res.text.indexOf("Soccer"));
    expect(res.text).toContain('<form method="post" action="/app/calendar/event?from=calendar"');
    expect(res.text).toContain('name="id" value="702"');
    expect(res.text).not.toMatch(/href="[^"]*702/);
  });

  it("a linked-calendar event is a plain row saying where it is from, with no form to open it (review finding 4)", async () => {
    await boot(SKY, (f) => {
      f.written.push({ ...LUNCH, id: "703", attributes: { ...LUNCH.attributes, summary: "School day", source: "ics_link", starts_at: `${TODAY}T08:00:00-08:00`, ends_at: `${TODAY}T15:00:00-08:00` } });
      f.written.push({ ...LUNCH, id: "704", attributes: { ...LUNCH.attributes, summary: "Dentist", starts_at: `${TODAY}T16:00:00-08:00`, ends_at: `${TODAY}T17:00:00-08:00` } });
    });
    const res = await send("GET", "/app/calendar");
    expect(res.status, res.text).toBe(200);
    expect(res.text).toMatch(/<div class="ev[^"]* fixed"[^>]*>[^]*?School day[^]*?From a subscribed calendar, read only<\/small>[^]*?<\/div>/);
    expect(res.text).not.toContain('name="id" value="703"');
    expect(res.text).toContain('name="id" value="704"');
  });

  it("Subscribe to a calendar is one tap inside Settings, not on the Calendar page (redesign, 2026-12-22)", async () => {
    await boot(SKY, withLunch);
    expect((await send("GET", "/app/calendar")).text).not.toContain('href="/app/setup?tab=calendars"');
    expect((await send("GET", "/app/more")).text).toContain('<a class="item" href="/app/setup?tab=calendars">');
  });

  it("an event's page offers Change, then Delete, with Back at the top left", async () => {
    await boot(SKY, withLunch);
    const res = await send("POST", "/app/calendar/event", { form: form(await lunchRef()) });
    expect(res.status, res.text).toBe(200);
    const [change, del] = [">Change<", ">Delete<"].map((w) => res.text.indexOf(w));
    expect(change).toBeGreaterThan(res.text.indexOf("Lunch"));
    expect(change).toBeLessThan(del);
    expect(res.text).toMatch(/<div class="nav-bar"><a class="up" href="\/app\/calendar">.*?<span>Calendar<\/span><\/a>/);
  });

  it("a change shows a preview that writes nothing, then Save writes only what changed", async () => {
    await boot(SKY, withLunch);
    const ref = await lunchRef();
    const values = { title: "Late lunch", date2: "2026-11-12", startTime: "12:00", endTime: "13:00", location: "Cafe", allDay: "off", people: "Parent One" };
    const preview = await send("POST", "/app/calendar/change/preview", { form: form(ref, values) });
    expect(preview.status, preview.text).toBe(200);
    expect(preview.text).toContain("<h1>Save this change?</h1>");
    // Back goes to the form with what was typed, not to the event as it was.
    const edit = /<div class="nav-bar"><form method="post" action="\/app\/calendar\/change">(.*?)<\/form>/.exec(preview.text)?.[1] ?? "";
    expect(edit).toContain('name="title" value="Late lunch"');
    expect(edit).toContain("<span>Edit</span>");
    // Only the line that changed is marked (design review fix 5).
    expect(preview.text).toContain('<dd>Late lunch<span class="tag">Changed</span></dd>');
    expect(preview.text.match(/class="tag"/g)).toHaveLength(1);
    expect(fake.updates).toEqual([]);
    const done = await send("POST", "/app/calendar/change/commit", { form: form(ref, values) });
    expect(done.status, done.text).toBe(200);
    // The done page names what changed and ends like every done page (fix 4).
    expect(done.text).toContain('<p class="done">Changed Late lunch</p><p>Thu, Nov 12.</p>');
    expect(done.text.indexOf('class="btn main" href="/app/calendar">View Calendar<')).toBeLessThan(done.text.indexOf('class="btn" href="/app/add">Add Event<'));
    expect(fake.updates).toHaveLength(1);
    expect(fake.updates[0]!.body).toMatchObject({ summary: "Late lunch" });
    expect(fake.updates[0]!.body).not.toHaveProperty("starts_at");
  });

  it("saving with nothing changed writes nothing", async () => {
    await boot(SKY, withLunch);
    const values = { title: "Lunch", date2: "2026-11-12", startTime: "12:00", endTime: "13:00", location: "Cafe", allDay: "off", people: "Parent One" };
    const res = await send("POST", "/app/calendar/change/commit", { form: form(await lunchRef(), values) });
    expect(res.text).toContain("Nothing was changed.");
    expect(fake.updates).toEqual([]);
  });

  it("an event that changed since the page opened is refused before anything is written", async () => {
    await boot(SKY, withLunch);
    const res = await send("POST", "/app/calendar/change/commit", { form: form({ ...(await lunchRef()), version: "0000000000000000" }, { title: "x", date2: "2026-11-12", startTime: "12:00", endTime: "13:00" }) });
    expect(res.status).toBe(409);
    expect(res.text).toContain("This event changed since the page opened.");
    expect(fake.updates).toEqual([]);
  });

  it("deleting a repeating event asks which ones with none chosen, and sends the one the person picked", async () => {
    await boot(SKY);
    const ref = refOf(await item(SERIES, "2026-11-09"));
    const step = await send("POST", "/app/calendar/delete", { form: form(ref) });
    expect(step.text).toContain("<h1>Delete which ones?</h1>");
    expect(step.text).toContain("and later repeats");
    expect(step.text).not.toMatch(/name="scope"[^>]*checked/);
    expect(step.text).not.toContain("<dt>Repeats</dt><dd>Yes</dd>");
    const none = await send("POST", "/app/calendar/delete/commit", { form: form(ref) });
    expect(none.status).toBe(400);
    expect(fake.deletes).toEqual([]);
    const preview = await send("POST", "/app/calendar/delete/preview", { form: form(ref, { scope: "all" }) });
    expect(preview.text).toContain("<h1>Delete this event?</h1>");
    expect(fake.deletes).toEqual([]);
    const done = await send("POST", "/app/calendar/delete/commit", { form: form(ref, { scope: "all" }) });
    expect(done.text, done.text).toMatch(/<p class="done">Deleted [^<]+<\/p><p>All repeats\.<\/p>/);
    expect(fake.deletes).toEqual([{ id: SERIES, applyTo: "all" }]);
  });

  it("a one-off delete goes straight to the question, and Delete removes it", async () => {
    await boot(SKY, withLunch);
    const ref = await lunchRef();
    const ask = await send("POST", "/app/calendar/delete", { form: form(ref) });
    expect(ask.text).toContain("<h1>Delete this event?</h1>");
    expect(ask.text).toContain('<button type="submit" class="btn main danger">Delete</button>'); // one red style for every delete (review finding 9)
    expect(fake.deletes).toEqual([]);
    await send("POST", "/app/calendar/delete/commit", { form: form(ref) });
    expect(fake.deletes).toHaveLength(1);
  });

  it("the display's token, a cross-site post and a feed's event change nothing", async () => {
    await boot(SKY, (f) => { withLunch(f); f.written.push({ ...LUNCH, id: "701", attributes: { ...LUNCH.attributes, source: "feed" } }); });
    const ref = await lunchRef();
    expect((await send("POST", "/app/calendar/delete/commit", { form: form(ref), display: true })).status).toBe(403);
    const cross = await mf!.dispatchFetch(`${ORIGIN}/app/calendar/delete/commit`, { method: "POST", headers: { "Cf-Access-Jwt-Assertion": await accessToken(), Origin: "https://evil.example", "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form(ref)).toString() });
    expect(cross.status).toBe(403);
    const feed = refOf(await item("701", "2026-11-12"));
    const page = await send("POST", "/app/calendar/event", { form: form(feed) });
    expect(page.text).toContain("comes from another calendar");
    expect(page.text).not.toContain(">Change<");
    expect((await send("POST", "/app/calendar/delete/commit", { form: form(feed) })).status).toBe(409);
    expect(fake.deletes).toEqual([]);
  });
});

describe("the phone page looks like the wall (rubric tracker row 22, ux-standards section 12)", () => {
  it("serves the wall's own font, behind Access, and the page may load only that (fails if the font drifted from public/fonts or were open)", async () => {
    await boot(SKY);
    for (const w of ["400", "700"]) {
      const res = await mf!.dispatchFetch(`${ORIGIN}/app/font/${w}.woff2`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() } });
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("font/woff2");
      expect(res.headers.get("Cache-Control")).toMatch(/^private/);
      const bytes = Buffer.from(await res.arrayBuffer());
      expect(bytes.equals(readFileSync(`public/fonts/atkinson-hyperlegible-latin-${w}-normal.woff2`)), w).toBe(true);
    }
    expect((await mf!.dispatchFetch(`${ORIGIN}/app/font/400.woff2`)).status).not.toBe(200);
    const page = await mf!.dispatchFetch(`${ORIGIN}/app/add`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() } });
    expect(page.headers.get("Content-Security-Policy")).toContain("font-src 'self'");
    expect(page.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(await page.text()).toContain('src:url("/app/font/400.woff2")');
  });

  it("has the wall's words in the phone's order: Title, For, Date, All day, Starts, Ends, Where, Calendar, then one main Preview (David's review, 2026-12-23)", async () => {
    await boot(SKY);
    const html = (await send("GET", "/app/add")).text;
    const order = ["Title", "For (optional)", "Date", "All day", "Starts", "Ends", "Where (optional)", "Calendar"].map((w) => html.indexOf(w === "All day" ? `<span>${w}</span><input type="checkbox" role="switch"` : `class="field-label">${w}<`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).not.toContain("Who is it for");
    expect(html).toContain('<input type="checkbox" role="switch" class="tog" name="allDay" value="on"></label>');
    expect(html).toMatch(/<label class="chip"><input type="checkbox" name="people" value="[^"]+">[^<]+<\/label>/);
    expect(html).not.toMatch(/<label class="check">/);
    expect(html.match(/class="btn main"/g)).toHaveLength(1);
    expect(html).toContain('<div class="bar"><button type="submit" class="btn main">Preview</button></div>');
    // Chosen chips and Off / On are filled; All day hides the times.
    expect(html).toMatch(/\.chip:has\(input:checked\),\.seg-btn:has\(input:checked\)\{[^}]*background:var\(--fill\)/);
    expect(html).toContain(`--accent:${LIGHT.accent}`);
    expect(html).toContain("form:has(input[name=allDay][value=on]:checked) .times{display:none}");
  });

  it("All day On posts as all day, the same as before (fails if the switch's value were not read)", async () => {
    await boot(SKY);
    const res = await send("POST", "/app/add/preview", { form: { title: "Holiday", date: "2026-11-26", allDay: "on", startTime: "", endTime: "" } });
    expect(res.status, res.text).toBe(200);
    expect(res.text).toContain("all day");
    const off = await send("POST", "/app/add/preview", { form: { title: "Holiday", date: "2026-11-26", allDay: "off", startTime: "", endTime: "" } });
    expect(off.text).toContain("Check the date and times.");
  });

  it("the preview has the wall's title and order, Add it as the one main button; the result names what was added, with See the calendar first and Add another second", async () => {
    await boot(SKY);
    const form = { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", location: "Main St" };
    const preview = (await send("POST", "/app/add/preview", { form })).text;
    expect(preview).toContain("<h1>Add this event?</h1>");
    expect(preview).toContain("<dd>Fri, Nov 20, 3 \u2013 4 PM</dd>");
    expect(preview.indexOf("<dt>Where</dt>")).toBeLessThan(preview.indexOf("<dt>Calendar</dt>"));
    // Add it right under the event; Back is at the top left (David, 2026-12-23).
    expect(preview).toContain('<button type="submit" class="btn main">Add</button>');
    expect(preview.indexOf("</dl></div>")).toBeLessThan(preview.indexOf(">Add<"));
    const across = (await send("POST", "/app/add/preview", { form: { ...form, startTime: "11:30", endTime: "13:00" } })).text;
    expect(across).toContain("<dd>Fri, Nov 20, 11:30 AM \u2013 1 PM</dd>");
    const done = (await send("POST", "/app/add/commit", { form })).text;
    // The done page names what was added, and ends like every done page: the list first, then Add another.
    expect(done).toContain('<p class="done">Added Dentist</p>');
    expect(done.indexOf('<a class="btn main" href="/app/calendar">View Calendar</a>')).toBeLessThan(done.indexOf('<a class="btn" href="/app/add">Add Another</a>'));
  });

  it("worker/font.ts matches public/fonts (fails until scripts/make-worker-font.mjs is run after a font change)", async () => {
    const src = readFileSync("worker/font.ts", "utf8");
    for (const [w, name] of [["400", "FONT_400"], ["700", "FONT_700"]] as const) {
      const b64 = new RegExp(`export const ${name} = "([^"]+)"`).exec(src)![1]!;
      expect(Buffer.from(b64, "base64").equals(readFileSync(`public/fonts/atkinson-hyperlegible-latin-${w}-normal.woff2`)), w).toBe(true);
    }
  });
});

describe("the phone page starts filled in (David's Safari screenshot, 2026-12-02)", () => {
  it("opens on today in the household's timezone with a start and an end an hour later (fails if the fields were empty again)", async () => {
    await boot(SKY);
    const html = (await send("GET", "/app/add")).text;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const value = (id: string) => new RegExp(`id="${id}" name="${id}"[^>]*value="([^"]*)"`).exec(html)?.[1];
    expect([today, addDay(today)]).toContain(value("date"));
    const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    expect(value("startTime")).toMatch(/^\d{2}:(00|30)$/);
    expect(mins(value("endTime")!) - mins(value("startTime")!)).toBe(60);
  });
});
function addDay(d: string): string {
  return new Date(Date.parse(d + "T12:00:00Z") + 864e5).toISOString().slice(0, 10);
}

describe("repeats on the phone's add page (David, 2026-12-06: the wall's full repeat choices)", () => {
  const DENTIST = { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", location: "" };
  /** The hidden fields of a page's form posting to `action`, as a browser would send them. */
  const carried = (html: string, action: string): Form => {
    const part = new RegExp(`<form method="post" action="${action.replace(/\//g, "\\/")}">(.*?)</form>`, "s").exec(html)![1]!;
    const fields: Form = {};
    for (const m of part.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) {
      const was = fields[m[1]!];
      fields[m[1]!] = was === undefined ? m[2]! : [...(Array.isArray(was) ? was : [was]), m[2]!];
    }
    return fields;
  };

  it("the form has the wall's repeat choices on Skylight, opening Off with an end two months on, and none on Google (fails if the card were dropped or shown where repeats are refused)", async () => {
    await boot(SKY);
    const html = (await send("GET", "/app/add")).text;
    expect(html).toContain('<span>Repeats</span><input type="checkbox" role="switch" class="tog" name="repeat" value="on"></label>');
    for (const u of ["day", "week", "month", "year"]) expect(html).toContain(`name="every" value="${u}"`);
    expect(html).toContain('name="every" value="week" checked>Week');
    expect(html).toContain('name="interval" min="1" max="99"');
    expect(html).toContain('name="monthlyOn" value="weekday"');
    expect(html).toContain('name="noEnd" value="on"');
    const date = /id="date" name="date"[^>]*value="([^"]*)"/.exec(html)![1]!;
    const until = /id="until" name="until" value="([^"]*)"/.exec(html)![1]!;
    expect(until).toBe(R.setRepeatUnit({ date, repeat: null }, "week").repeat.until);
    // Most events don't repeat, so Repeats is last (David's review, 2026-12-23).
    expect(html.indexOf('class="field-label">Calendar<')).toBeLessThan(html.indexOf("<span>Repeats</span>"));
    await mf!.dispose();
    await boot(BASE);
    expect((await send("GET", "/app/add")).text).not.toContain('name="repeat"');
  });

  it("every 2 weeks: the preview says the rule and the library's own dates, and Add writes that series (fails if the repeat were dropped or the dates were Mantel's)", async () => {
    await boot(SKY);
    const form = { ...DENTIST, repeat: "on", every: "week", interval: "2", until: "2026-12-31" };
    const preview = await send("POST", "/app/add/preview", { form });
    expect(preview.status, preview.text).toBe(200);
    expect(preview.text).toContain("<dt>Repeats</dt><dd>Every 2 weeks on Friday, until Dec 31, 2026</dd>");
    expect(preview.text).toContain('<dt>First</dt><dd><span class="line">Fri, Nov 20</span><span class="line">Fri, Dec 4</span><span class="line">Fri, Dec 18</span></dd>');
    expect(preview.text).toContain('<dt>Last</dt><dd><span class="line">Fri, Dec 18, 2026</span></dd>');
    // The wall's order: the repeat after Calendar.
    expect(preview.text.indexOf("<dt>Calendar</dt>")).toBeLessThan(preview.text.indexOf("<dt>Repeats</dt>"));
    expect(fake.creates).toEqual([]);
    const fields = carried(preview.text, "/app/add/commit");
    expect(fields).toMatchObject({ repeat: "on", every: "week", interval: "2", until: "2026-12-31" });
    const done = await send("POST", "/app/add/commit", { form: fields });
    expect(done.status, done.text).toBe(200);
    expect(done.text).toContain("<dt>Repeats</dt><dd>Every 2 weeks on Friday, until Dec 31, 2026</dd>");
    expect(fake.creates.length).toBe(1);
    const rule = (fake.creates[0]!.rrule as string[]).join(";");
    expect(rule).toContain("FREQ=WEEKLY");
    expect(rule).toContain("INTERVAL=2");
    // The library ends the series on its last day (Dec 18), not the day picked: its dates, not Mantel's.
    expect(rule).toMatch(/UNTIL=20261218/);
    // Back on the preview keeps the repeat as it was picked.
    const back = (await send("POST", "/app/add/edit", { form: carried(preview.text, "/app/add/edit") })).text;
    expect(back).toContain('name="repeat" value="on" checked');
    expect(back).toContain('id="interval" name="interval" min="1" max="99" step="1" inputmode="numeric" aria-label="How many" value="2"');
  });

  it("weekly on several days (library 1.32.0): seven day chips; the preview names every day and the library's dates; Add writes one series with them all (fails if the days were dropped)", async () => {
    await boot(SKY);
    const html = (await send("GET", "/app/add")).text;
    for (const d of ["SU", "MO", "TU", "WE", "TH", "FR", "SA"]) expect(html).toContain(`name="weekday" value="${d}"`);
    expect(html).toContain("The day it starts is always one of them.");
    expect(html).not.toContain("For more days, add another event.");
    // Mon and Wed ticked from a Friday start: the start's day is added by Mantel, so no tick is needed for it.
    const form = { ...DENTIST, repeat: "on", every: "week", interval: "1", weekday: ["WE", "MO"], until: "2026-12-04" };
    const preview = await send("POST", "/app/add/preview", { form });
    expect(preview.status, preview.text).toBe(200);
    expect(preview.text).toContain("<dt>Repeats</dt><dd>Every Monday, Wednesday and Friday, until Dec 4, 2026</dd>");
    expect(preview.text).toContain('<span class="line">Fri, Nov 20</span><span class="line">Mon, Nov 23</span><span class="line">Wed, Nov 25</span>');
    expect(fake.creates).toEqual([]);
    const fields = carried(preview.text, "/app/add/commit");
    expect(fields.weekday).toEqual(["MO", "WE"]);
    const done = await send("POST", "/app/add/commit", { form: fields });
    expect(done.status, done.text).toBe(200);
    expect(fake.creates.length).toBe(1);
    expect((fake.creates[0]!.rrule as string[]).join(";")).toMatch(/BYDAY=MO,WE,FR(;|$)/);
    // Back on the preview keeps the ticks.
    const back = (await send("POST", "/app/add/edit", { form: carried(preview.text, "/app/add/edit") })).text;
    expect(back).toContain('name="weekday" value="MO" checked');
    expect(back).toContain('name="weekday" value="WE" checked');
    expect(back).toContain('name="weekday" value="TU">');
  });

  it("weekly with no day ticked, or only the start's, repeats on the start's day alone", async () => {
    await boot(SKY);
    await send("POST", "/app/add/commit", { form: { ...DENTIST, repeat: "on", every: "week", interval: "1", until: "2026-12-11" } });
    await send("POST", "/app/add/commit", { form: { ...DENTIST, title: "Dentist 2", repeat: "on", every: "week", interval: "1", weekday: "FR", until: "2026-12-11" } });
    expect(fake.creates.length).toBe(2);
    for (const c of fake.creates) expect((c.rrule as string[]).join(";")).toMatch(/BYDAY=FR(;|$)/);
  });

  it("a stored multi-day series says its days: the wall's list carries the library's rule and the phone's event page names the days (fails if the rule were dropped on read)", async () => {
    await boot(SKY);
    await send("POST", "/app/add/commit", { form: { ...DENTIST, repeat: "on", every: "week", interval: "1", weekday: ["MO", "WE"], until: "2026-12-04" } });
    // The fake keeps a series as its first occurrence (it does not expand rules): the Friday.
    const res = await send("GET", "/app/events?from=2026-11-20&to=2026-11-20");
    expect(res.status, res.text).toBe(200);
    const fri = res.json().items.find((e: any) => e.title === "Dentist");
    expect(fri, res.text).toBeTruthy();
    expect(fri).toMatchObject({ date: "2026-11-20", recurring: true, repeat: { every: "week", interval: 1, weekdays: ["MO", "WE", "FR"] } });
    const page = await send("POST", "/app/calendar/event", { form: { id: fri.id, date: fri.date, version: fri.version } });
    expect(page.status, page.text).toBe(200);
    expect(page.text).toMatch(/<dt>Repeats<\/dt><dd>Every Monday, Wednesday and Friday, until Dec [45], 2026<\/dd>/);
  });

  it("monthly on the same weekday with no end, and yearly, reach the library with no end (fails if No end or the weekday were lost)", async () => {
    await boot(SKY);
    const monthly = await send("POST", "/app/add/preview", { form: { ...DENTIST, repeat: "on", every: "month", interval: "1", monthlyOn: "weekday", noEnd: "on", until: "2026-12-31" } });
    expect(monthly.status, monthly.text).toBe(200);
    expect(monthly.text).toContain("<dd>Every month on the third Friday</dd>");
    expect(monthly.text).toContain("<dt>Last</dt><dd>No end</dd>");
    await send("POST", "/app/add/commit", { form: carried(monthly.text, "/app/add/commit") });
    const m = (fake.creates[0]!.rrule as string[]).join(";");
    expect(m).toContain("FREQ=MONTHLY");
    expect(m).toContain("BYSETPOS=3");
    expect(m).toContain("BYDAY=FR");
    expect(m).not.toContain("UNTIL");
    const yearly = await send("POST", "/app/add/preview", { form: { ...DENTIST, title: "Birthday", repeat: "on", every: "year", interval: "1", until: "2026-12-31" } });
    expect(yearly.status, yearly.text).toBe(200);
    expect(yearly.text).toContain("<dd>Every year on November 20</dd>");
    await send("POST", "/app/add/commit", { form: carried(yearly.text, "/app/add/commit") });
    const y = (fake.creates[1]!.rrule as string[]).join(";");
    expect(y).toContain("FREQ=YEARLY");
    expect(y).not.toContain("UNTIL");
  });

  it("No end counts for monthly only: a weekly repeat with No end left ticked still needs its end (fails if No end leaked to other units)", async () => {
    await boot(SKY);
    const res = await send("POST", "/app/add/preview", { form: { ...DENTIST, repeat: "on", every: "week", interval: "1", noEnd: "on", until: "" } });
    expect(res.status).toBe(400);
    expect(res.text).toContain("Pick the day the repeats end.");
    const ok = await send("POST", "/app/add/preview", { form: { ...DENTIST, repeat: "on", every: "week", interval: "1", noEnd: "on", until: "2026-12-11" } });
    expect(ok.text).toContain('<dt>Last</dt><dd><span class="line">Fri, Dec 11, 2026</span></dd>');
  });

  it("monthly on the 31st says under the preview which months the library skips (fails if its skipped list were dropped)", async () => {
    await boot(SKY);
    const res = await send("POST", "/app/add/preview", { form: { ...DENTIST, date: "2026-12-31", repeat: "on", every: "month", interval: "1", monthlyOn: "date", until: "2027-03-31" } });
    expect(res.status, res.text).toBe(200);
    expect(res.text).toContain('</dl><p class="note">No repeat in February 2027: that month has no such day.</p>');
  });

  it("Repeats Off adds one event even with repeat fields left in the form (fails if a hidden choice made a series)", async () => {
    await boot(SKY);
    const form = { ...DENTIST, repeat: "off", every: "day", interval: "3", until: "2026-12-31" };
    const preview = await send("POST", "/app/add/preview", { form });
    expect(preview.text).not.toContain("<dt>Repeats</dt>");
    await send("POST", "/app/add/commit", { form: carried(preview.text, "/app/add/commit") });
    expect(fake.creates.length).toBe(1);
    expect(fake.creates[0]!.rrule ?? null).toBeNull();
  });

  it.each([
    ["no end date", { until: "" }, "Pick the day the repeats end."],
    ["an end before the first day", { until: "2026-11-19" }, "The end must be after the first day"],
    ["an end more than a year on", { until: "2027-11-21" }, "The end must be after the first day"],
    ["every 0", { interval: "0" }, "Every needs a whole number from 1 to 99."],
    ["every 100", { interval: "100" }, "Every needs a whole number from 1 to 99."],
    ["every 1.5", { interval: "1.5" }, "Every needs a whole number from 1 to 99."],
    ["every nothing", { interval: "" }, "Every needs a whole number from 1 to 99."],
  ])("%s is refused on the form, before Skylight is asked (fails if Mantel let it through or quietly fixed it)", async (_name, change, words) => {
    await boot(SKY);
    for (const step of ["preview", "commit"]) {
      const res = await send("POST", `/app/add/${step}`, { form: { ...DENTIST, repeat: "on", every: "week", interval: "1", until: "2026-12-31", ...change } });
      expect(res.status).toBe(400);
      expect(res.text).toContain(words);
      expect(res.text).toContain('name="repeat" value="on" checked');
    }
    expect(fake.creates).toEqual([]);
  });
});

describe("Where's type-ahead on the change page (David, 2026-12-06)", () => {
  it("the change form loads the script with search set up, and not without; the event page never does", async () => {
    await boot({ ...SKY, PLACES_API_KEY: "placeholder-places-key" }, withLunch);
    const ref = refOf(await item("700", "2026-11-12"));
    const change = await mf!.dispatchFetch(`${ORIGIN}/app/calendar/change`, {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": await accessToken(), Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(ref).toString(),
    });
    const html = await change.text();
    expect(change.status, html).toBe(200);
    expect(html).toContain('name="location" maxlength="200" value="Cafe" data-places autocomplete="off"');
    expect(html).toContain('<script src="/app/where.js" defer></script>');
    expect(change.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    const event = await mf!.dispatchFetch(`${ORIGIN}/app/calendar/event`, {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": await accessToken(), Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(ref).toString(),
    });
    expect(await event.text()).not.toContain("where.js");
    await mf!.dispose();
    await boot(SKY, withLunch);
    const plain = await mf!.dispatchFetch(`${ORIGIN}/app/calendar/change`, {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": await accessToken(), Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(refOf(await item("700", "2026-11-12"))).toString(),
    });
    expect(await plain.text()).not.toContain("where.js");
  });
});
