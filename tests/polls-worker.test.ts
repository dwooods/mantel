/**
 * Family polls (2026-12-12) through the real Worker code in workerd: FamilyRoom, the /app/polls pages and GET /app/room,
 * with a fake Cloudflare Access and a fake Skylight (its people only). Nothing real is read or written.
 *
 * What matters: one vote per person, even when two phones tap at once; a vote can be changed until the poll closes;
 * "when everyone has voted" closes on the last vote; a tie names every winner; only a signed-in person who picked a
 * Skylight name can vote; the display's token reads but never writes; family text is escaped.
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
/** A vote tapped at the wall: the display's token, JSON. */
async function wallVote(body: Record<string, unknown> | string, who: Who = DISPLAY): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/app/room/vote`, {
    method: "POST",
    headers: { "Cf-Access-Jwt-Assertion": await accessToken(who), "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { ...((await res.json()) as any), http: res.status };
}
async function room(who: Who = DISPLAY): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/app/room?parts=polls`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken(who) } });
  return { ...((await res.json()) as any), http: res.status };
}

/** Name three phones and add one poll as Mom. Returns its id. */
async function setUp(close = "tomorrow", choices = ["Tacos", "Pizza", "Curry"]): Promise<string> {
  await boot();
  await post("/app/polls/name", { name: "Mom" }, "sub-mom");
  await post("/app/polls/name", { name: "Gran" }, "sub-gran");
  await post("/app/polls/name", { name: "alex" }, "sub-alex");
  const r = await post("/app/polls/add", { question: "Dinner Friday?", choice: [...choices, "", "", ""].slice(0, 6), close }, "sub-mom");
  expect(r.status, r.html).toBe(303);
  expect(r.location).toBe("/app/polls?m=added");
  const { polls } = await room();
  return polls[0].id;
}

describe("who is who", () => {
  it("a first visit asks who you are, from Skylight's people only", async () => {
    await boot();
    const { status, html } = await get("/app/polls");
    expect(status).toBe(200);
    expect(html).toContain("Who are you?");
    for (const n of ["Mom", "Gran", "Alex"]) expect(html).toContain(`value="${n}"`);
    expect(html).not.toContain('value="Family"');
  });

  it("a name that is not one of Skylight's people is refused", async () => {
    await boot();
    const r = await post("/app/polls/name", { name: "Mallory" });
    expect(r.status).toBe(400);
    expect(await op("room:whoIs", ["sub-mom"])).toBeNull();
    // Family is a Skylight profile but not a person.
    expect((await post("/app/polls/name", { name: "Family" })).status).toBe(400);
  });
});

