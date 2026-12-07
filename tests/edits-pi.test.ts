/**
 * Changing or deleting an event from the wall display, on the Pi's side: what the Pi asks the
 * Worker for, what it hands back to the page, and the routes' guards. The Worker is faked here;
 * its rules are tested in workerd (skylight-routes.test.ts, skylight-edit-delete.test.ts).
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
import { WorkerEventEditor, checkEdit, checkRemove, type EventEditor } from "../src/edits.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";

const ID = "your_client_id.access";
const SECRET = "your_client_secret";
const BASE = "https://mantel.example.com";
const REF = { id: "700", date: "2026-11-12", version: "0123456789abcdef" };
const ITEM = {
  id: "700", date: "2026-11-12", version: "0123456789abcdef", title: "Lunch", start: "2026-11-12T12:00:00-08:00", end: "2026-11-12T13:00:00-08:00",
  allDay: false, location: "Cafe", profiles: ["Parent One"], recurring: false, editable: true, extra: "dropped",
};

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Call = { url: string; init: RequestInit };
function editor(fetchFn: typeof fetch, onChanged?: () => void) {
  return new WorkerEventEditor({ baseUrl: BASE, clientId: ID, clientSecret: SECRET, fetchFn, onChanged });
}
function recording(answer: () => Response) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => { calls.push({ url: String(url), init }); return answer(); }) as unknown as typeof fetch;
  return { calls, fn };
}

describe("what the page may ask for", () => {
  it("an edit keeps the ref, the scope and only the fields that changed, as wall-clock times", () => {
    expect(checkEdit({ ref: REF, changes: { title: " Late lunch ", date: "2026-11-12", startTime: "13:00", endTime: "14:00" }, junk: 1 })).toEqual({
      ok: true, edit: { ref: REF, changes: { title: "Late lunch", start: "2026-11-12T13:00", end: "2026-11-12T14:00" } },
    });
    expect(checkEdit({ ref: REF, scope: "all", changes: { people: [] } })).toEqual({ ok: true, edit: { ref: REF, scope: "all", changes: { people: [] } } });
    expect(checkEdit({ ref: REF, changes: { allDay: true, date: "2026-11-13" } })).toEqual({ ok: true, edit: { ref: REF, changes: { allDay: true, start: "2026-11-13" } } });
    expect(checkEdit({ ref: REF, changes: { location: "" } })).toEqual({ ok: true, edit: { ref: REF, changes: { location: "" } } });
  });

  it.each([
    ["no ref", { changes: { title: "x" } }, "stale"],
    ["a ref with an id that is not an event id", { ref: { ...REF, id: "../x" }, changes: { title: "x" } }, "stale"],
    ["a ref with no version", { ref: { id: "700", date: "2026-11-12" }, changes: { title: "x" } }, "stale"],
    ["a scope that is not one of the three", { ref: REF, scope: "some", changes: { title: "x" } }, "scope_not_allowed"],
    ["future on an edit", { ref: REF, scope: "future", changes: { title: "x" } }, "scope_not_allowed"],
    ["nothing to change", { ref: REF, changes: {} }, "nothing_changed"],
    ["an empty title", { ref: REF, changes: { title: "  " } }, "invalid_title"],
    ["a time without its date", { ref: REF, changes: { startTime: "13:00", endTime: "14:00" } }, "invalid_time"],
    ["an end before the start", { ref: REF, changes: { date: "2026-11-12", startTime: "14:00", endTime: "13:00" } }, "end_before_start"],
    ["a person who is not a short name", { ref: REF, changes: { people: ["a\nb"] } }, "unknown_person"],
  ])("refuses %s", (_name, input, reason) => {
    expect(checkEdit(input)).toEqual({ ok: false, reason });
  });

  it("a delete keeps the ref and a scope of one, future or all", () => {
    expect(checkRemove({ ref: REF, scope: "future", x: 1 })).toEqual({ ok: true, remove: { ref: REF, scope: "future" } });
    expect(checkRemove({ ref: REF })).toEqual({ ok: true, remove: { ref: REF } });
    expect(checkRemove({ ref: REF, scope: "every" })).toEqual({ ok: false, reason: "scope_not_allowed" });
    expect(checkRemove({})).toEqual({ ok: false, reason: "stale" });
  });
});

describe("what goes to the Worker", () => {
  it("reads one day with the display's token, never following a redirect, and keeps a closed set of fields", async () => {
    const r = recording(() => reply({ status: "ok", backend: "skylight", items: [ITEM, { title: 5 }] }));
    const day = await editor(r.fn).day("2026-11-12");
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.url).toBe(`${BASE}/app/events?from=2026-11-12&to=2026-11-12`);
    expect(r.calls[0]!.init.redirect).toBe("manual");
    expect((r.calls[0]!.init.headers as Record<string, string>)["CF-Access-Client-Secret"]).toBe(SECRET);
    const { extra: _x, ...kept } = ITEM;
    expect(day).toEqual({ ok: true, items: [kept] });
    expect(JSON.stringify(day)).not.toContain(SECRET);
  });

  it("a repeating event keeps the library's rule, checked closed, for the sheet's words (fails if the rule were dropped or passed whole)", async () => {
    const repeat = { every: "week", interval: 1, weekdays: ["FR", "MO", "WE", "XX"], until: "2027-04-23", extra: "dropped" };
    const r = recording(() => reply({ status: "ok", backend: "skylight", items: [{ ...ITEM, recurring: true, repeat }, { ...ITEM, id: "701", recurring: true, repeat: { every: "other" } }, { ...ITEM, id: "702", repeat }] }));
    const day = await editor(r.fn).day("2026-11-12");
    expect(day.ok).toBe(true);
    const items = (day as { items: any[] }).items;
    expect(items[0].repeat).toEqual({ every: "week", interval: 1, weekdays: ["MO", "WE", "FR"], until: "2027-04-23" });
    // A rule Mantel does not read, and a one-off, carry none.
    expect(items[1]).not.toHaveProperty("repeat");
    expect(items[2]).not.toHaveProperty("repeat");
  });

  it("a day read on the Google backend lists nothing it could change (fails if a Google item became editable)", async () => {
    const r = recording(() => reply({ status: "ok", items: [{ googleEventId: "g1", version: "v1", title: "Lunch", start: "s", end: "e", allDay: false, location: null, editable: true }] }));
    const day = await editor(r.fn).day("2026-11-12");
    expect(day).toMatchObject({ ok: true, items: [{ title: "Lunch", editable: false }] });
    expect(JSON.stringify(day)).not.toContain("g1");
  });

  it("refuses a date that is not a date, without asking the Worker", async () => {
    const r = recording(() => reply({}));
    expect(await editor(r.fn).day("2026-11-12&to=2026-12-31")).toEqual({ ok: false, reason: "invalid_time" });
    expect(r.calls).toEqual([]);
  });

  it("sends an edit as the Worker's update, with Origin and JSON, and a delete as its delete", async () => {
    const r = recording(() => reply({ ok: true, data: { event: { title: "Late lunch", start: "s", end: "e", allDay: false, location: null }, confirmed: true } }));
    const ed = editor(r.fn);
    await ed.commitEdit({ ref: REF, changes: { title: "Late lunch" } });
    expect(r.calls[0]!.url).toBe(`${BASE}/app/events/commit`);
    expect(JSON.parse(r.calls[0]!.init.body as string)).toEqual({ action: "update", ref: REF, changes: { title: "Late lunch" } });
    expect((r.calls[0]!.init.headers as Record<string, string>).Origin).toBe(BASE);
    await ed.previewRemove({ ref: REF, scope: "all" });
    expect(r.calls[1]!.url).toBe(`${BASE}/app/events/preview`);
    expect(JSON.parse(r.calls[1]!.init.body as string)).toEqual({ action: "delete", ref: REF, scope: "all" });
  });

  it("hands back an edit preview as before and after, with no Worker-written text", async () => {
    const r = recording(() => reply({ ok: true, data: { event: { title: "Lunch", start: "s", end: "e", allDay: false, location: "Cafe", profiles: ["Parent One"] }, changes: { title: "Late lunch", profiles: [] }, scope: null, effect: "Worker words", warnings: ["w"], google: true } }));
    const p = await editor(r.fn).previewEdit({ ref: REF, changes: { title: "Late lunch", people: [] } });
    expect(p).toEqual({ ok: true, before: { title: "Lunch", start: "s", end: "e", allDay: false, location: "Cafe", profiles: ["Parent One"] }, after: { title: "Late lunch", profiles: [] }, scope: null, google: true });
    expect(JSON.stringify(p)).not.toContain("Worker words");
  });

  it("a commit replies only once the week has been read again, and a failed re-read does not fail it", async () => {
    let reread = false;
    const ok = recording(() => reply({ ok: true, data: { deleted: true } }));
    expect(await editor(ok.fn, () => new Promise<void>((resolve) => setTimeout(() => { reread = true; resolve(); }, 20))).commitRemove({ ref: REF })).toEqual({ ok: true, deleted: true });
    expect(reread).toBe(true);
    reread = false;
    const ed = recording(() => reply({ ok: true, data: { event: { title: "Late lunch", start: "s", end: "e", allDay: false, location: null }, confirmed: true } }));
    expect(await editor(ed.fn, () => new Promise<void>((resolve) => setTimeout(() => { reread = true; resolve(); }, 20))).commitEdit({ ref: REF, changes: { title: "Late lunch" } })).toMatchObject({ ok: true });
    expect(reread).toBe(true);
    const ok2 = recording(() => reply({ ok: true, data: { deleted: true } }));
    expect(await editor(ok2.fn, () => Promise.reject(new Error("x"))).commitRemove({ ref: REF })).toEqual({ ok: true, deleted: true });
  });

  it("a commit whose answer is lost may have landed: outcome_unknown, never unavailable; a lost preview is unavailable", async () => {
    for (const fn of [async () => { throw new TypeError("fetch failed"); }, async () => new Response("<html>bad gateway</html>", { status: 502 }), async () => reply({ ok: true, data: {} })] as typeof fetch[]) {
      expect(await editor(fn).commitRemove({ ref: REF })).toEqual({ ok: false, reason: "outcome_unknown" });
      expect(await editor(fn).commitEdit({ ref: REF, changes: { title: "x" } })).toEqual({ ok: false, reason: "outcome_unknown" });
      expect(await editor(fn).previewRemove({ ref: REF })).toEqual({ ok: false, reason: "unavailable" });
    }
  });

  it("tells the page to read the calendar again after a change, and only after one", async () => {
    let changed = 0;
    const ok = recording(() => reply({ ok: true, data: { deleted: true, scope: null } }));
    expect(await editor(ok.fn, () => { changed++; }).commitRemove({ ref: REF })).toEqual({ ok: true, deleted: true });
    const no = recording(() => reply({ ok: false, error: { code: "stale" } }, 409));
    await editor(no.fn, () => { changed++; }).commitRemove({ ref: REF });
    const preview = recording(() => reply({ ok: true, data: { event: { title: "Lunch", start: "s", end: "e", allDay: false, location: null }, scope: null, google: false } }));
    expect(await editor(preview.fn, () => { changed++; }).previewRemove({ ref: REF })).toMatchObject({ ok: true });
    expect(changed).toBe(1);
  });

  it.each([
    ["stale", 409, "stale"], ["not_found", 404, "not_found"], ["not_editable", 409, "not_editable"], ["scope_required", 409, "scope_required"],
    ["scope_not_allowed", 409, "scope_not_allowed"], ["unsupported", 409, "unsupported"], ["skylight_refused", 502, "refused"],
    ["not_confirmed", 502, "not_confirmed"], ["outcome_unknown", 502, "outcome_unknown"], ["rate_limited", 429, "rate_limited"],
    ["person_required", 403, "not_allowed"], ["SKYLIGHT_SIGNED_OUT", 503, "signed_out"], ["unknown_person", 400, "unknown_person"],
    ["something_new", 500, "outcome_unknown"], ["unknown_profile", 400, "unknown_person"], ["read_failed", 503, "unavailable"],
  ])("explains the Worker's %s as a fixed reason", async (code, status, reason) => {
    const r = recording(() => reply({ ok: false, error: { code, message: `secret ${SECRET}` } }, status));
    expect(await editor(r.fn).commitEdit({ ref: REF, changes: { title: "x" } })).toEqual({ ok: false, reason });
  });

  it("treats a redirect, a 401 or anything unreadable as not allowed or unavailable, and never throws", async () => {
    const redirect = recording(() => new Response(null, { status: 302, headers: { location: "https://login.example.invalid/" } }));
    expect(await editor(redirect.fn).commitRemove({ ref: REF })).toEqual({ ok: false, reason: "not_allowed" });
    const boom = (async () => { throw new Error(`boom ${SECRET}`); }) as unknown as typeof fetch;
    const r = await editor(boom).day("2026-11-12");
    expect(r).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("the Pi's routes", () => {
  let dir: string;
  let server: http.Server;
  let port: number;
  let seen: { op: string; input: unknown }[];

  const fake: EventEditor = {
    day: async (date) => { seen.push({ op: "day", input: date }); return { ok: true, items: [] }; },
    previewEdit: async (input) => { seen.push({ op: "previewEdit", input }); return { ok: true, before: { title: "a", start: "s", end: "e", allDay: false, location: null }, after: { title: "b" }, scope: null, google: false }; },
    commitEdit: async (input) => { seen.push({ op: "commitEdit", input }); return { ok: true, event: { title: "b", start: "s", end: "e", allDay: false, location: null }, confirmed: true }; },
    previewRemove: async (input) => { seen.push({ op: "previewRemove", input }); return { ok: true, before: { title: "a", start: "s", end: "e", allDay: false, location: null }, scope: null, google: false }; },
    commitRemove: async (input) => { seen.push({ op: "commitRemove", input }); return { ok: false, reason: "stale" }; },
  };

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "mantel-ed-"));
    const library = new MediaLibrary(dir);
    await library.refresh();
    seen = [];
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, undefined, fake);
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
    expect((await call("GET", "/api/events/day?date=2026-11-12")).status).toBe(200);
    expect((await call("POST", "/api/events/edit/preview", JSON.stringify({ ref: REF, changes: { title: "b" } }), good())).status).toBe(200);
    expect((await call("POST", "/api/events/edit/commit", JSON.stringify({ ref: REF, changes: { title: "b" } }), good())).status).toBe(200);
    expect((await call("POST", "/api/events/delete/preview", JSON.stringify({ ref: REF }), good())).status).toBe(200);
    const refused = await call("POST", "/api/events/delete/commit", JSON.stringify({ ref: REF }), good());
    expect(refused.status).toBe(422);
    expect(JSON.parse(refused.body)).toEqual({ ok: false, reason: "stale" });
    expect(seen.map((s) => s.op)).toEqual(["day", "previewEdit", "commitEdit", "previewRemove", "commitRemove"]);
  });

  it.each([
    ["no Origin", (_p: number) => ({ "Content-Type": "application/json" })],
    ["another site's Origin", (_p: number) => ({ "Content-Type": "application/json", Origin: "https://evil.example.com" })],
    ["a form content type", (p: number) => ({ "Content-Type": "application/x-www-form-urlencoded", Origin: `http://127.0.0.1:${p}` })],
  ])("refuses a change with %s before anything is sent on (fails if a route skipped the guard)", async (_name, headers) => {
    for (const p of ["/api/events/edit/preview", "/api/events/edit/commit", "/api/events/delete/preview", "/api/events/delete/commit"]) {
      expect((await call("POST", p, JSON.stringify({ ref: REF }), headers(port))).status).toBe(403);
    }
    expect(seen).toEqual([]);
  });

  it("a GET cannot change anything, and a body that is too large is refused", async () => {
    expect((await call("GET", "/api/events/delete/commit")).status).toBe(404);
    expect((await call("POST", "/api/events/edit/commit", JSON.stringify({ ref: REF, pad: "x".repeat(5000) }), good())).status).toBe(413);
    expect(seen).toEqual([]);
  });
});
