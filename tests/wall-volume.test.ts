/**
 * The wall's volume from a phone (David, 2026-12-20). What matters: a phone's − or + reaches the wall as the wall
 * setting, once; the phone then shows the wall's real level; only a signed-in person on Mantel's own page may ask,
 * and only the display may read the ask or report. The Worker runs in workerd (Miniflare); the Pi side is faked with
 * delays.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";
import { WallVolumeLink } from "../src/wall-volume.js";
import { EMPTY_VOLUME, forWall, refreshFor, stepFrom, withAsk, withReport, ASK_TTL_MS, REFRESH_WINDOW_MS } from "../worker/wall-volume";
import { volumeCard } from "../worker/wall-volume";

const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const BINDINGS = { SKYLIGHT_FRAME_ID: "4242", SKYLIGHT_TIMEZONE: "America/Los_Angeles", ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID };
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the ask and the report (worker/wall-volume.ts)", () => {
  it("a step goes from the pending ask, else the wall's level, else full; and stays inside 10 to 100", () => {
    expect(stepFrom(EMPTY_VOLUME, -1)).toBe(90);
    expect(stepFrom(EMPTY_VOLUME, 1)).toBe(100);
    const reported = withReport(EMPTY_VOLUME, 40, 0, 1);
    expect(stepFrom(reported, 1)).toBe(50);
    const asked = withAsk(reported, 50, 2);
    expect(stepFrom(asked, 1)).toBe(60);
    expect(stepFrom(withReport(EMPTY_VOLUME, 10, 0, 1), -1)).toBe(10);
  });

  it("a report that saw the newest ask clears it; one that did not keeps it; numbers never repeat", () => {
    let v = withAsk(withAsk(EMPTY_VOLUME, 90, 1), 80, 2);
    expect(v.ask).toMatchObject({ level: 80, seq: 2 });
    expect(withReport(v, 90, 1, 3).ask).toMatchObject({ seq: 2 });
    v = withReport(v, 80, 2, 3);
    expect(v.ask).toBeNull();
    expect(withAsk(v, 70, 4).ask!.seq).toBe(3);
  });

  it("the House page reloads itself for a fresh ask only, so a wall that is off doesn't keep a phone reloading", () => {
    const v = withAsk(EMPTY_VOLUME, 50, 1_000);
    expect(refreshFor(EMPTY_VOLUME, 1_000)).toBeUndefined();
    expect(refreshFor(v, 1_000)).toBe(15);
    expect(refreshFor(v, 1_000 + REFRESH_WINDOW_MS - 1)).toBe(15);
    expect(refreshFor(v, 1_000 + REFRESH_WINDOW_MS)).toBeUndefined();
  });

  it("the wall is not handed an ask older than 10 minutes", () => {
    const v = withAsk(EMPTY_VOLUME, 50, 1000);
    expect(forWall(v, 1000 + ASK_TTL_MS - 1).ask).toEqual({ level: 50, seq: 1 });
    expect(forWall(v, 1000 + ASK_TTL_MS).ask).toBeNull();
  });

  it("the phone's card: the pending ask with its note, the ends disabled, and a wall that never said", () => {
    const asked = volumeCard(withAsk(withReport(EMPTY_VOLUME, 90, 0, 1), 100, 2));
    expect(asked).toContain("100%");
    expect(asked).toContain("Asked for 100%");
    expect(asked).toMatch(/aria-label="Louder" disabled/);
    expect(volumeCard(withReport(EMPTY_VOLUME, 10, 0, 1))).toMatch(/aria-label="Quieter" disabled/);
    const never = volumeCard(EMPTY_VOLUME);
    expect(never).toContain("–");
    expect(never).toContain("The volume isn't known yet");
  });
});

describe("the wall's side (src/wall-volume.ts)", () => {
  function fakeWorker() {
    const state = { level: null as number | null, ask: null as { level: number; seq: number } | null };
    const posts: unknown[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      await delay(5);
      expect(String(url)).toBe("https://mantel.example.com/app/wall-volume");
      expect((init.headers as Record<string, string>)["CF-Access-Client-Id"]).toBe("id");
      if (init.method === "POST") {
        const b = JSON.parse(String(init.body));
        posts.push(b);
        state.level = b.level;
        if (state.ask && state.ask.seq <= b.seen) state.ask = null;
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify(state), { status: 200 });
    }) as unknown as typeof fetch;
    return { state, posts, fetchFn };
  }
  function wall(fetchFn: typeof fetch, start = 70) {
    const w = { level: start, sets: [] as number[] };
    const link = new WallVolumeLink({
      baseUrl: "https://mantel.example.com", clientId: "id", clientSecret: "secret", fetchFn,
      level: () => w.level,
      setLevel: async (l) => { await delay(5); w.sets.push(l); w.level = l; return true; },
    });
    return { w, link };
  }

  it("a phone's ask is applied once as the wall setting, and the report clears it", async () => {
    const f = fakeWorker();
    const { w, link } = wall(f.fetchFn);
    f.state.level = 70;
    f.state.ask = { level: 40, seq: 1 };
    await link.poll();
    expect(w.sets).toEqual([40]);
    expect(f.posts).toEqual([{ level: 40, seen: 1 }]);
    expect(f.state.ask).toBeNull();
    await link.poll();
    expect(w.sets).toEqual([40]);
    expect(f.posts.length).toBe(1);
  });

  it("an ask it has already applied is never applied again, even if the report was lost", async () => {
    const f = fakeWorker();
    const { w, link } = wall(f.fetchFn);
    f.state.level = 70;
    f.state.ask = { level: 40, seq: 3 };
    await link.poll();
    // The family turns it up on the wall; the Worker still holds the old ask (as if the clear was lost).
    w.level = 80;
    f.state.ask = { level: 40, seq: 3 };
    await link.poll();
    expect(w.sets).toEqual([40]);
    expect(f.state.level).toBe(80);
  });

  it("a tap on the wall is reported so the phone shows it; a Worker with the right level hears nothing", async () => {
    const f = fakeWorker();
    const { w, link } = wall(f.fetchFn, 60);
    f.state.level = 60;
    await link.poll();
    expect(f.posts).toEqual([]);
    w.level = 50;
    await link.report();
    expect(f.posts).toEqual([{ level: 50, seen: 0 }]);
  });

  it("a Worker that can't be reached changes nothing and throws nothing", async () => {
    const { w, link } = wall((async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch);
    await link.poll();
    await link.report();
    expect(w.sets).toEqual([]);
  });
});

describe("through the real Worker (workerd)", () => {
  let built: Built;
  let mf: Miniflare | undefined;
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

  type Who = "person" | "display";
  async function token(who: Who): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
    const claims = who === "person" ? { sub: "person-1" } : { sub: "", common_name: DISPLAY_ID };
    const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...claims }));
    const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
    return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
  }
  async function call(method: string, path: string, opts: { who?: Who; origin?: string | null; form?: Record<string, string>; json?: unknown } = {}) {
    const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await token(opts.who ?? "person") };
    if (method === "POST" && opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
    let body: string | undefined;
    if (opts.form) { headers["Content-Type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(opts.form).toString(); }
    if (opts.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opts.json); }
    const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method, headers, body, redirect: "manual" });
    return { status: res.status, location: res.headers.get("Location"), text: await res.text() };
  }
  function boot() {
    const sky = new FakeSkylight();
    sky.accessKeys = { keys: [keys.jwk] };
    mf = start(built, { fake: sky, bindings: BINDINGS, sessionClass: "TestSession" });
  }

  it("phone − : the wall reads the ask, reports, and the phone shows the wall's level", async () => {
    boot();
    expect(JSON.parse((await call("GET", "/app/wall-volume", { who: "display" })).text)).toEqual({ level: null, ask: null });
    expect((await call("POST", "/app/wall-volume", { who: "display", json: { level: 70, seen: 0 } })).status).toBe(204);
    const page0 = await call("GET", "/app/house");
    expect(page0.text).toContain("<h3>Volume</h3>");
    expect(page0.text).toContain("70%");
    expect(page0.text).not.toContain('http-equiv="refresh"');
    const tap = await call("POST", "/app/house/volume", { form: { step: "down" } });
    expect([tap.status, tap.location]).toEqual([303, "/app/house#wall"]);
    await call("POST", "/app/house/volume", { form: { step: "down" } });
    const asked = (await call("GET", "/app/house")).text;
    expect(asked).toContain("Asked for 50%");
    expect(asked).toContain('<meta http-equiv="refresh" content="15">');
    expect(JSON.parse((await call("GET", "/app/wall-volume", { who: "display" })).text)).toEqual({ level: 70, ask: { level: 50, seq: 2 } });
    expect((await call("POST", "/app/wall-volume", { who: "display", json: { level: 50, seen: 2 } })).status).toBe(204);
    const page = await call("GET", "/app/house");
    expect(page.text).toContain("50%");
    expect(page.text).not.toContain("Asked for");
    expect(page.text).not.toContain('http-equiv="refresh"');
  });

  it("only a person on Mantel's own page may ask; only the display may read or report; bad reports are refused", async () => {
    boot();
    expect((await call("POST", "/app/house/volume", { form: { step: "up" }, origin: "https://evil.example" })).location).toBe("/app/house?m=not_allowed");
    expect((await call("POST", "/app/house/volume", { form: { step: "up" }, who: "display" })).location).toBe("/app/house?m=not_allowed");
    expect((await call("POST", "/app/house/volume", { form: { step: "loud" } })).location).toBe("/app/house?m=bad_request");
    expect((await call("GET", "/app/wall-volume")).status).toBe(403);
    expect((await call("POST", "/app/wall-volume", { json: { level: 50, seen: 0 } })).status).toBe(403);
    for (const bad of [{ level: 0, seen: 0 }, { level: 55, seen: 0 }, { level: 50 }, { level: 50, seen: -1 }, { level: 50, seen: 0, who: "x" }, [50]]) {
      expect((await call("POST", "/app/wall-volume", { who: "display", json: bad })).status).toBe(400);
    }
    expect(JSON.parse((await call("GET", "/app/wall-volume", { who: "display" })).text)).toEqual({ level: null, ask: null });
  });
});
