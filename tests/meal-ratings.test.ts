/**
 * Thumbs up or down on a meal (David, 2026-12-24; worker/meal-ratings.ts): rated on phones, read by the Pi with the
 * day's meals. Runs in workerd against a fake Skylight and a fake Cloudflare Access.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { mealKey } from "../worker/meal-key";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const BASE = {
  SKYLIGHT_FRAME_ID: "1234567",
  SKYLIGHT_TIMEZONE: "America/Los_Angeles",
  ACCESS_TEAM_DOMAIN: ACCESS_HOST,
  ACCESS_AUD: AUD,
  SKYLIGHT_WRITE_CALENDAR: "21",
  DISPLAY_CLIENT_ID: DISPLAY_ID,
};
const SKY = { ...BASE, WRITE_BACKEND: "skylight" };
const DAY = "2026-11-12";

const CATEGORIES = {
  data: [
    { id: "30", type: "meal_category", attributes: { label: "Breakfast" } },
    { id: "31", type: "meal_category", attributes: { label: "Dinner" } },
    { id: "32", type: "meal_category", attributes: { label: "Lunch" } },
    { id: "33", type: "meal_category", attributes: { label: "Snack" } },
  ],
};

/** A one-off dinner for Parent One, and a breakfast that repeats every Thursday. */
function sittings() {
  return {
    data: [
      {
        id: "801",
        type: "meal_sitting",
        attributes: { summary: "Tacos", instances: [DAY], recurring: false, rrule: null, description: "Brown the beef.\nhttps://www.example.com/tacos", note: null },
        relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: null }, profiles: { data: [{ id: "11", type: "category" }] } },
      },
      {
        id: "802",
        type: "meal_sitting",
        attributes: { summary: "Oatmeal", instances: ["2026-11-05", DAY, "2026-11-19"], recurring: true, rrule: "FREQ=WEEKLY;INTERVAL=1;WKST=SU;BYDAY=TH", description: null, note: null },
        relationships: { meal_category: { data: { id: "30" } }, meal_recipe: { data: null }, profiles: { data: [] } },
      },
    ],
  };
}

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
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

async function boot(bindings: Record<string, string> = SKY): Promise<void> {
  fake = new FakeSkylight();
  fake.accessKeys = { keys: [keys.jwk] };
  fake.mealSittings = sittings();
  fake.mealCategories = CATEGORIES;
  fake.categories = { data: ["Parent One", "Parent Two"].map((label, i) => ({ id: String(11 + i), type: "category", attributes: { label, color: "#112233", linked_to_profile: true } })) };
  logs = [];
  mf = start(built, { fake, bindings, sessionClass: "TestSession", logs });
  await call("seed", fake.credential(HOUR));
}

async function call<T = any>(op: string, ...args: unknown[]): Promise<T> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op, args }) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return (JSON.parse(text) as { result: T }).result;
}

async function ref(id: string, date = DAY): Promise<{ id: string; date: string; version: string }> {
  const read = await call("mealSittings", { from: date, to: date });
  const meal = read.data.find((m: any) => m.id === id);
  expect(meal, `meal ${id} on ${date}`).toBeTruthy();
  return { id, date, version: meal.version };
}
let user = "phone-one";
async function accessToken(display: boolean | string = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const who = display ? { sub: "", common_name: display === true ? DISPLAY_ID : display } : { sub: user, email: "person@example.com" };
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...who }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

async function send(method: string, path: string, opts: { display?: boolean | string; json?: unknown; origin?: string } = {}) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await accessToken(opts.display) };
  let body: string | undefined;
  if (method === "POST") headers["Origin"] = opts.origin ?? ORIGIN;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  }
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method, headers, body });
  const text = await res.text();
  return { status: res.status, text, json: () => JSON.parse(text) };
}


const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
async function post(path: string, form: Record<string, string | string[]>, opts: { display?: boolean; origin?: string } = {}) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await accessToken(opts.display), Origin: opts.origin ?? ORIGIN, "Content-Type": "application/x-www-form-urlencoded" };
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(form)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x);
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method: "POST", headers, body: body.toString() });
  const text = await res.text();
  return { status: res.status, text };
}

type Page = Awaited<ReturnType<typeof post>>;
/** Rates as the phone `who`, answering "Who are you?" when it is asked. */
async function rate(who: string, name: string, vote: string, id = "801"): Promise<Page> {
  user = who;
  const r = await ref(id);
  const res = await post("/app/meal-plan/rate", { ...r, vote });
  return res.text.includes("Who are you?") ? post("/app/meal-plan/rate/name", { ...r, vote, name }) : res;
}
const pressed = (html: string): string[] => [...html.matchAll(/value="(\w+)" class="btn thumb" aria-pressed="(\w+)".*?<span>([^<]*)<\/span>/g)].map((m) => `${m[3]} ${m[2]} sends ${m[1]}`);
const wallRating = async (): Promise<unknown> => (await send("GET", `/app/meals?from=${DAY}&to=${DAY}`, { display: true })).json().items.find((m: any) => m.title.toLowerCase().startsWith("taco"))?.rating;

