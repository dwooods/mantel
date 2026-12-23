/**
 * Family trivia through the real Worker code in workerd: FamilyRoom's trivia methods, the /app/trivia phone page,
 * GET /app/room?parts=trivia and the wall's POST /app/room/trivia, with a fake Cloudflare Access and a fake Skylight
 * (its people only). Nothing real is read or written. Time is passed in to the room's methods where it matters.
 *
 * What matters: only the display runs the game and only a signed-in person answers; the right answer is never read
 * while its question is open; two phones answering at once both count, a phone tapping twice counts once; an answer
 * for another question is refused; a finished game counts its winner once; names and questions are escaped.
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
    { id: "34", type: "category", attributes: { label: "Jo O'Neil", color: "#a06f30", linked_to_profile: true } },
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

/** A wall button: the display's token, JSON. */
async function wall(body: Record<string, unknown> | string, who: Who = DISPLAY): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/app/room/trivia`, {
    method: "POST",
    headers: { "Cf-Access-Jwt-Assertion": await accessToken(who), "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { ...((await res.json()) as any), http: res.status };
}
async function read(who: Who = DISPLAY): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/app/room?parts=trivia`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken(who) } });
  const body = (await res.json()) as any;
  return { ...body.trivia, http: res.status, polls: body.polls };
}

/** Three phones named, a game in the lobby with Mom and Gran joined from their phones. */
async function lobby(): Promise<void> {
  await boot();
  await post("/app/trivia/name", { name: "Mom" }, "sub-mom");
  await post("/app/trivia/name", { name: "Gran" }, "sub-gran");
  await post("/app/polls/name", { name: "Alex" }, "sub-alex");
  expect((await wall({ action: "new", cat: "mix", count: 10 })).status).toBe("ok");
  expect((await post("/app/trivia/join", {}, "sub-mom")).location).toBe("/app/trivia");
  expect((await post("/app/trivia/join", {}, "sub-gran")).location).toBe("/app/trivia");
}

describe("who runs the game", () => {
  it("only the display's token works the wall's buttons; a phone is refused", async () => {
    await boot();
    expect((await wall({ action: "new", cat: "mix", count: 10 }, "sub-mom")).http).toBe(403);
    expect((await read()).game).toBeNull();
    expect((await wall({ action: "new", cat: "politics", count: 10 })).status).toBe("bad_input");
    expect((await wall({ action: "new", cat: "mix", count: 15 })).status).toBe("bad_input");
    expect((await wall("nope")).http).toBe(400);
    expect((await wall({ action: "new", cat: "mix", count: 10 })).trivia.game.phase).toBe("lobby");
  });

  it("only a signed-in person plays from the phone; the display's token gets no page", async () => {
    await boot();
    expect((await get("/app/trivia", DISPLAY)).status).toBe(403);
    expect((await post("/app/trivia/join", {}, DISPLAY)).status).toBe(403);
    expect((await post("/app/trivia/join", {}, "sub-mom", "https://evil.example")).status).toBe(403);
  });

  it("the name is the one picked for Polls, from Skylight's people only, and shown escaped", async () => {
    await boot();
    expect((await get("/app/trivia", "sub-kid")).html).toContain("Who are you?");
    expect((await post("/app/trivia/name", { name: "Mallory" }, "sub-kid")).status).toBe(400);
    await post("/app/polls/name", { name: "jo o'neil" }, "sub-kid");
    const page = await get("/app/trivia", "sub-kid");
    expect(page.html).toContain("You are Jo O&#39;Neil");
    expect(page.html).not.toContain("Jo O'Neil");
    // It follows the game in place; the timed reload is only for a phone with scripts off.
    expect(page.html).toContain('<noscript><meta http-equiv="refresh" content="10"></noscript>');
    expect(page.html).toContain('<main data-refresh="10">');
    expect(page.html).toContain('<script src="/app/follow.js" defer></script>');
    const js = await mf!.dispatchFetch(`${ORIGIN}/app/follow.js`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken("sub-kid") } });
    expect([js.status, js.headers.get("Content-Type")]).toEqual([200, "text/javascript; charset=utf-8"]);
    const still = await get("/app/polls", "sub-kid");
    expect(still.html).toContain("<main>");
    expect(still.html).not.toContain("follow.js");
  });
});

