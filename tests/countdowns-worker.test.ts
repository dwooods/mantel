/**
 * Family countdowns (2026-12-17) through the real Worker code in workerd: FamilyRoom, the /app/countdowns page and
 * GET /app/room?parts=countdowns, with a fake Cloudflare Access. Nothing real is read or written.
 *
 * What matters: the wall reads them nearest first; a countdown stays through its own day and is gone the day after;
 * dates outside today to two years ahead, unknown looks and long names are refused, keeping what was typed; at most
 * twelve; a delete asks first; the display's token reads but never writes; family text is escaped and never logged.
 */
import { LOOK_TABLE } from "../worker/countdown-looks";
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const BASE = { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: "America/Los_Angeles", ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID };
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
/** The wall's read, as the display. */
async function room(who: Who = DISPLAY): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/app/room?parts=countdowns`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken(who) } });
  return { ...((await res.json()) as any), http: res.status };
}

/** A day `n` days from today in the wall's zone (the harness's SKYLIGHT_TIMEZONE). */
function day(n: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: BASE.SKYLIGHT_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

async function add(name: string, date: string, look = "christmas", unit = "days", who: Who = "sub-mom") {
  return post("/app/countdowns/add", { name, date, look, unit }, who);
}

describe("adding and reading", () => {
  it("adds one, answers 303 to the list, and the wall reads them nearest first with only the fields it shows", async () => {
    await boot();
    const r = await add("Trip to the lake", day(30), "trip", "sleeps");
    expect(r.status, r.html).toBe(303);
    expect(r.location).toBe("/app/countdowns?m=added");
    await add("Christmas", day(8));
    await add("Party", day(8), "party");
    const w = await room();
    expect(w.http).toBe(200);
    expect(w.status).toBe("ok");
    expect(w.countdowns.map((c: any) => c.name)).toEqual(["Christmas", "Party", "Trip to the lake"]);
    expect(Object.keys(w.countdowns[0]).sort()).toEqual(["added", "date", "id", "look", "name", "unit"]);
    expect(w.countdowns[2]).toMatchObject({ date: day(30), look: "trip", unit: "sleeps" });
    const page = await get("/app/countdowns?m=added");
    expect(page.html).toContain("Countdown added. It shows within 5 minutes.");
    expect(page.html).toContain("<b>8</b> <small>days</small>");
    expect(page.html).toContain("<b>30</b> <small>sleeps</small>");
  });

  it("the Icon is one dropdown of every look, grouped; a new look saves and the add form starts on Plain", async () => {
    await boot();
    const empty = await get("/app/countdowns/add");
    expect(empty.html).toContain('<select name="look" required>');
    expect(empty.html).not.toContain('type="radio" name="look"');
    expect(empty.html.match(/<option value="/g)?.length).toBe(LOOK_TABLE.length);
    expect(empty.html).toContain('<optgroup label="Holidays">');
    expect(empty.html).toContain('<option value="plain" selected>');
    expect((await add("4th of July", day(5), "july4")).status).toBe(303);
    expect((await room()).countdowns[0]).toMatchObject({ look: "july4" });
    const id = (await room()).countdowns[0].id;
    expect((await get(`/app/countdowns/change?id=${id}`)).html).toContain('<option value="july4" selected>');
    // The add form still starts on Plain once a countdown exists.
    expect((await get("/app/countdowns/add")).html.split('action="/app/countdowns/add"')[1]).toContain('<option value="plain" selected>');
  });

  it("today shows Today!, tomorrow Tomorrow! or 1 sleep!", async () => {
    await boot();
    await add("Now", day(0));
    await add("Eve", day(1), "birthday", "sleeps");
    await add("Eve2", day(1), "plain", "days");
    const { html } = await get("/app/countdowns");
    expect(html).toContain("Today!");
    expect(html).toContain("<b>1</b> <small>sleep!</small>");
    expect(html).toContain("Tomorrow!");
  });

  it("refuses a past date, a date past two years, an unknown look, a missing or long name, keeping what was typed", async () => {
    await boot();
    for (const [fields, msg] of [
      [{ name: "Past", date: day(-1), look: "plain", unit: "days" }, "Pick a date from today to two years ahead."],
      [{ name: "Far", date: day(732), look: "plain", unit: "days" }, "Pick a date from today to two years ahead."],
      [{ name: "Bad day", date: "2027-02-30", look: "plain", unit: "days" }, "Pick a date from today to two years ahead."],
      [{ name: "Odd", date: day(3), look: "fireworks", unit: "days" }, "Pick an icon and Days or Sleeps."],
      [{ name: "Odd", date: day(3), look: "plain", unit: "weeks" }, "Pick an icon and Days or Sleeps."],
      [{ name: "   ", date: day(3), look: "plain", unit: "days" }, "Type a name, up to 30 letters."],
      [{ name: "x".repeat(31), date: day(3), look: "plain", unit: "days" }, "Type a name, up to 30 letters."],
    ] as const) {
      const r = await post("/app/countdowns/add", fields);
      expect(r.status, fields.name).toBe(400);
      expect(r.html).toContain(msg);
      expect(r.html).toContain(`value="${fields.date}"`);
    }
    expect((await add("Edge", day(731))).status).toBe(303);
    expect((await room()).countdowns.map((c: any) => c.name)).toEqual(["Edge"]);
  });

  it("at most twelve", async () => {
    await boot();
    for (let i = 0; i < 12; i++) expect((await add(`C${i}`, day(i + 2))).status).toBe(303);
    const r = await add("One more", day(40));
    expect(r.location).toBe("/app/countdowns?m=too_many");
    expect((await room()).countdowns).toHaveLength(12);
    expect((await get("/app/countdowns")).html).not.toContain("Add Countdown");
    expect((await get("/app/countdowns/add")).location).toBe("/app/countdowns?m=too_many");
  });

  it("a countdown stays through its own day and is gone the day after", async () => {
    await boot();
    await add("Today", day(0));
    // Added three days ago for yesterday, straight into the room.
    expect((await op("room:addCountdown", [{ name: "Gone", date: day(-1), look: "plain", unit: "days" }, day(-3)])).outcome).toBe("ok");
    const names = (await room()).countdowns.map((c: any) => c.name);
    expect(names).toContain("Today");
    expect(names).not.toContain("Gone");
  });
});

describe("time and milestones (change page)", () => {
  it("saves an optional time and up to three milestones, sends them and the added day to the wall, and clears them when blanked", async () => {
    await boot();
    await add("Lake trip", day(20), "trip", "sleeps");
    const id = (await room()).countdowns[0].id;
    const ch = await get(`/app/countdowns/change?id=${id}`);
    expect(ch.html).toMatch(/type="time"[^>]* name="time"/);
    expect(ch.html.match(/name="m\d_name"/g)).toHaveLength(3);
    const base = { id, name: "Lake trip", date: day(20), look: "trip", unit: "sleeps" };
    const r = await post("/app/countdowns/save", { ...base, time: "07:40", m1_name: "Check-in", m1_date: day(19), m2_name: "Packing day", m2_date: day(18), m3_name: "", m3_date: "" });
    expect(r.location, r.html).toBe("/app/countdowns?m=saved");
    const w = (await room()).countdowns[0];
    expect(w).toMatchObject({ time: "07:40", added: day(0), milestones: [{ name: "Packing day", date: day(18) }, { name: "Check-in", date: day(19) }] });
    const again = await get(`/app/countdowns/change?id=${id}`);
    expect(again.html).toContain('value="07:40"');
    expect(again.html).toContain('value="Packing day"');
    expect((await post("/app/countdowns/save", { ...base, time: "", m1_name: "", m1_date: "", m2_name: "", m2_date: "", m3_name: "", m3_date: "" })).location).toBe("/app/countdowns?m=saved");
    const cleared = (await room()).countdowns[0];
    expect(cleared.time).toBeUndefined();
    expect(cleared.milestones).toBeUndefined();
  });

  it("a row says the next milestone still to come, escaped, and today's countdown is marked", async () => {
    await boot();
    const op1 = await op("room:addCountdown", [{ name: "Trip", date: day(9), look: "trip", unit: "days", milestones: [{ name: "Book it", date: day(-2) }, { name: "Pack <b>", date: day(4) }] }, day(-5)]);
    expect(op1.outcome).toBe("ok");
    await add("Now", day(0));
    const { html } = await get("/app/countdowns");
    expect(html).toContain("<small>Next: Pack &lt;b&gt;, ");
    expect(html).not.toContain("Book it");
    expect(html).toMatch(/class="cd-row now"[^>]*>.*?<b>Now<\/b>/);
  });

  it("milestone examples match the kind, the rule is said up front, and Delete sits apart from Save", async () => {
    await boot();
    await add("Christmas", day(8), "christmas");
    await add("Lake trip", day(20), "trip");
    const [xmas, trip] = (await room()).countdowns;
    const a = (await get(`/app/countdowns/change?id=${xmas.id}`)).html;
    expect(a).toContain('placeholder="Tree goes up"');
    expect(a).toContain('placeholder="Wrap presents"');
    expect(a).toContain("Up to 3 stops on the way, before the day.");
    expect(a).not.toMatch(/Save<\/button><button[^>]*>Delete/);
    expect(a).toContain('<div class="row-del">');
    const b = (await get(`/app/countdowns/change?id=${trip.id}`)).html;
    expect(b).toContain('placeholder="Pack bags"');
    expect(b).not.toContain("Tree goes up");
  });

  it("a milestone whose name was cleared is removed on Save, even with its day left in, and each row has its own Remove", async () => {
    await boot();
    await add("Lake trip", day(20), "trip");
    const id = (await room()).countdowns[0].id;
    const base = { id, name: "Lake trip", date: day(20), look: "trip", unit: "days" };
    await post("/app/countdowns/save", { ...base, m1_name: "Check-in", m1_date: day(18), m2_name: "Pack bags", m2_date: day(19) });
    const { html } = await get(`/app/countdowns/change?id=${id}`);
    // Never a submit button: Remove must not save or delete by itself. Hidden until the page's script can act on it.
    expect(html.match(/<button type="button" class="opt-del" aria-label="Remove milestone \d" hidden>Remove<\/button>/g)).toHaveLength(3);
    // The name of the second one cleared, its day still there (an iPhone's date field has no plain way to clear it).
    const r = await post("/app/countdowns/save", { ...base, m1_name: "Check-in", m1_date: day(18), m2_name: " ", m2_date: day(19), m3_name: "", m3_date: day(-1) });
    expect(r.location, r.html).toBe("/app/countdowns?m=saved");
    expect((await room()).countdowns[0].milestones).toEqual([{ name: "Check-in", date: day(18) }]);
  });

  it("a saved milestone whose day has passed stays and never blocks another change; any other past day is still refused", async () => {
    await boot();
    // Saved five days ago, when its milestone was still ahead.
    await op("room:addCountdown", [{ name: "Lake trip", date: day(9), look: "trip", unit: "days", milestones: [{ name: "Book it", date: day(-2) }, { name: "Pack", date: day(4) }] }, day(-5)]);
    const id = (await room()).countdowns[0].id;
    // The browser must let the form go too: that row's date field takes its own day, the others start today.
    const { html } = await get(`/app/countdowns/change?id=${id}`);
    const min = (page: string, n: number) => new RegExp(`name="m${n}_date"[^>]* min="([^"]*)"`).exec(page)![1];
    expect([min(html, 1), min(html, 2), min(html, 3)]).toEqual([day(-2), day(0), day(0)]);

    const base = { id, name: "Lake trip", date: day(9), look: "trip", unit: "days", m1_name: "Book it", m1_date: day(-2), m2_name: "Pack", m2_date: day(4) };
    const r = await post("/app/countdowns/save", { ...base, name: "Big lake trip", time: "08:00" });
    expect(r.location, r.html).toBe("/app/countdowns?m=saved");
    const both = [{ name: "Book it", date: day(-2) }, { name: "Pack", date: day(4) }];
    expect((await room()).countdowns[0]).toMatchObject({ name: "Big lake trip", time: "08:00", milestones: both });

    // A day already gone is only ever one that was saved: not moved to, not added.
    for (const over of [{ m1_date: day(-1) }, { m2_date: day(-3) }, { m3_name: "New", m3_date: day(-1) }]) {
      const no = await post("/app/countdowns/save", { ...base, ...over });
      expect(no.status, JSON.stringify(over)).toBe(400);
      expect(no.html).toContain("Each milestone needs a name");
      // Sent back with what was typed: the saved day still goes through, a new past day still does not.
      if (over.m2_date) expect([min(no.html, 1), min(no.html, 2)]).toEqual([day(-2), day(0)]);
    }
    expect((await room()).countdowns[0].milestones).toEqual(both);

    // It can still be taken off.
    expect((await post("/app/countdowns/save", { ...base, m1_name: "", m1_date: "" })).location).toBe("/app/countdowns?m=saved");
    expect((await room()).countdowns[0].milestones).toEqual([{ name: "Pack", date: day(4) }]);
  });

  it("the time has its own Remove, and a Save with it emptied takes the time off and keeps the rest", async () => {
    await boot();
    await add("New Year", day(5), "trip");
    const id = (await room()).countdowns[0].id;
    const base = { id, name: "New Year", date: day(5), look: "trip", unit: "days", m1_name: "Plan", m1_date: day(2) };
    await post("/app/countdowns/save", { ...base, time: "15:54" });
    const { html } = await get(`/app/countdowns/change?id=${id}`);
    expect(html).toContain("No time means all day. It goes away at midnight.");
    // The script finds the button and the field in one row; never a submit button.
    expect(html).toMatch(/<div class="opt-row"[^>]*><input type="time" id="opt-time" name="time" value="15:54"[^>]*><button type="button" class="opt-del" aria-label="Remove time" hidden>Remove<\/button><\/div>/);
    expect((await post("/app/countdowns/save", { ...base, time: "" })).location).toBe("/app/countdowns?m=saved");
    const c = (await room()).countdowns[0];
    expect(c.time).toBeUndefined();
    expect(c.milestones).toEqual([{ name: "Plan", date: day(2) }]);
  });

  it("refuses a bad time or a milestone with no day, on or after the day, or in the past, keeping what was typed", async () => {
    await boot();
    await add("Lake trip", day(20), "trip");
    const id = (await room()).countdowns[0].id;
    const base = { id, name: "Lake trip", date: day(20), look: "trip", unit: "days" };
    for (const [extra, msg] of [
      [{ time: "25:00" }, "Pick a time, or leave it blank for all day."],
      [{ m1_name: "No day", m1_date: "" }, "Each milestone needs a name"],
      [{ m1_name: "Same day", m1_date: day(20) }, "Each milestone needs a name"],
      [{ m1_name: "Past", m1_date: day(-1) }, "Each milestone needs a name"],
    ] as const) {
      const r = await post("/app/countdowns/save", { ...base, ...extra });
      expect(r.status, JSON.stringify(extra)).toBe(400);
      expect(r.html).toContain(msg);
    }
    expect((await room()).countdowns[0].milestones).toBeUndefined();
  });
});

