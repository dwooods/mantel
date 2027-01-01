/**
 * The phone's Meals page (/app/meal-plan, David 2026-12-04: one website with every action the wall has). Runs in
 * workerd against a fake Skylight and a fake Cloudflare Access; nothing here touches real Skylight. The fake's series
 * behaviour follows the library's code, not an observation.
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


const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
async function post(path: string, form: Record<string, string | string[]>, opts: { display?: boolean; origin?: string } = {}) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await accessToken(opts.display), Origin: opts.origin ?? ORIGIN, "Content-Type": "application/x-www-form-urlencoded" };
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(form)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x);
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method: "POST", headers, body: body.toString() });
  const text = await res.text();
  return { status: res.status, text };
}
const order = (text: string, ...words: string[]) => {
  const at = words.map((w) => text.indexOf(w));
  for (const i of at) expect(i).toBeGreaterThan(-1);
  for (let i = 1; i < at.length; i++) expect(at[i - 1]!).toBeLessThan(at[i]!);
};

describe("the phone's Meals page (/app/meal-plan)", () => {
  it("lists the next two weeks with Add above; a meal opens by POST, its id never in an address; family text escaped", async () => {
    await boot();
    (fake.mealSittings as any).data.push({
      id: "805",
      type: "meal_sitting",
      attributes: { summary: "Soup <b>", instances: [TODAY], recurring: false, rrule: null, description: null, note: null },
      relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: null }, profiles: { data: [] } },
    });
    const res = await send("GET", "/app/meal-plan");
    expect(res.status, res.text).toBe(200);
    expect(res.text).toContain("Soup &lt;b&gt;");
    expect(res.text).not.toContain("Soup <b>");
    order(res.text, ">Add Meal<", "Soup");
    expect(res.text).toContain('<form method="post" action="/app/meal-plan/meal"');
    expect(res.text).toContain('name="id" value="805"');
    expect(res.text).not.toMatch(/href="[^"]*805/);
    // Only the navigation is pinned (tab bar, sidebar); the page's own actions never are.
    expect(res.text).not.toMatch(/\.(bar|btn|acts)[^{}]*\{[^}]*position:(fixed|sticky)/);
  });

  it("every one of the 14 days shows; an empty day says so and offers Plan for that day's dinner (review finding 6)", async () => {
    await boot();
    (fake.mealSittings as any).data = [];
    const res = await send("GET", "/app/meal-plan");
    expect(res.status, res.text).toBe(200);
    expect((res.text.match(/<p class="day(?: now)?">/g) ?? []).length).toBe(14);
    expect((res.text.match(/>Nothing planned</g) ?? []).length).toBe(13);
    expect((res.text.match(/>Dinner: nothing planned</g) ?? []).length).toBe(1);
    expect(res.text).toContain(`href="/app/meal-plan/add?date=${TODAY}&amp;kind=Dinner"`);
  });

  it("the Plan link fills in the day and Dinner, and takes nothing else from the address", async () => {
    await boot();
    const ok = await send("GET", `/app/meal-plan/add?date=${TODAY}&kind=Dinner`);
    expect(ok.status, ok.text).toBe(200);
    expect(ok.text).toContain(`name="mealDate" required value="${TODAY}"`);
    expect(ok.text).toMatch(/name="category" value="Dinner" required checked/);
    for (const q of ["date=2026-13-40&kind=Dinner", "date=x&kind=%3Cb%3E", `date=${TODAY}&kind=dinner%22%3E`]) {
      const bad = await send("GET", `/app/meal-plan/add?${q}`);
      expect(bad.status, q).toBe(200);
      expect(bad.text, q).not.toContain("2026-13-40");
      expect(bad.text, q).not.toContain("<b>");
      expect(bad.text, q).not.toContain('dinner">');
    }
    const odd = await send("GET", `/app/meal-plan/add?date=${TODAY}&kind=Brunch`);
    expect(odd.text).not.toContain('value="Brunch"');
  });

  it("Repeats until sits with Every week, in the box the CSS hides while Every week is Off (Gemini review 2)", async () => {
    await boot();
    const res = await send("GET", "/app/meal-plan/add");
    const card = res.text.match(/<div class="card"><label class="switch-row"><span>Every week<\/span>[\s\S]*?<\/div><\/div>/)?.[0] ?? "";
    // One switch, off to start with, as Repeats is on an event.
    expect(card).toContain('<input type="checkbox" role="switch" class="tog" name="repeat" value="on"></label>');
    expect(card).toMatch(/<div class="if-repeat"><label class="field" for="until"><span class="field-label">Repeats until<\/span>/);
    expect(res.text).toContain(".card:not(:has(input[name=repeat]:checked)) .if-repeat{display:none}");
    expect(res.text).not.toContain("when Every week is on");
  });

  const add = (id: string, summary: string, date: string, description: string | null = null, kind = "31", who: string[] = []) =>
    (fake.mealSittings as any).data.push({
      id,
      type: "meal_sitting",
      attributes: { summary, instances: [date], recurring: false, rrule: null, description, note: null },
      relationships: { meal_category: { data: { id: kind } }, meal_recipe: { data: null }, profiles: { data: who.map((w) => ({ id: w, type: "category" })) } },
    });
  const from = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 24 * HOUR).toISOString().slice(0, 10);

  it("tonight's dinner comes first, names who it is for, and opens its recipe; a breakfast doesn't hide a missing dinner", async () => {
    await boot();
    // The test changes Skylight behind Mantel's back, so pages must not keep the last answer (kept-answers.test.ts).
    await call("keepFor", 0);
    (fake.mealSittings as any).data = [];
    add("810", "Eggs", TODAY, null, "30");
    const gap = await send("GET", "/app/meal-plan");
    order(gap.text, "Dinner: nothing planned", "Eggs");
    add("811", "Soup", TODAY, "https://www.example.com/soup?a=1&b=2", "31", ["11"]);
    const res = await send("GET", "/app/meal-plan");
    expect(res.text).not.toContain("Dinner: nothing planned");
    expect(res.text).toMatch(/Dinner tonight\. For [^<]+<\/p><h2>Soup<\/h2>/);
    expect(res.text).toContain('href="https://www.example.com/soup?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">Open example.com</a>');
    order(res.text, "<h2>Soup</h2>", "Eggs");
  });

  it("turns two weeks at a time, within a year; a day that is over offers no Plan", async () => {
    await boot();
    (fake.mealSittings as any).data = [];
    add("812", "Old stew", from(-3));
    add("813", "Far pie", from(20));
    const now = (await send("GET", "/app/meal-plan")).text;
    expect(now).toContain(`href="/app/meal-plan?date=${from(14)}" aria-label="Later two weeks"`);
    expect(now).toContain(`href="/app/meal-plan?date=${from(-14)}" aria-label="Earlier two weeks"`);
    expect(now).not.toMatch(/Old stew|Far pie/);
    const before = (await send("GET", `/app/meal-plan?date=${from(-14)}`)).text;
    expect(before).toContain("Old stew");
    expect(before).not.toContain("kind=Dinner");
    expect(before).toContain('href="/app/meal-plan">Today</a>');
    expect(before).toContain('href="/app/meal-plan" aria-label="Later two weeks"');
    expect((await send("GET", `/app/meal-plan?date=${from(14)}`)).text).toContain("Far pie");
    expect((await send("GET", `/app/meal-plan?date=${from(360)}`)).text).not.toContain("Later two weeks");
    for (const bad of [from(366), from(-366), "2026-13-40", "x%22%3E"]) expect((await send("GET", `/app/meal-plan?date=${bad}`)).text, bad).toContain(`<b>Today, `);
  });

  it("after a meal outside the first two weeks is added, View Meals opens on its day", async () => {
    await boot();
    const day = from(30);
    const res = await post("/app/meal-plan/add/commit", { title: "Late pie", mealDate: day, category: "Dinner", repeat: "off", until: "" });
    expect(res.text).toContain("Added Late pie");
    expect(res.text).toContain(`href="/app/meal-plan?date=${day}">View Meals</a>`);
  });

  it("a recipe link and steps are added with the meal, shown first, and sent as typed", async () => {
    await boot();
    const form = { title: "Pie", mealDate: DAY, category: "Dinner", repeat: "off", until: "", text: "https://www.example.com/pie\r\nBake <b>30</b> min\r\n" };
    const box = await send("GET", "/app/meal-plan/add");
    expect(box.text).toContain('<textarea id="text" name="text" rows="4" maxlength="5000">');
    const pre = await post("/app/meal-plan/add/preview", form);
    expect(pre.status, pre.text).toBe(200);
    expect(pre.text).toContain("https://www.example.com/pie\nBake &lt;b&gt;30&lt;/b&gt; min</dd>");
    expect(fake.mealCreates).toHaveLength(0);
    const done = await post("/app/meal-plan/add/commit", form);
    expect(done.status, done.text).toBe(200);
    expect(fake.mealCreates).toHaveLength(1);
    expect((fake.mealCreates[0] as any).description).toBe("https://www.example.com/pie\nBake <b>30</b> min");
    const long = await post("/app/meal-plan/add/commit", { ...form, title: "Long", text: "x".repeat(5001) });
    expect(long.status).toBe(400);
    expect(long.text).toContain("Keep the instructions under 5000 characters.");
    expect(fake.mealCreates).toHaveLength(1);
    expect(logs.join("\n")).not.toMatch(/example\.com\/pie|Bake/);
  });

  it("instructions change, clear, or stay: only an emptied box clears them, and Back keeps what was typed", async () => {
    await boot();
    const r = await ref("801");
    const same = { ...r, title: "Tacos", mealDate: DAY, category: "Dinner", people: "Parent One" };
    // A form without the box leaves them, and Skylight's text back again with a browser's line ends is no change.
    for (const f of [same, { ...same, text: "Brown the beef.\r\nhttps://www.example.com/tacos" }]) expect((await post("/app/meal-plan/change/preview", f)).text).toContain("Nothing was changed.");
    const pre = await post("/app/meal-plan/change/preview", { ...same, text: "Use turkey." });
    expect(pre.text).toContain('Use turkey.<span class="tag">Changed</span>');
    const again = await post("/app/meal-plan/change", { ...same, text: "Use turkey." });
    expect(again.text).toContain(">\nUse turkey.</textarea>");
    expect(fake.mealUpdates).toHaveLength(0);
    const cleared = await post("/app/meal-plan/change/preview", { ...same, text: " " });
    expect(cleared.text).toContain('<dt>Instructions</dt><dd>None<span class="tag">Changed</span></dd>');
    expect((await post("/app/meal-plan/change/commit", { ...same, text: "" })).text).toContain("Changed Tacos");
    expect((fake.mealUpdates[0] as any).body.description || null).toBeNull();
    expect((fake.mealUpdates[0] as any).body.summary).toBe("Tacos");
  });

  it("a one-off moves to another day, never onto its twin; a repeating meal offers no day", async () => {
    await boot();
    const r = await ref("801");
    const form = { ...r, title: "Tacos", mealDate: "2026-11-14", category: "Dinner", people: "Parent One", text: "Brown the beef.\nhttps://www.example.com/tacos" };
    const pre = await post("/app/meal-plan/change/preview", form);
    expect(pre.text).toContain('Sat, Nov 14<span class="tag">Changed</span>');
    add("820", "tacos", "2026-11-14");
    for (const step of ["preview", "commit"]) expect((await post(`/app/meal-plan/change/${step}`, form)).text).toContain("already planned for that day");
    expect(fake.mealUpdates).toHaveLength(0);
    (fake.mealSittings as any).data.pop();
    expect((await post("/app/meal-plan/change/preview", { ...form, mealDate: "2026-02-31" })).text).toContain("Check the day.");
    const done = await post("/app/meal-plan/change/commit", form);
    expect(done.text).toContain("Changed Tacos");
    expect(done.text).toContain("Sat, Nov 14.");
    expect((fake.mealUpdates[0] as any)).toMatchObject({ id: "801", date: DAY, body: { date: "2026-11-14" } });
    const series = await post("/app/meal-plan/change", await ref("802"));
    expect(series.text).toContain('name="text"');
    expect(series.text).not.toContain('name="mealDate"');
  });

  it("the wall's own route can change instructions (David, 2026-12-24) but still can't move a meal or write a note", async () => {
    await boot();
    const r = await ref("801");
    for (const changes of [{ date: "2026-11-14" }, { note: "x" }]) {
      const res = await send("POST", "/app/meals/commit", { display: true, json: { action: "update", ref: r, changes } });
      expect(res.status, res.text).toBe(400);
    }
    expect(fake.mealUpdates).toHaveLength(0);
    // Beside the instructions, a day is still left out of what is written.
    const res = await send("POST", "/app/meals/commit", { display: true, json: { action: "update", ref: r, changes: { description: "x", date: "2026-11-14" } } });
    expect(res.status, res.text).toBe(200);
    expect(fake.mealUpdates).toHaveLength(1);
    expect((fake.mealUpdates[0] as any).body).toMatchObject({ description: "x", date: DAY });
  });

  it("a meal's page shows its instructions as text, then Change, Delete, Back", async () => {
    await boot();
    const res = await post("/app/meal-plan/meal", await ref("801"));
    expect(res.status, res.text).toBe(200);
    expect(res.text).toContain("Brown the beef.");
    // The words stay words; the link in them is a button that names its site.
    expect(res.text).toContain("Brown the beef.\nhttps://www.example.com/tacos</dd>");
    // The recipe comes straight after the meal's facts: a cook needs it before the rating (David, 2026-12-24).
    order(res.text, "Tacos", "Brown the beef.", ">Open example.com<", 'action="/app/meal-plan/rate"', ">Change<", ">Delete<");
  });

  it("a Google Docs link is not shown on the page or a preview, and the change form keeps it, so it is never dropped", async () => {
    await boot();
    const doc = "https://docs.google.com/document/d/abc123/edit";
    (fake.mealSittings as any).data[0].attributes.description = `Brown the beef.\nRecipe: ${doc}`;
    const r = await ref("801");
    const res = await post("/app/meal-plan/meal", r);
    expect(res.text).toContain("Brown the beef.</dd>");
    expect(res.text).not.toContain("docs.google");
    const form = await post("/app/meal-plan/change", r);
    expect(form.text).toContain(`Recipe: ${doc}</textarea>`);
    const values = { ...r, title: "Fish tacos", category: "Dinner", people: "Parent One", text: `Brown the beef.\r\nRecipe: ${doc}` };
    const preview = await post("/app/meal-plan/change/preview", values);
    expect(preview.text).toContain("<dd class=\"long\">Brown the beef.</dd>");
    expect((await post("/app/meal-plan/change/commit", values)).status).toBeLessThan(400);
    // Skylight's copy of the text is sent back whole, link and all.
    expect(fake.mealUpdates[0]!.body).toMatchObject({ summary: "Fish tacos", description: `Brown the beef.\nRecipe: ${doc}` });
  });

  it("a change previews without writing, then Save sends only what changed", async () => {
    await boot();
    const r = await ref("801");
    const values = { ...r, title: "Fish tacos", category: "Dinner", people: "Parent One" };
    const preview = await post("/app/meal-plan/change/preview", values);
    expect(preview.status, preview.text).toBe(200);
    expect(preview.text).toContain("<h1>Save this change?</h1>");
    order(preview.text, "Fish tacos", ">Save<");
    // Only the line that changed is marked (design review fix 5).
    expect(preview.text).toContain('<dd>Fish tacos<span class="tag">Changed</span></dd>');
    expect(preview.text.match(/class="tag"/g)).toHaveLength(1);
    expect(fake.mealUpdates).toEqual([]);
    const done = await post("/app/meal-plan/change/commit", values);
    expect(done.text, done.text).toContain('<p class="done">Changed Fish tacos</p>');
    order(done.text, ">View Meals<", ">Add Meal<");
    expect(fake.mealUpdates).toHaveLength(1);
    expect(fake.mealUpdates[0]!.body).toMatchObject({ summary: "Fish tacos" });
  });

  it("saving with nothing changed writes nothing", async () => {
    await boot();
    const res = await post("/app/meal-plan/change/commit", { ...(await ref("801")), title: "Tacos", category: "Dinner", people: "Parent One" });
    expect(res.text).toContain("Nothing was changed.");
    expect(fake.mealUpdates).toEqual([]);
  });

  it("a repeating meal's change needs the person's scope, with none preselected", async () => {
    await boot();
    const r = await ref("802");
    const form = await post("/app/meal-plan/change", r);
    expect(form.text).toContain("Which ones?");
    expect(form.text).not.toMatch(/name="scope"[^>]*checked/);
    const none = await post("/app/meal-plan/change/commit", { ...r, title: "Porridge", category: "Breakfast" });
    expect(none.status).toBe(400);
    expect(fake.mealUpdates).toEqual([]);
    const done = await post("/app/meal-plan/change/commit", { ...r, title: "Porridge", category: "Breakfast", scope: "future" });
    expect(done.text, done.text).toContain('<p class="done">Changed Porridge</p><p>Thu, Nov 12 and later repeats.</p>');
    expect(fake.mealUpdates).toHaveLength(1);
    expect(fake.mealUpdates[0]!.applyTo).not.toBeNull();
  });

  it("a meal that changed since the page opened is refused before anything is written", async () => {
    await boot();
    const res = await post("/app/meal-plan/change/commit", { ...(await ref("801")), version: "0000000000000000", title: "x", category: "Dinner" });
    expect(res.status).toBe(409);
    expect(res.text).toContain("This meal changed since the page opened.");
    expect(fake.mealUpdates).toEqual([]);
  });

  it("deleting a repeating meal asks which ones, then confirms, then sends the one picked", async () => {
    await boot();
    const r = await ref("802");
    const step = await post("/app/meal-plan/delete", r);
    expect(step.text).toContain("<h1>Delete which ones?</h1>");
    // The library's rule in words, not "Repeats: Yes" (fix 5).
    expect(step.text).toContain("<dt>Repeats</dt><dd>Every week on Thu</dd>");
    expect(step.text).not.toMatch(/name="scope"[^>]*checked/);
    expect((await post("/app/meal-plan/delete/commit", r)).status).toBe(400);
    const preview = await post("/app/meal-plan/delete/preview", { ...r, scope: "all" });
    expect(preview.text).toContain("<h1>Delete this meal?</h1>");
    expect(preview.text).toContain(">Delete<");
    expect(fake.mealDeletes).toEqual([]);
    const done = await post("/app/meal-plan/delete/commit", { ...r, scope: "all" });
    expect(done.text, done.text).toContain('<p class="done">Deleted Oatmeal</p><p>All repeats.</p>');
    expect(fake.mealDeletes).toHaveLength(1);
    expect(fake.mealDeletes[0]!.applyTo).not.toBeNull();
  });

  it("a one-off delete goes straight to the question", async () => {
    await boot();
    const r = await ref("801");
    const ask = await post("/app/meal-plan/delete", r);
    expect(ask.text).toContain("<h1>Delete this meal?</h1>");
    expect(ask.text).toContain('<button type="submit" class="btn main danger">Delete</button>');
    expect(fake.mealDeletes).toEqual([]);
    await post("/app/meal-plan/delete/commit", r);
    expect(fake.mealDeletes).toEqual([{ id: "801", date: DAY, applyTo: null }]);
  });

  it("adding previews without writing, Back keeps what was typed, and Add it adds the meal by kind and person name", async () => {
    await boot();
    const values = { title: "Chili", mealDate: "2026-11-13", category: "Dinner", people: "Parent One", repeat: "off", until: "" };
    const preview = await post("/app/meal-plan/add/preview", values);
    expect(preview.status, preview.text).toBe(200);
    expect(preview.text).toContain("<h1>Add this meal?</h1>");
    order(preview.text, "Chili", ">Add<");
    expect(fake.mealCreates).toEqual([]);
    const back = await post("/app/meal-plan/add", values);
    expect(back.text).toContain('value="Chili"');
    const done = await post("/app/meal-plan/add/commit", values);
    expect(done.text, done.text).toContain('<p class="done">Added Chili</p><p>Fri, Nov 13.</p>');
    expect(fake.mealCreates).toHaveLength(1);
  });

  it("a weekly meal needs an end within a year, and the preview shows the library's days", async () => {
    await boot();
    const base = { title: "Pizza night", mealDate: "2026-11-13", category: "Dinner", repeat: "on" };
    const noEnd = await post("/app/meal-plan/add/preview", { ...base, until: "" });
    expect(noEnd.status).toBe(400);
    expect(noEnd.text).toContain("no more than a year later");
    const tooLong = await post("/app/meal-plan/add/commit", { ...base, until: "2027-11-14" });
    expect(tooLong.status).toBe(400);
    expect(fake.mealCreates).toEqual([]);
    const preview = await post("/app/meal-plan/add/preview", { ...base, until: "2026-12-11" });
    expect(preview.status, preview.text).toBe(200);
    expect(preview.text).toContain("First days");
    expect(preview.text).toContain("Fri, Nov 20");
    // The preview carries the choice on, and going back to change something leaves the switch on.
    expect(preview.text).toContain('<input type="hidden" name="repeat" value="on">');
    expect(noEnd.text).toContain('name="repeat" value="on" checked></label>');
    // A page opened before the switch still says "weekly": it must not become a one-off.
    expect((await post("/app/meal-plan/add/preview", { ...base, repeat: "weekly", until: "2026-12-11" })).text).toContain("First days");
    // The switch off sends nothing at all, and the end date left in the form is not used.
    const { repeat: _off, ...once } = base;
    expect((await post("/app/meal-plan/add/preview", { ...once, until: "2026-12-11" })).text).not.toContain("First days");
  });

  it("the display's token, a cross-site post and another backend change nothing", async () => {
    await boot();
    const r = await ref("801");
    expect((await post("/app/meal-plan/delete/commit", r, { display: true })).status).toBe(403);
    expect((await post("/app/meal-plan/delete/commit", r, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post("/app/meal-plan/add/commit", { title: "x", mealDate: "2026-11-13", category: "Dinner" }, { origin: "https://evil.example" })).status).toBe(403);
    expect(fake.mealDeletes).toEqual([]);
    expect(fake.mealCreates).toEqual([]);
    await mf!.dispose();
    await boot(BASE);
    const page = await send("GET", "/app/meal-plan");
    expect(page.text).toContain("Skylight calendar only");
  });
});
