/**
 * Speak (worker/speak.ts) through the real Worker in workerd, with stand-ins for Cloudflare's AI, Claude, Skylight and
 * the sign-in. How well real speech is heard is not tested here.
 *
 * What matters: only the kitchen screen can use it, and only while it is on; it fills in a form and writes nothing;
 * only the sound, the sentence and first names leave; Ask Mantel's limits hold; none of it reaches a log.
 */
import { webcrypto } from "node:crypto";
import { Response as MfResponse, type Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { toWav } from "../public/speak.mjs";
import { FakeClaude, look, lookup, say } from "./helpers/claude";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const KEY = "test-claude-key-not-real";
const TZ = "America/Los_Angeles";
const BASE: Record<string, string> = { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: TZ, ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID, WRITE_BACKEND: "skylight" };
const day = (add: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + add * 864e5));
const SAID = "Add dentist for Alex tomorrow at 3";
const SECOND = new Float32Array(16_000).fill(0.1);
const WAV = toWav([SECOND, SECOND]);
const FILL = { title: "Dentist", date: day(1), all_day: false, start: "15:00", end: "", people: ["alex"], place: "", repeat: "none", interval: 1, weekdays: [], until: "" };

class Ears {
  seen: { model: string; input: Record<string, unknown> }[] = [];
  text: unknown = ` ${SAID}\n`;
  status = 200;
  handles = (host: string): boolean => host === "ai.test";
  handle = async (request: Request): Promise<MfResponse> => {
    this.seen.push(JSON.parse(await request.text()) as Ears["seen"][number]);
    return MfResponse.json({ text: this.text }, { status: this.status });
  };
}

let built: Built;
let mf: Miniflare | undefined;
let logs: string[];
let sky: FakeSkylight;
let claude: FakeClaude;
let ears: Ears;
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  keys = { privateKey: pair.privateKey, jwk: { ...((await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>), kid: "test-key-1", alg: "RS256", use: "sig" } };
}, 120_000);
afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

async function token(who: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims = who === "display" ? { sub: "", common_name: DISPLAY_ID } : { sub: who };
  const head = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...claims }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}
async function call(path: string, who: string, init: { method?: string; body?: string | Uint8Array; headers?: Record<string, string> } = {}): Promise<{ status: number; text: string }> {
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { ...init, headers: { "Cf-Access-Jwt-Assertion": await token(who), Origin: ORIGIN, ...init.headers }, redirect: "manual" } as never);
  return { status: res.status, text: await res.text() };
}
async function speak(o: { who?: string; sound?: Uint8Array; headers?: Record<string, string> } = {}): Promise<{ http: number; [k: string]: unknown }> {
  const r = await call("/app/speak", o.who ?? "display", { method: "POST", body: o.sound ?? WAV, headers: { "Content-Type": "audio/wav", ...o.headers } });
  return { http: r.status, ...(JSON.parse(r.text) as object) };
}
const form = (path: string, who: string, fields: Record<string, string>) => call(path, who, { method: "POST", body: new URLSearchParams(fields).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
const room = async (op: string, ...args: unknown[]) => ((await (await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: `room:${op}`, args }) })).json()) as { result: unknown }).result;
const offered = async (who = "display") => (JSON.parse((await call("/app/calendars", who)).text) as { speak?: boolean }).speak;

async function boot(bindings: Record<string, string> = { ANTHROPIC_API_KEY: KEY, FAKE_AI: "1" }): Promise<void> {
  sky = new FakeSkylight();
  claude = new FakeClaude();
  ears = new Ears();
  sky.accessKeys = { keys: [keys.jwk] };
  sky.categories = { data: [["31", "Mom"], ["32", "Alex"]].map(([id, label]) => ({ id, type: "category", attributes: { label, color: "#1f4fd1", linked_to_profile: true } })) };
  logs = [];
  mf = start(built, { fake: sky, claude, home: ears, bindings: { ...BASE, ...bindings }, sessionClass: "TestSession", logs });
  await mf.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "seed", args: [sky.credential(60 * 60 * 1000)] }) });
}

