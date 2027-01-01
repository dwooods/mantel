/**
 * The last day of an all-day repeating event (David, 2027-01-01: New Year's Day was missing from Home). Skylight leaves it
 * out when it is asked from that very day, and has it when asked from the day before. Run in workerd against a fake
 * Skylight that does the same; nothing real is read or written.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, toLocalIso } from "../worker/google-events";
import { ACCESS_HOST, build, FakeSkylight, start } from "./helpers/workerd";

/** A zone where it is about noon now. */
const shift = 12 - new Date().getUTCHours();
const ZONE = shift === 0 ? "Etc/GMT" : `Etc/GMT${shift > 0 ? "-" : "+"}${Math.abs(shift)}`;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY = "0123456789abcdef0123456789abcdef.access";
const today = toLocalIso(Date.now(), ZONE).slice(0, 10);

let mf: Miniflare;
let sky: FakeSkylight;
let key: webcrypto.CryptoKey;
const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");
const allDay = (id: string, title: string, from: string, until: string) => ({
  id,
  type: "calendar_event",
  attributes: { summary: title, starts_at: `${from}T00:00:00.000Z`, ends_at: `${until}T00:00:00.000Z`, all_day: true, location: null, recurring: true, editable: false, source: "google" },
  relationships: { categories: { data: [] } },
});
const timed = (id: string, title: string, start: string, end: string) => ({
  id,
  type: "calendar_event",
  attributes: { summary: title, starts_at: start, ends_at: end, all_day: false, location: null, recurring: false, editable: true, source: "skylight" },
  relationships: { categories: { data: [] } },
});

async function get(path: string, who: Record<string, string> = { sub: "sub-mom" }) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }))}.${b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...who }))}`;
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body));
  const res = await mf.dispatchFetch(`${ORIGIN}${path}`, { headers: { "Cf-Access-Jwt-Assertion": `${body}.${b64url(new Uint8Array(sig))}` } });
  return { status: res.status, text: await res.text() };
}

beforeAll(async () => {
  const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  key = pair.privateKey;
  sky = new FakeSkylight();
  sky.accessKeys = { keys: [{ ...((await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>), kid: "test-key-1", alg: "RS256", use: "sig" }] };
  const before = addDays(today, -1);
  const at = (day: string, time: string) => toLocalIso(Date.parse(`${day}T${time}:00Z`) - shift * 3_600_000, ZONE);
  sky.events = {
    data: [
      allDay("901", "New Year's Day", today, addDays(today, 1)),
      allDay("902", "Over Yesterday", before, today),
      timed("903", "Late Movie", at(before, "20:00"), at(today, "00:00")),
      timed("904", "Night Train", at(before, "22:00"), at(today, "23:30")),
    ],
  };
  sky.lastDays = { "901": today };
  mf = start(build("tests/fixtures/wrangler.harness.jsonc"), {
    fake: sky,
    bindings: { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: ZONE, ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY, SKYLIGHT_WRITE_CALENDAR: "21", WRITE_BACKEND: "skylight" },
    sessionClass: "TestSession",
    logs: [],
  });
  await mf.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "seed", args: [sky.credential(3_600_000)] }) });
}, 120_000);
afterAll(() => mf?.dispose());

describe("the last day of an all-day repeating event", () => {
  it.each([
    ["Home", "/app/", { sub: "sub-mom" }],
    ["Calendar", "/app/calendar", { sub: "sub-mom" }],
    ["the kitchen's week", `/app/week?from=${today}`, { common_name: DISPLAY }],
  ] as [string, string, Record<string, string>][])("%s shows it, and nothing that ended the day before", async (_, path, who) => {
    const { status, text } = await get(path, who);
    expect(status).toBe(200);
    expect(text).toMatch(/New Year(&#39;|')s Day/);
    expect(text).toContain("Night Train");
    expect(text).not.toContain("Over Yesterday");
    expect(text).not.toContain("Late Movie");
  });
});
