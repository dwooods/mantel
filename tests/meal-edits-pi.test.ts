/**
 * Changing or deleting a meal from the wall, on the Pi's side: what the Pi asks the Worker for,
 * what it hands back to the page, and the routes' guards. The Worker is faked here; its rules are
 * tested in workerd (meal-writes.test.ts).
 *
 * Each test names the production change that would make it fail.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { checkMealAdd, checkMealEdit, checkMealRemove, WorkerMealEditor, type MealEditor } from "../src/meal-edits.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";

const ID = "your_client_id.access";
const SECRET = "your_client_secret";
const BASE = "https://mantel.example.com";
const REF = { id: "801", date: "2026-11-12", version: "0123456789abcdef" };
const ITEM = { ...REF, title: "Tacos", category: "Dinner", recurring: false, detached: false, description: "Brown it.\nhttps://www.example.com/t", note: null, profiles: ["Parent One"], profileIds: ["11"] };

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Call = { url: string; init: RequestInit };
function recording(answer: () => Response) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => { calls.push({ url: String(url), init }); return answer(); }) as unknown as typeof fetch;
  return { calls, fn };
}
const editor = (fetchFn: typeof fetch, onChanged?: () => void) => new WorkerMealEditor({ baseUrl: BASE, clientId: ID, clientSecret: SECRET, fetchFn, onChanged });

describe("what the page may ask for", () => {
  it("an edit keeps the ref, the person's scope and only title, category, instructions and people, trimmed", () => {
    expect(checkMealEdit({ ref: REF, scope: "future", changes: { title: " Fish tacos ", category: "Lunch", people: [], description: " 1. Bake\n\t2. Rest ", note: "x" }, junk: 1 })).toEqual({
      ok: true, edit: { ref: REF, scope: "future", changes: { title: "Fish tacos", category: "Lunch", people: [], description: "1. Bake\n\t2. Rest" } },
    });
    expect(checkMealEdit({ ref: REF, changes: { description: "" } })).toMatchObject({ ok: true, edit: { changes: { description: "" } } });
    expect(checkMealRemove({ ref: REF, scope: "one" })).toEqual({ ok: true, remove: { ref: REF, scope: "one" } });
    expect(checkMealRemove({ ref: REF })).toEqual({ ok: true, remove: { ref: REF } });
  });

  it.each([
    ["no ref", { changes: { title: "x" } }, "stale"],
    ["an id that is not a meal id", { ref: { ...REF, id: "../x" }, changes: { title: "x" } }, "stale"],
    ["a ref with no version", { ref: { id: "801", date: "2026-11-12" }, changes: { title: "x" } }, "stale"],
    ["a scope that is not one of the three", { ref: REF, scope: "every", changes: { title: "x" } }, "scope_not_allowed"],
    ["nothing to change", { ref: REF, changes: { note: "only a note" } }, "nothing_changed"],
    ["an empty title", { ref: REF, changes: { title: "  " } }, "invalid_title"],
    ["a title with a line break", { ref: REF, changes: { title: "a\nb" } }, "invalid_title"],
    ["instructions over the limit", { ref: REF, changes: { description: "x".repeat(5001) } }, "text_too_long"],
    ["instructions that are not text", { ref: REF, changes: { description: 7 } }, "unsupported"],
    ["instructions with a control character", { ref: REF, changes: { description: "a\u0000b" } }, "unsupported"],
    ["an empty category", { ref: REF, changes: { category: "" } }, "unknown_category"],
    ["a person who is not a short name", { ref: REF, changes: { people: ["a\nb"] } }, "unknown_person"],
  ])("refuses %s", (_name, input, reason) => {
    expect(checkMealEdit(input)).toEqual({ ok: false, reason });
  });
});

describe("a meal's ratings from the Worker (David, 2026-12-24)", () => {
  const day = async (rating: unknown) => {
    const r = await editor(recording(() => reply({ status: "ok", items: [{ ...ITEM, rating }] })).fn).day(REF.date);
    return r.ok ? r.items[0]!.rating : r;
  };
  it("keeps the names each way; nothing rated, or nothing it can read, is no rating", async () => {
    expect(await day({ up: ["Alex"], down: ["Sam", 7], id: "1" })).toEqual({ up: ["Alex"], down: ["Sam"] });
    for (const none of [undefined, null, "up", {}, { up: [], down: [] }]) expect(await day(none)).toBeUndefined();
  });
});

describe("a photo of the dish (David, 2026-12-24)", () => {
  const NAME = `${"ab".repeat(16)}.jpg`;
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
  it("the day passes on a name that is one of the Worker's, and nothing else", async () => {
    const day = async (photo: unknown) => {
      const r = await editor(recording(() => reply({ status: "ok", items: [{ ...ITEM, photo }] })).fn).day(REF.date);
      return r.ok ? r.items[0]!.photo : r;
    };
    expect(await day(NAME)).toBe(NAME);
    for (const no of [undefined, 7, "../week", `x${NAME}`, "https://example.com/a.jpg"]) expect(await day(no)).toBeUndefined();
  });
  it("is asked for by that name only, and must be a whole small JPEG", async () => {
    const good = recording(() => new Response(JPEG, { status: 200 }));
    expect([...(await editor(good.fn).photo(NAME))!]).toEqual([...JPEG]);
    expect(good.calls.map((c) => c.url)).toEqual([`${BASE}/app/meal-photo/${NAME}`]);
    expect(good.calls[0]!.init.redirect).toBe("manual");
    expect(await editor(good.fn).photo("../week")).toBeNull();
    expect(good.calls.length).toBe(1);
    const big = new Uint8Array(1024 * 1024 + 1);
    big.set(JPEG);
    for (const bad of [new Response("<html>", { status: 200 }), new Response(JPEG, { status: 404 }), new Response(big, { status: 200 })]) expect(await editor(recording(() => bad).fn).photo(NAME)).toBeNull();
  });
});

describe("what the page may ask to add", () => {
  it("keeps the name (trimmed), day, kind and people; drops anything else (repeats: meal-repeat-pi.test.ts)", () => {
    expect(checkMealAdd({ title: " Pizza ", date: "2026-11-21", category: "Dinner", people: ["Alex"], note: "x", id: "9" })).toEqual({
      ok: true, add: { title: "Pizza", date: "2026-11-21", category: "Dinner", people: ["Alex"] },
    });
    expect(checkMealAdd({ title: "Pizza", date: "2026-11-21", category: "Dinner" })).toEqual({ ok: true, add: { title: "Pizza", date: "2026-11-21", category: "Dinner" } });
  });

  it.each([
    ["no name", { title: " ", date: "2026-11-21", category: "Dinner" }, "invalid_title"],
    ["a name with a line break", { title: "a\nb", date: "2026-11-21", category: "Dinner" }, "invalid_title"],
    ["no day", { title: "Pizza", category: "Dinner" }, "invalid_date"],
    ["a day that is not a date", { title: "Pizza", date: "Friday", category: "Dinner" }, "invalid_date"],
    ["no kind", { title: "Pizza", date: "2026-11-21" }, "unknown_category"],
    ["a repeat that is not a rule", { title: "Pizza", date: "2026-11-21", category: "Dinner", repeat: "daily" }, "invalid_repeat"],
    ["the open-ended weekly shorthand", { title: "Pizza", date: "2026-11-21", category: "Dinner", repeat: "weekly" }, "invalid_repeat"],
    ["a person who is not a short name", { title: "Pizza", date: "2026-11-21", category: "Dinner", people: ["a\nb"] }, "unknown_person"],
  ])("refuses %s", (_name, input, reason) => {
    expect(checkMealAdd(input)).toEqual({ ok: false, reason });
  });
});

describe("talking to the Worker", () => {
  it("sends an add as the Worker's create and hands back only what to show", async () => {
    const r = recording(() => reply({ ok: true, data: { title: "Pizza", date: "2026-11-21", category: "Dinner", profiles: ["Alex"], repeat: null, extra: "dropped" } }));
    const p = await editor(r.fn).previewAdd({ title: "Pizza", date: "2026-11-21", category: "Dinner", people: ["Alex"] });
    expect(p).toEqual({ ok: true, meal: { title: "Pizza", date: "2026-11-21", category: "Dinner", profiles: ["Alex"], repeat: null, occurrences: null, notices: [] } });
    expect(r.calls[0]!.url).toBe(`${BASE}/app/meals/preview`);
    expect(JSON.parse(String(r.calls[0]!.init.body))).toEqual({ action: "create", title: "Pizza", date: "2026-11-21", category: "Dinner", people: ["Alex"] });
    let changed = 0;
    const c = recording(() => reply({ ok: true, data: { meal: { title: "Pizza", category: "Dinner", profiles: [] }, confirmed: true } }));
    expect(await editor(c.fn, () => changed++).commitAdd({ title: "Pizza", date: "2026-11-21", category: "Dinner" })).toEqual({ ok: true, meal: { title: "Pizza", category: "Dinner", profiles: [], recurring: false, detached: false } });
    expect(changed).toBe(1);
    const dup = recording(() => reply({ ok: false, error: { code: "duplicate" } }, 409));
    expect(await editor(dup.fn).commitAdd({ title: "Pizza", date: "2026-11-21", category: "Dinner" })).toEqual({ ok: false, reason: "duplicate" });
  });

  it("reads a day with the token in headers only, keeps refs and text, drops anything else", async () => {
    const r = recording(() => reply({ status: "ok", items: [ITEM, { ...ITEM, id: "x" }, { ...ITEM, date: "2026-11-13" }] }));
    const day = await editor(r.fn).day("2026-11-12");
    expect(day).toEqual({ ok: true, items: [{ ...REF, title: "Tacos", category: "Dinner", recurring: false, detached: false, description: "Brown it.\nhttps://www.example.com/t", note: null, profiles: ["Parent One"] }] });
    expect(r.calls[0]!.url).toBe(`${BASE}/app/meals?from=2026-11-12&to=2026-11-12`);
    expect(r.calls[0]!.url).not.toContain(SECRET);
    const h = r.calls[0]!.init.headers as Record<string, string>;
    expect(h["CF-Access-Client-Secret"]).toBe(SECRET);
    expect(r.calls[0]!.init.redirect).toBe("manual");
  });

  it("shows the instructions as they will be saved, and refuses when the Worker left them out (one not deployed yet)", async () => {
    const meal = { title: "Tacos", category: "Dinner", profiles: [] };
    const ask = (changes: object) => editor(recording(() => reply({ ok: true, data: { meal, changes, scope: null } })).fn).previewEdit({ ref: REF, changes: { title: "Fish", description: "Bake" } });
    expect(await ask({ title: "Fish", description: "Bake" })).toMatchObject({ ok: true, after: { title: "Fish", description: "Bake" } });
    expect(await ask({ title: "Fish", description: null })).toMatchObject({ ok: true, after: { description: null } });
    expect(await ask({ title: "Fish" })).toEqual({ ok: false, reason: "unsupported" });
  });

  it("sends an edit as the Worker's update and a delete as its delete, with Origin and JSON", async () => {
    const r = recording(() => reply({ ok: true, data: { meal: { title: "Tacos", category: "Dinner", profiles: [] }, changes: { title: "Fish" }, scope: null } }));
    const p = await editor(r.fn).previewEdit({ ref: REF, changes: { title: "Fish" } });
    expect(p).toEqual({ ok: true, before: { title: "Tacos", category: "Dinner", profiles: [], recurring: false, detached: false }, after: { title: "Fish" }, scope: null });
    expect(r.calls[0]!.url).toBe(`${BASE}/app/meals/preview`);
    expect(JSON.parse(String(r.calls[0]!.init.body))).toEqual({ action: "update", ref: REF, changes: { title: "Fish" } });
    expect((r.calls[0]!.init.headers as Record<string, string>).Origin).toBe(BASE);
    const d = recording(() => reply({ ok: true, data: { deleted: true, scope: "one" } }));
    let changed = 0;
    expect(await editor(d.fn, () => changed++).commitRemove({ ref: REF, scope: "one" })).toEqual({ ok: true, deleted: true });
    expect(d.calls[0]!.url).toBe(`${BASE}/app/meals/commit`);
    expect(JSON.parse(String(d.calls[0]!.init.body))).toEqual({ action: "delete", ref: REF, scope: "one" });
    expect(changed).toBe(1);
  });

  it("a commit replies only once the week has been read again, and a failed re-read does not fail it", async () => {
    let reread = false;
    const d = recording(() => reply({ ok: true, data: { deleted: true, scope: null } }));
    expect(await editor(d.fn, () => new Promise<void>((resolve) => setTimeout(() => { reread = true; resolve(); }, 20))).commitRemove({ ref: REF })).toEqual({ ok: true, deleted: true });
    expect(reread).toBe(true);
    reread = false;
    const ed = recording(() => reply({ ok: true, data: { meal: { title: "Fish", category: "Dinner", profiles: [] }, confirmed: true } }));
    expect(await editor(ed.fn, () => new Promise<void>((resolve) => setTimeout(() => { reread = true; resolve(); }, 20))).commitEdit({ ref: REF, changes: { title: "Fish" } })).toMatchObject({ ok: true });
    expect(reread).toBe(true);
    reread = false;
    const ad = recording(() => reply({ ok: true, data: { meal: { title: "Pizza", category: "Dinner", profiles: [] }, confirmed: true } }));
    expect(await editor(ad.fn, () => new Promise<void>((resolve) => setTimeout(() => { reread = true; resolve(); }, 20))).commitAdd({ title: "Pizza", date: "2026-11-21", category: "Dinner" })).toMatchObject({ ok: true });
    expect(reread).toBe(true);
    const e = recording(() => reply({ ok: true, data: { deleted: true, scope: null } }));
    expect(await editor(e.fn, () => Promise.reject(new Error("x"))).commitRemove({ ref: REF })).toEqual({ ok: true, deleted: true });
  });

  it("a commit whose answer is lost may have landed: outcome_unknown, never unavailable; a lost preview is unavailable", async () => {
    for (const fn of [async () => { throw new TypeError("fetch failed"); }, async () => new Response("<html>bad gateway</html>", { status: 502 }), async () => reply({ ok: true, data: {} })] as typeof fetch[]) {
      expect(await editor(fn).commitRemove({ ref: REF })).toEqual({ ok: false, reason: "outcome_unknown" });
      expect(await editor(fn).commitEdit({ ref: REF, changes: { title: "Fish" } })).toEqual({ ok: false, reason: "outcome_unknown" });
      expect(await editor(fn).commitAdd({ title: "Pizza", date: "2026-11-21", category: "Dinner" })).toEqual({ ok: false, reason: "outcome_unknown" });
      expect(await editor(fn).previewRemove({ ref: REF })).toEqual({ ok: false, reason: "unavailable" });
    }
  });

  it("an invalid edit is refused before anything is sent", async () => {
    const r = recording(() => reply({}));
    expect(await editor(r.fn).commitEdit({ ref: REF, changes: { title: "" } })).toEqual({ ok: false, reason: "invalid_title" });
    expect(r.calls).toEqual([]);
  });

  it.each([
    ["stale", "stale"], ["scope_required", "scope_required"], ["unknown_meal_category", "unknown_category"], ["skylight_refused", "refused"],
    ["not_confirmed", "not_confirmed"], ["outcome_unknown", "outcome_unknown"], ["SKYLIGHT_SIGNED_OUT", "signed_out"], ["not_configured", "not_configured"],
    ["something new", "outcome_unknown"], ["unknown_profile", "unknown_person"], ["read_failed", "unavailable"],
  ])("a Worker refusal %s becomes the reason %s, never the Worker's text", async (code, reason) => {
    const r = recording(() => reply({ ok: false, error: { name: "SkylightWriteError", code, message: "leak-check" } }, 409));
    const out = await editor(r.fn).commitRemove({ ref: REF });
    expect(out).toEqual({ ok: false, reason });
    expect(JSON.stringify(out)).not.toContain("leak-check");
  });

  it("a redirect (Access refused the token) is not followed and reads as not allowed; the week is not re-read", async () => {
    let changed = 0;
    const r = recording(() => new Response(null, { status: 302, headers: { location: "https://login.example.com" } }));
    expect(await editor(r.fn, () => changed++).commitRemove({ ref: REF })).toEqual({ ok: false, reason: "not_allowed" });
    expect(changed).toBe(0);
  });
});

describe("the Pi's routes", () => {
  let dir: string;
  let server: http.Server;
  let port: number;
  let seen: { op: string; input: unknown }[];
  const shape = { title: "a", category: "Dinner", profiles: [], recurring: false, detached: false };
  const fake: MealEditor = {
    day: async (date) => { seen.push({ op: "day", input: date }); return { ok: true, items: [] }; },
    previewEdit: async (input) => { seen.push({ op: "previewEdit", input }); return { ok: true, before: shape, after: { title: "b" }, scope: null }; },
    commitEdit: async (input) => { seen.push({ op: "commitEdit", input }); return { ok: true, meal: shape }; },
    previewRemove: async (input) => { seen.push({ op: "previewRemove", input }); return { ok: true, before: shape, scope: null }; },
    commitRemove: async (input) => { seen.push({ op: "commitRemove", input }); return { ok: false, reason: "stale" }; },
    previewAdd: async (input) => { seen.push({ op: "previewAdd", input }); return { ok: true, meal: { title: "a", date: "2026-11-21", category: "Dinner", profiles: [], repeat: null, occurrences: null, notices: [] } }; },
    commitAdd: async (input) => { seen.push({ op: "commitAdd", input }); return { ok: true, meal: shape }; },
  };

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "mantel-meal-"));
    const library = new MediaLibrary(dir);
    await library.refresh();
    seen = [];
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, undefined, undefined, fake);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });

  function call(method: string, p: string, body?: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  const good = () => ({ "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` });

  it("reads a day and routes each step to its method", async () => {
    expect((await call("GET", "/api/meals/day?date=2026-11-12")).status).toBe(200);
    expect((await call("POST", "/api/meals/edit/preview", JSON.stringify({ ref: REF, changes: { title: "b" } }), good())).status).toBe(200);
    expect((await call("POST", "/api/meals/edit/commit", JSON.stringify({ ref: REF, changes: { title: "b" } }), good())).status).toBe(200);
    // A full set of instructions gets through on an edit; nothing that size does on an add.
    expect((await call("POST", "/api/meals/edit/preview", JSON.stringify({ ref: REF, changes: { description: "é\n".repeat(2500) } }), good())).status).toBe(200);
    expect((await call("POST", "/api/meals/add/preview", JSON.stringify({ title: "x".repeat(5000) }), good())).status).toBe(413);
    expect((await call("POST", "/api/meals/delete/preview", JSON.stringify({ ref: REF }), good())).status).toBe(200);
    const refused = await call("POST", "/api/meals/delete/commit", JSON.stringify({ ref: REF }), good());
    expect(refused.status).toBe(422);
    expect(JSON.parse(refused.body)).toEqual({ ok: false, reason: "stale" });
    expect(seen.map((s) => s.op)).toEqual(["day", "previewEdit", "commitEdit", "previewEdit", "previewRemove", "commitRemove"]);
  });

  it("routes an add's preview and commit", async () => {
    const add = JSON.stringify({ title: "Pizza", date: "2026-11-21", category: "Dinner" });
    expect((await call("POST", "/api/meals/add/preview", add, good())).status).toBe(200);
    expect((await call("POST", "/api/meals/add/commit", add, good())).status).toBe(200);
    expect((await call("POST", "/api/meals/add/commit", add, { "Content-Type": "application/json", Origin: "https://evil.example.com" })).status).toBe(403);
    expect(seen.map((s) => s.op)).toEqual(["previewAdd", "commitAdd"]);
  });

  it.each([
    ["no Origin", (_p: number) => ({ "Content-Type": "application/json" })],
    ["another site's Origin", (_p: number) => ({ "Content-Type": "application/json", Origin: "https://evil.example.com" })],
    ["a form content type", (p: number) => ({ "Content-Type": "application/x-www-form-urlencoded", Origin: `http://127.0.0.1:${p}` })],
  ])("refuses a change with %s before anything is sent on", async (_name, headers) => {
    for (const p of ["/api/meals/edit/preview", "/api/meals/edit/commit", "/api/meals/delete/preview", "/api/meals/delete/commit"]) {
      expect((await call("POST", p, JSON.stringify({ ref: REF }), headers(port))).status).toBe(403);
    }
    expect(seen).toEqual([]);
  });

  it("a GET cannot change anything, and a body that is too large is refused", async () => {
    expect((await call("GET", "/api/meals/delete/commit")).status).toBe(404);
    expect((await call("POST", "/api/meals/delete/commit", JSON.stringify({ ref: REF, pad: "x".repeat(5000) }), good())).status).toBe(413);
    const big = await call("POST", "/api/meals/edit/commit", JSON.stringify({ ref: REF, changes: { description: "x".repeat(40_000) } }), good());
    expect(big.status).toBe(413);
    expect(JSON.parse(big.body)).toEqual({ ok: false, reason: "text_too_long" });
    expect(seen).toEqual([]);
  });
});