describe("changing and deleting", () => {
  it("the list shows rows and no open form; a row opens that one with Save, Delete and Back", async () => {
    await boot();
    await add("Christmas", day(8));
    const id = (await room()).countdowns[0].id;
    const list = await get("/app/countdowns");
    expect(list.html).toContain(`<a class="cd-row" href="/app/countdowns/change?id=${id}">`);
    expect(list.html).toContain(`href="/app/countdowns/add"`);
    expect(list.html).not.toContain("<form");
    expect(list.html).not.toContain(">Save</button>");
    expect(list.html).not.toContain('action="/app/countdowns/save"');
    const ch = await get(`/app/countdowns/change?id=${id}`);
    expect(ch.html).toContain('action="/app/countdowns/save"');
    expect(ch.html).toContain('value="Christmas"');
    expect(ch.html).toContain(">Save</button>");
    expect(ch.html).toContain(">Delete</button>");
    expect(ch.html).toMatch(/<div class="nav-bar"><a class="up cancel" href="\/app\/countdowns">Cancel<\/a>/);
    expect(ch.html).not.toContain("Add a countdown");
    const gone = await get("/app/countdowns/change?id=nope");
    expect(gone.location ?? gone.html).toContain("not_found");
  });

  it("Save changes every field in place; a bad change keeps the old one and shows what was typed", async () => {
    await boot();
    await add("Xmas", day(8));
    const id = (await room()).countdowns[0].id;
    const r = await post("/app/countdowns/save", { id, name: "Christmas", date: day(9), look: "party", unit: "sleeps" });
    expect(r.location).toBe("/app/countdowns?m=saved");
    expect((await room()).countdowns[0]).toMatchObject({ id, name: "Christmas", date: day(9), look: "party", unit: "sleeps" });
    const bad = await post("/app/countdowns/save", { id, name: "Christmas!", date: day(-3), look: "party", unit: "sleeps" });
    expect(bad.status).toBe(400);
    expect(bad.html).toContain("Christmas!");
    expect((await room()).countdowns[0].name).toBe("Christmas");
    expect((await post("/app/countdowns/save", { id: "nope", name: "A", date: day(2), look: "plain", unit: "days" })).location).toBe("/app/countdowns?m=not_found");
  });

  it("delete asks first, then removes it from the wall's read", async () => {
    await boot();
    await add("Christmas", day(8));
    const id = (await room()).countdowns[0].id;
    const ask = await post("/app/countdowns/delete", { id });
    expect(ask.status).toBe(200);
    expect(ask.html).toContain("Delete this countdown?");
    expect(ask.html).toMatch(/<div class="nav-bar"><[^>]*>.*?Cancel/);
    expect((await room()).countdowns).toHaveLength(1);
    expect((await post("/app/countdowns/delete/commit", { id })).location).toBe("/app/countdowns?m=deleted");
    expect((await room()).countdowns).toHaveLength(0);
  });
});

