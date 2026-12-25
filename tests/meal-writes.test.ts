/**
 * Meal edit and delete (step 3, David 2026-11-19): SkylightSession's previewUpdateMeal, updateMeal,
 * previewDeleteMeal and deleteMeal, and the /app/meals routes, run in workerd against a fake Skylight
 * and a fake Cloudflare Access. Nothing here touches real Skylight. The fake's series behaviour (what
 * "one", "future" and "all" do) follows the library's code, not an observation; the first real meal
 * write is David's, on a test meal he picks.
 *
 * Each test names the production change that would make it fail.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const USER = "0b6f4c1e-1111-4222-8333-944445555666";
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
const refused = (code: string) => ({ ok: false, error: { name: expect.any(String), code } });

async function accessToken(display: boolean | string = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const who = display ? { sub: "", common_name: display === true ? DISPLAY_ID : display } : { sub: USER, email: "person@example.com" };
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

describe("preview of a meal edit", () => {
  it("shows the meal as it is and what would change, category and people by name, with no ids, and writes nothing", async () => {
    await boot();
    const r = await ref("801");
    const preview = await call("previewUpdateMeal", { ...r, changes: { title: "Fish tacos", category: "lunch", people: [] } });
    expect(preview).toMatchObject({
      ok: true,
      data: { meal: { title: "Tacos", category: "Dinner", profiles: ["Parent One"], recurring: false, detached: false }, changes: { title: "Fish tacos", category: "Lunch", profiles: [] }, scope: null },
    });
    expect(fake.mealUpdates).toEqual([]);
    // Fails if the preview passes a meal id, a category id or a profile id through to the screen.
    expect(JSON.stringify(preview.data)).not.toMatch(/"801"|"31"|"32"|"11"|profileIds|"version"/);
  });
});

describe("meal edit", () => {
  it("changes a one-off's title, sends no scope, keeps the rest, and reads it back", async () => {
    await boot();
    const done = await call("updateMeal", { ...(await ref("801")), changes: { title: "Fish tacos" } });
    expect(done).toMatchObject({ ok: true, data: { meal: { title: "Fish tacos", category: "Dinner" }, confirmed: true } });
    expect(fake.mealUpdates).toHaveLength(1);
    expect(fake.mealUpdates[0]).toMatchObject({ id: "801", date: DAY, applyTo: null, body: { summary: "Fish tacos", meal_category_id: "31", profile_ids: ["11"], description: "Brown the beef.\nhttps://www.example.com/tacos" } });
  });

  it("sends the category as its id from its name, and people as ids from names; an empty list clears them", async () => {
    await boot();
    await call("updateMeal", { ...(await ref("801")), changes: { category: "Breakfast", people: [] } });
    expect(fake.mealUpdates[0]!.body).toMatchObject({ meal_category_id: "30", profile_ids: [] });
  });

  it("refuses a change of repeat rule at any scope, before the library sees it (not offered from the wall yet)", async () => {
    await boot();
    const r = await ref("801");
    for (const scope of [undefined, "one", "future", "all"]) {
      const edit = { ...r, ...(scope ? { scope } : {}), changes: { repeat: { every: "week", until: null } } };
      expect(await call("previewUpdateMeal", edit)).toEqual(refused("bad_input"));
      expect(await call("updateMeal", edit)).toEqual(refused("bad_input"));
    }
    expect(fake.mealUpdates).toEqual([]);
  });

  it("refuses an unknown category and a category id, before writing", async () => {
    await boot();
    const r = await ref("801");
    expect(await call("updateMeal", { ...r, changes: { category: "Brunch" } })).toEqual(refused("unknown_meal_category"));
    expect(await call("updateMeal", { ...r, changes: { category: "30" } })).toEqual(refused("unknown_meal_category"));
    expect(await call("updateMeal", { ...r, changes: { people: ["11"] } })).toEqual(refused("unknown_person"));
    expect(fake.mealUpdates).toEqual([]);
  });

  it("refuses any field no screen offers (a note, an id, instructions that are not text), and an empty change", async () => {
    await boot();
    const r = await ref("801");
    // Each with an allowed field beside it, so a key that slipped through would be written.
    for (const changes of [{ title: "y", description: 7 }, { title: "y", note: "x" }, { title: "y", date: 7 }, { title: "y", recipeId: "9" }, { title: "y", profileIds: ["11"] }, {}]) {
      expect(await call("updateMeal", { ...r, changes })).toEqual(refused("bad_input"));
    }
    expect(fake.mealUpdates).toEqual([]);
  });

  it("an edit from an old screen is refused as stale, and nothing more is sent", async () => {
    await boot();
    const old = await ref("801");
    await call("updateMeal", { ...(await ref("801")), changes: { title: "Someone else's edit" } });
    expect(await call("updateMeal", { ...old, changes: { title: "Mine" } })).toEqual(refused("stale"));
    expect(fake.mealUpdates).toHaveLength(1);
  });

  it("a repeating meal needs a scope the person chose; with 'one' only that day changes, under a new id", async () => {
    await boot();
    const r = await ref("802");
    expect(await call("updateMeal", { ...r, changes: { title: "Pancakes" } })).toEqual(refused("scope_required"));
    expect(fake.mealUpdates).toEqual([]);
    const done = await call("updateMeal", { ...r, scope: "one", changes: { title: "Pancakes" } });
    expect(done).toMatchObject({ ok: true, data: { meal: { title: "Pancakes", detached: true } } });
    expect(fake.mealUpdates[0]).toMatchObject({ id: "802", date: DAY, applyTo: "one" });
    const after = await call("mealSittings", { from: "2026-11-19", to: "2026-11-19" });
    expect(after.data.find((m: any) => m.id === "802").title).toBe("Oatmeal");
  });

  it("a refused edit does not count against the write limit: twenty stale tries, then a good edit still goes", async () => {
    await boot();
    const old = await ref("801");
    await call("updateMeal", { ...(await ref("801")), changes: { title: "Changed" } });
    for (let i = 0; i < 20; i++) expect(await call("updateMeal", { ...old, changes: { title: "Stale" } })).toEqual(refused("stale"));
    expect(await call("updateMeal", { ...(await ref("801")), changes: { title: "Good" } })).toMatchObject({ ok: true });
  }, 60_000);

  it("a one-off refuses a scope", async () => {
    await boot();
    expect(await call("updateMeal", { ...(await ref("801")), scope: "all", changes: { title: "x" } })).toEqual(refused("scope_not_allowed"));
    expect(fake.mealUpdates).toEqual([]);
  });

  it("Skylight's own refusal text never reaches the caller", async () => {
    await boot();
    fake.mealWriteStatus = 500;
    const r = await call("updateMeal", { ...(await ref("801")), changes: { title: "x" } });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("leak-check");
  });
});

describe("meal delete", () => {
  it("preview names the meal and writes nothing; commit deletes a one-off with no scope and reads the day back", async () => {
    await boot();
    const r = await ref("801");
    expect(await call("previewDeleteMeal", r)).toMatchObject({ ok: true, data: { meal: { title: "Tacos" }, scope: null } });
    expect(fake.mealDeletes).toEqual([]);
    expect(await call("deleteMeal", r)).toEqual({ ok: true, data: { deleted: true, scope: null } });
    expect(fake.mealDeletes).toEqual([{ id: "801", date: DAY, applyTo: null }]);
  });

  it("a delete that lands but whose read-back fails is not_confirmed (library 1.27.1), never 'nothing changed', with no Skylight text", async () => {
    await boot();
    const r = await ref("801");
    fake.failReadsAfterWrite = true;
    const res = await send("POST", "/app/meals/commit", { json: { action: "delete", ref: r } });
    expect(fake.mealDeletes).toHaveLength(1);
    expect(res.status).toBe(502);
    expect(res.json()).toEqual({ ok: false, error: { name: "SkylightWriteError", code: "not_confirmed" } });
    expect(res.text).not.toContain("readback-leak-check");
  });

  it("a delete Skylight applies but answers with a 500 is found by the library's own read-back and is a success (1.27.1)", async () => {
    await boot();
    const r = await ref("801");
    fake.mealDeleteLandsThen500 = true;
    const res = await send("POST", "/app/meals/commit", { json: { action: "delete", ref: r } });
    expect(res.status, res.text).toBe(200);
    expect(res.json()).toEqual({ ok: true, data: { deleted: true, scope: null } });
    expect(res.text).not.toContain("leak-check");
  });

  it("a delete that gets a 500 and did not land is outcome_unknown after the library's read-back, with no Skylight text (1.27.1)", async () => {
    await boot();
    const r = await ref("801");
    fake.mealWriteStatus = 503;
    const res = await send("POST", "/app/meals/commit", { json: { action: "delete", ref: r } });
    expect(res.status).toBe(502);
    expect(res.json()).toEqual({ ok: false, error: { name: "SkylightWriteError", code: "outcome_unknown" } });
    expect(res.text).not.toContain("leak-check");
  });

  it("a delete whose session call throws is outcome_unknown, with nothing of the error passed on", async () => {
    await boot();
    const r = await ref("801");
    await call("breakCommits");
    const res = await send("POST", "/app/meals/commit", { json: { action: "delete", ref: r } });
    expect(res.status).toBe(502);
    expect(res.json()).toEqual({ ok: false, error: { name: "Error", code: "outcome_unknown" } });
    expect(res.text).not.toContain("rpc-leak-check");
  });

  it("a repeating meal needs a scope; 'future' keeps the days before", async () => {
    await boot();
    const r = await ref("802");
    expect(await call("deleteMeal", r)).toEqual(refused("scope_required"));
    expect(fake.mealDeletes).toEqual([]);
    expect(await call("deleteMeal", { ...r, scope: "future" })).toMatchObject({ ok: true, data: { deleted: true, scope: "future" } });
    expect(fake.mealDeletes).toEqual([{ id: "802", date: DAY, applyTo: "future" }]);
    const before = await call("mealSittings", { from: "2026-11-05", to: "2026-11-05" });
    expect(before.data.some((m: any) => m.id === "802")).toBe(true);
  });

  it("a stale delete is refused and nothing is sent", async () => {
    await boot();
    const old = await ref("801");
    await call("updateMeal", { ...(await ref("801")), changes: { title: "Changed" } });
    expect(await call("deleteMeal", old)).toEqual(refused("stale"));
    expect(fake.mealDeletes).toEqual([]);
  });
});

describe("adding a meal (David, 2026-11-20)", () => {
  it("an add counts against the shared write limit: 20 adds in ten minutes, then rate_limited and nothing sent", async () => {
    await boot();
    for (let i = 0; i < 20; i++) expect(await call("createMeal", { ...WISH, title: `Meal ${i}` })).toMatchObject({ ok: true });
    expect(await call("createMeal", { ...WISH, title: "Twenty-one" })).toEqual(refused("rate_limited"));
    expect(fake.mealCreates).toHaveLength(20);
  }, 60_000);

  const WISH = { title: "Pizza night", date: "2026-11-21", category: "dinner", people: ["parent one"] };

  it("preview shows the meal by name, with no ids, and writes nothing", async () => {
    await boot();
    const preview = await call("previewCreateMeal", WISH);
    expect(preview).toEqual({ ok: true, data: { title: "Pizza night", date: "2026-11-21", category: "Dinner", profiles: ["Parent One"], repeat: null, occurrences: null, notices: [] } });
    expect(fake.mealCreates).toEqual([]);
  });

  it("adds it with the category and people as ids from names, and reads it back", async () => {
    await boot();
    const done = await call("createMeal", { ...WISH, repeat: "weekly" });
    expect(done).toMatchObject({ ok: true, data: { meal: { title: "Pizza night", category: "Dinner", recurring: true }, confirmed: true } });
    expect(fake.mealCreates).toHaveLength(1);
    expect(fake.mealCreates[0]).toMatchObject({ date: "2026-11-21", summary: "Pizza night", meal_category_id: "31", profile_ids: ["11"] });
    expect(fake.mealCreates[0]!.rrule).toMatch(/FREQ=WEEKLY/);
  });

  it("refuses the same name and kind on the same day, at preview and at commit, before writing", async () => {
    await boot();
    const twin = { title: " tacos ", date: DAY, category: "Dinner" };
    expect(await call("previewCreateMeal", twin)).toEqual(refused("duplicate"));
    expect(await call("createMeal", twin)).toEqual(refused("duplicate"));
    expect(fake.mealCreates).toEqual([]);
    // Same name, another kind, is a different meal.
    expect(await call("createMeal", { ...twin, category: "Lunch" })).toMatchObject({ ok: true });
  });

  it("two adds of the same meal started together write it once", async () => {
    await boot();
    const [a, b] = await Promise.all([call("createMeal", WISH), call("createMeal", WISH)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(fake.mealCreates).toHaveLength(1);
  });

  it("refuses an unknown kind, an id for a kind or a person, any other field, and a repeat Mantel cannot read", async () => {
    await boot();
    expect(await call("createMeal", { ...WISH, category: "Brunch" })).toEqual(refused("unknown_meal_category"));
    expect(await call("createMeal", { ...WISH, category: "31" })).toEqual(refused("unknown_meal_category"));
    expect(await call("createMeal", { ...WISH, people: ["11"] })).toEqual(refused("unknown_person"));
    expect(await call("createMeal", { ...WISH, note: "x" })).toEqual(refused("bad_input"));
    expect(await call("createMeal", { ...WISH, description: 7 })).toEqual(refused("bad_input"));
    expect(await call("createMeal", { ...WISH, repeat: "daily" })).toEqual(refused("invalid_repeat"));
    expect(fake.mealCreates).toEqual([]);
  });

  it("the display may add a meal through the route; one audit line, no title", async () => {
    await boot();
    const r = await send("POST", "/app/meals/commit", { display: true, json: { action: "create", ...WISH, description: "from the wall" } });
    expect(r.status, r.text).toBe(200);
    expect(fake.mealCreates).toHaveLength(1);
    expect(JSON.stringify(fake.mealCreates[0])).not.toContain("from the wall");
    const audit = logs.filter((l) => l.includes('"meal-write"'));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toContain('"action":"create"');
    expect(audit[0]).not.toContain("Pizza");
  });

  it("a meal add is refused unless WRITE_BACKEND is skylight", async () => {
    await boot({ ...BASE, WRITE_BACKEND: "google" } as Record<string, string>);
    const r = await send("POST", "/app/meals/commit", { json: { action: "create", ...WISH } });
    expect(r.status).toBe(503);
    expect(fake.mealCreates).toEqual([]);
  });
});

describe("a read before the write fails (read_failed, library 1.27.1+)", () => {
  // The library's own check reads Skylight before it writes. If that read fails, nothing is
  // written and the answer is read_failed: a 503 the Pi shows as unavailable, safe to retry.
  const writes = () => fake.apiCalls().filter((c) => c.method !== "GET");
  const ADD = { title: "Pizza night", date: "2026-11-21", category: "dinner", people: ["parent one"] };

  it("an add whose read of the day's meals fails is read_failed with no write, at preview and at commit", async () => {
    // The first read here is Mantel's own duplicate check; it must answer like the library's own read.
    await boot();
    expect((await send("POST", "/app/meals/preview", { json: { action: "create", ...ADD } })).status).toBe(200);
    fake.failing.add("/sittings");
    for (const step of ["preview", "commit"]) {
      const res = await send("POST", `/app/meals/${step}`, { json: { action: "create", ...ADD } });
      expect(res.status, `${step}: ${res.text}`).toBe(503);
      expect(res.json()).toEqual({ ok: false, error: { name: expect.stringMatching(/^(Mantel|Skylight)WriteError$/), code: "read_failed" } });
      expect(res.text).not.toContain("upstream error");
    }
    expect(writes()).toEqual([]);
    expect(fake.mealCreates).toEqual([]);
  });

  it("a delete whose read of the day fails is read_failed with no write", async () => {
    await boot();
    const r = await ref("801");
    fake.failing.add("/sittings");
    const res = await send("POST", "/app/meals/commit", { json: { action: "delete", ref: r } });
    expect(res.status, res.text).toBe(503);
    expect(res.json()).toEqual({ ok: false, error: { name: "SkylightWriteError", code: "read_failed" } });
    expect(res.text).not.toContain("upstream error");
    expect(writes()).toEqual([]);
  });
});

describe("/app/meals routes", () => {
  it("lists a day's meals with what an edit must name, and no profile or category ids", async () => {
    await boot();
    const res = await send("GET", `/app/meals?from=${DAY}&to=${DAY}`, { display: true });
    expect(res.status, res.text).toBe(200);
    const body = res.json();
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toMatchObject({ id: "801", date: DAY, version: expect.any(String), title: "Tacos", category: "Dinner", profiles: ["Parent One"], recurring: false, detached: false });
    expect(res.text).not.toMatch(/profileIds|recipeId|"11"|"31"/);
  });

  it("the display may edit and delete meals on the Skylight backend; each commit writes one audit line with no title", async () => {
    await boot();
    const r = await ref("801");
    const preview = await send("POST", "/app/meals/preview", { display: true, json: { action: "update", ref: r, changes: { title: "Fish tacos" } } });
    expect(preview.status, preview.text).toBe(200);
    expect(fake.mealUpdates).toEqual([]);
    const commit = await send("POST", "/app/meals/commit", { display: true, json: { action: "update", ref: r, changes: { title: "Fish tacos" } } });
    expect(commit.status, commit.text).toBe(200);
    expect(fake.mealUpdates).toHaveLength(1);
    const audit = logs.filter((l) => l.includes('"meal-write"'));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toContain('"outcome":"ok"');
    expect(audit[0]).not.toMatch(/Tacos|Fish/);
    const del = await send("POST", "/app/meals/commit", { display: true, json: { action: "delete", ref: await ref("801") } });
    expect(del.status, del.text).toBe(200);
    expect(fake.mealDeletes).toHaveLength(1);
  });

  it("the display changes a meal's instructions, long ones and clearing included, and nothing else of the meal", async () => {
    await boot();
    const long = "1. Bake <b>it</b>.\n" + "é".repeat(4000);
    const p = await send("POST", "/app/meals/preview", { display: true, json: { action: "update", ref: await ref("801"), changes: { description: long } } });
    expect(p.status, p.text).toBe(200);
    expect(p.json().data.changes).toEqual({ description: long });
    expect(fake.mealUpdates).toEqual([]);
    const c = await send("POST", "/app/meals/commit", { display: true, json: { action: "update", ref: await ref("801"), changes: { description: long } } });
    expect(c.status, c.text).toBe(200);
    expect(c.json().data.meal).toMatchObject({ title: "Tacos", category: "Dinner", description: long });
    const gone = await send("POST", "/app/meals/commit", { display: true, json: { action: "update", ref: await ref("801"), changes: { description: "" } } });
    expect(gone.status, gone.text).toBe(200);
    expect(gone.json().data.meal.description).toBeNull();
    const over = await send("POST", "/app/meals/preview", { display: true, json: { action: "update", ref: await ref("801"), changes: { description: "x".repeat(5001) } } });
    expect(over.json().ok).toBe(false);
    expect(logs.filter((l) => l.includes("Bake"))).toEqual([]);
  });

  it("a service token that is not the display's may not write meals", async () => {
    await boot();
    const other = "fedcba9876543210fedcba9876543210.access";
    const r = await send("POST", "/app/meals/commit", { display: other, json: { action: "delete", ref: await ref("801") } });
    expect(r.status).toBe(403);
    expect(r.json()).toMatchObject({ ok: false, error: { code: "person_required" } });
    expect(fake.mealDeletes).toEqual([]);
  });

  it("refuses every meal write unless WRITE_BACKEND is skylight, and sends nothing", async () => {
    for (const bindings of [BASE, { ...BASE, WRITE_BACKEND: "google" }, { ...BASE, WRITE_BACKEND: "Skylight" }]) {
      await boot(bindings as Record<string, string>);
      const r = await send("POST", "/app/meals/commit", { json: { action: "delete", ref: { id: "801", date: DAY, version: "0123456789abcdef" } } });
      expect(r.status).toBe(503);
      expect(r.json()).toMatchObject({ ok: false, error: { code: "not_configured" } });
      expect(fake.mealDeletes).toEqual([]);
      await mf!.dispose();
      mf = undefined;
    }
  });

  it("refuses another origin, a non-JSON body, an unknown action, a bad scope and a missing ref", async () => {
    await boot();
    const r = await ref("801");
    expect((await send("POST", "/app/meals/commit", { json: { action: "delete", ref: r }, origin: "https://evil.example" })).status).toBe(403);
    expect((await send("POST", "/app/meals/commit", { json: { action: "move", ref: r } })).status).toBe(400);
    expect((await send("POST", "/app/meals/commit", { json: { action: "delete", ref: r, scope: "every" } })).status).toBe(409);
    expect((await send("POST", "/app/meals/commit", { json: { action: "delete" } })).status).toBe(400);
    const form = await mf!.dispatchFetch(`${ORIGIN}/app/meals/commit`, {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": await accessToken(), Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
      body: "action=delete",
    });
    expect(form.status).toBe(415);
    expect(fake.mealDeletes).toEqual([]);
  });
});

describe("meal repeats on add (David, 2026-11-20; library 1.28.0)", () => {
  const START = "2027-03-01"; // a Monday
  const MEAL = { title: "Soup night", date: START, category: "Dinner" };
  const TWO_WEEKS = { every: "week", interval: 2, weekdays: ["MO", "WE"] };

  it("preview gives the rule as it will be stored, the first dates and the last, and writes nothing", async () => {
    await boot();
    const p = await call("previewCreateMeal", { ...MEAL, repeat: { ...TWO_WEEKS, until: "2027-03-29" } });
    expect(p).toEqual({ ok: true, data: expect.objectContaining({
      repeat: { every: "week", interval: 2, weekdays: ["MO", "WE"], until: "2027-03-29" },
      occurrences: { first: ["2027-03-01", "2027-03-03", "2027-03-15", "2027-03-17", "2027-03-29"], last: "2027-03-29" },
      notices: [],
    }) });
    expect(fake.mealCreates).toEqual([]);
  });

  it("an end date is written as given, and the preview shows the library's dates up to it", async () => {
    // Ends are dates only, as in Skylight's own form (David, 2026-11-20): no "after N times".
    await boot();
    const p = await call("previewCreateMeal", { ...MEAL, repeat: { ...TWO_WEEKS, until: "2027-03-17" } });
    expect(p.data.repeat.until).toBe("2027-03-17");
    expect(p.data.occurrences).toEqual({ first: ["2027-03-01", "2027-03-03", "2027-03-15", "2027-03-17"], last: "2027-03-17" });
    expect(p.data).not.toHaveProperty("times");
    const done = await call("createMeal", { ...MEAL, repeat: { ...TWO_WEEKS, until: "2027-03-17" } });
    expect(done).toMatchObject({ ok: true, data: { confirmed: true } });
    expect(fake.mealCreates[0]!.rrule).toMatch(/INTERVAL=2/);
    expect(fake.mealCreates[0]!.rrule).toMatch(/UNTIL=20270317/);
  });

  it("refuses a count of times: ends are dates only (David, 2026-11-20)", async () => {
    await boot();
    for (const times of [4, 2, 99]) {
      expect(await call("previewCreateMeal", { ...MEAL, repeat: { ...TWO_WEEKS, times } })).toEqual(refused("invalid_repeat"));
      expect(await call("createMeal", { ...MEAL, repeat: { ...TWO_WEEKS, times } })).toEqual(refused("invalid_repeat"));
    }
    expect(fake.mealCreates).toEqual([]);
  });

  it("a yearly rule and a monthly rule with no end preview with no end and no last date (the wall's no-end choices, 2026-11-24)", async () => {
    await boot();
    for (const repeat of [{ every: "year", interval: 1 }, { every: "month", interval: 1, monthlyOn: "date" }]) {
      const p = await call("previewCreateMeal", { ...MEAL, repeat });
      expect(p, JSON.stringify(p)).toMatchObject({ ok: true });
      expect(p.data.repeat.until).toBeNull();
      expect(p.data.occurrences.last ?? null).toBeNull();
    }
    expect(fake.mealCreates).toEqual([]);
  });

  it("monthly on the 31st: the preview says which months it skips, as a code", async () => {
    await boot();
    const p = await call("previewCreateMeal", { ...MEAL, date: "2027-01-31", repeat: { every: "month" } });
    expect(p.data.notices).toEqual([{ code: "skips_months", months: [2, 4, 6, 9, 11] }]);
  });

  // Rules that skip months. The dates were worked out by hand from a calendar; the preview runs the
  // library's own expansion, which Mantel shows as it is and never works out itself.
  it.each([
    ["the 31st", "2027-01-31", { every: "month", monthlyOn: "date" }, 6,
      ["2027-01-31", "2027-03-31", "2027-05-31", "2027-07-31", "2027-08-31"], "2027-10-31", [2, 4, 6, 9, 11]],
    ["the 30th", "2027-01-30", { every: "month", monthlyOn: "date" }, 5,
      ["2027-01-30", "2027-03-30", "2027-04-30", "2027-05-30", "2027-06-30"], "2027-06-30", [2]],
    ["the 29th", "2027-01-29", { every: "month", monthlyOn: "date" }, 3,
      ["2027-01-29", "2027-03-29", "2027-04-29"], "2027-04-29", [2]],
    ["the 29th across a leap year", "2027-12-29", { every: "month", monthlyOn: "date" }, 4,
      ["2027-12-29", "2028-01-29", "2028-02-29", "2028-03-29"], "2028-03-29", []],
    ["the 5th Thursday", "2026-12-31", { every: "month", monthlyOn: "weekday" }, 4,
      ["2026-12-31", "2027-04-29", "2027-07-29", "2027-09-30"], "2027-09-30", [1, 2, 3, 5, 6, 8, 10, 11]],
    ["the 5th Thursday, past five dates", "2026-12-31", { every: "month", monthlyOn: "weekday" }, 7,
      ["2026-12-31", "2027-04-29", "2027-07-29", "2027-09-30", "2027-12-30"], "2028-06-29", [1, 2, 3, 5, 6, 8, 10, 11]],
  ])("monthly on %s skips the months without that day, and the preview says which", async (_name, date, rule, _count, first, last, skips) => {
    await boot();
    const p = await call("previewCreateMeal", { ...MEAL, date, repeat: { ...rule, until: last } });
    expect(p, JSON.stringify(p)).toMatchObject({ ok: true });
    expect(p.data.occurrences).toEqual({ first, last });
    expect(p.data.repeat.until).toBe(last);
    expect(p.data.notices).toEqual(skips.length ? [{ code: "skips_months", months: skips }] : []);
    expect(fake.mealCreates).toEqual([]);
  });

  it("refuses a rule it cannot make, before writing: a count, unknown keys, a unit it does not know", async () => {
    await boot();
    for (const repeat of [
      { ...TWO_WEEKS, times: 4, until: "2027-04-01" }, { ...TWO_WEEKS, times: 1 }, { ...TWO_WEEKS, times: 100 }, { ...TWO_WEEKS, times: 2.5 },
      { ...TWO_WEEKS, colour: "red" }, { every: "hour" }, { every: "week", weekdays: ["TU"] }, [], "monthly",
    ]) {
      expect([JSON.stringify(repeat), await call("previewCreateMeal", { ...MEAL, repeat })]).toEqual([JSON.stringify(repeat), refused("invalid_repeat")]);
    }
    expect(fake.mealCreates).toEqual([]);
  });

  it("the route carries a repeat rule to the session", async () => {
    await boot();
    const r = await send("POST", "/app/meals/preview", { json: { action: "create", ...MEAL, repeat: { ...TWO_WEEKS, until: "2027-03-15" } } });
    expect(r.status, r.text).toBe(200);
    expect(r.json().data.repeat.until).toBe("2027-03-15");
  });

  it("the week lists each meal's stored rule", async () => {
    await boot();
    await call("createMeal", { ...MEAL, repeat: { ...TWO_WEEKS, until: "2027-03-29" } });
    const week = await send("GET", `/app/week?from=${START}&to=${START}`);
    expect(week.status, week.text).toBe(200);
    const meal = week.json().meals.items.find((m: any) => m.title === "Soup night");
    expect(meal.repeat).toEqual({ every: "week", interval: 2, weekdays: ["MO", "WE"], until: "2027-03-29" });
    const oneOff = week.json().meals.items.find((m: any) => m.title !== "Soup night");
    if (oneOff) expect(oneOff.repeat ?? null).toBeNull();
  });
});
