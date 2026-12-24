/**
 * A repeating event from the wall (David, 2026-11-28), across every hop on the Pi: the wall's request
 * (panel-render's addRequest), the Pi server's /api/events route, the Pi's Worker client and what it
 * sends, and the Worker's reply back to the add sheet. The rule is the wall's; the dates are the
 * library's. Lesson 109: a field can pass each hop's own tests and still be dropped between two.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { checkEventRepeat, checkNewEvent, WorkerEventWriter } from "../src/events.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import * as R from "../public/panel-render.mjs";
import fixture from "./fixtures/worker-create-preview.json";

const TZ = "America/Los_Angeles";
const DATES = { first: ["2026-11-20", "2026-11-27", "2026-12-04", "2026-12-11"], last: "2026-12-11", skipped: [] };

let server: http.Server | undefined;
let dir: string | undefined;
afterEach(async () => {
  server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
  server = undefined;
  dir = undefined;
});

/** The Pi's server with the real Worker client; its Worker answers with `reply` and keeps what it was sent. */
async function pi(reply: unknown, sent: unknown[]): Promise<number> {
  dir = await mkdtemp(path.join(tmpdir(), "mantel-repeat-"));
  const library = new MediaLibrary(dir);
  await library.refresh();
  const fetchFn = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(reply), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  const writer = new WorkerEventWriter({ baseUrl: "https://worker.example.com", clientId: "your_client_id", clientSecret: "your_client_secret", fetchFn });
  server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, writer);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return (server.address() as AddressInfo).port;
}

function post(port: number, body: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: "/api/events/preview", method: "POST", headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

/** The wall's add form on Friday Nov 20 at 3 PM, with a repeat set the way its Repeats step sets one. */
function form(unit: string) {
  const add = R.newAdd("2026-11-20", 14 * 60);
  add.values = { ...add.values, title: "Dentist", location: "Main St", start: 900, end: 960, calendar: "skylight" };
  add.values = R.setRepeatUnit(add.values, unit);
  return add;
}

describe("a repeating event, wall to Worker and back", () => {
  it("the wall's weekly repeat on its own day reaches the Worker without weekdays, and the library's dates reach the sheet", async () => {
    const sent: any[] = [];
    const add = form("week");
    const port = await pi({ ok: true, data: { ...fixture.data, repeat: DATES } }, sent);
    const r = await post(port, R.addRequest(add.values));
    expect(r.status, r.body).toBe(200);
    // Weekly on the event's own day only: the same rule as before, so no weekdays go out; the default end is two months on.
    expect(sent[0].repeat).toEqual({ every: "week", interval: 1, until: "2027-01-20" });
    const event = JSON.parse(r.body).event;
    expect(event.repeat).toEqual(DATES);
    const html = R.renderAdd({ ...add, step: "preview", preview: event }, TZ, []);
    expect(html).toContain("<dt>Repeats</dt><dd>Every Friday, until Jan 20, 2027</dd>");
    expect(html).toContain("<dt>First</dt>");
    expect(html).toContain('data-add="commit"');
  });

  it("weekly on more days sends them, Sunday first, and the preview names every day (library 1.32.0)", async () => {
    const sent: any[] = [];
    const add = form("week");
    add.values = R.toggleRepeatDay(R.toggleRepeatDay(add.values, "WE"), "MO");
    const port = await pi({ ok: true, data: { ...fixture.data, repeat: DATES } }, sent);
    const r = await post(port, R.addRequest(add.values));
    expect(r.status, r.body).toBe(200);
    expect(sent[0].repeat).toEqual({ every: "week", interval: 1, weekdays: ["MO", "WE", "FR"], until: "2027-01-20" });
    const html = R.renderAdd({ ...add, step: "preview", preview: JSON.parse(r.body).event }, TZ, []);
    expect(html).toContain("<dt>Repeats</dt><dd>Every Monday, Wednesday and Friday, until Jan 20, 2027</dd>");
  });

  it("a monthly repeat with no end goes out with no end, and the sheet says so", async () => {
    const sent: any[] = [];
    const add = form("month");
    add.values = R.setRepeatNoEnd(R.setRepeatMonthlyOn(add.values, "weekday"), true);
    const port = await pi({ ok: true, data: { ...fixture.data, repeat: { first: ["2026-11-20", "2026-12-18"], last: null, skipped: [] } } }, sent);
    const r = await post(port, R.addRequest(add.values));
    expect(sent[0].repeat).toEqual({ every: "month", interval: 1, monthlyOn: "weekday" });
    const html = R.renderAdd({ ...add, step: "preview", preview: JSON.parse(r.body).event }, TZ, []);
    expect(html).toContain("<dt>Last</dt><dd>No end</dd>");
    expect(html).toContain('data-add="commit"');
  });

  it("a Worker preview without the library's dates is no preview: no Add it (fail closed)", async () => {
    const sent: any[] = [];
    const port = await pi({ ok: true, data: fixture.data }, sent);
    const r = await post(port, R.addRequest(form("week").values));
    expect(r.status).toBe(422);
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: "unavailable" });
  });

  it("a one-off sends no repeat", async () => {
    const sent: any[] = [];
    const add = form("none");
    const port = await pi({ ok: true, data: fixture.data }, sent);
    await post(port, R.addRequest(add.values));
    expect("repeat" in sent[0]).toBe(false);
  });

  it("the Worker's refusals of a repeat reach the wall in words", () => {
    expect(R.addProblem("invalid_repeat")).toBe("That repeat can't be used. Change it and try again.");
    expect(R.addProblem("repeat_unsupported")).toMatch(/Repeating events can't be added/);
  });
});