describe("rules", () => {
  it("the display's token reads the room but cannot use the phone page", async () => {
    await boot();
    await add("Christmas", day(8));
    expect((await get("/app/countdowns", DISPLAY)).status).toBe(403);
    expect((await post("/app/countdowns/add", { name: "Sneaky", date: day(3), look: "plain", unit: "days" }, DISPLAY)).status).toBe(403);
    const id = (await room()).countdowns[0].id;
    expect((await post("/app/countdowns/delete/commit", { id }, DISPLAY)).status).toBe(403);
    expect((await room()).countdowns.map((c: any) => c.name)).toEqual(["Christmas"]);
  });

  it("a POST from another origin is refused", async () => {
    await boot();
    expect((await post("/app/countdowns/add", { name: "X", date: day(3), look: "plain", unit: "days" }, "sub-mom", "https://evil.example")).status).toBe(403);
    expect((await room()).countdowns).toHaveLength(0);
  });

  it("family text is escaped on the phone, hidden characters are dropped, and nothing typed reaches the logs", async () => {
    await boot();
    await add("<img src=x onerror=alert(1)>\u202e", day(4));
    const { html } = await get("/app/countdowns");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img src=x");
    expect((await room()).countdowns[0].name).not.toContain("\u202e");
    expect(logs.join("\n")).toContain('"countdowns-write"');
    expect(logs.join("\n")).not.toContain("onerror");
  });

  it("More and the sidebar lead to the page", async () => {
    await boot();
    expect((await get("/app/more")).html).toContain('href="/app/countdowns"');
    expect((await get("/app/countdowns")).html).toContain('aria-current="page"');
  });
});

