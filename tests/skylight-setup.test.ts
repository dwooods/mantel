/**
 * The Skylight sign-in page (/app/setup/skylight), through the real Worker code in workerd,
 * against a fake Skylight and a fake Cloudflare Access. Nothing here touches real Skylight.
 */
import { createHash, webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeGoogle, FakeSkylight, PINNED_HOST, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const BINDINGS = {
  SKYLIGHT_FRAME_ID: "1234567",
  SKYLIGHT_TIMEZONE: "America/Los_Angeles",
  ACCESS_TEAM_DOMAIN: ACCESS_HOST,
  ACCESS_AUD: AUD,
};
const SETUP = "/app/setup/skylight";

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  const pair = await webcrypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = (await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  keys = { privateKey: pair.privateKey, jwk: { ...jwk, kid: "test-key-1", alg: "RS256", use: "sig" } };
}, 120_000);

afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

async function accessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, sub: "s" }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

function boot(bindings: Record<string, string> = BINDINGS): void {
  fake = new FakeSkylight();
  fake.accessKeys = { keys: [keys.jwk] };
  mf = start(built, { fake, google: new FakeGoogle(), bindings, sessionClass: "TestSession" });
}

async function op(name: string, args: unknown[] = []): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: name, args }) });
  return (await res.json()) as any;
}

async function call(
  method: string,
  path: string,
  options: { token?: string | null; origin?: string | null; form?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = {};
  const token = options.token === undefined ? await accessToken() : options.token;
  if (token) headers["Cf-Access-Jwt-Assertion"] = token;
  if (options.origin !== null && method === "POST") headers["Origin"] = options.origin ?? ORIGIN;
  let body: string | undefined;
  if (options.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(options.form).toString();
  }
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method, headers, body });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

/** Start a sign-in and return the Skylight address the page offers. */
async function begin(): Promise<URL> {
  const res = await call("POST", `${SETUP}/begin`);
  expect(res.status, res.text).toBe(200);
  const match = /href="(https:\/\/[^"]+)"/.exec(res.text);
  expect(match, res.text).not.toBeNull();
  return new URL(match![1]!.replace(/&amp;/g, "&"));
}

function redirectFor(login: URL, code = "good-code", state = login.searchParams.get("state")!): string {
  return `https://ourskylight.com/welcome?code=${code}&state=${state}`;
}

const complete = (redirect: string) => call("POST", `${SETUP}/complete`, { form: { redirect } });