describe("voting at the wall (David, 2026-12-13: no vote on the phone; tap Vote, then your name; one each)", () => {
  it("one vote per person, by name: a second vote by the same name replaces the first", async () => {
    const id = await setUp();
    expect((await wallVote({ id, choice: 0, name: "Gran" })).status).toBe("ok");
    const r = await wallVote({ id, choice: 1, name: "Gran" });
    expect(r.status).toBe("ok");
    expect(r.poll.choices.map((c: any) => c.votes)).toEqual([0, 1, 0]);
    const [p] = (await room()).polls;
    expect(p.voted).toBe(1);
    expect(p.choices[1].who).toEqual(["Gran"]);
    expect(p.names).toEqual(["Mom", "Gran", "Alex"]);
  });

  it("two votes at the same moment both count, and one name tapped twice at once counts once", async () => {
    const id = await setUp();
    await Promise.all([wallVote({ id, choice: 0, name: "Gran" }), wallVote({ id, choice: 2, name: "Alex" })]);
    await op("room:many", [["wallVote", [id, 1, "Mom"]], ["wallVote", [id, 1, "Mom"]]]);
    const [p] = (await room()).polls;
    expect(p.voted).toBe(3);
    expect(p.choices.map((c: any) => c.who)).toEqual([["Gran"], ["Mom"], ["Alex"]]);
  });

  it("a phone votes as the person it picked, never as a name it sends, and the wall's route stays the display's", async () => {
    const id = await setUp();
    expect((await wallVote({ id, choice: 0, name: "Gran" }, "sub-gran")).http).toBe(403);
    expect((await room()).polls[0].voted).toBe(0);
    expect((await get("/app/polls", "sub-gran")).html.match(/action="\/app\/polls\/vote"/g)).toHaveLength(3);
    const r = await post("/app/polls/vote", { id, choice: "1", name: "Alex" }, "sub-gran");
    expect([r.status, r.location]).toEqual([303, `/app/polls?m=voted&d=${id}#p-${id}`]);
    const poll = (await room()).polls[0];
    expect(poll.choices.map((c: any) => c.who)).toEqual([[], ["Gran"], []]);
    // Gran's phone says which is Gran's and offers the others; Mom's offers all three.
    const mine = (await get(`/app/polls?m=voted&d=${id}`, "sub-gran")).html;
    expect(mine).toContain("✓ Your vote");
    expect(mine.match(/>Vote<\/button>/g)).toHaveLength(2);
    expect(mine.match(/Vote saved\./g)).toHaveLength(1);
    expect((await get("/app/polls", "sub-mom")).html.match(/>Vote<\/button>/g)).toHaveLength(3);
  });

  it("the phone and the wall share one vote a person: the later one counts, and the last person's closes the poll", async () => {
    const id = await setUp();
    await wallVote({ id, choice: 0, name: "Gran" });
    await post("/app/polls/vote", { id, choice: "2" }, "sub-gran");
    expect((await room()).polls[0].choices.map((c: any) => c.votes)).toEqual([0, 0, 1]);
    await Promise.all([post("/app/polls/vote", { id, choice: "2" }, "sub-mom"), post("/app/polls/vote", { id, choice: "2" }, "sub-mom"), wallVote({ id, choice: 1, name: "Alex" })]);
    const done = (await room()).polls[0];
    expect([done.open, done.voted, done.winners]).toEqual([false, 3, [2]]);
    expect((await post("/app/polls/vote", { id, choice: "0" }, "sub-mom")).location).toBe(`/app/polls?m=closed&d=${id}#p-${id}`);
    const page = (await get("/app/polls", "sub-mom")).html;
    expect(page).not.toContain("/app/polls/vote");
    expect((await room()).polls[0].choices.map((c: any) => c.votes)).toEqual([0, 1, 2]);
  });

  it("no vote from a phone with no name, from the display, from another site, for no choice, or by someone not asked", async () => {
    const id = await setUp();
    expect((await post("/app/polls/vote", { id, choice: "0" }, "sub-new")).location).toBe("/app/polls?m=no_name");
    expect((await post("/app/polls/vote", { id, choice: "0" }, DISPLAY)).status).toBe(403);
    expect((await post("/app/polls/vote", { id, choice: "0" }, "sub-gran", "https://evil.example")).status).toBe(403);
    for (const choice of ["", "3", "-1", "1.5", "01"]) expect((await post("/app/polls/vote", { id, choice }, "sub-gran")).location, choice).toMatch(/m=bad_input/);
    expect((await post("/app/polls/vote", { id: "gone", choice: "0" }, "sub-gran")).location).toBe("/app/polls?m=not_found");
    await op("room:setName", ["sub-new", "Cousin"]);
    expect((await post("/app/polls/vote", { id, choice: "0" }, "sub-new")).location).toBe(`/app/polls?m=not_asked&d=${id}#p-${id}`);
    const page = (await get("/app/polls", "sub-new")).html;
    expect(page).toContain("asked before you were on the calendar");
    expect(page).not.toContain("/app/polls/vote");
    expect((await room()).polls[0].voted).toBe(0);
  });

  it("a choice that is not on the poll, a name not on the calendar, or a bad body is refused", async () => {
    const id = await setUp();
    for (const choice of [3, -1, 1.5]) expect((await wallVote({ id, choice, name: "Gran" })).status).toBe("bad_input");
    for (const name of ["Family", "gran", "Stranger", 7]) expect((await wallVote({ id, choice: 0, name })).status).toBe("bad_input");
    expect((await wallVote("not json")).http).toBe(400);
    expect((await wallVote({ id, choice: 0, name: "x".repeat(400) })).http).toBe(400);
    expect((await wallVote({ id: "00000000-0000-4000-8000-000000000000", choice: 0, name: "Gran" })).status).toBe("not_found");
    expect((await room()).polls[0].voted).toBe(0);
  });

  it("the phone shows each choice's total and who voted", async () => {
    const id = await setUp();
    await wallVote({ id, choice: 1, name: "Gran" });
    await wallVote({ id, choice: 1, name: "Alex" });
    const page = await get("/app/polls", "sub-mom");
    expect(page.html).toContain('<span class="names">Alex, Gran</span>');
    expect(page.html).toContain("2 of 3 votes");
  });
});

