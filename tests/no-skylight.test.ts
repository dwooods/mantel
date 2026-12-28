/**
 * A household with no Skylight (SKYLIGHT_FRAME_ID "none", from npm run setup): Google's events, Mantel's own meals and
 * the people named in the settings, from the first open. Run in workerd against fakes that also count every call, so
 * "never asks Skylight" is seen, not assumed. No real Google account is touched.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeGoogle, FakeSkylight, GOOGLE_CALENDAR, SERVICE_ACCOUNT_KEY, start, type Built } from "./helpers/workerd";
import { householdPeople } from "../worker/household";

const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const USER = "0b6f4c1e-1111-4222-8333-944445555666";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const FAMILY = "family_calendar@calendar.example.com";
const ENV: Record<string, string> = {
  SKYLIGHT_FRAME_ID: "none",
  SKYLIGHT_TIMEZONE: "America/Los_Angeles",
  ACCESS_TEAM_DOMAIN: ACCESS_HOST,
  ACCESS_AUD: AUD,
  GOOGLE_CALENDAR_ID: GOOGLE_CALENDAR,
  GOOGLE_READ_CALENDARS: FAMILY,
  GOOGLE_SERVICE_ACCOUNT_KEY: SERVICE_ACCOUNT_KEY,
  DISPLAY_CLIENT_ID: DISPLAY_ID,
  WRITE_BACKEND: "google",
  HOUSEHOLD_PEOPLE: "Avery;Blake",
};
const DAY = "2026-11-12"; // a Thursday

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
let google: FakeGoogle;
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

const timed = (id: string, summary: string, start: string, end: string, more = {}) => ({ id, status: "confirmed", summary, start: { dateTime: start }, end: { dateTime: end }, updated: "2026-11-01T08:00:00.000Z", ...more });

/** A first start: nothing seeded but Google's token, and no Skylight sign-in anywhere. */
async function boot(env: Record<string, string> = {}): Promise<void> {
  fake = new FakeSkylight();
  fake.accessKeys = { keys: [keys.jwk] };
  google = new FakeGoogle();
  google.delayMs = 5;
  google.others[FAMILY] = [];
  google.items = [timed("abc123", "Dentist", `${DAY}T10:00:00-08:00`, `${DAY}T11:00:00-08:00`)];
  logs = [];
  mf = start(built, { fake, google, bindings: { ...ENV, ...env }, sessionClass: "TestSession", logs });
  await call("google:seed", google.token(HOUR));
}
const skylightCalls = () => fake.seen.filter((s) => s.host !== ACCESS_HOST);

async function call<T = any>(op: string, ...args: unknown[]): Promise<T> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op, args }) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return (JSON.parse(text) as { result: T }).result;
}
async function accessToken(display = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const who = display ? { sub: "", common_name: DISPLAY_ID } : { sub: USER, email: "person@example.com" };
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...who }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}
async function send(method: string, path: string, opts: { display?: boolean; json?: unknown; form?: Record<string, string>; origin?: string } = {}) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await accessToken(opts.display) };
  if (method === "POST") headers["Origin"] = opts.origin ?? ORIGIN;
  if (opts.json) headers["Content-Type"] = "application/json";
  if (opts.form) headers["Content-Type"] = "application/x-www-form-urlencoded";
  const body = opts.json ? JSON.stringify(opts.json) : opts.form ? new URLSearchParams(opts.form).toString() : undefined;
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method, headers, body, redirect: "manual" });
  const text = await res.text();
  return { status: res.status, text, json: () => JSON.parse(text) };
}

