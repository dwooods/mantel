/**
 * The house guide (2026-12-26) through the real Worker code in workerd: FamilyRoom, the /app/guide pages,
 * GET /app/room?parts=guide and GET /app/room/wifi, with a fake Cloudflare Access. Nothing real is read or written, and
 * the network here is made up.
 *
 * What matters: the guest Wi-Fi's password reaches the display's token and nothing else (no page, no phone, no log, no
 * other route); an item for one day is gone the day after; a babysitter ends the next morning and a
 * house-sitter after their last day, by themselves; only a signed-in person changes anything; family text is
 * escaped and never logged; a mistake keeps what was typed.
 */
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

async function boot(): Promise<void> {
  const sky = new FakeSkylight();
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
/** What Mantel reads. */
async function room(path = "/app/room?parts=guide", who: Who = DISPLAY): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken(who) } });
  return { ...((await res.json()) as any), http: res.status };
}
const day = (n: number): string => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: BASE.SKYLIGHT_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
};
const add = (over: Record<string, string | string[]> = {}, who: Who = "sub-mom") => post("/app/guide/add", { title: "Feed the dog", icon: "dog", text: "One scoop.\nPantry.", who: ["babysitter", "housesitter"], when: "daily", date: "", time: "07:30", ...over }, who);
const BOTH = ["babysitter", "housesitter"];
const SECRET = "made;up:pass,word\\1";

describe("items", () => {
  it("adds each kind; Mantel reads them in order, with only the fields that belong to when", async () => {
    await boot();
    await add({ title: "Call the vet", icon: "phone", when: "any", time: "09:00", day: ["1"], date: day(3) });
    await add({ title: "Package", icon: "package", when: "once", date: day(2), time: "" });
    await add({ title: "Trash out", icon: "trash", who: "housesitter", when: "weekly", day: ["4", "1", "4"], text: "" });
    const r = await add();
    expect(r.status, r.html).toBe(303);
    expect(r.location).toBe("/app/guide?m=added");
    const { http, status, guide } = await room();
    expect([http, status, guide.babysitter, guide.housesitter, guide.guest, guide.wifi]).toEqual([200, "ok", null, null, false, false]);
    expect(guide.items.map(({ id: _id, ...i }: any) => i)).toEqual([
      { title: "Feed the dog", icon: "dog", text: "One scoop.\nPantry.", who: BOTH, when: "daily", time: "07:30" },
      { title: "Trash out", icon: "trash", text: "", who: ["housesitter"], when: "weekly", days: [1, 4], time: "07:30" },
      { title: "Package", icon: "package", text: "One scoop.\nPantry.", who: BOTH, when: "once", date: day(2) },
      { title: "Call the vet", icon: "phone", text: "One scoop.\nPantry.", who: BOTH, when: "any" },
    ]);
    const { html } = await get("/app/guide");
    expect(html).toContain("Every day, 7:30 AM");
    expect(html).toContain("Mon and Thu, 7:30 AM \u00b7 House-sitter only");
  });

  it("an item for one day stays through its day and is gone the day after", async () => {
    await boot();
    await add({ when: "once", date: day(0) });
    expect((await room()).guide.items).toHaveLength(1);
    expect((await op("room:guide", [`${day(0)}T23:59`])).items).toHaveLength(1);
    expect((await op("room:guide", [`${day(1)}T00:00`])).items).toHaveLength(0);
  });

  it("refuses what can't be saved and keeps what was typed", async () => {
    await boot();
    for (const [over, words] of [
      [{ title: " " }, "Type a title"],
      [{ title: "x".repeat(41) }, "Type a title"],
      [{ text: "x".repeat(501) }, "Keep the instructions"],
      [{ text: "a\n".repeat(13) + "b" }, "Keep the instructions"],
      [{ who: [] }, "Pick who needs it"],
      [{ who: "guest" }, "Pick who needs it"],
      [{ when: "weekly" }, "at least one day"],
      [{ when: "weekly", day: ["7"] }, "at least one day"],
      [{ when: "once", date: day(-1) }, "Pick a date"],
      [{ when: "once", date: "" }, "Pick a date"],
      [{ time: "25:00" }, "Pick a time"],
      [{ icon: "nope" }, "Pick an icon"],
      [{ when: "nope" }, "Pick an icon"],
    ] as [Record<string, string | string[]>, string][]) {
      const r = await add({ title: "Keep me", ...over });
      expect(r.status, words).toBe(400);
      expect(r.html).toContain(words);
      if (!("title" in over)) expect(r.html).toContain('value="Keep me"');
    }
    expect((await room()).guide.items).toHaveLength(0);
  });

  it("stops at twenty", async () => {
    await boot();
    for (let i = 0; i < 20; i++) expect((await add({ title: `Thing ${i}` })).location).toBe("/app/guide?m=added");
    expect((await add()).location).toBe("/app/guide?m=too_many");
    expect((await room()).guide.items).toHaveLength(20);
    expect((await get("/app/guide")).html).not.toContain("/app/guide/add");
  });

  it("changes one in place, clearing what is left out; deletes only after asking", async () => {
    await boot();
    await add();
    const { id } = (await room()).guide.items[0];
    const form = await get(`/app/guide/change?id=${id}`);
    expect(form.html).toContain('value="07:30"');
    expect(form.html).toContain(">\nOne scoop.\nPantry.</textarea>");
    expect((await post("/app/guide/save", { id, title: "Feed both dogs", icon: "dog", text: "", who: "babysitter", when: "any", time: "07:30" })).location).toBe("/app/guide?m=saved");
    expect((await room()).guide.items).toEqual([{ id, title: "Feed both dogs", icon: "dog", text: "", who: ["babysitter"], when: "any" }]);
    const ask = await post("/app/guide/delete", { id });
    expect(ask.html).toContain("can't be undone");
    expect((await room()).guide.items).toHaveLength(1);
    expect((await post("/app/guide/delete/commit", { id })).location).toBe("/app/guide?m=deleted");
    expect((await room()).guide.items).toHaveLength(0);
    expect((await post("/app/guide/save", { id, title: "x", icon: "dog", text: "", who: "babysitter", when: "any" })).location).toBe("/app/guide?m=not_found");
  });
});

