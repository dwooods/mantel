/**
 * Texts to the wall through the real Worker code in workerd: the email handler, TextsBox and GET /app/texts.
 * Emails are handed in through the test harness the way Email Routing would; nothing real is sent or read.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ENVELOPE_FROM, FORWARDER, MAILBOX, SENDERS, voiceEmail } from "./fixtures/voice-email";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const BASE = { SKYLIGHT_TIMEZONE: "America/Los_Angeles", ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID };
const TEXTS = { TEXTS_MAILBOX: MAILBOX, TEXTS_FORWARDER: FORWARDER, TEXTS_SENDERS: SENDERS };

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

type Who = "person" | "display" | "other-service";
async function accessToken(who: Who): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const claims = who === "person" ? { sub: "person-1" } : { sub: "", common_name: who === "display" ? DISPLAY_ID : "ffffffffffffffffffffffffffffffff.access" };
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...claims }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

function boot(texts: Record<string, string> = TEXTS): void {
  const sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  logs = [];
  mf = start(built, { fake: sky, bindings: { ...BASE, ...texts }, sessionClass: "TestSession", logs });
}

async function op(name: string, args: unknown[] = []): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: name, args }) });
  return ((await res.json()) as any).result;
}

const email = (raw = voiceEmail(), over: Partial<{ from: string; to: string }> = {}) => op("email", [{ from: ENVELOPE_FROM, to: MAILBOX, raw, ...over }]);

async function texts(who: Who | null = "display", method = "GET") {
  const headers: Record<string, string> = {};
  if (who) headers["Cf-Access-Jwt-Assertion"] = await accessToken(who);
  const res = await mf!.dispatchFetch(`${ORIGIN}/app/texts`, { method, headers });
  return { status: res.status, body: res.headers.get("Content-Type")?.includes("json") ? ((await res.json()) as any) : await res.text() };
}

describe("a text reaches the wall", () => {
  it("is kept and read back by the display with the listed name", async () => {
    boot();
    expect(await email()).toBe("kept");
    const { status, body } = await texts("display");
    expect(status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.notes).toHaveLength(1);
    expect(body.notes[0]).toMatchObject({ from: "Mom", text: "Home at 6, start the oven please" });
    expect(typeof body.notes[0].id).toBe("string");
  });

  it("logs the outcome code only: no words, name or number", async () => {
    boot();
    await email(voiceEmail({ words: "secret words here" }));
    await email(voiceEmail({ sender: "15555550177" }));
    const all = logs.join("\n");
    expect(all).toContain('"texts":"kept"');
    expect(all).toContain('"texts":"not_listed"');
    for (const s of ["secret words", "Mom", "5555550100", "5555550177", "555-0100", "your.name", "wall@"]) expect(all, s).not.toContain(s);
  });

  it("keeps every text of a burst that arrives together, newest first", async () => {
    boot();
    const raws = Array.from({ length: 6 }, (_, i) => ({ from: ENVELOPE_FROM, to: MAILBOX, raw: voiceEmail({ words: `note ${i}` }) }));
    expect(await op("emails", raws)).toEqual(Array(6).fill("kept"));
    const { body } = await texts("person");
    expect(body.notes).toHaveLength(6);
    const ats = body.notes.map((n: any) => n.at);
    expect([...ats].sort((a, b) => b - a)).toEqual(ats);
  });
});

describe("what is dropped or refused", () => {
  it("drops forged and unlisted mail without storing it", async () => {
    boot();
    expect(await email(voiceEmail(), { from: "stranger@example.net" })).toBe("not_forwarder");
    expect(await email(voiceEmail(), { to: "other@example.com" })).toBe("wrong_mailbox");
    expect(await email(voiceEmail({ from: "News <n@example.com>" }))).toBe("not_voice");
    expect(await email(voiceEmail({ sender: "15555550177" }))).toBe("not_listed");
    expect((await texts()).body.notes).toEqual([]);
  });

  it("drops everything when the settings are missing, and the read says so", async () => {
    boot({});
    expect(await email()).toBe("not_configured");
    expect((await texts()).body).toEqual({ status: "not_configured", notes: [] });
  });

  it("refuses an email larger than a text could be, before reading it", async () => {
    boot();
    expect(await op("email", [{ from: ENVELOPE_FROM, to: MAILBOX, raw: voiceEmail(), rawSize: 300 * 1024 }])).toBe("too_large");
    expect(await email(voiceEmail({ words: "y".repeat(300 * 1024) }))).toBe("too_large");
    // A size that understates the email is caught while reading it.
    expect(await op("email", [{ from: ENVELOPE_FROM, to: MAILBOX, raw: voiceEmail({ words: "y".repeat(300 * 1024) }), rawSize: 1000 }])).toBe("too_large");
  });

  it("the read is for a signed-in person or the display only, GET only, behind Access", async () => {
    boot();
    expect((await texts("other-service")).status).toBe(403);
    expect((await texts(null)).status).not.toBe(200);
    expect((await texts("display", "POST")).status).toBe(405);
  });
});

describe("TextsBox limits", () => {
  it("forgets notes after 48 hours, shows 36 hours, keeps at most 20, takes at most 40 a day", async () => {
    boot();
    const now = Date.now();
    const H = 3600_000;
    await op("texts:add", [{ from: "Mom", text: "old" }, now - 49 * H]);
    await op("texts:add", [{ from: "Mom", text: "yesterday" }, now - 40 * H]);
    await op("texts:add", [{ from: "Mom", text: "today" }, now - H]);
    const shown = (await op("texts:list", [now])) as any[];
    expect(shown.map((n) => n.text)).toEqual(["today"]);

    for (let i = 0; i < 39; i++) expect(await op("texts:add", [{ from: "Alex", text: `n${i}` }, now + i])).toBe(true);
    expect(await op("texts:add", [{ from: "Alex", text: "over" }, now + 100])).toBe(false);
    const list = (await op("texts:list", [now + 200])) as any[];
    expect(list).toHaveLength(20);
    expect(list[0].text).toBe("n38");
  });
});