describe("closing", () => {
  it("closes when everyone on the calendar has voted (the most votes is one per person), and a vote after that is refused", async () => {
    const id = await setUp();
    await wallVote({ id, choice: 0, name: "Mom" });
    await wallVote({ id, choice: 0, name: "Gran" });
    expect((await room()).polls[0].open).toBe(true);
    const last = await wallVote({ id, choice: 1, name: "Alex" });
    expect(last.poll.open).toBe(false);
    const [p] = (await room()).polls;
    expect(p.open).toBe(false);
    expect(p.of).toBe(3);
    expect(p.max).toBe(3);
    expect(p.winners).toEqual([0]);
    expect((await wallVote({ id, choice: 1, name: "Mom" })).status).toBe("closed");
  });

  it("the add form no longer offers 'when everyone has voted'; an old poll saved that way closes after eight days", async () => {
    await boot();
    await post("/app/polls/name", { name: "Mom" }, "sub-mom");
    expect((await get("/app/polls/new", "sub-mom")).html).not.toContain("When everyone has voted");
    expect((await post("/app/polls/add", { question: "Q", choice: ["A", "B"], close: "all" }, "sub-mom")).status).toBe(400);
    const t0 = Date.now();
    const added = await op("room:addPoll", ["sub-mom", { question: "Q", choices: ["A", "B"], closesAt: t0 + 60_000, of: ["Mom"] }, t0]);
    await op("room:legacyOpenEnded", [added.id]);
    expect((await op("room:polls", [t0 + 8 * 86400_000 - 1]))[0].closedAt).toBeNull();
    expect((await op("room:polls", [t0 + 8 * 86400_000]))[0].closedAt).toBe(t0 + 8 * 86400_000);
  });

  it("a poll closes by itself at its time", async () => {
    await boot();
    await post("/app/polls/name", { name: "Mom" }, "sub-mom");
    const t0 = Date.now();
    const added = await op("room:addPoll", ["sub-mom", { question: "Q", choices: ["A", "B"], closesAt: t0 + 60_000, of: ["Mom"] }, t0]);
    expect(added.outcome).toBe("ok");
    expect((await op("room:polls", [t0 + 59_000]))[0].closedAt).toBeNull();
    expect((await op("room:polls", [t0 + 60_000]))[0].closedAt).toBe(t0 + 60_000);
    expect((await op("room:wallVote", [added.id, 0, "Mom", t0 + 61_000])).outcome).toBe("closed");
  });

  it("a tie names every winner; Close Now works for anyone", async () => {
    const id = await setUp();
    await wallVote({ id, choice: 0, name: "Mom" });
    await wallVote({ id, choice: 2, name: "Gran" });
    expect((await post("/app/polls/close", { id }, "sub-alex")).location).toBe("/app/polls?m=closed_now");
    const [p] = (await room()).polls;
    expect(p.winners).toEqual([0, 2]);
    expect((await get("/app/polls", "sub-alex")).html).toContain("Tie: Tacos and Curry");
  });

  it("closed polls are forgotten after three days", async () => {
    await boot();
    await post("/app/polls/name", { name: "Mom" }, "sub-mom");
    const t0 = Date.now();
    const { id } = await op("room:addPoll", ["sub-mom", { question: "Q", choices: ["A", "B"], closesAt: t0 + 1000, of: ["Mom"] }, t0]);
    expect((await op("room:polls", [t0 + 1000 + 3 * 86400_000 - 1])).map((p: any) => p.id)).toEqual([id]);
    expect(await op("room:polls", [t0 + 1000 + 3 * 86400_000])).toEqual([]);
  });
});

