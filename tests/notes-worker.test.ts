/**
 * Notes from the phone (David's brief, 2026-12-22) through the real Worker code in workerd: /app/notes, TextsBox and the
 * wall's GET /app/texts, with a fake Cloudflare Access and a fake Skylight (its people only). Nothing real is reached.
 *
 * What matters: a note reaches the wall's list under the sender's name; "The wall has it" is never said before the
 * wall's own read returned that note, and a phone's read never counts as the wall's; a double tap is one note; a
 * refused note comes back with its words; only a signed-in person with a name can send; words are never logged.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const BASE = { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: "America/Los_Angeles", ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID };
const TEXTS = { TEXTS_MAILBOX: "wall@example.com", TEXTS_FORWARDER: "your.name@example.com", TEXTS_SENDERS: "" };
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

async function boot(over: Record<string, string> = TEXTS): Promise<void> {
  const sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  sky.categories = PEOPLE;
  logs = [];
  mf = start(built, { fake: sky, bindings: { ...BASE, ...over }, sessionClass: "TestSession", logs });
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
async function wall(who: Who = DISPLAY): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/app/texts`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken(who) } });
  return ((await res.json()) as any).notes;
}
async function named(over?: Record<string, string>): Promise<void> {
  await boot(over);
  expect((await post("/app/notes/name", { name: "Mom" })).location).toBe("/app/notes");
}

describe("writing a note", () => {
  it("asks who this phone is first, and a send without a name keeps nothing", async () => {
    await boot();
    const first = await get("/app/notes");
    expect(first.html).toContain("Who are you?");
    expect(first.html).not.toContain("<textarea");
    expect((await post("/app/notes/send", { text: "Hello" })).location).toBe("/app/notes");
    expect(await wall()).toEqual([]);
    expect((await post("/app/notes/name", { name: "Stranger" })).status).toBe(400);
  });

  it("goes to the wall under the sender's name, and says the wall has it only once the wall has read it", async () => {
    await named();
    const sent = await post("/app/notes/send", { text: "Home at 6,\r\nstart the oven" });
    expect(sent.status).toBe(303);
    expect(sent.location).toMatch(/^\/app\/notes\?sent=[0-9a-f-]{36}$/);
    const before = await get(sent.location!);
    expect(before.html).toContain("Waiting for the wall");
    expect(before.html).toContain('http-equiv="refresh"');
    // A phone reading the same list is not the wall.
    expect(await wall("sub-gran")).toHaveLength(1);
    expect((await get(sent.location!)).html).not.toContain("The wall has it");
    const [note] = await wall();
    expect(Object.keys(note).sort()).toEqual(["at", "from", "id", "text"]);
    expect(note).toMatchObject({ from: "Mom", text: "Home at 6,\nstart the oven" });
    // Read again, now that it is marked: the mark stays in the Worker.
    expect(Object.keys((await wall())[0]).sort()).toEqual(["at", "from", "id", "text"]);
    const after = await get(sent.location!);
    expect(after.html).toContain("The wall has it");
    expect(after.html).not.toContain('http-equiv="refresh"');
  });

  it("a wall that doesn't ask is said to have not picked it up, and the page stops reloading", async () => {
    await named();
    const { id } = await op("texts:send", [{ from: "Mom", text: "Anyone there?" }, Date.now() - 95_000]);
    const page = await get(`/app/notes?sent=${id}`);
    expect(page.html).toContain("the wall hasn't picked it up yet");
    expect(page.html).not.toContain('http-equiv="refresh"');
    expect((await get("/app/notes")).html).toContain("Not picked up by the wall yet");
    await wall();
    expect((await get("/app/notes")).html).not.toContain("Not picked up by the wall yet");
  });

  it("two taps at once are one note; the same words later, or from someone else, are another", async () => {
    await named();
    const [a, b] = await Promise.all([post("/app/notes/send", { text: "Dinner!" }), post("/app/notes/send", { text: "Dinner!" })]);
    expect(a.location).toBe(b.location);
    expect(await wall()).toHaveLength(1);
    const t = Date.now();
    expect((await op("texts:send", [{ from: "Gran", text: "Dinner!" }, t])).outcome).toBe("kept");
    expect((await op("texts:send", [{ from: "Mom", text: "Dinner!" }, t + 3 * 60_000])).outcome).toBe("kept");
  });
});

describe("what is refused", () => {
  it("empty and too long come back in words with the text still typed; the most allowed is kept, in any script", async () => {
    await named();
    expect((await post("/app/notes/send", { text: " \n " })).html).toContain("Write something first.");
    const long = await post("/app/notes/send", { text: "<b>" + "x".repeat(300) });
    expect(long.status).toBe(400);
    expect(long.html).toContain("&lt;b&gt;xxx");
    expect(long.html).toContain("Shorten it");
    expect(await wall()).toEqual([]);
    expect((await post("/app/notes/send", { text: "🍕".repeat(300) })).status).toBe(303);
    expect((await post("/app/notes/send", { text: "x".repeat(9000) })).status).toBe(413);
  });

  it("the day's cap covers phones and texts together, and says so", async () => {
    await named();
    for (let i = 0; i < 40; i++) await op("texts:add", [{ from: "Gran", text: `n${i}` }]);
    const r = await post("/app/notes/send", { text: "One more" });
    expect(r.status).toBe(409);
    expect(r.html).toContain("Try again tomorrow");
    expect(r.html).toContain("One more</textarea>");
  });

  it("another site's form, the display's token, and a Mantel without notes set up send nothing", async () => {
    await named();
    expect((await post("/app/notes/send", { text: "Hi" }, "sub-mom", "https://evil.example")).status).toBe(403);
    expect((await post("/app/notes/send", { text: "Hi" }, DISPLAY)).status).toBe(403);
    expect((await get("/app/notes", DISPLAY)).status).toBe(403);
    expect(await wall()).toEqual([]);
    expect((await get("/app/family")).html).toContain("Write a note");
    await mf!.dispose();
    await boot({});
    expect((await get("/app/notes")).html).toContain("not set up yet");
    expect((await get("/app/family")).html).not.toContain("Write a note");
  });

  it("words are escaped on the page and never logged, nor is the name", async () => {
    await named();
    await post("/app/notes/send", { text: "<script>alert(1)</script> secret" });
    const { html } = await get("/app/notes");
    expect(html).toContain("&lt;script&gt;alert(1)");
    expect(html).not.toContain("<script>alert");
    const all = logs.join("\n");
    expect(all).toContain('"mantel":"notes-write"');
    expect(all).not.toContain("secret");
    expect(all).not.toContain("Mom");
  });
});