describe("the setup page and Access", () => {
  it("turns away a request with no Access token, on every setup route", async () => {
    boot();
    for (const [method, path] of [["GET", SETUP], ["POST", `${SETUP}/begin`], ["POST", `${SETUP}/complete`]] as const) {
      const res = await call(method, path, { token: null });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    expect(fake.skylightCalls()).toEqual([]);
  });

  it("shows signed out, with locked-down headers, and nothing secret", async () => {
    boot();
    const res = await call("GET", SETUP);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    // Not "no-referrer": with that, browsers send "Origin: null" on the form POSTs and the Origin check refuses every real submission.
    expect(res.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(res.text).toContain("Signed out");
    expect(fake.skylightCalls()).toEqual([]);
  });

  it("is not configured without a frame id", async () => {
    boot({ ...BINDINGS, SKYLIGHT_FRAME_ID: "your_frame_id" });
    expect((await call("GET", SETUP)).text).toContain("Skylight is not configured for this Worker (frame id missing).");
    expect((await call("POST", `${SETUP}/begin`)).status).toBe(503);
  });

  it("refuses a POST from another origin or with no origin, and starts nothing", async () => {
    boot();
    expect((await call("POST", `${SETUP}/begin`, { origin: "https://evil.example.com" })).status).toBe(403);
    expect((await call("POST", `${SETUP}/begin`, { origin: null })).status).toBe(403);
    expect((await call("POST", `${SETUP}/complete`, { origin: "https://evil.example.com", form: { redirect: "x" } })).status).toBe(403);
    // Nothing was started, so a completion has nothing to finish.
    const login = new URL("https://x.example.com/?state=abc");
    const after = await complete(redirectFor(login));
    expect(after.text).toContain("no sign-in in progress");
    expect(fake.codeGrants).toEqual([]);
  });

  it("does not take the address from the query string, and only allows the right methods", async () => {
    boot();
    expect((await call("GET", `${SETUP}/complete?redirect=https://ourskylight.com/welcome?code=a%26state=b`)).status).toBe(405);
    expect((await call("GET", `${SETUP}/begin`)).status).toBe(405);
    expect((await call("POST", SETUP)).status).toBe(405);
    expect(fake.codeGrants).toEqual([]);
  });
});

describe("signing in", () => {
  it("offers a PKCE sign-in address on Skylight and a password-type field that posts to the page", async () => {
    boot();
    const login = await begin();
    expect(login.host).toBe(PINNED_HOST);
    expect(login.pathname).toBe("/oauth/authorize");
    expect(login.searchParams.get("code_challenge_method")).toBe("S256");
    expect(login.searchParams.get("state")).toBeTruthy();
    const page = (await call("POST", `${SETUP}/begin`)).text;
    expect(page).toMatch(/<input[^>]*type="password"[^>]*name="redirect"|<input[^>]*name="redirect"[^>]*type="password"/);
    expect(page).toContain(`action="${SETUP}/complete"`);
    expect(page).toContain('method="post"');
    expect(page).toContain('rel="noopener noreferrer"');
    // A first-time user is told which browser to use, what to copy, and what to do when it fails.
    expect(page).toContain("desktop browser");
    expect(page).toContain("address bar");
    expect(page).toContain("browser history");
    expect(page).toContain("welcome?code</code>, and right-click the newest Skylight entry");
    expect(page).toContain("Start sign-in again");
  });

  it("exchanges the pasted address once, stores the credential, and returns no token", async () => {
    boot();
    const login = await begin();
    const res = await complete(redirectFor(login));
    expect(res.status, res.text).toBe(200);
    expect(res.text).toContain("Signed in");

    expect(fake.codeGrants).toHaveLength(1);
    const grant = fake.codeGrants[0]!;
    expect(grant.code).toBe("good-code");
    expect(grant.client_id).toBeTruthy();
    // The verifier the Worker sent hashes to the challenge in the address Skylight was given.
    expect(b64url(createHash("sha256").update(grant.code_verifier!).digest())).toBe(login.searchParams.get("code_challenge"));

    const stored = await op("raw");
    expect(stored.result.accessToken).toBe(fake.access);
    expect(stored.result.refreshToken).toBe(fake.refresh);
    // No response body carries a token, the code or the pasted address.
    for (const secret of [fake.access, fake.refresh, "good-code", login.searchParams.get("state")!]) {
      expect(res.text).not.toContain(secret);
    }
    expect((await call("GET", SETUP)).text).toContain("Signed in");
  });

  it("shows sign-in state as a status line, not a heading, and says when signing in again is needed", async () => {
    boot();
    const out = (await call("GET", SETUP)).text;
    // The status sits in Set up's Status; the Skylight tab holds the sign-in (David's card, 2026-12-05: "Tabs").
    expect(out).toContain(`<span class="state bad">Needs attention.</span> Skylight: Signed out. Sign in again in Set up&#39;s Skylight tab.</li>`);
    expect(out).toContain("you only need to do it once");
    await op("seed", [fake.credential(HOUR)]);
    const signedIn = (await call("GET", SETUP)).text;
    // Set up's words and colour, and "Working" only after a real read of today's calendar.
    expect(signedIn).toContain('<li class="tile ok" title="Skylight: Working. Signed in.">');
    expect(signedIn).not.toContain('<p class="done">Signed in');
    expect(signedIn).toContain("<h2>Sign in again</h2><p>Only needed if Mantel says it is signed out");
    expect(signedIn).not.toContain("you only need to do it once");
    fake.events = "not json" as unknown as typeof fake.events;
    const unread = (await call("GET", SETUP)).text;
    expect(unread).not.toContain('<li class="tile ok" title="Skylight:');
    expect(unread).toContain('<span class="state bad">Needs attention.</span> Skylight: Signed in, but today');
  });

  it("uses the new sign-in straight away, even when an older one was already loaded", async () => {
    boot();
    await op("seed", [fake.credential(HOUR)]);
    const first = await call("GET", "/app/week?from=2026-11-09&to=2026-11-15");
    expect(first.status, first.text).toBe(200);
    // Signing in again replaces the stored credential; the next read must use it.
    const oldAccess = fake.access;
    const login = await begin();
    expect((await complete(redirectFor(login))).status).toBe(200);
    fake.seen = [];
    const second = await call("GET", "/app/week?from=2026-11-09&to=2026-11-15");
    expect(second.status, second.text).toBe(200);
    expect(JSON.parse(second.text).sources.skylight).toBe("ok");
    // Not one request went out with the replaced access token (the library would heal after a 401, but late).
    expect(oldAccess).not.toBe(fake.access);
    expect(fake.apiCalls().map((c) => c.auth)).not.toContain(`Bearer ${oldAccess}`);
    expect(fake.apiCalls().length).toBeGreaterThan(0);
  });

  it("lets a pending sign-in be used once", async () => {
    boot();
    const login = await begin();
    expect((await complete(redirectFor(login))).status).toBe(200);
    const again = await complete(redirectFor(login));
    expect(again.status).toBe(400);
    expect(again.text).toContain("no sign-in in progress");
    expect(fake.codeGrants).toHaveLength(1);
  });

  it("refuses an address from a different sign-in and stores nothing", async () => {
    boot();
    const login = await begin();
    const res = await complete(redirectFor(login, "good-code", "not-the-state"));
    expect(res.status).toBe(400);
    expect(res.text).not.toContain("not-the-state");
    expect(fake.codeGrants).toEqual([]);
    expect((await op("raw")).result).toBeNull();
  });

  it("shows a fixed message when Skylight refuses the code, and never echoes what was pasted", async () => {
    boot();
    const login = await begin();
    const res = await complete(redirectFor(login, "SECRET-looking-code"));
    expect(res.status).toBe(400);
    expect(res.text).not.toContain("SECRET-looking-code");
    expect(res.text).not.toContain("invalid_grant");
    expect((await op("raw")).result).toBeNull();
  });

  it("refuses an address that is not Skylight's, without contacting Skylight", async () => {
    boot();
    await begin();
    const res = await complete("https://evil.example.com/welcome?code=good-code&state=x");
    expect(res.status).toBe(400);
    expect(res.text).not.toContain("evil.example.com");
    expect(fake.codeGrants).toEqual([]);
  });
});