describe("the Pi's check of the wall's repeat", () => {
  const D = "2026-11-20";
  it.each([
    ["daily with an end", { every: "day", interval: 1, until: "2026-12-01" }],
    ["weekly every 2 with an end", { every: "week", interval: 2, until: "2027-11-20" }],
    ["monthly with no end", { every: "month", interval: 1 }],
    ["monthly on the weekday with an end", { every: "month", interval: 3, monthlyOn: "weekday", until: "2027-06-01" }],
    ["yearly", { every: "year", interval: 1 }],
    ["weekly on several days", { every: "week", interval: 1, until: "2026-12-11", weekdays: ["MO", "WE", "FR"] }],
  ])("takes %s", (_n, r) => {
    expect(checkEventRepeat(r, D)).toEqual(r);
  });

  it.each([
    ["daily with no end", { every: "day", interval: 1 }],
    ["weekly with no end", { every: "week", interval: 1 }],
    ["yearly with an end", { every: "year", interval: 1, until: "2027-11-20" }],
    ["an end more than a year on", { every: "week", interval: 1, until: "2027-11-21" }],
    ["an end on the first day", { every: "day", interval: 1, until: D }],
    ["weekdays on a daily rule", { every: "day", interval: 1, until: "2026-12-01", weekdays: ["FR"] }],
    ["no weekdays", { every: "week", interval: 1, until: "2026-12-11", weekdays: [] }],
    ["a day twice", { every: "week", interval: 1, until: "2026-12-11", weekdays: ["FR", "FR"] }],
    ["a day that is not a code", { every: "week", interval: 1, until: "2026-12-11", weekdays: ["Friday"] }],
    ["a count", { every: "day", interval: 1, count: 3 }],
    ["monthlyOn on a weekly rule", { every: "week", interval: 1, until: "2026-12-11", monthlyOn: "date" }],
    ["interval 0", { every: "day", interval: 0, until: "2026-12-01" }],
    ["interval 100", { every: "day", interval: 100, until: "2026-12-01" }],
    ["no interval", { every: "day", until: "2026-12-01" }],
    ["a string", "weekly"],
    ["an impossible end", { every: "day", interval: 1, until: "2026-11-31" }],
  ])("refuses %s", (_n, r) => {
    expect(checkEventRepeat(r, D)).toBeNull();
    expect(checkNewEvent({ title: "Dentist", date: D, startTime: "15:00", endTime: "16:00", repeat: r })).toEqual({ ok: false, reason: "invalid_repeat" });
  });
});