describe("playing", () => {
  it("Start needs a player; a new game is refused while one is being played", async () => {
    await boot();
    await wall({ action: "new", cat: "mix", count: 10 });
    expect((await wall({ action: "start" })).status).toBe("no_players");
    await lobby();
    expect((await wall({ action: "start" })).status).toBe("ok");
    expect((await wall({ action: "new", cat: "mix", count: 10 })).status).toBe("busy");
    expect((await wall({ action: "end" })).status).toBe("ok");
    expect((await read()).game).toBeNull();
  });

  it("Family shows trivia only while a game is on: a phone can't start one (David, 2026-12-23)", async () => {
    await boot();
    expect((await get("/app/family")).html).not.toContain("Trivia");
    await wall({ action: "new", cat: "mix", count: 10 });
    expect((await get("/app/family")).html).toContain('<a class="item" href="/app/trivia">');
  });

  it("the right answer is never read while the question is open, by the wall or a phone", async () => {
    await lobby();
    await wall({ action: "start" });
    const r = await read();
    expect(r.game.phase).toBe("question");
    expect(r.game.right).toBeNull();
    expect(r.game.answers).toHaveLength(4);
    expect(JSON.stringify(r)).not.toMatch(/"k"|"qs"/);
    const phone = await get("/app/trivia", "sub-mom");
    expect((phone.html.match(/action="\/app\/trivia\/answer"/g) ?? []).length).toBe(4);
    expect(phone.html).not.toContain("Answer:");
  });

  it("two phones answering at once both count, one phone tapping twice counts once, and the last answer reveals", async () => {
    await lobby();
    await wall({ action: "start" });
    const now = Date.now();
    const out = await op("room:many", [["triviaAnswer", ["sub-mom", 0, 1, now + 50]], ["triviaAnswer", ["sub-mom", 0, 2, now + 50]], ["triviaAnswer", ["sub-gran", 0, 3, now + 60]]]);
    expect(out.filter((o: string) => o === "ok")).toHaveLength(2);
    expect(out).toContain("already");
    const r = await read();
    expect(r.game.phase).toBe("reveal");
    expect(r.game.right).not.toBeNull();
    const mom = r.game.players.find((p: any) => p.name === "Mom");
    expect([1, 2]).toContain(mom.picked);
    expect(r.game.players.find((p: any) => p.name === "Gran").picked).toBe(3);
  });

  it("an answer for another question, or after the bell, is refused; a phone's form answers through a 303", async () => {
    await lobby();
    await wall({ action: "start" });
    const wrong = await post("/app/trivia/answer", { q: "1", k: "0" }, "sub-mom");
    expect(wrong.location).toBe("/app/trivia?m=not_now");
    expect((await post("/app/trivia/answer", { q: "0", k: "9" }, "sub-mom")).location).toBe("/app/trivia?m=bad_input");
    expect((await post("/app/trivia/answer", { q: "0", k: "2" }, "sub-mom")).location).toBe("/app/trivia");
    expect((await read()).game.players.find((p: any) => p.name === "Mom").answered).toBe(true);
    // A late phone (Alex never joined) joins by answering.
    expect((await post("/app/trivia/answer", { q: "0", k: "1" }, "sub-alex")).location).toBe("/app/trivia");
    expect((await read()).game.players.map((p: any) => p.name).sort()).toEqual(["Alex", "Gran", "Mom"]);
    // After the bell (the room is told a time 60 s on): refused.
    expect(await op("room:triviaAnswer", ["sub-gran", 0, 1, Date.now() + 60_000])).toBe("not_now");
  });

  it("a finished game counts its winners once on the wins board, however often it is read", async () => {
    await lobby();
    await post("/app/polls/name", { name: "Jo O'Neil" }, "sub-kid");
    await post("/app/trivia/join", {}, "sub-alex");
    await post("/app/trivia/join", {}, "sub-kid");
    await wall({ action: "start" });
    const t = Date.now();
    const of = (await op("room:trivia", [t])).game.of;
    // Four people, four different answers to every question: exactly one is right each time, so someone wins.
    const subs = ["sub-mom", "sub-gran", "sub-alex", "sub-kid"];
    for (let i = 0; i < of; i++) {
      const at = t + i * 8000 + 100;
      const out = await op("room:many", subs.map((sub, k) => ["triviaAnswer", [sub, i, k, at]]));
      expect(out).toEqual(["ok", "ok", "ok", "ok"]);
      const v = await op("room:trivia", [at + 1]);
      expect(v.game.phase).toBe("reveal");
      expect(v.game.players.filter((p: any) => p.gained > 0)).toHaveLength(1);
    }
    const end = await op("room:trivia", [t + of * 8000 + 1000]);
    expect(end.game.phase).toBe("done");
    expect(end.game.winners.length).toBeGreaterThan(0);
    for (let n = 0; n < 3; n++) await op("room:trivia", [t + of * 8000 + 2000 + n]);
    const again = await op("room:trivia", [t + of * 8000 + 5000]);
    expect(again.wins.map((w: any) => w.name).sort()).toEqual([...end.game.winners].sort());
    expect(again.wins.every((w: any) => w.wins === 1)).toBe(true);
    // The finished game goes after its keep; the wins stay.
    const later = await op("room:trivia", [t + of * 8000 + 11 * 60_000]);
    expect(later.game).toBeNull();
    expect(later.wins).toEqual(again.wins);
  });
});

