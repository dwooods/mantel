/**
 * Jokes and quotes through the real Worker in workerd (David, 2026-12-14): GET /app/smiles pulls from a fake API Ninjas
 * once a day, keeps the newest day in the family room, and answers the wall. Nothing real is read.
 * (Harness copied from the history test.)
 * Today in history through the real Worker in workerd (David, 2026-12-14): GET /app/history pulls from fake Wikipedia,
 * Wikimedia gateway and (retired) ZenQuotes hosts, keeps what it pulled in the family room, and answers the wall. Nothing real is
 * read. What matters: a kept day is not pulled again; the sources are tried in order; an outage answers the kept day;
 * with nothing kept the list is empty; a failed pull is not repeated within RETRY_MS; only the wall or a person may read.
 */
import { webcrypto } from "node:crypto";
import { Response as MfResponse, type Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";
import { JOKE_CALLS, QUOTE_CALLS, RETRY_MS, SMILE_VERSION } from "../worker/smiles-lines";

const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const KEY = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BASE = { API_NINJAS_KEY: KEY, SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: "America/Los_Angeles", ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID };
const NINJAS = "api.api-ninjas.com";

class FakeNinjas {
  seen: { path: string; key: string | null }[] = [];
  status = 200;
  handles(host: string): boolean {
    return host === NINJAS;
  }
  async handle(request: Request): Promise<MfResponse> {
    const url = new URL(request.url);
    this.seen.push({ path: url.pathname, key: request.headers.get("X-Api-Key") });
    await new Promise((r) => setTimeout(r, 5));
    if (this.status !== 200) return new MfResponse("{}", { status: this.status });
    const n = this.seen.length;
    return url.pathname === "/v1/dadjokes" ? MfResponse.json([{ joke: `A harmless joke number ${n} about a duck.` }]) : MfResponse.json([{ quote: `A harmless quote number ${n} about a garden.`, author: "Anon", work: "", categories: [] }]);
  }
}

let built: Built;
let mf: Miniflare | undefined;
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
let src: FakeNinjas;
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

function boot(bindings: Record<string, string> = BASE): void {
  const sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  src = new FakeNinjas();
  mf = start(built, { fake: sky, bindings, sessionClass: "TestSession", home: src });
}

async function op(name: string, args: unknown[] = []): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: name, args }) });
  return ((await res.json()) as any).result;
}

async function read(date: string, as: "display" | "person" | "nobody" = "display"): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = as === "nobody" ? {} : { "Cf-Access-Jwt-Assertion": await token(as === "display") };
  const res = await mf!.dispatchFetch(`${ORIGIN}/app/smiles?date=${date}`, { headers });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const today = (): string => new Date().toISOString().slice(0, 10);

describe("GET /app/smiles", () => {
  it("pulls once a day, keeps it, and answers the kept day after (fails if every read spent API calls)", async () => {
    boot();
    const d = today();
    const first = await read(d);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe("ok");
    expect(first.body.jokes).toHaveLength(JOKE_CALLS);
    expect(first.body.quotes).toHaveLength(QUOTE_CALLS);
    expect(first.body.quotes[0].a).toBe("Anon");
    expect(src.seen).toHaveLength(JOKE_CALLS + QUOTE_CALLS);
    expect(src.seen.every((s) => s.key === KEY)).toBe(true);
    const again = await read(d, "person");
    expect(again.body.jokes).toEqual(first.body.jokes);
    expect(src.seen).toHaveLength(JOKE_CALLS + QUOTE_CALLS);
    expect(JSON.stringify(again.body)).not.toContain(KEY);
  }, 60_000);

  it("answers the last kept day as stale when the key is refused, after one call, and not again within the retry time (fails if a bad key hammered the quota or blanked the card)", async () => {
    boot();
    await op("room:smilesPut", ["2000-01-01", { date: "2000-01-01", jokes: [], quotes: [{ q: "An old but harmless quote about a goose.", a: "Anon" }], at: 1, v: SMILE_VERSION }, 0]);
    src.status = 401;
    const r = await read(today());
    expect(r.body).toMatchObject({ status: "ok", stale: true, quotes: [{ q: "An old but harmless quote about a goose.", a: "Anon" }] });
    expect(src.seen).toHaveLength(1);
    await read(today());
    expect(src.seen).toHaveLength(1);
    expect(RETRY_MS).toBe(15 * 60 * 1000);
  }, 60_000);

  it("answers today's kept day without a pull, even when no pull was tried lately (fails if the store were ignored)", async () => {
    boot();
    const d = today();
    await op("room:smilesPut", [d, { date: d, jokes: [], quotes: [{ q: "A kept and harmless quote about a goose.", a: "Anon" }], at: 1, v: SMILE_VERSION }, 0]);
    const r = await read(d);
    expect(r.body).toMatchObject({ stale: false, quotes: [{ q: "A kept and harmless quote about a goose.", a: "Anon" }] });
    expect(src.seen).toHaveLength(0);
  }, 60_000);

  it("answers not_configured with no key, without any call (fails if a missing key still reached the API)", async () => {
    const { API_NINJAS_KEY: _k, ...noKey } = BASE;
    boot(noKey);
    expect((await read(today())).body).toEqual({ status: "not_configured" });
    expect(src.seen).toHaveLength(0);
  }, 60_000);

  it("refuses a reader with no Access token and a date far from today (fails if anyone could make the Worker spend calls)", async () => {
    boot();
    expect([401, 403]).toContain((await read(today(), "nobody")).status);
    expect((await read("1999-01-01")).status).toBe(400);
    expect(src.seen).toHaveLength(0);
  }, 60_000);
});