describe("speaking an event", () => {
  it("fills in the form, and sends only the sound, the sentence, the names and the date", async () => {
    await boot();
    claude.script = [look(lookup("fill_event", FILL))];
    const r = await speak();
    expect(r).toMatchObject({ http: 200, status: "ok", said: SAID, event: { title: "Dentist", date: day(1), startTime: "15:00", endTime: "16:00", people: ["Alex"], repeats: false } });

    expect(ears.seen).toHaveLength(1);
    expect(Buffer.from(ears.seen[0]!.input.audio as string, "base64").equals(Buffer.from(WAV))).toBe(true);
    expect(ears.seen[0]!.input.initial_prompt).toBe("A family calendar. Mom, Alex.");
    expect(claude.seen).toHaveLength(1);
    const asked = claude.seen[0]!.body;
    expect(asked.tools.map((t: { name: string }) => t.name)).toEqual(["fill_event", "cannot_fill"]);
    expect(asked.messages).toHaveLength(1);
    expect(asked.messages[0].content).toContain(`Sentence: ${SAID}`);
    expect(asked.messages[0].content).toContain("People in the family: Mom, Alex.");
    // No read of the calendar or the meals, and no write.
    expect(sky.seen.filter((q) => /calendar_events|meal/.test(JSON.stringify(q)))).toEqual([]);

    const line = logs.join("\n");
    expect(line).toContain('"mantel":"speak"');
    expect(line).not.toMatch(/dentist|alex|mom/i);
    expect(line).not.toContain(KEY);
  });

  it("gives Claude one more try when the form's checks turn it down, and no third", async () => {
    await boot();
    claude.script = [look(lookup("fill_event", { ...FILL, date: day(-1) })), look(lookup("fill_event", FILL))];
    expect((await speak()).status).toBe("ok");
    expect(claude.results()[0]!.error).toBe(true);
    claude.seen = [];
    claude.fallback = () => look(lookup("fill_event", { ...FILL, people: ["Stranger"] }));
    expect(await speak()).toEqual({ http: 200, status: "no_event", said: SAID });
    expect(claude.seen).toHaveLength(2);
  });

  it("never passes on Claude's own words", async () => {
    await boot();
    claude.script = [say("Practice is at 4 on Tuesday."), look(lookup("cannot_fill", { why: "not_an_event" })), look(lookup("cannot_fill", { why: "no_day" }))];
    expect(await speak()).toEqual({ http: 200, status: "no_event", said: SAID });
    expect((await speak()).status).toBe("no_event");
    expect((await speak()).status).toBe("no_day");
  });

  it("asks Claude nothing when nothing was heard, and says so plainly when a service fails", async () => {
    await boot();
    ears.text = " . ";
    expect(await speak()).toEqual({ http: 200, status: "nothing_heard" });
    ears.status = 500;
    expect(await speak()).toEqual({ http: 503, status: "unavailable" });
    ears.status = 200;
    ears.text = { odd: 1 };
    expect((await speak()).status).toBe("unavailable");
    expect(claude.seen).toHaveLength(0);
    ears.text = SAID;
    claude.script = [{ status: 529 }];
    expect(await speak()).toEqual({ http: 503, status: "unavailable", said: SAID });
    expect(logs.join("\n")).not.toContain("leak-check");
  });
});

describe("who may use it, and how much", () => {
  it("takes the kitchen screen only: not a phone, another site or another kind of file", async () => {
    await boot();
    expect(await speak({ who: "sub-mom" })).toEqual({ http: 403, status: "not_allowed" });
    expect((await speak({ headers: { Origin: "https://evil.example.com" } })).http).toBe(403);
    expect((await speak({ headers: { "Content-Type": "application/json" } })).status).toBe("bad_sound");
    expect((await speak({ sound: new Uint8Array(20_000) })).status).toBe("bad_sound");
    expect((await speak({ sound: toWav([new Float32Array(100)]) })).status).toBe("bad_sound");
    const long = new Uint8Array(700_000);
    long.set(WAV);
    expect((await speak({ sound: long })).status).toBe("bad_sound");
    expect((await call("/app/speak", "display")).status).toBe(405);
    expect(ears.seen).toHaveLength(0);
  });

  it.each<[string, Record<string, string>]>([["Claude's key", { FAKE_AI: "1" }], ["Cloudflare's AI", { ANTHROPIC_API_KEY: KEY }]])("is off without %s, and the screen is not offered it", async (_name, bindings) => {
    await boot(bindings);
    expect(await offered()).toBeUndefined();
    expect(await speak()).toEqual({ http: 200, status: "off" });
    expect(ears.seen).toHaveLength(0);
  });

  it("is turned off and on by someone who has Ask Mantel, and by nobody else", async () => {
    await boot();
    for (const [who, name] of [["sub-mom", "Mom"], ["sub-alex", "Alex"]]) await form("/app/more/name", who!, { name: name! });
    const first = (await call("/app/ask/people", "sub-mom")).text;
    // Nobody has Ask Mantel yet: no switch to offer.
    expect(first).not.toContain('name="speak"');
    const key = /<span>Mom[^<]*<\/span><button type="submit" name="on-([0-9a-f]+)"/.exec(first)![1]!;
    expect((await form("/app/ask/people", "sub-mom", { seen: key, [`on-${key}`]: "on" })).status).toBe(303);
    expect((await call("/app/ask/people", "sub-mom")).text).toMatch(/name="speak" value="off"[^>]*aria-checked="true"/);
    expect(await offered()).toBe(true);
    expect(await offered("sub-mom")).toBeUndefined();

    expect((await form("/app/ask/people", "sub-alex", { speak: "off" })).status).toBe(403);
    expect((await form("/app/ask/people", "display", { speak: "off" })).status).toBe(403);
    expect(await offered()).toBe(true);

    expect((await form("/app/ask/people", "sub-mom", { speak: "off" })).status).toBe(303);
    expect(await offered()).toBeUndefined();
    expect((await speak()).status).toBe("off");
    expect(ears.seen).toHaveLength(0);
    // The list of people is as it was.
    expect((await call("/app/ask/people", "sub-mom")).text).toMatch(/name="speak" value="on"[^>]*aria-checked="false"/);
    expect((await form("/app/ask/people", "sub-mom", { speak: "on" })).status).toBe(303);
    expect(await offered()).toBe(true);
  });

  it("stops at 20 a day, two at once included, before any sound is sent", async () => {
    await boot();
    ears.text = "";
    for (let i = 0; i < 19; i++) expect(((await room("speakTake", day(0))) as { ok: boolean }).ok).toBe(true);
    const both = await Promise.all([speak(), speak()]);
    expect(both.map((r) => r.status).sort()).toEqual(["nothing_heard", "over_limit"]);
    expect(both.find((r) => r.status === "over_limit")!.http).toBe(429);
    expect(ears.seen).toHaveLength(1);
  });
});