describe("who is here", () => {
  const here = async () => { const { babysitter, housesitter, guest } = (await room()).guide; return { babysitter, housesitter, guest }; };

  it("Babysitter is one tap each way, says so on Family, and refuses anything else", async () => {
    await boot();
    expect((await get("/app/guide")).html).toMatch(/name="on" value="on"[^>]*aria-checked="false"/);
    await post("/app/guide/babysitter", { on: "on" });
    expect((await here()).babysitter).toMatch(/T06:00$/);
    expect((await get("/app/guide")).html).toMatch(/name="on" value="off"[^>]*aria-checked="true"/);
    expect((await get("/app/family")).html).toContain("Babysitter is on");
    await post("/app/guide/babysitter", { on: "maybe" });
    expect((await here()).babysitter).not.toBeNull();
    await post("/app/guide/babysitter", { on: "off" });
    expect((await here()).babysitter).toBeNull();
  });

  it("a babysitter ends at 6 the next morning, whichever side of midnight it was turned on", async () => {
    await boot();
    for (const [on, ends] of [["2026-12-31T18:00", "2027-01-01T06:00"], ["2027-01-01T00:30", "2027-01-01T06:00"], ["2027-01-01T04:00", "2027-01-02T06:00"]] as const) {
      await op("room:setBabysitter", [true, on]);
      expect((await op("room:guide", [ends.replace("06:00", "05:59")])).here.babysitter, on).toBe(ends);
      expect((await op("room:guide", [ends])).here.babysitter, on).toBeNull();
    }
  });

  it("a house-sitter lasts through the last day, and is gone the day after", async () => {
    await boot();
    expect((await post("/app/guide/stay/save", { from: day(1), to: day(3) })).location).toBe("/app/guide?m=stay");
    expect((await here()).housesitter).toEqual({ from: day(1), to: day(3) });
    expect((await get("/app/family")).html).not.toContain("House-sitter is on");
    expect((await op("room:guide", [`${day(3)}T23:59`])).here.housesitter).not.toBeNull();
    expect((await op("room:guide", [`${day(4)}T00:00`])).here.housesitter).toBeNull();
    await post("/app/guide/stay/save", { from: day(0), to: day(0) });
    expect((await get("/app/family")).html).toContain("House-sitter is on");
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

  it("a guest needs a network, and goes when the network does; the three don't undo each other", async () => {
    await boot();
    expect((await get("/app/guide")).html).not.toContain("/app/guide/guest");
    expect((await post("/app/guide/guest", { on: "on" })).location).toBe("/app/guide?m=no_wifi");
    const wifi = () => post("/app/guide/wifi/save", { ssid: "Example", key: "password1" });
    await wifi();
    await post("/app/guide/guest", { on: "on" });
    await post("/app/guide/stay/save", { from: day(0), to: day(1) });
    await post("/app/guide/babysitter", { on: "on" });
    expect(await here()).toEqual({ babysitter: expect.stringMatching(/T06:00$/), housesitter: { from: day(0), to: day(1) }, guest: true });
    expect((await get("/app/family")).html).toContain("Babysitter, House-sitter and Guest are on");
    await post("/app/guide/wifi/remove/commit", {});
    await wifi();
    expect((await here()).guest).toBe(false);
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
    const { id } = (await room()).guide.items[0];
    const tries: [string, Record<string, string>][] = [["/add", { title: "x", icon: "dog", who: "babysitter", when: "any" }], ["/save", { id, title: "x", icon: "dog", who: "babysitter", when: "any" }], ["/delete/commit", { id }], ["/babysitter", { on: "on" }], ["/guest", { on: "on" }], ["/stay/save", { from: day(0), to: day(1) }], ["/stay/off", {}], ["/wifi/save", { ssid: "Example", key: "password1" }], ["/wifi/remove/commit", {}]];
    for (const [p, f] of tries) {
      expect((await post(`/app/guide${p}`, f, DISPLAY)).status, p).toBe(403);
      expect((await post(`/app/guide${p}`, f, "sub-mom", "https://elsewhere.example")).status, p).toBe(403);
    }
    expect((await get("/app/guide", DISPLAY)).status).toBe(403);
    const { guide } = await room();
    expect([guide.babysitter, guide.housesitter, guide.guest, guide.wifi, guide.items.length, guide.items[0].title]).toEqual([null, null, false, false, 1, "Feed the dog"]);
  });

  it("escapes the words everywhere and keeps them out of the log", async () => {
    await boot();
    await add({ title: "<b>Dog</b>", text: "</textarea><script>1</script>" });
    const { id } = (await room()).guide.items[0];
    for (const html of [(await get("/app/guide")).html, (await get(`/app/guide/change?id=${id}`)).html, (await post("/app/guide/delete", { id })).html]) {
      expect(html).not.toContain("<b>Dog");
      expect(html).not.toContain("<script>1");
    }
    expect(logs.join()).toContain("guide-write");
    expect(logs.join()).not.toContain("Dog");
  });
});
