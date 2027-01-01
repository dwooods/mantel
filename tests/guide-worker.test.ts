/**
 * The house guide (2026-12-27) through the real Worker code in workerd: FamilyRoom, the /app/guide pages,
 * GET /app/room?parts=guide and GET /app/room/wifi, with a fake Cloudflare Access. Nothing real is read or written, and
 * the network here is made up.
 *
 * What matters: the guest Wi-Fi's password reaches the display's token and nothing else (no page, no phone, no log, no
 * other route); nothing typed into the first guide is lost; a task for one day is gone the day after; a tick lasts for its
 * day and only Mantel makes one; a babysitter ends the next morning and a
 * house-sitter after their last day, by themselves; only a signed-in person changes anything; family text is
 * escaped and never logged; a mistake keeps what was typed.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { DOC_TITLE, docIdFrom, docLines, docNextMs, docRequests } from "../worker/guide-doc";
import { ACCESS_HOST, build, FakeGoogle, FakeSkylight, GOOGLE_CALENDAR, GOOGLE_DOCS_SCOPE, GOOGLE_SCOPE, SERVICE_ACCOUNT_KEY, start, type Built } from "./helpers/workerd";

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

let google: FakeGoogle;
async function boot(more: Record<string, string> = {}): Promise<void> {
  google = new FakeGoogle();
  const sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  sky.categories = PEOPLE;
  logs = [];
  mf = start(built, { fake: sky, google, bindings: { ...BASE, ...more }, sessionClass: "TestSession", logs });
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
/** What Mantel reads. */
async function room(path = "/app/room?parts=guide", who: Who = DISPLAY): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken(who) } });
  return { ...((await res.json()) as any), http: res.status };
}
const day = (n: number): string => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: BASE.SKYLIGHT_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
};
const add = (over: Record<string, string | string[]> = {}, who: Who = "sub-mom") => post("/app/guide/add", { title: "Feed the dog", date: "", time: "07:30", ...over }, who);
async function tick(body: unknown, who: Who = DISPLAY): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/app/room/guide`, { method: "POST", headers: { "Cf-Access-Jwt-Assertion": await accessToken(who), "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { ...((await res.json()) as any), http: res.status };
}
const SECRET = "made;up:pass,word\\1";

describe("the page", () => {
  it("keeps contacts and instructions, lines and all, and shows both boxes filled in", async () => {
    await boot();
    const r = await post("/app/guide/edit", { contacts: "Avery 555-0100\r\n Vet\u202E 555-0123 ", notes: "Dog\r\n\r\n\r\n\r\nOne scoop." });
    expect(r.location).toBe("/app/guide?m=saved");
    const { guide } = await room();
    expect([guide.contacts, guide.notes]).toEqual(["Avery 555-0100\nVet 555-0123", "Dog\n\nOne scoop."]);
    expect((await get("/app/guide")).html).toContain("Dog\n\nOne scoop.");
    expect((await get("/app/guide/edit")).html).toContain(">\nDog\n\nOne scoop.</textarea>");
  });

  it("shows bold, headings and links on the phone, and nothing else as HTML", async () => {
    await boot();
    await post("/app/guide/edit", { contacts: "**Vet** https://example.com/a?b=1&c=2", notes: "# Dog\nOne **<i>big</i>** scoop\njavascript:alert(1) http://example.com/plain" });
    const { html } = await get("/app/guide");
    expect(html).toContain('<b>Vet</b> <a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">');
    expect(html).toContain('<h4 class="g-sub">Dog</h4>');
    expect(html).toContain("<b>&lt;i&gt;big&lt;/i&gt;</b>");
    expect(html).not.toMatch(/href="(?:javascript|http:)/);
    expect((await get("/app/guide/edit")).html).toContain('src="/app/guide-edit.js"');
  });

  it("refuses a box that is too long, keeps what was typed in both, and saves neither", async () => {
    await boot();
    const r = await post("/app/guide/edit", { contacts: "Keep me", notes: "x".repeat(12_001) });
    expect([r.status, r.html.includes("too long"), r.html.includes(">\nKeep me</textarea>")]).toEqual([400, true, true]);
    expect((await room()).guide.contacts).toBe("");
    expect((await post("/app/guide/edit", { contacts: "\u00e9".repeat(12_000), notes: "x".repeat(12_000) })).status).toBe(303);
  });

  it("each part edits only itself: one box on its page, and saving it leaves the other as it is", async () => {
    await boot();
    await post("/app/guide/edit", { contacts: "Avery", notes: "One scoop." });
    const { html } = await get("/app/guide");
    // One card holds the three (David, 2026-12-28).
    const cards = html.split('<div class="card">').filter((c) => c.includes('class="g-part"'));
    expect(cards).toHaveLength(1);
    expect([...cards[0]!.matchAll(/<div class="g-part"><div class="g-head"><h3>([^<]+)<\/h3><a href="([^"]+)"[^>]*>(\w+)<\/a><\/div>/g)].map((m) => m.slice(1))).toEqual([
      ["Contacts", "/app/guide/edit?box=contacts", "Edit"], ["Instructions", "/app/guide/edit?box=notes", "Edit"], ["To do", "/app/guide/add", "Add"],
    ]);
    const notes = (await get("/app/guide/edit?box=notes")).html;
    expect([notes.includes('name="notes"'), notes.includes('name="contacts"'), notes.includes("Avery")]).toEqual([true, false, false]);
    expect((await get("/app/guide/edit?box=contacts")).html).not.toContain('name="notes"');
    await post("/app/guide/edit", { contacts: "Rowan" });
    expect((await room()).guide).toMatchObject({ contacts: "Rowan", notes: "One scoop." });
    await post("/app/guide/edit", { notes: "" });
    expect((await room()).guide).toMatchObject({ contacts: "Rowan", notes: "" });
    expect((await post("/app/guide/edit", { contacts: "x".repeat(12_001) })).html).not.toContain('name="notes"');
    expect((await post("/app/guide/edit", {})).location).toBe("/app/guide?m=bad_input");
    expect((await room()).guide).toMatchObject({ contacts: "Rowan", notes: "" });
  });

  it("saving the boxes leaves the tasks, and the other way round", async () => {
    await boot();
    await add();
    await post("/app/guide/edit", { contacts: "A", notes: "B" });
    await add({ title: "Second" });
    const { guide } = await room();
    expect([guide.contacts, guide.notes, guide.tasks.length]).toEqual(["A", "B", 2]);
  });
});

describe("the first guide", () => {
  const old = (n: number, over: Record<string, unknown>) => ({ id: `0f00000${n}-aaaa-4bbb-8ccc-dddddddddddd`, title: `Item ${n}`, icon: "note", text: "", who: ["babysitter", "housesitter"], when: "any", at: n, ...over });
  const items = [
    old(1, { title: "Feed the dog", text: "One scoop.\nPantry.", when: "daily", time: "07:30" }),
    old(2, { title: "Trash", when: "weekly", days: [1, 4], who: ["housesitter"] }),
    old(3, { title: "Vet", icon: "phone", text: "555-0123" }),
    old(4, { title: "Spare key", text: "Blue bowl." }),
  ];
  const becomes = {
    contacts: "Vet\n555-0123",
    notes: "Feed the dog\nOne scoop.\nPantry.\n\nSpare key\nBlue bowl.",
    tasks: [{ id: items[0]!.id, title: "Feed the dog", when: "daily", time: "07:30" }, { id: items[1]!.id, title: "Trash (house-sitter)", when: "weekly", days: [1, 4] }],
  };

  it("becomes the one page with every word kept, and stays so through the first change", async () => {
    await boot();
    await op("room:oldGuide", [items]);
    expect((await room()).guide).toMatchObject(becomes);
    await add({ title: "New" });
    const { guide } = await room();
    expect(guide).toMatchObject({ contacts: becomes.contacts, notes: becomes.notes });
    expect(guide.tasks.map((t: any) => t.title)).toEqual(["Feed the dog", "New", "Trash (house-sitter)"]);
  });

  it("does not come back once its tasks and words are deleted", async () => {
    await boot();
    await op("room:oldGuide", [items]);
    for (const t of becomes.tasks) await post("/app/guide/delete/commit", { id: t.id });
    await post("/app/guide/edit", { contacts: "", notes: "" });
    expect((await room()).guide).toMatchObject({ contacts: "", notes: "", tasks: [] });
  });

  it("the fullest one still fits the boxes, so it can be saved again", async () => {
    await boot();
    await op("room:oldGuide", [Array.from({ length: 20 }, (_v, n) => old(n % 10, { title: "t".repeat(40), text: `${"x".repeat(40)}\n`.repeat(12).trim(), who: ["babysitter"], at: n }))]);
    const { contacts, notes } = (await room()).guide;
    expect((await post("/app/guide/edit", { contacts, notes })).location).toBe("/app/guide?m=saved");
    expect((await room()).guide.notes).toBe(notes);
  });
});

describe("tasks", () => {
  it("adds each kind; Mantel reads them in order, with only the fields that belong to when", async () => {
    await boot();
    await add({ title: "Package", date: day(2), time: "" });
    await add({ title: "Trash out", day: ["4", "1", "4"] });
    const r = await add();
    expect(r.status, r.html).toBe(303);
    expect(r.location).toBe("/app/guide?m=added");
    const { http, status, guide } = await room();
    expect([http, status, guide.babysitter, guide.housesitter, guide.wifi, guide.day, guide.done]).toEqual([200, "ok", null, null, false, day(0), []]);
    expect(guide.tasks.map(({ id: _id, ...t }: any) => t)).toEqual([
      { title: "Feed the dog", when: "daily", time: "07:30" },
      { title: "Trash out", when: "weekly", days: [1, 4], time: "07:30" },
      { title: "Package", when: "once", date: day(2) },
    ]);
    const { html } = await get("/app/guide");
    expect(html).toContain("Every day, 7:30 AM");
    expect(html).toContain("Mon and Thu, 7:30 AM");
  });

  it("several lines are several tasks, in the order typed; one bad line saves none", async () => {
    await boot();
    await add({ title: "Feed the dog\r\n\r\n Water bowl \r\nWalk", time: "" });
    expect((await room()).guide.tasks.map((t: any) => t.title)).toEqual(["Feed the dog", "Water bowl", "Walk"]);
    const r = await add({ title: `Fine\n${"x".repeat(81)}` });
    expect([r.status, r.html.includes("up to 80 letters a line"), r.html.includes(">\nFine\n")]).toEqual([400, true, true]);
    expect((await room()).guide.tasks).toHaveLength(3);
  });

  it("a week's list says its own days; days picked go before them; a change keeps the words as typed", async () => {
    await boot();
    await add({ title: "Take out the trash cans on Thursday\nFeed the dog every day at 7:30 AM\nWater bowl", time: "" });
    const { tasks } = (await room()).guide;
    expect(tasks.map(({ id: _id, ...t }: any) => t)).toEqual([
      { title: "Water bowl", when: "daily" },
      { title: "Feed the dog", when: "daily", time: "07:30" },
      { title: "Take out the trash cans", when: "weekly", days: [4] },
    ]);
    await add({ title: "Trash on Thursday", day: ["1"], time: "" });
    await post("/app/guide/save", { id: tasks[0].id, title: "Bowl on Friday", time: "" });
    expect((await room()).guide.tasks.map((t: any) => [t.title, t.when, t.days])).toEqual([["Bowl on Friday", "daily", undefined], ["Feed the dog", "daily", undefined], ["Trash on Thursday", "weekly", [1]], ["Take out the trash cans", "weekly", [4]]]);
  });

  it("a task for one day stays through its day and is gone the day after", async () => {
    await boot();
    await add({ date: day(0) });
    expect((await room()).guide.tasks).toHaveLength(1);
    expect((await op("room:guide", [`${day(0)}T23:59`])).tasks).toHaveLength(1);
    expect((await op("room:guide", [`${day(1)}T00:00`])).tasks).toHaveLength(0);
  });

  it("refuses what can't be saved and keeps what was typed", async () => {
    await boot();
    for (const [over, words] of [
      [{ title: " \n " }, "Type what to do"],
      [{ day: ["7"] }, "Open this page again"],
      [{ day: ["1"], date: day(1) }, "not both"],
      [{ date: day(-1) }, "Pick a date"],
      [{ time: "25:00" }, "Pick a time"],
    ] as [Record<string, string | string[]>, string][]) {
      const r = await add({ title: "Keep me", ...over });
      expect(r.status, words).toBe(400);
      expect(r.html).toContain(words);
      if (!("title" in over)) expect(r.html).toContain(">\nKeep me</textarea>");
    }
    expect((await room()).guide.tasks).toHaveLength(0);
  });

  it("stops at forty, and says so without losing what was typed", async () => {
    await boot();
    const some = (n: number) => add({ title: Array.from({ length: n }, (_v, i) => `Thing ${i}`).join("\n") });
    await some(39);
    const r = await some(2);
    expect([r.status, r.html.includes("holds 40 tasks"), r.html.includes("Thing 1</textarea>")]).toEqual([409, true, true]);
    await some(1);
    expect((await room()).guide.tasks).toHaveLength(40);
    expect((await get("/app/guide")).html).not.toContain("/app/guide/add");
  });

  it("a task's time and its one date each have a Remove, so a task for one day can become a weekly one", async () => {
    await boot();
    await post("/app/guide/add", { title: "Water the plants", date: day(3), time: "09:00" });
    const { id, when } = (await room()).guide.tasks[0];
    expect(when).toBe("once");
    const { html } = await get(`/app/guide/change?id=${id}`);
    for (const [name, value] of [["time", "09:00"], ["date", day(3)]]) {
      expect(html).toMatch(new RegExp(`<div class="opt-row"[^>]*><input type="${name}" id="opt-${name}" name="${name}" value="${value}"[^>]*><button type="button" class="opt-del" aria-label="Remove ${name}" hidden>`));
    }
    expect((await post("/app/guide/save", { id, title: "Water the plants", day: "2", date: "", time: "" })).location).toBe("/app/guide?m=saved");
    expect((await room()).guide.tasks).toEqual([{ id, title: "Water the plants", when: "weekly", days: [2] }]);
  });

  it("changes one in place, clearing what is left out; deletes only after asking", async () => {
    await boot();
    await add();
    const { id } = (await room()).guide.tasks[0];
    expect((await get(`/app/guide/change?id=${id}`)).html).toContain('value="07:30"');
    expect((await post("/app/guide/save", { id, title: "Feed both dogs", day: "2", time: "" })).location).toBe("/app/guide?m=saved");
    expect((await room()).guide.tasks).toEqual([{ id, title: "Feed both dogs", when: "weekly", days: [2] }]);
    expect((await post("/app/guide/delete", { id })).html).toContain("can't be undone");
    expect((await room()).guide.tasks).toHaveLength(1);
    expect((await post("/app/guide/delete/commit", { id })).location).toBe("/app/guide?m=deleted");
    expect((await room()).guide.tasks).toHaveLength(0);
    expect((await post("/app/guide/save", { id, title: "x" })).location).toBe("/app/guide?m=not_found");
  });
});

describe("ticking a task off", () => {
  it("shows on Mantel and on the phone, can be taken back, and is gone tomorrow", async () => {
    await boot();
    await add({ title: "Feed\nWalk" });
    const [feed, walk] = (await room()).guide.tasks.map((t: any) => t.id);
    expect(await tick({ id: feed, on: true, date: day(0) })).toEqual({ http: 200, status: "ok", done: [feed] });
    await tick({ id: walk, on: true, date: day(0) });
    await tick({ id: walk, on: false, date: day(0) });
    expect((await room()).guide.done).toEqual([feed]);
    expect((await get("/app/guide")).html.match(/Done today at \d+:\d\d [AP]M/g)).toHaveLength(1);
    expect(Object.keys((await op("room:guide", [`${day(1)}T00:00`])).done)).toEqual([]);
  });

  it("is refused for another day, for a task not due today or gone, for a bad body, and from a phone", async () => {
    await boot();
    await add();
    await add({ title: "Later", when: "once", date: day(2) });
    const [today, later] = (await room()).guide.tasks.map((t: any) => t.id);
    for (const body of [{ id: today, on: true, date: day(-1) }, { id: later, on: true, date: day(0) }, { id: "x", on: true, date: day(0) }]) expect((await tick(body)).http).toBe(404);
    for (const body of [{ id: today, on: "true", date: day(0) }, { id: today, on: true }, { id: "x".repeat(300), on: true, date: day(0) }]) expect((await tick(body)).http).toBe(400);
    expect(await tick({ id: today, on: true, date: day(0) }, "sub-mom")).toEqual({ http: 403, status: "not_allowed" });
    expect((await room()).guide.done).toEqual([]);
  });
});

describe("who is here", () => {
  const here = async () => { const { babysitter, housesitter, guest } = (await room()).guide; return { babysitter, housesitter, ...(guest === undefined ? {} : { guest }) }; };

  it("Sitter is one tap each way, says so on Family, and refuses anything else", async () => {
    await boot();
    expect((await get("/app/guide")).html).toMatch(/name="on" value="on"[^>]*aria-checked="false"/);
    await post("/app/guide/sitter", { on: "on" });
    expect((await here()).babysitter).toMatch(/T06:00$/);
    expect((await get("/app/guide")).html).toMatch(/name="on" value="off"[^>]*aria-checked="true"/);
    expect((await get("/app/family")).html).toContain("On until 6 AM");
    await post("/app/guide/sitter", { on: "maybe" });
    expect((await here()).babysitter).not.toBeNull();
    await post("/app/guide/sitter", { on: "off" });
    expect((await here()).babysitter).toBeNull();
  });

  it("the switch ends at 6 the next morning, whichever side of midnight it was turned on", async () => {
    await boot();
    for (const [on, ends] of [["2026-12-31T18:00", "2027-01-01T06:00"], ["2027-01-01T00:30", "2027-01-01T06:00"], ["2027-01-01T04:00", "2027-01-02T06:00"]] as const) {
      await op("room:setSitter", [true, on]);
      expect((await op("room:guide", [ends.replace("06:00", "05:59")])).here.babysitter, on).toBe(ends);
      expect((await op("room:guide", [ends])).here.babysitter, on).toBeNull();
    }
  });

  it("a longer stay lasts through the last day, and is gone the day after", async () => {
    await boot();
    expect((await post("/app/guide/stay/save", { from: day(1), to: day(3) })).location).toBe("/app/guide?m=stay");
    expect((await here()).housesitter).toEqual({ from: day(1), to: day(3) });
    expect((await get("/app/family")).html).not.toContain("On through");
    expect((await op("room:guide", [`${day(3)}T23:59`])).here.housesitter).not.toBeNull();
    expect((await op("room:guide", [`${day(4)}T00:00`])).here.housesitter).toBeNull();
    await post("/app/guide/stay/save", { from: day(0), to: day(0) });
    expect((await get("/app/family")).html).toContain("On through today");
    await post("/app/guide/stay/off", {});
    expect((await here()).housesitter).toBeNull();
  });

  it("refuses days that make no stay, keeps what was picked, and lets one under way be made longer", async () => {
    await boot();
    for (const [from, to] of [[day(2), day(1)], [day(-3), day(-1)], ["", day(1)], [day(0), ""], [day(0), day(400)]] as const) {
      const r = await post("/app/guide/stay/save", { from, to });
      expect([r.status, r.html.includes("Pick a first and a last day")], `${from} ${to}`).toEqual([400, true]);
      if (to) expect(r.html).toContain(`value="${to}"`);
    }
    expect((await here()).housesitter).toBeNull();
    expect((await post("/app/guide/stay/save", { from: day(-2), to: day(2) })).status).toBe(303);
    expect((await get("/app/guide/stay")).html).toContain(`value="${day(-2)}" min="${day(-2)}"`);
  });

  it("one switch for both: on shows until when, off ends tonight and a stay under way, and keeps days still to come", async () => {
    await boot();
    const on = /name="on" value="off"[^>]*aria-checked="true"/;
    await post("/app/guide/stay/save", { from: day(0), to: day(3) });
    let { html } = await get("/app/guide");
    expect(html).toMatch(on);
    expect(html).toContain("On through");
    await post("/app/guide/sitter", { on: "on" });
    expect(await here()).toEqual({ babysitter: expect.stringMatching(/T06:00$/), housesitter: { from: day(0), to: day(3) } });
    expect((await get("/app/guide")).html).toContain("On through");
    await post("/app/guide/sitter", { on: "off" });
    expect(await here()).toEqual({ babysitter: null, housesitter: null });
    await post("/app/guide/stay/save", { from: day(2), to: day(3) });
    ({ html } = await get("/app/guide"));
    expect(html).not.toMatch(on);
    await post("/app/guide/sitter", { on: "on" });
    expect((await get("/app/guide")).html).toContain("On until 6 AM");
    await post("/app/guide/sitter", { on: "off" });
    expect(await here()).toEqual({ babysitter: null, housesitter: { from: day(2), to: day(3) } });
  });

  it("a guest has no switch, and one sent from a page left open changes nothing", async () => {
    await boot();
    await post("/app/guide/wifi/save", { ssid: "Example", key: "password1" });
    expect((await get("/app/guide")).html).not.toContain("/app/guide/guest");
    await post("/app/guide/guest", { on: "on" });
    expect(await here()).toEqual({ babysitter: null, housesitter: null });
  });
});

describe("the guest Wi-Fi", () => {
  const save = (over: Record<string, string> = {}, who: Who = "sub-mom") => post("/app/guide/wifi/save", { ssid: "Example; Guest", key: SECRET, ...over }, who);

  it("gives the display the text of its code, escaped as phones expect", async () => {
    await boot();
    expect((await room("/app/room/wifi")).status).toBe("not_set");
    expect((await save()).location).toBe("/app/guide?m=wifi");
    expect(await room("/app/room/wifi")).toEqual({ http: 200, status: "ok", name: "Example; Guest", text: "WIFI:T:WPA;S:Example\\; Guest;P:made\\;up\\:pass\\,word\\\\1;;" });
    await save({ ssid: "Open", open: "on", key: "" });
    expect((await room("/app/room/wifi")).text).toBe("WIFI:T:nopass;S:Open;;");
  });

  it("never lets the password out anywhere else: no page, no phone, no other read, no log", async () => {
    await boot();
    await save();
    await post("/app/guide/wifi/save", { ssid: "", key: SECRET });
    const seen = [
      ...(await Promise.all(["/app/guide", "/app/guide?m=wifi", "/app/guide/wifi", "/app/family", "/app/"].map((p) => get(p)))).map((r) => r.html),
      (await post("/app/guide/wifi/save", { ssid: " bad", key: SECRET })).html,
      (await post("/app/guide/wifi/remove", {})).html,
      JSON.stringify(await room()),
      JSON.stringify(await room("/app/room?parts=guide,wifi", "sub-mom")),
    ];
    const phone = await room("/app/room/wifi", "sub-mom");
    expect(phone).toEqual({ http: 403, status: "not_allowed" });
    for (const s of [...seen, ...logs]) expect(s).not.toContain("made");
    expect((await room()).guide.wifi).toBe(true);
    expect(JSON.stringify(await room())).not.toContain("Example");
    expect(logs.join()).not.toContain("Example");
  });

  it("the page where it is typed runs no script and says one is saved without showing it", async () => {
    await boot();
    await save();
    const res = await mf!.dispatchFetch(`${ORIGIN}/app/guide/wifi`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken("sub-mom") } });
    expect(res.headers.get("Content-Security-Policy")).not.toContain("script-src");
    const html = await res.text();
    expect(html).not.toContain("<script");
    expect(html).toContain("One is saved but not shown");
    expect(html).toContain('value="Example; Guest"');
  });

  it("refuses a name or password Wi-Fi can't have, and a blank password unless there is none; the old one stays", async () => {
    await boot();
    await save();
    for (const over of [{ ssid: "x".repeat(33) }, { ssid: "\u00e9".repeat(17) }, { ssid: "Guest " }, { key: "" }, { key: "short" }, { key: "eight888 " }, { key: "x".repeat(64) }, { key: "p\u00e4ssword1" }]) {
      expect((await save(over)).status, JSON.stringify(over)).toBe(400);
    }
    expect((await room("/app/room/wifi")).name).toBe("Example; Guest");
    expect((await save({ key: "a1".repeat(32) })).status).toBe(303);
  });

  it("is removed only after asking", async () => {
    await boot();
    await save();
    await post("/app/guide/wifi/remove", {});
    expect((await room("/app/room/wifi")).status).toBe("ok");
    expect((await post("/app/guide/wifi/remove/commit", {})).location).toBe("/app/guide?m=nowifi");
    expect((await room("/app/room/wifi")).status).toBe("not_set");
  });
});

describe("who, and whose words", () => {
  it("the display and another site change nothing", async () => {
    await boot();
    await add();
    const { id } = (await room()).guide.tasks[0];
    const tries: [string, Record<string, string>][] = [["/edit", { contacts: "x", notes: "x" }], ["/add", { title: "x", when: "daily" }], ["/save", { id, title: "x" }], ["/delete/commit", { id }], ["/babysitter", { on: "on" }], ["/stay/save", { from: day(0), to: day(1) }], ["/stay/off", {}], ["/wifi/save", { ssid: "Example", key: "password1" }], ["/wifi/remove/commit", {}], ["/doc/save", { link: "https://docs.google.com/document/d/your_document_id_00000000000000000000/edit" }], ["/doc/update", {}], ["/doc/stop/commit", {}]];
    for (const [p, f] of tries) {
      expect((await post(`/app/guide${p}`, f, DISPLAY)).status, p).toBe(403);
      expect((await post(`/app/guide${p}`, f, "sub-mom", "https://elsewhere.example")).status, p).toBe(403);
    }
    expect((await get("/app/guide", DISPLAY)).status).toBe(403);
    const { guide } = await room();
    expect([guide.babysitter, guide.housesitter, guide.wifi, guide.tasks.length, guide.tasks[0].title, guide.contacts]).toEqual([null, null, false, 1, "Feed the dog", ""]);
  });

  it("escapes the words everywhere and keeps them out of the log", async () => {
    await boot();
    await add({ title: "<b>Dog</b>" });
    await post("/app/guide/edit", { contacts: "<b>Dog</b>", notes: "</textarea><script>1</script>" });
    const { id } = (await room()).guide.tasks[0];
    for (const html of [(await get("/app/guide")).html, (await get("/app/guide/edit")).html, (await get(`/app/guide/change?id=${id}`)).html, (await post("/app/guide/delete", { id })).html]) {
      expect(html).not.toContain("<b>Dog");
      expect(html).not.toContain("<script>1");
    }
    expect(logs.join()).toContain("guide-write");
    expect(logs.join()).not.toContain("Dog");
  });
});

describe("the Google Doc", () => {
  const GOOGLE = { GOOGLE_CALENDAR_ID: GOOGLE_CALENDAR, GOOGLE_SERVICE_ACCOUNT_KEY: SERVICE_ACCOUNT_KEY };
  const ID = "your_document_id_00000000000000000000";
  const save = (link = `https://docs.google.com/document/d/${ID}/edit?usp=sharing`) => post("/app/guide/doc/save", { link });
  const rest = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const until = async (ok: () => boolean): Promise<void> => {
    for (let i = 0; i < 100 && !ok(); i++) await rest(100);
  };

  it("holds the whole guide, and never the Wi-Fi's name or password or where it is kept", async () => {
    await boot(GOOGLE);
    await post("/app/guide/edit", { contacts: "Avery 555-0100\nVet \u{1F436} 555-0123", notes: "Dog\n\nOne \uE000scoop." });
    await add({ title: "Feed the dog" });
    await add({ title: "Trash out", day: ["1", "4"], time: "19:00" });
    await post("/app/guide/wifi/save", { ssid: "Example Guest", key: SECRET });
    expect((await save()).location).toBe("/app/guide/doc");
    expect(google.doc.read()).toEqual([
      `TITLE ${DOC_TITLE}`,
      expect.stringMatching(/^NORMAL_TEXT Change this page here or/),
      "HEADING_1 Contacts",
      "NORMAL_TEXT Avery 555-0100",
      "NORMAL_TEXT Vet \u{1F436} 555-0123",
      "HEADING_1 Instructions",
      "NORMAL_TEXT Dog",
      "NORMAL_TEXT ",
      "NORMAL_TEXT One  scoop.",
      "HEADING_1 To do",
      expect.stringMatching(/^NORMAL_TEXT One thing on each line/),
      "* NORMAL_TEXT Feed the dog (every day at 7:30 AM)",
      "* NORMAL_TEXT Trash out (Monday and Thursday at 7:00 PM)",
      "HEADING_1 Guest Wi-Fi QR code",
      "NORMAL_TEXT Go to House on Mantel in the kitchen and scan the QR code.",
    ]);
    const { html } = await get("/app/guide/doc");
    expect(html).toMatch(/Checked \w+ \d+ at \d+:\d\d [AP]M/);
    expect(html).toContain(`href="https://docs.google.com/document/d/${ID}/edit"`);
    // Only a signed-in phone is told where the Doc is.
    expect(JSON.stringify(await room())).not.toContain(ID);
    expect(logs.join()).not.toContain(ID);
    expect(logs.join()).not.toContain("Avery");
  });

  it("has the headings, bold and links, each on its own words", async () => {
    await boot(GOOGLE);
    await post("/app/guide/edit", { contacts: "\u{1F436} **Vet** 555-0123, www.example.com/book.", notes: "# Dog **food**\nOne **big https://example.org/a scoop**." });
    await save();
    expect(google.doc.read()).toContain("HEADING_2 Dog food");
    expect(google.doc.read()).toContain("NORMAL_TEXT One big https://example.org/a scoop.");
    expect(google.doc.styled()).toEqual(["bold:Vet", "link=https://www.example.com/book:www.example.com/book", "bold:big ", "bold,link=https://example.org/a:https://example.org/a", "bold: scoop"]);
  });

  it("follows changes by itself, several as one write, and does not send a page that says the same", async () => {
    await boot(GOOGLE);
    await save();
    expect(google.doc.batches).toBe(1);
    await add({ title: "First" });
    await add({ title: "Second" });
    await until(() => google.doc.batches > 1);
    expect(google.doc.read().filter((l) => l.startsWith("* "))).toHaveLength(2);
    await post("/app/guide/edit", { contacts: "", notes: "" });
    await rest(6_500);
    expect(google.doc.batches).toBe(2);
    await post("/app/guide/doc/update", {});
    expect(google.doc.batches).toBe(2);
    // The list was last. Its bullet must not end up on the title.
    await add({ title: "Third" });
    await post("/app/guide/doc/update", {});
    expect(google.doc.batches).toBe(3);
    expect(google.doc.read()[0]).toBe(`TITLE ${DOC_TITLE}`);
    expect(google.doc.read()[1]).toMatch(/^NORMAL_TEXT Change this/);
  }, 40_000);

  it.each([
    ["words", (): void => google.doc.set("Our taxes")],
    ["the guide's title further down", (): void => google.doc.set(`Our taxes\n${DOC_TITLE}`)],
    ["a table", (): void => void (google.doc.table = true)],
  ])("leaves a Doc alone that holds %s, and says so", async (_what, fill) => {
    await boot(GOOGLE);
    fill();
    const before = google.doc.text;
    await save();
    await post("/app/guide/doc/update", {});
    expect([google.doc.text, google.doc.batches]).toEqual([before, 0]);
    expect((await get("/app/guide/doc")).html).toContain("has something else in it");
    expect((await get("/app/guide")).html).toContain("Not up to date");
  });

  it("does not write over what someone typed while it was looking", async () => {
    await boot(GOOGLE);
    google.doc.beforeWrite = () => google.doc.set("Just typed");
    await save();
    expect(google.doc.text).toBe("Just typed\n");
  });

  it.each([
    ["Docs is off", 403, { error: { code: 403, details: [{ reason: "SERVICE_DISABLED" }] } }, "turned on"],
    ["it isn't shared", 403, { error: { code: 403, status: "PERMISSION_DENIED" } }, "as an Editor"],
    ["it is gone", 404, {}, "find this Doc"],
    ["Google is down", 503, {}, "tries again by itself"],
  ])("says what to do when %s, and works once it is put right", async (_what, status, body, words) => {
    await boot(GOOGLE);
    google.doc.answer = { status, body };
    await save();
    expect((await get("/app/guide/doc")).html).toContain(words);
    google.doc.answer = null;
    await post("/app/guide/doc/update", {});
    expect(google.doc.batches).toBe(1);
    expect((await get("/app/guide/doc")).html).not.toContain(words);
  });

  it("says so when it may only read the Doc, and when Mantel has no Google access", async () => {
    await boot(GOOGLE);
    google.doc.viewOnly = true;
    await save();
    expect((await get("/app/guide/doc")).html).toContain("as an Editor");
    await mf!.dispose();
    await boot();
    await save();
    expect((await get("/app/guide/doc")).html).toContain("Google access isn't working");
  });

  it("uses a token that can't touch the calendar, and its trouble never signs the calendar out", async () => {
    await boot(GOOGLE);
    google.docsRevoked = true;
    await save();
    expect(google.doc.batches).toBe(0);
    expect((await op("google:events", [{ from: "2026-11-09", to: "2026-11-15" }])).ok).toBe(true);
    expect(google.claims.map((c) => c.scope)).toEqual([GOOGLE_DOCS_SCOPE, GOOGLE_SCOPE]);
    // Working again (after the wait a refusal brings), each keeps its own token: neither pushes the other's out.
    await mf!.dispose();
    await boot(GOOGLE);
    for (let i = 0; i < 2; i++) {
      await post(i ? "/app/guide/doc/update" : "/app/guide/doc/save", i ? {} : { link: `https://docs.google.com/document/d/${ID}/edit` });
      expect((await op("google:events", [{ from: "2026-11-09", to: "2026-11-15" }])).ok).toBe(true);
    }
    expect([google.doc.batches, google.tokenCalls]).toEqual([1, 2]);
  });

  it("stops when told, after asking, and leaves the Doc as it is", async () => {
    await boot(GOOGLE);
    await save();
    const kept = google.doc.text;
    expect((await post("/app/guide/doc/stop", {})).html).toContain("stays in Google Drive");
    expect((await post("/app/guide/doc/stop/commit", {})).location).toBe("/app/guide?m=nodoc");
    await add();
    await rest(6_000);
    expect(google.doc.text).toBe(kept);
    expect((await get("/app/guide/doc")).html).toContain("Link to the document");
  }, 20_000);

  it("takes only a Google Doc's own address, and keeps a wrong one in the box", async () => {
    await boot(GOOGLE);
    const r = await save(`https://docs.google.com.example.com/document/d/${ID}/edit`);
    expect([r.status, r.html.includes("example.com/document")]).toEqual([400, true]);
    expect([`https://docs.google.com/document/d/${ID}/edit?tab=t.0`, ` https://docs.google.com/document/u/1/d/${ID} `, `https://docs.google.com/spreadsheets/d/${ID}/edit`, `http://docs.google.com/document/d/${ID}/edit`, `https://docs.google.com/document/d/${ID}%2F..`, null].map(docIdFrom)).toEqual([ID, ID, null, null, null, null]);
  });

  // ----- edits that come back from it -----

  const look = () => post("/app/guide/doc/update", {});
  const guide = async (): Promise<any> => (await room()).guide;

  it("takes what was typed in the Doc, and does not write to it for that", async () => {
    await boot(GOOGLE);
    await post("/app/guide/edit", { contacts: "Avery 555-0100", notes: "One scoop." });
    await add();
    await save();
    google.doc.type("Avery 555-0100", "Vet 555-0123");
    google.doc.type("One scoop.", "Food", "HEADING_2");
    google.doc.type("Feed the dog (every day at 7:30 AM)", "Trash out on Thursday");
    await look();
    const g = await guide();
    expect([g.contacts, g.notes]).toEqual(["Avery 555-0100\nVet 555-0123", "One scoop.\n# Food"]);
    expect(g.tasks.map((t: any) => [t.title, t.when, t.days])).toEqual([["Feed the dog", "daily", undefined], ["Trash out", "weekly", [4]]]);
    await look();
    expect(google.doc.batches).toBe(1);
    // A change on the phone then goes to the Doc, with all of that in it.
    await add({ title: "Walk" });
    await look();
    expect(google.doc.batches).toBe(2);
    expect(google.doc.read()).toEqual(expect.arrayContaining(["NORMAL_TEXT Vet 555-0123", "HEADING_2 Food", "* NORMAL_TEXT Trash out (Thursday)", "* NORMAL_TEXT Walk (every day at 7:30 AM)"]));
    expect(logs.join()).not.toMatch(/Vet|Trash/);
  });

  it("an empty guide's Doc has a place to type under each heading, and is filled in from there", async () => {
    await boot(GOOGLE);
    await save();
    google.doc.type("Contacts", "Avery 555-0100");
    google.doc.type("Instructions", "One scoop.");
    google.doc.type("To do", "Thursday: trash out");
    await look();
    const g = await guide();
    expect([g.contacts, g.notes, g.tasks[0].title, g.tasks[0].days]).toEqual(["Avery 555-0100", "One scoop.", "Trash out".toLowerCase(), [4]]);
  });

  it("a template filled in before it is connected comes to the guide; its prompts don't, but words typed after one do", async () => {
    await boot(GOOGLE);
    await save();
    await post("/app/guide/doc/stop/commit", {});
    const fill = (prompt: string, words: string): void => {
      expect(google.doc.text).toContain(prompt);
      google.doc.text = google.doc.text.replace(prompt, prompt + words);
    };
    fill("the vet, the doctor.", " Avery 555-0100");
    google.doc.type("What a sitter should know: the dog, meals, bedtime, packages, how things work.", "One scoop.");
    fill("Trash out (Thursday).", " Water the plants on Monday");
    await save();
    const g = await guide();
    expect([g.contacts, g.notes]).toEqual(["Avery 555-0100", "One scoop."]);
    expect(g.tasks.map((t: any) => [t.title, t.days])).toEqual([["Water the plants", [1]]]);
    // Its own write, on connecting, keeps every word.
    expect(google.doc.read()).toEqual(expect.arrayContaining(["NORMAL_TEXT Avery 555-0100", "NORMAL_TEXT One scoop.", "* NORMAL_TEXT Water the plants (Monday)"]));
  });

  it("when the two first meet with words on both sides, no line is lost and none is there twice", async () => {
    await boot(GOOGLE);
    await post("/app/guide/edit", { contacts: "Avery 555-0100\nRowan 555-0101", notes: "One scoop." });
    await add({ title: "Trash out", day: "4", time: "" });
    google.doc.set([DOC_TITLE, "Contacts", "Avery 555-0100", "Vet 555-0123", "Instructions", "To do", "Trash out (Thursday)", "Water the plants (Monday)"].join("\n"));
    for (const [i, t] of google.doc.text.split("\n").entries()) if (["Contacts", "Instructions", "To do"].includes(t)) google.doc.lines[i]!.style = "HEADING_1";
    await save();
    const g = await guide();
    expect([g.contacts, g.notes]).toEqual(["Rowan 555-0101\nAvery 555-0100\nVet 555-0123", "One scoop."]);
    expect(g.tasks.map((t: any) => t.title)).toEqual(["Water the plants", "Trash out"]);
    expect(google.doc.read()).toEqual(expect.arrayContaining(["NORMAL_TEXT Rowan 555-0101", "NORMAL_TEXT Vet 555-0123"]));
    // Taken out in the Doc from now on, a line goes.
    google.doc.cut("Vet 555-0123");
    await look();
    expect((await guide()).contacts).toBe("Rowan 555-0101\nAvery 555-0100");
  });

  it("takes a line out when the Doc does, and keeps a task's tick when only its time changed there", async () => {
    await boot(GOOGLE);
    await add();
    await add({ title: "Walk" });
    await save();
    const { id } = (await guide()).tasks.find((t: any) => t.title === "Feed the dog");
    await tick({ id, on: true, date: day(0) });
    google.doc.cut("Walk (every day at 7:30 AM)");
    google.doc.type("Feed the dog (every day at 7:30 AM)", "Feed the dog (every day at 8 AM)");
    google.doc.cut("Feed the dog (every day at 7:30 AM)");
    await look();
    expect((await guide()).tasks).toEqual([{ id, title: "Feed the dog", when: "daily", time: "08:00" }]);
    expect((await guide()).done).toHaveLength(1);
  });

  it("when both changed, tasks from both stay, and a box both changed keeps the phone's words", async () => {
    await boot(GOOGLE);
    await post("/app/guide/edit", { contacts: "Avery", notes: "One scoop." });
    await add();
    await add({ title: "Walk" });
    await save();
    google.doc.type("Avery", "Typed in the Doc");
    google.doc.type("One scoop.", "Typed in the Doc too");
    google.doc.type("Walk (every day at 7:30 AM)", "Trash out (Thursday)");
    await post("/app/guide/edit", { contacts: "Avery\nTyped on the phone", notes: "One scoop." });
    const walk = (await guide()).tasks.find((t: any) => t.title === "Walk");
    await post("/app/guide/delete/commit", { id: walk.id });
    await add({ title: "Post", time: "" });
    await look();
    const g = await guide();
    expect([g.contacts, g.notes]).toEqual(["Avery\nTyped on the phone", "One scoop.\nTyped in the Doc too"]);
    expect(g.tasks.map((t: any) => t.title)).toEqual(["Post", "Feed the dog", "Trash out"]);
    expect(google.doc.read()).toContain("NORMAL_TEXT Typed on the phone");
    expect(google.doc.read().filter((l) => l.startsWith("* "))).toHaveLength(3);
  });

  it("what is typed between the look and the write is not lost", async () => {
    await boot(GOOGLE);
    await post("/app/guide/edit", { contacts: "Avery", notes: "" });
    await save();
    await add();
    google.doc.beforeWrite = () => {
      google.doc.beforeWrite = null;
      google.doc.type("Avery", "Vet");
    };
    await look();
    expect(google.doc.batches).toBe(1);
    await look();
    expect((await guide()).contacts).toBe("Avery\nVet");
    expect(google.doc.read()).toEqual(expect.arrayContaining(["NORMAL_TEXT Vet", "* NORMAL_TEXT Feed the dog (every day at 7:30 AM)"]));
  });

  it("an emptied Doc is filled again; one without its title, or with too much in it, changes nothing and says so", async () => {
    await boot(GOOGLE);
    await post("/app/guide/edit", { contacts: "Avery", notes: "One scoop." });
    await save();
    google.doc.set("");
    await look();
    expect([(await guide()).contacts, google.doc.read().includes("NORMAL_TEXT Avery")]).toEqual(["Avery", true]);
    google.doc.cut(DOC_TITLE);
    await look();
    expect((await get("/app/guide/doc")).html).toContain("make its first line");
    google.doc.set(`${DOC_TITLE}\n${"x".repeat(12_001)}`);
    const { batches } = google.doc;
    await look();
    expect((await get("/app/guide/doc")).html).toContain("holds more than Mantel can show");
    expect([(await guide()).notes, google.doc.batches]).toEqual(["One scoop.", batches]);
  });

  it("leaves a picture of the Wi-Fi code where it is, and all under it", async () => {
    await boot(GOOGLE);
    await post("/app/guide/edit", { contacts: "Avery", notes: "" });
    await post("/app/guide/wifi/save", { ssid: "Example Guest", key: SECRET });
    await save();
    google.doc.type("Go to House on Mantel in the kitchen and scan the QR code.", "[code]");
    google.doc.picture = "[code]";
    await add();
    await look();
    expect(google.doc.batches).toBe(2);
    expect(google.doc.read().slice(-4)).toEqual(["* NORMAL_TEXT Feed the dog (every day at 7:30 AM)", "HEADING_1 Guest Wi-Fi QR code", "NORMAL_TEXT Go to House on Mantel in the kitchen and scan the QR code.", "NORMAL_TEXT [code]"]);
    expect((await guide()).notes).toBe("");
  });

  it("puts the new Wi-Fi line in place of the two it wrote before, and keeps what was typed after one", async () => {
    await boot(GOOGLE);
    await post("/app/guide/wifi/save", { ssid: "Example Guest", key: SECRET });
    await save();
    const line = "Go to House on Mantel in the kitchen and scan the QR code.";
    google.doc.type(line, "Paste a picture of the Wi-Fi code here.");
    google.doc.type(line, "Scan the code on Mantel in the kitchen.");
    google.doc.cut(line);
    await add();
    await look();
    expect(google.doc.read().slice(-2)).toEqual(["HEADING_1 Guest Wi-Fi QR code", `NORMAL_TEXT ${line}`]);
    // With no guest Wi-Fi there is no code to send anybody to.
    await post("/app/guide/wifi/remove/commit", {});
    await look();
    expect(google.doc.read().slice(-2)).toEqual(["HEADING_1 Guest Wi-Fi QR code", "NORMAL_TEXT No guest Wi-Fi yet. Add it in the phone app, in House guide."]);
    await post("/app/guide/wifi/save", { ssid: "Example Guest", key: SECRET });
    await look();
    google.doc.type(line, `${line} Or ask Avery.`);
    google.doc.cut(line);
    await add({ title: "Trash out" });
    await look();
    expect(google.doc.read().slice(-2)).toEqual(["HEADING_1 Guest Wi-Fi QR code", `NORMAL_TEXT ${line} Or ask Avery.`]);
  });

  it("looks again by itself, sooner after an outage, and not at all for what only a person can fix elsewhere", () => {
    expect([null, "doc_not_ours", "doc_too_long"].map((p) => docNextMs(p as any, 1))).toEqual([120_000, 120_000, 120_000]);
    expect([1, 2, 3, 4, 9].map((n) => docNextMs("unavailable", n)! / 60_000)).toEqual([1, 5, 15, 60, 60]);
    expect(["docs_off", "doc_not_shared", "doc_not_found", "google_signed_out"].map((p) => docNextMs(p as any, 1))).toEqual([null, null, null, null]);
  });

  it("makes a page of an empty guide, with no list", () => {
    const lines = docLines({ contacts: "", notes: "", tasks: [] }, false);
    expect(lines.filter((l) => l.kind === "heading").map((l) => l.text)).toEqual(["Contacts", "Instructions", "To do", "Guest Wi-Fi QR code"]);
    expect(JSON.stringify(docRequests(lines, 2))).not.toMatch(/deleteContentRange|createParagraphBullets/);
  });
});
