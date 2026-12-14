/**
 * Today in history through the real Worker in workerd (David, 2026-12-14): GET /app/history pulls from fake Wikipedia,
 * Wikimedia gateway and (retired) ZenQuotes hosts, keeps what it pulled in the family room, and answers the wall. Nothing real is
 * read. What matters: a kept day is not pulled again; the sources are tried in order; an outage answers the kept day;
 * with nothing kept the list is empty; a failed pull is not repeated within RETRY_MS; only the wall or a person may read.
 */
import { webcrypto } from "node:crypto";
import { Response as MfResponse, type Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";
import { FILTER_VERSION } from "../worker/history-lines";

const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const BASE = { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: "America/Los_Angeles", ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID };
const WIKI = "en.wikipedia.org";
const GATEWAY = "api.wikimedia.org";
const ZEN = "today.zenquotes.io";

/** Fake sources: each host answers its body, or fails, with a delay so overlapping calls could show. */
class FakeSources {
  seen: { host: string; path: string; ua: string | null }[] = [];
  down = new Set<string>();
  body: Record<string, unknown> = {
    [WIKI]: { selected: [{ year: 1911, text: "Roald Amundsen's team became the first to reach the South Pole." }, { year: 2012, text: "A shooting at a school left 28 people dead." }], events: [] },
    [GATEWAY]: { selected: [{ year: 1903, text: "The Wright brothers tried their first powered flight." }] },
    [ZEN]: { data: { Events: [{ text: "1900 &#8211; A harmless first happened in the old town square." }] } },
  };
  handles(host: string): boolean {
    return host === WIKI || host === GATEWAY || host === ZEN;
  }
  async handle(request: Request): Promise<MfResponse> {
    const url = new URL(request.url);
    this.seen.push({ host: url.host, path: url.pathname, ua: request.headers.get("User-Agent") });
    await new Promise((r) => setTimeout(r, 20));
    if (this.down.has(url.host)) return new MfResponse("down", { status: 503 });
    return MfResponse.json(this.body[url.host]);
  }
}

let built: Built;
let mf: Miniflare | undefined;
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
let src: FakeSources;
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

async function token(display: boolean): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const claims = display ? { sub: "", common_name: DISPLAY_ID } : { sub: "person-1" };
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...claims }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

function boot(): void {
  const sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  src = new FakeSources();
  mf = start(built, { fake: sky, bindings: BASE, sessionClass: "TestSession", home: src });
}

async function op(name: string, args: unknown[] = []): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: name, args }) });
  return ((await res.json()) as any).result;
}

async function read(day: string, as: "display" | "person" | "nobody" = "display"): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = as === "nobody" ? {} : { "Cf-Access-Jwt-Assertion": await token(as === "display") };
  const res = await mf!.dispatchFetch(`${ORIGIN}/app/history?day=${day}`, { headers });
  return { status: res.status, body: await res.json().catch(() => null) };
}

describe("GET /app/history", () => {
  it("pulls Wikipedia once, filters it, keeps it, and answers the kept day after (fails if every read pulled or the filter was skipped)", async () => {
    boot();
    const first = await read("12-14");
    expect(first.status).toBe(200);
    expect(first.body.lines).toEqual([{ y: 1911, t: "Roald Amundsen's team became the first to reach the South Pole." }]);
    expect(first.body.credit).toBe("Wikipedia, CC BY-SA 4.0");
    expect(src.seen.map((s) => `${s.host}${s.path}`)).toEqual([`${WIKI}/api/rest_v1/feed/onthisday/all/12/14`]);
    expect(src.seen[0]!.ua).toMatch(/^Mantel\//);
    const again = await read("12-14", "person");
    expect(again.body.lines).toEqual(first.body.lines);
    expect(src.seen.length).toBe(1);
  }, 60_000);

  it("falls through to the gateway, and never asks ZenQuotes (fails if a source were skipped, the order changed, or ZenQuotes came back)", async () => {
    boot();
    src.down.add(WIKI);
    expect((await read("01-01")).body.lines[0].y).toBe(1903);
    src.down.add(GATEWAY);
    const none = await read("01-02");
    expect(none.body.lines).toEqual([]);
    expect(src.seen.filter((s) => s.path.endsWith("01/02") || s.path.endsWith("1/2")).map((s) => s.host)).toEqual([WIKI, GATEWAY]);
    expect(src.seen.some((s) => s.host === ZEN)).toBe(false);
  }, 60_000);

  it("answers an empty list when nothing answers and nothing is kept, and does not pull again within the retry time (fails if an outage hammered the sources)", async () => {
    boot();
    for (const h of [WIKI, GATEWAY, ZEN]) src.down.add(h);
    const r = await read("02-02");
    expect(r.body).toMatchObject({ status: "ok", lines: [], credit: null });
    const n = src.seen.length;
    expect(n).toBe(2);
    await read("02-02");
    expect(src.seen.length).toBe(n);
  }, 60_000);

  it("answers last pull of a date as stale when the sources are down and the kept day is old (fails if the store were not used in an outage)", async () => {
    boot();
    await op("room:historyPut", ["03-03", { lines: [{ y: 1876, t: "Bell was granted the telephone patent today." }], source: "wikipedia", at: Date.now() - 400 * 24 * 3600 * 1000 }, 0]);
    for (const h of [WIKI, GATEWAY, ZEN]) src.down.add(h);
    const r = await read("03-03");
    expect(r.body).toMatchObject({ status: "ok", stale: true, lines: [{ y: 1876, t: "Bell was granted the telephone patent today." }], credit: "Wikipedia, CC BY-SA 4.0" });
    expect(src.seen.length).toBe(2);
  }, 60_000);

  it("answers a kept day younger than a week without pulling, even when no pull was tried lately (fails if the store were ignored)", async () => {
    boot();
    await op("room:historyPut", ["04-04", { lines: [{ y: 1968, t: "A kept line from this week's pull." }], source: "wikipedia", at: Date.now() - 6 * 24 * 3600 * 1000, v: FILTER_VERSION }, 0]);
    const r = await read("04-04");
    expect(r.body).toMatchObject({ stale: false, lines: [{ y: 1968, t: "A kept line from this week's pull." }] });
    expect(src.seen.length).toBe(0);
  }, 60_000);

  it("pulls again a day kept under an older filter, even when it is young (fails if a filter change waited a week to reach the wall)", async () => {
    boot();
    await op("room:historyPut", ["05-05", { lines: [{ y: 1968, t: "A line kept by the first filter." }], source: "wikipedia", at: Date.now() - 60_000 }, 0]);
    const r = await read("05-05");
    expect(src.seen.length).toBe(1);
    expect(r.body.lines[0].y).toBe(1911);
  }, 60_000);

  it("refuses a reader with no Access token and a malformed day (fails if anyone on the internet could make the Worker pull)", async () => {
    boot();
    expect([401, 403]).toContain((await read("12-14", "nobody")).status);
    expect((await read("13-01")).status).toBe(400);
    expect((await read("12-14x")).status).toBe(400);
    expect(src.seen.length).toBe(0);
  }, 60_000);
});
