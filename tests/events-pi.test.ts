/**
 * Adding an event from the wall display, on the Pi's side: the request that goes to the
 * Worker, what comes back to the page, and the route's guards. The Worker is faked here;
 * its own rules are tested in events.test.ts (in workerd).
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { WorkerEventWriter, checkNewEvent, type EventResult } from "../src/events.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";

const ID = "your_client_id.access";
const SECRET = "your_client_secret";
const BASE = "https://mantel.example.com";
const GOOD = { title: "Book club", date: "2026-11-13", startTime: "19:00", endTime: "20:00", allDay: false, location: "" };
const PREVIEW = { ok: true, data: { action: "create", title: "Book club", start: "2026-11-13T19:00:00-08:00", end: "2026-11-13T20:00:00-08:00", allDay: false, location: null, calendar: "Mantel example calendar", extra: "no" } };
const COMMIT = { ok: true, data: { event: { ...PREVIEW.data, googleEventId: "g1", version: "v1" }, confirmed: true } };

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Call = { url: URL; init: RequestInit };
function writer(fetchFn: typeof fetch, onAdded?: () => void) {
  return new WorkerEventWriter({ baseUrl: BASE, clientId: ID, clientSecret: SECRET, fetchFn, onAdded });
}

describe("what the page may ask for", () => {
  it("accepts a timed or all-day event and keeps only known fields, trimmed", () => {
    expect(checkNewEvent({ ...GOOD, title: "  Book club ", junk: 1 })).toEqual({ ok: true, event: GOOD });
    expect(checkNewEvent({ title: "Trip", date: "2026-11-14", allDay: true, startTime: "09:00" })).toEqual({
      ok: true, event: { title: "Trip", date: "2026-11-14", startTime: "", endTime: "", allDay: true, location: "" },
    });
  });
  it.each([
    ["no title", { ...GOOD, title: "   " }, "invalid_title"],
    ["a title that is too long", { ...GOOD, title: "x".repeat(201) }, "invalid_title"],
    ["a title with a line break", { ...GOOD, title: "a\nb" }, "invalid_title"],
    ["a title that is not text", { ...GOOD, title: 5 }, "invalid_title"],
    ["a location that is too long", { ...GOOD, location: "x".repeat(201) }, "invalid_location"],
    ["a date that is not a date", { ...GOOD, date: "tomorrow" }, "invalid_time"],
    ["a time that is not a time", { ...GOOD, startTime: "7pm" }, "invalid_time"],
    ["an hour that does not exist", { ...GOOD, endTime: "24:00" }, "invalid_time"],
    ["an end before the start", { ...GOOD, endTime: "18:00" }, "end_before_start"],
    ["an end equal to the start", { ...GOOD, endTime: "19:00" }, "end_before_start"],
    ["a list", [GOOD], "invalid_title"],
    ["nothing", null, "invalid_title"],
  ])("refuses %s", (_name, input, reason) => {
    expect(checkNewEvent(input)).toEqual({ ok: false, reason });
  });
});

describe("people on an event", () => {
  it("keeps up to ten names, trimmed, and leaves the field out when there are none", () => {
    expect(checkNewEvent({ ...GOOD, people: [" Parent One ", "Kid"] })).toEqual({ ok: true, event: { ...GOOD, people: ["Parent One", "Kid"] } });
    expect(checkNewEvent({ ...GOOD, people: [] })).toEqual({ ok: true, event: GOOD });
  });
  it.each([
    ["not a list", "Parent One"],
    ["more than ten", Array.from({ length: 11 }, (_v, i) => `P${i}`)],
    ["a name that is not text", ["Parent One", 5]],
    ["an empty name", ["  "]],
    ["a name that is too long", ["x".repeat(81)]],
    ["a name with a line break", ["a\nb"]],
  ])("refuses people that are %s", (_name, people) => {
    expect(checkNewEvent({ ...GOOD, people })).toEqual({ ok: false, reason: "unknown_person" });
  });
  it("sends the names to the Worker, and sends nothing when there are none", async () => {
    const bodies: string[] = [];
    const w = writer(async (_i, init) => { bodies.push(String(init?.body)); return reply(PREVIEW); });
    await w.preview({ ...GOOD, people: ["Parent One"] });
    await w.preview(GOOD);
    expect(JSON.parse(bodies[0]).people).toEqual(["Parent One"]);
    expect("people" in JSON.parse(bodies[1])).toBe(false);
  });
  it("returns the people the Worker will write, as plain short names only", async () => {
    const withPeople = (profiles: unknown) => reply({ ok: true, data: { ...PREVIEW.data, profiles } });
    const ok = (r: EventResult) => (r.ok ? r.event.profiles : "refused");
    expect(ok(await writer(async () => withPeople(["Parent One", "Kid"])).preview(GOOD))).toEqual(["Parent One", "Kid"]);
    expect(ok(await writer(async () => withPeople(["Parent One", 5, "x".repeat(200)])).preview(GOOD))).toEqual(["Parent One", "x".repeat(80)]);
    expect(ok(await writer(async () => withPeople(Array.from({ length: 30 }, (_v, i) => `P${i}`))).preview(GOOD))).toHaveLength(10);
    expect(ok(await writer(async () => withPeople("Parent One")).preview(GOOD))).toBeUndefined();
    expect(ok(await writer(async () => reply(PREVIEW)).preview(GOOD))).toBeUndefined();
  });
});

describe("what goes to the Worker", () => {
  it("sends one create, to the fixed host, with the token headers, its own Origin and no redirects", async () => {
    const calls: Call[] = [];
    const w = writer(async (input, init) => { calls.push({ url: new URL(String(input)), init: init ?? {} }); return reply(PREVIEW); });
    const r = await w.preview({ ...GOOD, location: "Library", junk: "x" });
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url.href).toBe(`${BASE}/app/events/preview`);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.redirect).toBe("manual");
    const h = new Headers(calls[0].init.headers);
    expect(h.get("CF-Access-Client-Id")).toBe(ID);
    expect(h.get("CF-Access-Client-Secret")).toBe(SECRET);
    expect(h.get("Origin")).toBe(BASE);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ action: "create", title: "Book club", date: "2026-11-13", allDay: false, startTime: "19:00", endTime: "20:00", location: "Library" });
    expect(String(calls[0].init.body)).not.toContain(SECRET);
  });

  it("can only ever send a create, whatever the page asks for", async () => {
    const bodies: string[] = [];
    const w = writer(async (_i, init) => { bodies.push(String(init?.body)); return reply(COMMIT); });
    await w.commit({ ...GOOD, action: "delete", eventId: "ev1", version: "v1" });
    expect(JSON.parse(bodies[0])).toEqual({ action: "create", title: "Book club", date: "2026-11-13", allDay: false, startTime: "19:00", endTime: "20:00" });
  });

  it("does not call the Worker at all for a request it would refuse", async () => {
    let calls = 0;
    const w = writer(async () => { calls++; return reply(PREVIEW); });
    expect(await w.commit({ ...GOOD, title: "" })).toEqual({ ok: false, reason: "invalid_title" });
    expect(calls).toBe(0);
  });
});

describe("what comes back to the page", () => {
  it("returns the event as the Worker will write it, with only the fields the page shows", async () => {
    const r = await writer(async () => reply(PREVIEW)).preview(GOOD);
    expect(r).toEqual({ ok: true, event: { title: "Book club", start: "2026-11-13T19:00:00-08:00", end: "2026-11-13T20:00:00-08:00", allDay: false, location: null, calendar: "Mantel example calendar" }, confirmed: false });
  });

  // Event writes are pinned to one calendar by id and name (David, 2026-11-22). The preview names it, and a
  // preview that does not is refused, so the wall never offers "Add it" without saying where.
  it("a preview without the calendar's name is refused as wrong_calendar (fails if the Pi lets it through)", async () => {
    const { calendar: _c, ...nameless } = PREVIEW.data;
    expect(await writer(async () => reply({ ok: true, data: nameless })).preview(GOOD)).toEqual({ ok: false, reason: "wrong_calendar" });
    expect(await writer(async () => reply({ ok: true, data: { ...nameless, calendar: "   " } })).preview(GOOD)).toEqual({ ok: false, reason: "wrong_calendar" });
  });

  it.each(["unknown_calendar", "calendar_not_writable"])("the Worker's %s is wrong_calendar, at preview and at commit", async (code) => {
    const refusal = async () => reply({ ok: false, error: { name: "MantelWriteError", code } }, 409);
    expect(await writer(refusal).preview(GOOD)).toEqual({ ok: false, reason: "wrong_calendar" });
    expect(await writer(refusal).commit(GOOD)).toEqual({ ok: false, reason: "wrong_calendar" });
  });

  it("says confirmed only when the Worker read the event back, and reads the calendar again", async () => {
    let added = 0;
    const r = await writer(async () => reply(COMMIT), () => { added++; }).commit(GOOD);
    expect(r.ok && r.confirmed).toBe(true);
    expect(JSON.stringify(r)).not.toContain("googleEventId");
    expect(added).toBe(1);
    const un = await writer(async () => reply({ ok: true, data: { ...COMMIT.data, confirmed: false } }), () => { added++; }).commit(GOOD);
    expect(un.ok && un.confirmed).toBe(false);
    expect(added).toBe(2);
  });

  it("a commit replies only once the week has been read again, and a failed re-read does not fail it", async () => {
    let reread = false;
    const r = await writer(async () => reply(COMMIT), () => new Promise<void>((resolve) => setTimeout(() => { reread = true; resolve(); }, 20))).commit(GOOD);
    expect(r.ok).toBe(true);
    expect(reread).toBe(true);
    const r2 = await writer(async () => reply(COMMIT), () => Promise.reject(new Error("x"))).commit(GOOD);
    expect(r2.ok).toBe(true);
  });

  it("a commit whose answer is lost may have landed: outcome_unknown, never unavailable; a lost preview is unavailable", async () => {
    for (const fn of [async () => { throw new TypeError("fetch failed"); }, async () => new Response("<html>bad gateway</html>", { status: 502 })] as typeof fetch[]) {
      expect(await writer(fn).commit(GOOD)).toEqual({ ok: false, reason: "outcome_unknown" });
      expect(await writer(fn).preview(GOOD)).toEqual({ ok: false, reason: "unavailable" });
    }
  });

  it("does not read the calendar again after a preview or a failed commit, and survives that read failing", async () => {
    let added = 0;
    await writer(async () => reply(PREVIEW), () => { added++; }).preview(GOOD);
    await writer(async () => reply({ ok: false, error: { code: "duplicate" } }, 409), () => { added++; }).commit(GOOD);
    expect(added).toBe(0);
    const r = await writer(async () => reply(COMMIT), () => { throw new Error("x"); }).commit(GOOD);
    expect(r.ok).toBe(true);
  });

  it.each([
    ["duplicate", 409, "duplicate"], ["rate_limited", 429, "rate_limited"], ["person_required", 403, "not_allowed"],
    ["bad_origin", 403, "not_allowed"], ["end_before_start", 400, "end_before_start"], ["GOOGLE_SIGNED_OUT", 503, "signed_out"],
    ["not_configured", 503, "not_configured"], ["something_new", 500, "outcome_unknown"],
    ["unknown_person", 400, "unknown_person"], ["ambiguous_person", 409, "ambiguous_person"], ["not_confirmed", 502, "not_confirmed"],
    ["outcome_unknown", 502, "outcome_unknown"], ["SKYLIGHT_SIGNED_OUT", 503, "signed_out"], ["unsupported", 409, "outcome_unknown"], ["unknown_profile", 400, "unknown_person"], ["read_failed", 503, "unavailable"],
  ])("explains the Worker's %s as a fixed reason", async (code, status, reason) => {
    const r = await writer(async () => reply({ ok: false, error: { name: "X", code, message: `secret ${SECRET}` } }, status)).commit(GOOD);
    expect(r).toEqual({ ok: false, reason });
  });

  it("treats a redirect or a 401 as not allowed, and never follows it", async () => {
    let calls = 0;
    const r = await writer(async () => { calls++; return new Response(null, { status: 302, headers: { location: "https://login.example.invalid/" } }); }).commit(GOOD);
    expect(r).toEqual({ ok: false, reason: "not_allowed" });
    expect(calls).toBe(1);
    expect(await writer(async () => new Response("no", { status: 401 })).commit(GOOD)).toEqual({ ok: false, reason: "not_allowed" });
  });

  it("treats anything it cannot read as unavailable on a preview and outcome_unknown on a commit; never throws or leaks the token", async () => {
    const cases: (() => Promise<Response>)[] = [
      async () => new Response("<html>Sign in</html>", { status: 200 }),
      async () => reply({ ok: true, data: { title: 5 } }),
      async () => reply({ ok: true }),
      async () => reply("x".repeat(200_000)),
      async () => { throw new Error(`boom ${SECRET}`); },
    ];
    for (const c of cases) {
      const r: EventResult = await writer(c).commit(GOOD);
      expect(r).toEqual({ ok: false, reason: "outcome_unknown" });
      expect(JSON.stringify(r)).not.toContain(SECRET);
      const p: EventResult = await writer(c).preview(GOOD);
      expect(p).toEqual({ ok: false, reason: "unavailable" });
      expect(JSON.stringify(p)).not.toContain(SECRET);
    }
  });
});

describe("POST /api/events/preview and /commit", () => {
  let dir: string;
  let server: http.Server;
  let port: number;
  let seen: { mode: string; input: unknown }[];

  async function serve(withWriter: boolean) {
    dir = await mkdtemp(path.join(tmpdir(), "mantel-ev-"));
    const library = new MediaLibrary(dir);
    await library.refresh();
    seen = [];
    const fake = {
      preview: async (input: unknown) => { seen.push({ mode: "preview", input }); return { ok: true as const, event: { title: "Book club", start: "s", end: "e", allDay: false, location: null, secret: SECRET } as never, confirmed: false }; },
      commit: async (input: unknown) => { seen.push({ mode: "commit", input }); return { ok: false as const, reason: "duplicate" as const }; },
    };
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, withWriter ? fake : undefined);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  }
  beforeEach(() => serve(true));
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

  it("passes a preview through and returns only the closed fields", async () => {
    const r = await call("POST", "/api/events/preview", JSON.stringify(GOOD), good());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true, event: { title: "Book club", start: "s", end: "e", allDay: false, location: null }, confirmed: false });
    expect(r.body).not.toContain(SECRET);
    expect(seen).toEqual([{ mode: "preview", input: GOOD }]);
  });

  it("returns the calendar's name on a preview and a commit, so the wall can show it and offer Add it", async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
    dir = await mkdtemp(path.join(tmpdir(), "mantel-ev-"));
    const library = new MediaLibrary(dir);
    await library.refresh();
    const event = { title: "Book club", start: "s", end: "e", allDay: false, location: null, calendar: "Example calendar", secret: SECRET } as never;
    const fake = {
      preview: async () => ({ ok: true as const, event, confirmed: false }),
      commit: async () => ({ ok: true as const, event, confirmed: true }),
    };
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, fake);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
    for (const mode of ["preview", "commit"]) {
      const r = await call("POST", `/api/events/${mode}`, JSON.stringify(GOOD), good());
      expect(JSON.parse(r.body).event.calendar).toBe("Example calendar");
      expect(r.body).not.toContain(SECRET);
    }
  });

  it("returns the people on the event, and nothing else the fake added", async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
    dir = await mkdtemp(path.join(tmpdir(), "mantel-ev-"));
    const library = new MediaLibrary(dir);
    await library.refresh();
    const fake = {
      preview: async () => ({ ok: true as const, event: { title: "Book club", start: "s", end: "e", allDay: false, location: null, profiles: ["Parent One"], secret: SECRET } as never, confirmed: false }),
      commit: async () => ({ ok: true as const, event: { title: "Book club", start: "s", end: "e", allDay: false, location: null, profiles: ["Parent One"] }, confirmed: true }),
    };
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, fake);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
    for (const mode of ["preview", "commit"]) {
      const r = await call("POST", `/api/events/${mode}`, JSON.stringify({ ...GOOD, people: ["Parent One"] }), good());
      expect(JSON.parse(r.body).event.profiles).toEqual(["Parent One"]);
      expect(r.body).not.toContain(SECRET);
    }
  });

  it("returns a refusal with its reason", async () => {
    const r = await call("POST", "/api/events/commit", JSON.stringify(GOOD), good());
    expect(r.status).toBe(422);
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: "duplicate" });
  });

  it.each([
    ["no Origin", (_p: number) => ({ "Content-Type": "application/json" })],
    ["another site's Origin", (_p: number) => ({ "Content-Type": "application/json", Origin: "https://evil.example.com" })],
    ["an opaque Origin", (_p: number) => ({ "Content-Type": "application/json", Origin: "null" })],
    ["a form content type", (p: number) => ({ "Content-Type": "application/x-www-form-urlencoded", Origin: `http://127.0.0.1:${p}` })],
  ])("refuses a request with %s before anything is sent on", async (_name, headers) => {
    for (const mode of ["preview", "commit"]) {
      expect((await call("POST", `/api/events/${mode}`, JSON.stringify(GOOD), headers(port))).status).toBe(403);
    }
    expect(seen).toEqual([]);
  });

  it("refuses a body that is too large or not JSON, and other methods and paths", async () => {
    expect((await call("POST", "/api/events/commit", JSON.stringify({ ...GOOD, pad: "x".repeat(5000) }), good())).status).toBe(413);
    expect((await call("POST", "/api/events/commit", "{nope", good())).status).toBe(400);
    expect((await call("PUT", "/api/events/commit", JSON.stringify(GOOD), good())).status).toBe(405);
    expect((await call("POST", "/api/events/delete", JSON.stringify(GOOD), good())).status).toBe(405);
    expect((await call("GET", "/api/events/commit")).status).toBe(404);
    expect(seen).toEqual([]);
  });

  it("says not configured when the display has no calendar credential", async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
    await serve(false);
    const r = await call("POST", "/api/events/commit", JSON.stringify(GOOD), good());
    expect(r.status).toBe(503);
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: "not_configured" });
  });
});