describe("a meal's name as its key", () => {
  it("letter case, spacing and an end mark are the same meal; other words are not", () => {
    for (const t of ["tacos", " Tacos ", "TACOS!", "Tacos."]) expect(mealKey(t)).toBe("tacos");
    expect(mealKey("Fish  \n tacos")).toBe("fish tacos");
    expect(mealKey("Taco night")).not.toBe(mealKey("Tacos"));
    for (const t of ["", "  ", "...", null, undefined]) expect(mealKey(t)).toBeNull();
  });
});

describe("rating a meal", () => {
  it("asks who is rating once, then the tap itself saves and the meal shows it", async () => {
    await boot();
    user = "phone-one";
    const asked = await post("/app/meal-plan/rate", { ...(await ref("801")), vote: "up" });
    expect(asked.text).toContain("Who are you?");
    expect(asked.text).toContain('name="vote" value="up"');
    expect(await wallRating()).toBeUndefined();
    const named = await post("/app/meal-plan/rate/name", { ...(await ref("801")), vote: "up", name: "Parent One" });
    expect(named.status, named.text).toBe(200);
    expect(pressed(named.text)).toEqual(["Like 1 true sends none", "Dislike false sends down"]);
    const again = await post("/app/meal-plan/rate", { ...(await ref("801")), vote: "down" });
    expect(again.text).not.toContain("Who are you?");
    expect(pressed(again.text)).toEqual(["Like false sends up", "Dislike 1 true sends none"]);
    expect(await wallRating()).toEqual({ up: [], down: ["Parent One"] });
  });

  it("each person has one rating: two phones at once both count, a second tap changes only its own, none takes it back", async () => {
    await boot();
    await rate("phone-one", "Parent One", "up");
    await rate("phone-two", "Parent Two", "none");
    const r = await ref("801");
    const both = ["phone-one", "phone-two"].map((who) => { user = who; return post("/app/meal-plan/rate", { ...r, vote: "down" }); });
    await Promise.all(both);
    expect(await wallRating()).toEqual({ up: [], down: ["Parent One", "Parent Two"] });
    // The same rating sent twice (a double tap) is one rating.
    await rate("phone-one", "", "up");
    await rate("phone-one", "", "up");
    expect(await wallRating()).toEqual({ up: ["Parent One"], down: ["Parent Two"] });
    await rate("phone-one", "", "none");
    await rate("phone-two", "", "none");
    expect(await wallRating()).toBeUndefined();
  });

  it("stays with the meal's name when Skylight gives the meal a new id, and isn't on a meal with another name", async () => {
    await boot();
    await rate("phone-one", "Parent One", "up");
    const meal = (fake.mealSittings as any).data[0];
    meal.id = "999";
    meal.attributes.summary = "tacos ";
    expect(await wallRating()).toEqual({ up: ["Parent One"], down: [] });
    meal.attributes.summary = "Taco night";
    expect(await wallRating()).toBeUndefined();
  });

  it("the list shows the counts on a rated meal only", async () => {
    await boot();
    await rate("phone-one", "Parent One", "up");
    const list = await send("GET", `/app/meal-plan?date=${DAY}`);
    expect(list.status, list.text).toBe(200);
    expect((list.text.match(/class="rated"/g) ?? []).length).toBe(1);
    expect(list.text).toMatch(/Tacos<\/b>(?:(?!<\/button>).)*1<span class="sr"> liked it/s);
  });

  it("writes nothing to Skylight and logs no meal and no name", async () => {
    await boot();
    const before = JSON.stringify(fake.mealSittings);
    await rate("phone-one", "Parent One", "up");
    expect(JSON.stringify(fake.mealSittings)).toBe(before);
    const line = logs.filter((l) => l.includes("meal-rating")).at(-1);
    expect(line).toContain('"outcome":"ok"');
    expect(logs.join("\n")).not.toMatch(/tacos|parent one/i);
  });

  it("names are escaped, and a name that isn't one of Skylight's people is asked for again", async () => {
    await boot();
    user = "phone-one";
    const odd = await post("/app/meal-plan/rate/name", { ...(await ref("801")), vote: "up", name: "<b>Nobody</b>" });
    expect(odd.text).toContain("Who are you?");
    expect(odd.text).not.toContain("<b>Nobody");
    expect(await wallRating()).toBeUndefined();
  });

  it("refuses another site's form, the display, and a rating that isn't one", async () => {
    await boot();
    user = "phone-one";
    const r = await ref("801");
    expect((await post("/app/meal-plan/rate", { ...r, vote: "up" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post("/app/meal-plan/rate", { ...r, vote: "up" }, { display: true })).status).toBe(403);
    expect((await post("/app/meal-plan/rate", { ...r, vote: "love" })).status).toBe(400);
    expect((await post("/app/meal-plan/rate", { ...r, version: "0", vote: "up" })).status).toBe(409);
    expect(await wallRating()).toBeUndefined();
  });
});
