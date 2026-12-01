/**
 * Adding an event from the wall, across every hop on the Pi: the Worker's JSON reply (the fixture,
 * whose shape the workerd test in skylight-routes checks against the real Worker), the Pi's Worker
 * client, the Pi server's /api/events route, and the wall's add sheet. Each hop has its own tests;
 * this one exists because a field can pass every one of them and still be dropped between two
 * (2026-11-23: the calendar's name, so the wall refused every add).
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { WorkerEventWriter } from "../src/events.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import * as R from "../public/panel-render.mjs";
import fixture from "./fixtures/worker-create-preview.json";
import calendarsFixture from "./fixtures/worker-calendars.json";

const TZ = "America/Los_Angeles";
const FORM = { title: "Dentist", date: "2026-11-20", startTime: "15:00", endTime: "16:00", allDay: false, location: "Main St", people: ["Parent One"] };

let server: http.Server | undefined;
let dir: string | undefined;
afterEach(async () => {
  server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
  server = undefined;
  dir = undefined;
});

/** The Pi's server with the real Worker client, whose Worker answers every request with `reply`. */
async function pi(reply: unknown): Promise<number> {
  dir = await mkdtemp(path.join(tmpdir(), "mantel-e2e-"));
  const library = new MediaLibrary(dir);
  await library.refresh();
  const fetchFn = (async () => new Response(JSON.stringify(reply), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const writer = new WorkerEventWriter({ baseUrl: "https://worker.example.com", clientId: "your_client_id", clientSecret: "your_client_secret", fetchFn });
  server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, writer);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return (server.address() as AddressInfo).port;
}

function preview(port: number): Promise<{ status: number; body: string }> {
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
    req.end(JSON.stringify(FORM));
  });
}

/** What the wall draws for the server's answer, the way panel.mjs sets add.preview. */
function sheet(body: string): string {
  const result = JSON.parse(body);
  const add = { ...R.newAdd("2026-11-20", 14 * 60), step: "preview", preview: result.event };
  return R.renderAdd(add, TZ, ["Parent One"]);
}

describe("adding an event from the wall, Worker reply to add sheet", () => {
  it("a Worker preview that names the calendar shows a Calendar row and Add it on the wall", async () => {
    const r = await preview(await pi(fixture));
    expect(r.status).toBe(200);
    const html = sheet(r.body);
    expect(html).toContain("<dt>Calendar</dt><dd>Mantel example calendar</dd>");
    expect(html).toContain('data-add="commit"');
    expect(html).not.toContain("This isn't the calendar");
  });

  it("a Worker preview with no calendar name still refuses on the wall (fail closed)", async () => {
    const { calendar: _dropped, ...rest } = fixture.data;
    const r = await preview(await pi({ ok: true, data: rest }));
    expect(r.status).not.toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: "wrong_calendar" });
  });
});

function get(port: number, route: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: route }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
    }).on("error", reject);
  });
}

// The calendar choice makes the same trip (2026-11-23): Worker reply, Pi client, Pi server route, the wall's form.
describe("the calendar choice, Worker reply to add sheet", () => {
  it("the Worker's list reaches the form with the default lit and No calendar offered, and the keys survive each hop", async () => {
    const r = await get(await pi(calendarsFixture), "/api/calendars");
    expect(r.status).toBe(200);
    const add = R.newAdd("2026-11-20", 14 * 60);
    add.calendars = R.calendarsState(JSON.parse(r.body));
    add.values = R.withDefaultCalendar(add.values, add.calendars);
    const html = R.renderAdd(add, TZ, []);
    const [first, second] = calendarsFixture.choices;
    expect(html).toContain(`data-add-calendar="${first!.key}" aria-pressed="true">${first!.label}`);
    expect(html).toContain(`data-add-calendar="${second!.key}" aria-pressed="false">${second!.label}`);
    expect(R.addRequest(add.values)).toMatchObject({ calendarKey: first!.key });
  });

  it("a Worker list with a gone default reaches the form with nothing lit and no Preview", async () => {
    const r = await get(await pi({ ...calendarsFixture, defaultKey: null, defaultState: "missing" }), "/api/calendars");
    const add = R.newAdd("2026-11-20", 14 * 60);
    add.calendars = R.calendarsState(JSON.parse(r.body));
    add.values = R.withDefaultCalendar(add.values, add.calendars);
    const html = R.renderAdd(add, TZ, []);
    expect(html).not.toMatch(/data-add-calendar="[^"]+" aria-pressed="true"/);
    expect(html).toContain("The default calendar is gone.");
    expect(html).toContain('data-add="preview" disabled');
  });
});