describe("extra questions from the optional bucket", () => {
  const extra = Array.from({ length: 3000 }, (_, i) => ({ id: `xs${String(i).padStart(5, "0")}`, c: "science", q: `Extra science question ${i}?`, r: `Right ${i}`, w: [`A ${i}`, `B ${i}`, `C ${i}`] }));

  async function bootWithBucket(files: Record<string, unknown> | null): Promise<void> {
    const sky = new FakeSkylight();
    sky.accessKeys = { keys: [keys.jwk] };
    sky.categories = PEOPLE;
    logs = [];
    mf = start(built, { fake: sky, bindings: BASE, sessionClass: "TestSession", logs, r2Buckets: ["TRIVIA_EXTRA"] });
    await op("seed", [sky.credential(60 * 60 * 1000)]);
    if (files) {
      const bucket = await mf.getR2Bucket("TRIVIA_EXTRA");
      for (const [key, v] of Object.entries(files)) await bucket.put(key, typeof v === "string" ? v : JSON.stringify(v));
    }
  }

  it("a game in a category the bucket has uses its questions and sends its credit line; the credit goes with the game", async () => {
    await bootWithBucket({ "trivia/index.json": { v: 1, credit: "Extra set <i>B</i>, CC BY-SA 4.0", chunks: { science: 1 } }, "trivia/science-0.json": extra });
    expect((await wall({ action: "new", cat: "science", count: 10 })).status).toBe("ok");
    const r = await read();
    expect(r.credit).toBe("Extra set <i>B</i>, CC BY-SA 4.0");
    expect((await wall({ action: "end" })).status).toBe("ok");
    expect((await read()).credit).toBeUndefined();
  });

  it("an empty or broken bucket changes nothing: the game starts from the built-in bank with no extra credit", async () => {
    await bootWithBucket({ "trivia/index.json": "{broken" });
    expect((await wall({ action: "new", cat: "science", count: 10 })).status).toBe("ok");
    const r = await read();
    expect(r.game.of).toBe(10);
    expect(r.credit).toBeUndefined();
  });

  it("a category the bucket lacks uses the built-in bank only", async () => {
    await bootWithBucket({ "trivia/index.json": { v: 1, credit: "Extra set", chunks: { science: 1 } }, "trivia/science-0.json": extra });
    expect((await wall({ action: "new", cat: "history", count: 10 })).status).toBe("ok");
    expect((await read()).credit).toBeUndefined();
  });
});