describe("adding and deleting", () => {
  it("refuses a missing question, one choice, repeated choices and too-long text, keeping what was typed", async () => {
    await boot();
    await post("/app/polls/name", { name: "Mom" });
    const one = await post("/app/polls/add", { question: "Movie night?", choice: ["Up", ""], close: "tomorrow" });
    expect(one.status).toBe(400);
    expect(one.html).toContain("Give two to six different choices");
    expect(one.html).toContain('value="Movie night?"');
    expect((await post("/app/polls/add", { question: "Q", choice: ["Up", "up"], close: "tomorrow" })).status).toBe(400);
    expect((await post("/app/polls/add", { question: "x".repeat(81), choice: ["A", "B"], close: "tomorrow" })).html).toContain("Type a question");
    expect((await post("/app/polls/add", { question: "Q", choice: ["A", "y".repeat(41)], close: "tomorrow" })).status).toBe(400);
    expect((await post("/app/polls/add", { question: "Q", choice: ["A", "B"], close: "never" })).status).toBe(400);
    expect((await room()).polls).toEqual([]);
  });

  it("at most five open polls", async () => {
    await boot();
    await post("/app/polls/name", { name: "Mom" });
    for (let i = 0; i < 5; i++) expect((await post("/app/polls/add", { question: `Q${i}`, choice: ["A", "B"], close: "tomorrow" })).status).toBe(303);
    const sixth = await post("/app/polls/add", { question: "Q5", choice: ["A", "B"], close: "tomorrow" });
    expect(sixth.status).toBe(409);
    expect((await room()).polls).toHaveLength(5);
  });

  it("at most twenty kept: the oldest closed poll goes first", async () => {
    await boot();
    await post("/app/polls/name", { name: "Mom" });
    const t0 = Date.now();
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) {
      const { id } = await op("room:addPoll", ["sub-mom", { question: `Q${i}`, choices: ["A", "B"], closesAt: t0 + 3600_000, of: ["Mom"] }, t0 + i]);
      ids.push(id);
      await op("room:closePoll", ["sub-mom", id, t0 + i]);
    }
    const kept = (await op("room:polls", [t0 + 100])).map((p: any) => p.id);
    expect(kept).toHaveLength(20);
    expect(kept).not.toContain(ids[0]);
    expect(kept).toContain(ids[20]);
  });

  it("delete asks first, then removes it from the wall's read", async () => {
    const id = await setUp();
    const ask = await post("/app/polls/delete", { id }, "sub-gran");
    expect(ask.status).toBe(200);
    expect(ask.html).toContain("Delete this poll?");
    expect(ask.html).toContain('class="btn main danger">Delete</button>');
    expect((await room()).polls).toHaveLength(1);
    expect((await post("/app/polls/delete/commit", { id }, "sub-gran")).location).toBe("/app/polls?m=deleted");
    expect((await room()).polls).toEqual([]);
  });
});

describe("rules", () => {
  it("the display's token reads the room but cannot use the phone pages", async () => {
    const id = await setUp();
    const r = await room(DISPLAY);
    expect(r.http).toBe(200);
    expect(r.status).toBe("ok");
    expect(r.polls[0].question).toBe("Dinner Friday?");
    expect((await post("/app/polls/vote", { id, choice: "0" }, DISPLAY)).status).toBe(403);
    expect((await get("/app/polls", DISPLAY)).status).toBe(403);
    expect((await room()).polls[0].voted).toBe(0);
  });

  it("a POST from another origin is refused", async () => {
    const id = await setUp();
    expect((await post("/app/polls/vote", { id, choice: "0" }, "sub-gran", "https://evil.example")).status).toBe(403);
    expect((await room()).polls[0].voted).toBe(0);
  });

  it("family text is escaped on the phone, and hidden characters are dropped", async () => {
    await boot();
    await post("/app/polls/name", { name: "Mom" });
    await post("/app/polls/add", { question: "<img src=x onerror=alert(1)>?‮", choice: ["<b>A</b>", "B & C"], close: "tomorrow" });
    const { html } = await get("/app/polls");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;?");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;b&gt;A&lt;/b&gt;");
    expect((await room()).polls[0].question).not.toContain("‮");
  });

  it("log lines carry the action and outcome, never the question or a choice", async () => {
    await setUp();
    const all = logs.join("\n");
    expect(all).toContain('"polls-write"');
    expect(all).not.toContain("Dinner Friday");
    expect(all).not.toContain("Tacos");
  });
});
