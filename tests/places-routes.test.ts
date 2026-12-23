/**
 * Address search (David, 2026-11-28): /app/places and "Find address" on /app/add, through the real Worker
 * in workerd against a fake Places API, a fake Skylight and a fake Cloudflare Access. Nothing here touches
 * Google. The key is a placeholder.
 *
 * Each test names the production change that would make it fail.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeGoogle, FakePlaces, FakeSkylight, GOOGLE_CALENDAR, SERVICE_ACCOUNT_KEY, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const USER = "0b6f4c1e-1111-4222-8333-944445555666";
const DISPLAY_ID = "bbbbbbbbbbbbbbbbbbbbbbbb89abcdef.access";
const KEY = "placeholder-places-key";
const BASE = {
  SKYLIGHT_FRAME_ID: "1234567",
  SKYLIGHT_TIMEZONE: "America/Los_Angeles",
  ACCESS_TEAM_DOMAIN: ACCESS_HOST,
  ACCESS_AUD: AUD,
  GOOGLE_CALENDAR_ID: GOOGLE_CALENDAR,
  GOOGLE_SERVICE_ACCOUNT_KEY: SERVICE_ACCOUNT_KEY,
  DISPLAY_CLIENT_ID: DISPLAY_ID,
};
const READY = { ...BASE, PLACES_API_KEY: KEY };

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
let google: FakeGoogle;
let places: FakePlaces;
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

async function accessToken(display = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const who = display ? { sub: "", common_name: DISPLAY_ID } : { sub: USER, email: "person@example.com" };
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...who }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

async function boot(bindings: Record<string, string>): Promise<void> {
  fake = new FakeSkylight();
  fake.accessKeys = { keys: [keys.jwk] };
  google = new FakeGoogle();
  google.delayMs = 0;
  places = new FakePlaces();
  logs = [];
  mf = start(built, { fake, google, places, bindings, sessionClass: "TestSession", logs });
  await mf.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "seed", args: [fake.credential(HOUR)] }) });
  await mf.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "google:seed", args: [google.token(HOUR)] }) });
}

async function send(method: string, path: string, opts: { display?: boolean; json?: unknown; form?: string; origin?: string | null; contentType?: string } = {}) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await accessToken(opts.display) };
  let body: string | undefined;
  if (method === "POST" && opts.origin !== null) headers["Origin"] = opts.origin ?? ORIGIN;
  if (opts.json !== undefined) {
    headers["Content-Type"] = opts.contentType ?? "application/json";
    body = typeof opts.json === "string" ? opts.json : JSON.stringify(opts.json);
  } else if (opts.form !== undefined) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = opts.form;
  }
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method, headers, body });
  const text = await res.text();
  return { status: res.status, text, json: () => JSON.parse(text) };
}

const reply = (...texts: unknown[]) => ({ suggestions: texts.map((t) => ({ placePrediction: { text: { text: t } } })) });
const writes = () => [...fake.creates, ...google.seen.filter((s) => s.method !== "GET" && s.host !== "oauth2.googleapis.com")];
const FORM = (location: string) => new URLSearchParams({ title: "Dentist", date: "2026-12-02", startTime: "15:00", endTime: "16:00", location }).toString();

describe("/app/places", () => {
  it("asks Google once by POST with the key in a header, the text in the body, and answers only the texts (fails if the key or text went in the URL, or the field mask was dropped)", async () => {
    await boot(READY);
    places.body = reply("Main Street Dental, Main St, Springfield, IL, USA", "Main St, Peoria, IL, USA");
    const res = await send("POST", "/app/places", { json: { input: "  main st dental " } });
    expect(res.status, res.text).toBe(200);
    expect(res.json()).toEqual({ status: "ok", suggestions: ["Main Street Dental, Main St, Springfield, IL, USA", "Main St, Peoria, IL, USA"] });
    expect(places.seen.length).toBe(1);
    const [seen] = places.seen;
    expect(seen.method).toBe("POST");
    expect(seen.path).toBe("/v1/places:autocomplete");
    expect(seen.headers["x-goog-api-key"]).toBe(KEY);
    expect(seen.headers["x-goog-fieldmask"]).toBe("suggestions.placePrediction.text.text,suggestions.placePrediction.distanceMeters");
    expect(JSON.parse(seen.body)).toEqual({ input: "main st dental", languageCode: "en" });
    expect(res.text).not.toContain(KEY);
  });

  it("answers the display (the wall) the same way (fails if only a person could search)", async () => {
    await boot(READY);
    places.body = reply("Main St, Springfield, IL, USA");
    const res = await send("POST", "/app/places", { display: true, json: { input: "main st" } });
    expect(res.status, res.text).toBe(200);
    expect(res.json().suggestions).toEqual(["Main St, Springfield, IL, USA"]);
  });

  it("leans toward home when PLACES_BIAS is a lat,lon, and sends no bias when it is not (fails if a bad value were sent or a good one dropped)", async () => {
    await boot({ ...READY, PLACES_BIAS: "39.8, -89.66" });
    await send("POST", "/app/places", { json: { input: "main st" } });
    expect(JSON.parse(places.seen[0].body).locationBias).toEqual({ circle: { center: { latitude: 39.8, longitude: -89.66 }, radius: 15_000 } });
    await mf!.dispose();
    await boot({ ...READY, PLACES_BIAS: "home" });
    await send("POST", "/app/places", { json: { input: "main st" } });
    expect(JSON.parse(places.seen[0].body).locationBias).toBeUndefined();
  });

  it("with no key it says not_configured and never asks Google (fails if an empty key were sent)", async () => {
    await boot({ ...BASE, PLACES_API_KEY: "  " });
    const res = await send("POST", "/app/places", { json: { input: "main st" } });
    expect(res.status).toBe(503);
    expect(res.json()).toEqual({ status: "not_configured" });
    expect(places.seen).toEqual([]);
  });

  it("refuses under 3 letters, over 100, a new line, or no text, without asking Google or counting (fails if the length check went)", async () => {
    await boot({ ...READY, PLACES_DAILY_LIMIT: "1" });
    for (const input of ["ab", "x".repeat(101), "main\nst", 42, undefined]) {
      const res = await send("POST", "/app/places", { json: { input } });
      expect(res.status).toBe(400);
      expect(res.json()).toEqual({ status: "invalid_query" });
    }
    expect(places.seen).toEqual([]);
    expect((await send("POST", "/app/places", { json: { input: "main st" } })).status).toBe(200);
  });

  it("stops at the daily cap before asking Google (fails if the cap were not counted or checked)", async () => {
    await boot({ ...READY, PLACES_DAILY_LIMIT: "2" });
    places.body = reply("Main St");
    expect((await send("POST", "/app/places", { json: { input: "main st" } })).status).toBe(200);
    expect((await send("POST", "/app/places", { json: { input: "main st" } })).status).toBe(200);
    const third = await send("POST", "/app/places", { json: { input: "main st" } });
    expect(third.status).toBe(429);
    expect(third.json()).toEqual({ status: "over_limit" });
    expect(places.seen.length).toBe(2);
  });

  it("keeps only clean one-line texts: at most 5, no repeats, none over 200 (fails if Google's reply were passed through)", async () => {
    await boot(READY);
    places.body = { suggestions: [...reply("A St", "A St", "B St", "C\nSt", "x".repeat(201), 7, " D St ").suggestions, { placePrediction: null }, ...reply("E St", "F St", "G St", "H St").suggestions] };
    const res = await send("POST", "/app/places", { json: { input: "main st" } });
    expect(res.json()).toEqual({ status: "ok", suggestions: ["A St", "D St", "E St", "F St", "G St"] });
  });

  it("maps Google's 429 to over_limit and anything else to unavailable, with nothing of Google's reply (fails if Google's error were passed on)", async () => {
    await boot(READY);
    places.status = 429;
    places.body = { error: { message: "quota exceeded for key placeholder" } };
    let res = await send("POST", "/app/places", { json: { input: "main st" } });
    expect([res.status, res.json()]).toEqual([429, { status: "over_limit" }]);
    places.status = 403;
    places.body = { error: { message: "API key not valid" } };
    res = await send("POST", "/app/places", { json: { input: "main st" } });
    expect([res.status, res.json()]).toEqual([503, { status: "unavailable" }]);
    places.status = 200;
    places.body = "<html>not json</html>";
    res = await send("POST", "/app/places", { json: { input: "main st" } });
    expect([res.status, res.json()]).toEqual([503, { status: "unavailable" }]);
  });

  it("refuses another origin, a missing Origin, a GET and a form body, without asking Google (fails if the same-origin or JSON check went)", async () => {
    await boot(READY);
    expect((await send("POST", "/app/places", { json: { input: "main st" }, origin: "https://evil.example.com" })).status).toBe(403);
    expect((await send("POST", "/app/places", { json: { input: "main st" }, origin: null })).status).toBe(403);
    expect((await send("GET", "/app/places")).status).toBe(405);
    expect((await send("POST", "/app/places", { json: "input=main+st", contentType: "application/x-www-form-urlencoded" })).status).toBe(415);
    expect(places.seen).toEqual([]);
  });

  it("logs nothing of what was typed or of the key (fails if a search were logged)", async () => {
    await boot(READY);
    places.body = reply("Secret Clinic, Elm St");
    await send("POST", "/app/places", { json: { input: "secret clinic" } });
    const all = logs.join("\n");
    expect(all).not.toContain("secret clinic");
    expect(all).not.toContain("Secret Clinic");
    expect(all).not.toContain(KEY);
  });
});

describe("Find address on /app/add", () => {
  it("shows the Find button only when search is set up (fails if it showed with no key)", async () => {
    await boot(READY);
    expect((await send("GET", "/app/add")).text).toContain('formaction="/app/add/find"');
    await mf!.dispose();
    await boot(BASE);
    expect((await send("GET", "/app/add")).text).not.toContain("/app/add/find");
  });

  it("lists the matches as buttons, escaped, keeping what was typed, and writes nothing (fails if a match were not escaped or the form lost its values)", async () => {
    await boot(READY);
    places.body = reply('<img src=x onerror="alert(1)">, Main St', "Main St, Peoria, IL, USA");
    const res = await send("POST", "/app/add/find", { form: FORM("main st") });
    expect(res.status, res.text).toBe(200);
    expect(res.text).toContain("Pick the address");
    expect(res.text).not.toContain("<img");
    expect(res.text).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;, Main St");
    expect(res.text.match(/name="pick"/g)?.length).toBe(2);
    expect(res.text).toContain('value="Dentist"');
    expect(res.text).toContain('action="/app/add/edit"');
    expect(writes()).toEqual([]);
  });

  it("a picked match fills Where and shows the form again (fails if the pick were dropped)", async () => {
    await boot(READY);
    const res = await send("POST", "/app/add/find", { form: `${FORM("main st")}&pick=${encodeURIComponent("Main St, Peoria, IL, USA")}` });
    expect(res.status).toBe(200);
    expect(res.text).toContain('value="Main St, Peoria, IL, USA"');
    expect(res.text).toContain('value="Dentist"');
    expect(places.seen).toEqual([]);
    expect(writes()).toEqual([]);
  });

  it("a pick with a control character is ignored and Where stays as typed (fails if any pick were trusted)", async () => {
    await boot(READY);
    const res = await send("POST", "/app/add/find", { form: `${FORM("main st")}&pick=${encodeURIComponent("Evil St")}` });
    expect(res.text).toContain('value="main st"');
    expect(res.text).not.toContain("Evil");
  });

  it("too short, no matches and a failure each say so on the form, in words, with no Google text (fails if the error page lost the form)", async () => {
    await boot(READY);
    let res = await send("POST", "/app/add/find", { form: FORM("ab") });
    expect(res.status).toBe(400);
    expect(res.text).toContain("at least 3 letters");
    expect(res.text).toContain('value="Dentist"');
    res = await send("POST", "/app/add/find", { form: FORM("zzzq") });
    expect(res.text).toContain("No addresses found");
    places.status = 500;
    places.body = { error: { message: "backend error detail" } };
    res = await send("POST", "/app/add/find", { form: FORM("main st") });
    expect(res.status).toBe(503);
    expect(res.text).toContain("answering right now");
    expect(res.text).not.toContain("backend error detail");
    expect(res.text).toContain('value="Dentist"');
  });

  it("refuses another origin (fails if the find page skipped the Origin check)", async () => {
    await boot(READY);
    const res = await send("POST", "/app/add/find", { form: FORM("main st"), origin: "https://evil.example.com" });
    expect(res.status).toBe(403);
    expect(places.seen).toEqual([]);
  });
});

describe("where searches lean (Home on the wall, 2026-11-28)", () => {
  const centre = () => JSON.parse(places.seen[places.seen.length - 1]!.body).locationBias?.circle.center;

  it("the wall's Home leans its search, is remembered, and the phone page then leans the same way (fails if near were ignored or not kept)", async () => {
    await boot({ ...READY, PLACES_BIAS: "37.40,-121.90" });
    places.body = reply("Costco Wholesale, Peoria, IL, USA");
    await send("POST", "/app/places", { display: true, json: { input: "costco", near: { lat: 39.81, lon: -89.66 } } });
    expect(centre()).toEqual({ latitude: 39.81, longitude: -89.66 });
    await send("POST", "/app/add/find", { form: FORM("costco") });
    expect(centre()).toEqual({ latitude: 39.81, longitude: -89.66 });
  });

  it("a person cannot move home: their near is ignored (fails if any signed-in request could set it)", async () => {
    await boot({ ...READY, PLACES_BIAS: "37.40,-121.90" });
    await send("POST", "/app/places", { json: { input: "costco", near: { lat: 10.5, lon: 20.5 } } });
    expect(centre()).toEqual({ latitude: 37.4, longitude: -121.9 });
    await send("POST", "/app/add/find", { form: FORM("costco") });
    expect(centre()).toEqual({ latitude: 37.4, longitude: -121.9 });
  });

  it("a near finer than 2 decimals or off the globe is ignored and PLACES_BIAS stands (fails if a house-level point were kept)", async () => {
    await boot({ ...READY, PLACES_BIAS: "37.40,-121.90" });
    for (const near of [{ lat: 39.8063, lon: -89.66 }, { lat: 95, lon: 0 }, { lat: "39.81", lon: -89.66 }, [39.81, -89.66]]) {
      await send("POST", "/app/places", { display: true, json: { input: "costco", near } });
      expect(centre()).toEqual({ latitude: 37.4, longitude: -121.9 });
    }
  });

  it("with no Home and no PLACES_BIAS there is no lean at all (fails if a default point were invented)", async () => {
    await boot(READY);
    await send("POST", "/app/places", { display: true, json: { input: "costco" } });
    expect(centre()).toBeUndefined();
  });
});

describe("nearest first (2026-11-28: \"costco\" from Springfield gave San Francisco, Richmond, Sunnyvale)", () => {
  const near = (text: string, distanceMeters?: number) => ({ placePrediction: { text: { text }, ...(distanceMeters === undefined ? {} : { distanceMeters }) } });

  it("asks with a 15 km circle and an origin at home, and puts the nearest first (fails if the origin or the sort went)", async () => {
    await boot(READY);
    places.body = { suggestions: [near("Costco, Chicago", 32_000), near("Costco, Decatur", 24_000), near("Costco, Peoria", 8_000), near("Costco, Rockford", 60_000)] };
    const res = await send("POST", "/app/places", { display: true, json: { input: "costco", near: { lat: 39.81, lon: -89.66 } } });
    expect(res.json().suggestions).toEqual(["Costco, Peoria", "Costco, Decatur", "Costco, Chicago", "Costco, Rockford"]);
    const body = JSON.parse(places.seen[0]!.body);
    expect(body.locationBias.circle.radius).toBe(15_000);
    expect(body.origin).toEqual({ latitude: 39.81, longitude: -89.66 });
  });

  it("without distances Google's order stands, and one without a distance goes after those with one (fails if it shuffled)", async () => {
    await boot(READY);
    places.body = { suggestions: [near("B"), near("A"), near("C")] };
    expect((await send("POST", "/app/places", { display: true, json: { input: "abc" } })).json().suggestions).toEqual(["B", "A", "C"]);
    places.body = { suggestions: [near("No distance"), near("Far", 9_000), near("Near", 1_000), near("Bad", -5)] };
    expect((await send("POST", "/app/places", { display: true, json: { input: "abc" } })).json().suggestions).toEqual(["Near", "Far", "No distance", "Bad"]);
  });

  it("with no home at all there is no origin (fails if a default point were invented)", async () => {
    await boot(READY);
    await send("POST", "/app/places", { display: true, json: { input: "costco" } });
    expect(JSON.parse(places.seen[0]!.body).origin).toBeUndefined();
  });
});

describe("Where's type-ahead on /app/add (David, 2026-12-06: the wall suggests addresses as you type)", () => {
  it("with search set up the page loads /app/where.js and its CSP opens for its own origin only; without, it is not loaded (fails if the CSP opened wider or always)", async () => {
    await boot(READY);
    const res = await mf!.dispatchFetch(`${ORIGIN}/app/add`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() } });
    const html = await res.text();
    expect(html).toContain('<script src="/app/where.js" defer></script>');
    expect(html.match(/<script[^>]*>[^<]*/g)).toEqual(['<script src="/app/shell.js" defer>', '<script src="/app/where.js" defer>']);
    expect(html).toContain("data-places");
    const csp = res.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain("connect-src 'self';");
    expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline|https?:/);
    // The no-script path stays on the page for a phone that does not run it.
    expect(html).toContain('formaction="/app/add/find"');
    await mf!.dispose();
    await boot(BASE);
    const off = await mf!.dispatchFetch(`${ORIGIN}/app/add`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() } });
    expect(await off.text()).not.toContain("where.js");
    expect(off.headers.get("Content-Security-Policy")).toBe("default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; font-src 'self'; img-src data:; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  });

  it("a title that spells the marker does not turn the script on (fails if family text could load it)", async () => {
    await boot(BASE);
    const res = await send("POST", "/app/add/edit", { form: new URLSearchParams({ title: 'x data-places autocomplete="off" aria-autocomplete="list" y', date: "2026-12-02", startTime: "15:00", endTime: "16:00" }).toString() });
    expect(res.text).not.toContain("where.js");
  });

  it("/app/where.js is served as script, behind Access, and asks only /app/places (fails if it called another host or put suggestions in as markup)", async () => {
    await boot(READY);
    const res = await mf!.dispatchFetch(`${ORIGIN}/app/where.js`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() } });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/javascript");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const js = await res.text();
    expect(js.match(/fetch\(/g)).toHaveLength(1);
    expect(js).toContain('fetch("/app/places"');
    expect(js).not.toMatch(/https?:\/\/|innerHTML|insertAdjacentHTML|outerHTML|document\.write|eval\(/);
    const anon = await mf!.dispatchFetch(`${ORIGIN}/app/where.js`);
    expect(anon.status).not.toBe(200);
  });
});