describe("a household with no Skylight", () => {
  it("shows events, meals and people on Mantel and the phone from the first open, and never asks Skylight (fails without the setting)", async () => {
    await boot();
    const week = (await send("GET", `/app/week?from=${DAY}`, { display: true })).json();
    expect(week.sources).toEqual({ skylight: "not_configured", google: "ok" });
    expect(week.events).toMatchObject({ status: "ok", items: [{ title: "Dentist" }] });
    expect(week.meals).toEqual({ status: "ok", items: [] });
    expect(week.profiles.items.map((p: any) => p.label)).toEqual(["Avery", "Blake"]);
    for (const path of ["/app/calendar", "/app/meal-plan", "/app/add", "/app/setup?tab=calendars", "/app/trivia", "/app/polls"]) {
      const page = await send("GET", path);
      expect(page.status, path).toBe(200);
      expect(page.text, path).not.toMatch(/work(s)? with the Skylight calendar only|isn't set up yet|aren't set up yet|turned off in Manage/);
    }
    expect(skylightCalls()).toEqual([]);
  });

  it("adds an event for a person in Google, and a meal in Mantel, and reads both back (fails if either write went nowhere)", async () => {
    await boot();
    const key = (await call("calendarChoices")).data.choices[0].key;
    const event = await call("createEvent", { title: "Recital", start: `${DAY}T14:00`, end: `${DAY}T15:00`, people: ["Blake"], calendar: key });
    expect(event).toMatchObject({ ok: true, data: { confirmed: true, event: { profiles: ["Blake"] } } });
    expect(await call("createMeal", { title: "Tacos", date: DAY, category: "Dinner" })).toMatchObject({ ok: true, data: { confirmed: true } });
    expect((await call("events", { from: DAY, to: DAY })).data.map((e: any) => [e.title, e.profiles])).toEqual([["Dentist", []], ["Recital", ["Blake"]]]);
    expect((await call("mealSittings", { from: DAY, to: DAY })).data.map((m: any) => m.title)).toEqual(["Tacos"]);
    expect(skylightCalls()).toEqual([]);
  });

  it("offers no Skylight sign-in and no switch, and refuses both when asked for directly (fails if only the buttons were hidden)", async () => {
    await boot();
    const manage = (await send("GET", "/app/setup?tab=skylight")).text;
    expect(manage).toContain("Mantel is set up without Skylight.");
    expect(manage).toContain("Google Calendar: Working");
    expect(manage).not.toMatch(/Start Sign-in|Run without Skylight|Skylight: /);
    expect((await send("POST", "/app/setup/skylight/begin")).status).toBe(409);
    expect((await send("POST", "/app/setup/fallback", { form: { on: "off" } })).status).toBe(503);
    expect(await call("fallback")).toBe(true);
    expect(skylightCalls()).toEqual([]);
  });

  it("says it isn't set up when Google isn't, never an empty calendar (fails if the session object alone counted)", async () => {
    await boot({ GOOGLE_SERVICE_ACCOUNT_KEY: "" });
    const res = await send("GET", "/app/week", { display: true });
    expect([res.status, res.json()]).toEqual([503, { error: "not_configured" }]);
  });

  it("a write setting that says Skylight contradicts it, so writes are refused (fails if it were ignored)", async () => {
    await boot({ WRITE_BACKEND: "skylight" });
    expect((await send("GET", "/app/setup?tab=skylight")).text).toContain("Refused: the write setting");
  });

  it("only the word none means it: the template's placeholder says to run setup (fails if any non-id counted)", async () => {
    await boot({ SKYLIGHT_FRAME_ID: "your_frame_id" });
    const manage = (await send("GET", "/app/setup?tab=skylight")).text;
    expect(manage).toContain("npm run setup");
    expect(manage).not.toContain("Mantel is set up without Skylight.");
  });
});

describe("the people in the settings", () => {
  it("keep their ids when the list changes order, so events stay with their person (fails with ids by position)", () => {
    const id = (raw: string, name: string) => householdPeople(raw).find((p) => p.label === name)?.id;
    expect(id("Avery;Blake", "Blake")).toBe(id("Blake; Casey;Avery", "Blake"));
    expect(id("Avery", "Avery")).toMatch(/^\d{1,20}$/);
  });
  it("leaves out blank, repeated and over-long names, and stops at ten", () => {
    expect(householdPeople(`Avery;; avery ;${"x".repeat(41)};Blake`).map((p) => p.label)).toEqual(["Avery", "Blake"]);
    expect(householdPeople("a;b;c;d;e;f;g;h;i;j;k")).toHaveLength(10);
    expect(householdPeople(undefined)).toEqual([]);
  });
});