describe("birthdays (2026-12-27)", () => {
  /** The key a person's row carries. */
  const keyOf = (html: string, name: string): string => new RegExp(`birthdays/person\\?who=([0-9a-f]{16})"[^>]*><span class="item-text"><span class="item-name">${name}<`).exec(html)?.[1] ?? "";
  const list = async (): Promise<string> => (await get("/app/countdowns/birthdays")).html;
  const save = async (name: string, month: string, dayOfMonth: string, who: Who = "sub-mom") => post("/app/countdowns/birthdays/save", { who: keyOf(await list(), name), month, day: dayOfMonth }, who);
  /** Today's month and day, so the birthday is on whatever day the tests run. */
  const now = () => ({ month: String(Number(day(0).slice(5, 7))), day: String(Number(day(0).slice(8))) });

  it("lists the people on the calendar, not Family, and a saved birthday this month reaches the wall by itself", async () => {
    await boot();
    const html = await list();
    for (const n of ["Mom", "Gran", "Alex"]) expect(keyOf(html, n), n).not.toBe("");
    expect(keyOf(html, "Family")).toBe("");
    expect((await room()).countdowns).toEqual([]);
    const r = await save("Gran", now().month, now().day);
    expect(r.location, r.html).toBe("/app/countdowns/birthdays?m=saved");
    const [c, ...rest] = (await room()).countdowns;
    expect(rest).toEqual([]);
    // Only the fields the wall shows: not whose it is in a field of its own.
    expect(Object.keys(c).sort()).toEqual(["added", "date", "id", "look", "name", "unit"]);
    expect(c).toMatchObject({ name: "Gran's birthday", date: day(0), look: "birthday", added: `${day(0).slice(0, 7)}-01` });
    expect(await list()).toContain("counting down now");
  });

  it("another month's birthday is kept and says when it starts, and nothing counts down yet", async () => {
    await boot();
    const other = Number(now().month) === 6 ? "7" : "6";
    await save("Alex", other, "9");
    expect((await room()).countdowns).toEqual([]);
    expect(await list()).toContain(other === "6" ? "June 9, counts down from June 1" : "July 9, counts down from July 1");
  });

  it("its row on Countdowns opens the person's birthday; the countdown's own address and Delete do not touch it", async () => {
    await boot();
    await save("Gran", now().month, now().day);
    const { id } = (await room()).countdowns[0];
    const html = (await get("/app/countdowns")).html;
    expect(html).toContain(`class="cd-row now" href="/app/countdowns/birthdays/person?who=${keyOf(await list(), "Gran")}"`);
    expect((await get(`/app/countdowns/change?id=${id}`)).location).toBe("/app/countdowns?m=not_found");
    expect((await post("/app/countdowns/delete/commit", { id })).location).toBe("/app/countdowns?m=not_found");
    expect((await room()).countdowns).toHaveLength(1);
  });

  it("birthdays do not use up the twelve the family may add", async () => {
    await boot();
    await save("Gran", now().month, now().day);
    for (let i = 0; i < 12; i++) {
      expect((await get("/app/countdowns")).html, `with ${i}`).not.toContain("There are already 12");
      expect((await get("/app/countdowns/add")).status, `with ${i}`).toBe(200);
      expect((await add(`Trip ${i}`, day(20 + i), "trip")).location).toBe("/app/countdowns?m=added");
    }
    expect((await add("One more", day(40), "trip")).location).toBe("/app/countdowns?m=too_many");
  });

  it("a day the month does not have is refused and keeps what was picked", async () => {
    await boot();
    const r = await save("Mom", "2", "30");
    expect(r.status).toBe(400);
    expect(r.html).toContain("Pick a month and a day that month has.");
    expect(r.html).toContain('<option value="30" selected>');
    expect(await list()).not.toContain("February");
  });

  it("with Skylight failing, or someone gone from it, a saved birthday still counts down and can be changed", async () => {
    await boot();
    await save("Gran", now().month, now().day);
    sky.categories = { data: PEOPLE.data.filter((p) => p.attributes.label !== "Gran") };
    // The library keeps the people it read; signing out and in again drops them.
    const again = async () => { await op("signOut"); await op("seed", [sky.credential(60 * 60 * 1000)]); };
    await again();
    let html = await list();
    expect(keyOf(html, "Gran")).not.toBe("");
    sky.failing.add("/categories");
    await again();
    html = await list();
    expect(html).toContain("read who is on the calendar just now");
    // Whose name is Skylight's isn't known now, so no name is offered for changing.
    expect((await get(`/app/countdowns/birthdays/person?who=${keyOf(html, "Gran")}`)).html).not.toContain('name="name"');
    expect((await room()).countdowns).toHaveLength(1);
    expect((await save("Gran", "2", "29")).location).toBe("/app/countdowns/birthdays?m=saved");
  });

  const addPerson = (name: string, month: string, dayOfMonth: string, who: Who = "sub-mom") => post("/app/countdowns/birthdays/add", { name, month, day: dayOfMonth }, who);
  const person = async (name: string): Promise<string> => (await get(`/app/countdowns/birthdays/person?who=${keyOf(await list(), name)}`)).html;

  it("someone not on the calendar is added by name, listed after the calendar's people, and counts down like them", async () => {
    await boot();
    expect(await list()).toContain('href="/app/countdowns/birthdays/add"');
    expect((await get("/app/countdowns/birthdays/add")).html).toContain('name="name"');
    const r = await addPerson("  Uncle   Bob's birthday ", now().month, now().day);
    expect(r.location, r.html).toBe("/app/countdowns/birthdays?m=saved");
    expect((await room()).countdowns.map((c: any) => c.name)).toEqual(["Uncle Bob's birthday"]);
    const html = await list();
    expect(html.indexOf(">Uncle Bob<")).toBeGreaterThan(html.indexOf(">Gran<"));
  });

  it("an added person's name can be changed and leaves nothing behind; a calendar person's cannot", async () => {
    await boot();
    await addPerson("Unkle Bob", now().month, now().day);
    expect(await person("Unkle Bob")).toContain('value="Unkle Bob"');
    expect((await post("/app/countdowns/birthdays/save", { who: keyOf(await list(), "Unkle Bob"), name: "Uncle Bob", ...now() })).location).toBe("/app/countdowns/birthdays?m=saved");
    expect((await room()).countdowns.map((c: any) => c.name)).toEqual(["Uncle Bob's birthday"]);
    expect(await list()).not.toContain("Unkle");
    expect(await person("Gran")).not.toContain('name="name"');
    await post("/app/countdowns/birthdays/save", { who: keyOf(await list(), "Gran"), name: "Nobody", ...now() });
    expect(await list()).not.toContain("Nobody");
    expect((await room()).countdowns.map((c: any) => c.name).sort()).toEqual(["Gran's birthday", "Uncle Bob's birthday"]);
  });

  it("no name, a long one, a name already listed or a day that isn't one is refused, keeping what was typed", async () => {
    await boot();
    await addPerson("Uncle Bob", "6", "9");
    for (const [name, m, d, msg] of [
      [" ", "6", "9", "Type a name"],
      ["'s birthday", "6", "9", "Type a name"],
      ["x".repeat(31), "6", "9", "Type a name"],
      ["gran", "6", "9", "already on the list"],
      ["uncle bob", "7", "9", "already on the list"],
      ["Aunt Jo", "6", "31", "Pick a month and a day"],
    ] as const) {
      const r = await addPerson(name, m, d);
      expect(r.status, name).toBe(400);
      expect(r.html).toContain(msg);
      expect(r.html).toContain(`<option value="${d}" selected>`);
    }
    await addPerson("Aunt Jo", "6", "3");
    const clash = await post("/app/countdowns/birthdays/save", { who: keyOf(await list(), "Aunt Jo"), name: "Uncle Bob", month: "6", day: "3" });
    expect(clash.html).toContain("already on the list");
    expect(await list()).toContain("June 3");
    expect(await list()).toContain("June 9");
  });

  it("an added name is escaped, stays out of the logs, and the display and another origin can't add one", async () => {
    await boot();
    expect((await addPerson("Sneaky", "6", "9", DISPLAY)).status).toBe(403);
    expect((await post("/app/countdowns/birthdays/add", { name: "Sneaky", month: "6", day: "9" }, "sub-mom", "https://evil.example")).status).toBe(403);
    expect(await list()).not.toContain("Sneaky");
    await addPerson("<img src=x>", "6", "9");
    expect(await list()).toContain("&lt;img src=x&gt;");
    expect(await list()).not.toContain("<img src=x");
    expect(logs.join("\n")).toContain('"birthday_add"');
    expect(logs.join("\n")).not.toContain("img src");
  });

  it("Remove asks first, then the countdown is gone", async () => {
    await boot();
    await save("Gran", now().month, now().day);
    const who = keyOf(await list(), "Gran");
    const ask = await post("/app/countdowns/birthdays/remove", { who });
    expect(ask.html).toContain("Remove this birthday?");
    expect((await room()).countdowns).toHaveLength(1);
    expect((await post("/app/countdowns/birthdays/remove/commit", { who })).location).toBe("/app/countdowns/birthdays?m=removed");
    expect((await room()).countdowns).toEqual([]);
  });

  it("the display, another origin and a made-up person are refused, and no name or day reaches the logs", async () => {
    await boot();
    const who = keyOf(await list(), "Gran");
    const fields = { who, ...now() };
    expect((await get("/app/countdowns/birthdays", DISPLAY)).status).toBe(403);
    expect((await post("/app/countdowns/birthdays/save", fields, DISPLAY)).status).toBe(403);
    expect((await post("/app/countdowns/birthdays/save", fields, "sub-mom", "https://evil.example")).status).toBe(403);
    expect((await post("/app/countdowns/birthdays/save", { ...fields, who: "0123456789abcdef" })).location).toBe("/app/countdowns/birthdays?m=no_person");
    expect((await room()).countdowns).toEqual([]);
    await post("/app/countdowns/birthdays/save", fields);
    expect(logs.join("\n")).toContain('"birthday"');
    expect(logs.join("\n")).not.toContain("Gran");
  });
});
