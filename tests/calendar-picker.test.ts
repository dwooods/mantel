/**
 * The calendar choice on an add (David, 2026-11-23), on the Pi and the wall: the Pi's Worker client
 * (what it sends, how it reduces the Worker's list), the Pi server's /api/calendars route, and the wall's
 * add form (opens on the default, empty when there is none, a pick for one event only).
 * The Worker's own rules are tested in workerd (skylight-writes, skylight-routes).
 *
 * Each test names the production change that would make it fail.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { WorkerEventWriter, checkNewEvent, type EventWriter } from "../src/events.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import * as R from "../public/panel-render.mjs";
import calendarsFixture from "./fixtures/worker-calendars.json";

const KEY = "aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "cccccccccccccccccccccccc";
const GOOD = { title: "Book club", date: "2026-11-13", startTime: "19:00", endTime: "20:00", allDay: false, location: "" };
const TZ = "America/Los_Angeles";
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function writer(fetchFn: typeof fetch) {
  return new WorkerEventWriter({ baseUrl: "https://mantel.example.com", clientId: "your_client_id.access", clientSecret: "your_client_secret", fetchFn });
}

describe("the request a page may send", () => {
  it("keeps a calendar key, and leaves it out when there is none (fails if the key were dropped before the Worker)", () => {
    expect(checkNewEvent({ ...GOOD, calendarKey: KEY })).toEqual({ ok: true, event: { ...GOOD, calendarKey: KEY } });
    expect(checkNewEvent({ ...GOOD, calendarKey: "skylight" })).toMatchObject({ ok: true, event: { calendarKey: "skylight" } });
    expect(checkNewEvent(GOOD)).toEqual({ ok: true, event: GOOD });
  });

  it.each([["an id", "21"], ["a number", 21], ["a path", "../x"], ["an upper-case key", KEY.toUpperCase()], ["a long key", KEY + "00"], ["empty", ""]])("refuses %s as a calendar (ids never travel)", (_why, key) => {
    expect(checkNewEvent({ ...GOOD, calendarKey: key })).toEqual({ ok: false, reason: "wrong_calendar" });
  });

  it("sends the key to the Worker on preview and on commit (fails if a hop dropped it)", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return reply({ ok: true, data: { title: "Book club", start: "2026-11-13T19:00:00-08:00", end: "2026-11-13T20:00:00-08:00", allDay: false, location: null, calendar: "Mantel example calendar" } });
    }) as unknown as typeof fetch;
    await writer(fetchFn).preview({ ...GOOD, calendarKey: KEY });
    await writer(fetchFn).commit({ ...GOOD, calendarKey: "skylight" });
    expect(bodies.map((b) => b.calendarKey)).toEqual([KEY, "skylight"]);
  });
});

describe("the Pi's read of the calendar list", () => {
  const ok = { ...calendarsFixture };
  const read = (body: unknown, status = 200) => writer((async () => reply(body, status)) as unknown as typeof fetch).calendars();

  it("asks the Worker's /app/calendars with the service token, no redirects, and reduces the answer to a closed set", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return reply({ ...ok, extra: "no", choices: [{ ...ok.choices[0], id: "21", account: "31" }, ok.choices[1]] });
    }) as unknown as typeof fetch;
    const result = await writer(fetchFn).calendars();
    expect(seen!.url).toBe("https://mantel.example.com/app/calendars");
    expect(seen!.init.method).toBe("GET");
    expect(seen!.init.redirect).toBe("manual");
    expect(result).toEqual({ ok: true, picker: true, choices: ok.choices, defaultKey: KEY, defaultState: "set", sameLabels: false });
    expect(JSON.stringify(result)).not.toMatch(/"id"|"21"|"31"|extra/);
  });

  it("a Google-backed Worker has no picker", async () => {
    expect(await read({ status: "no_picker" })).toEqual({ ok: true, picker: false });
  });

  it("a gone or unset default comes through as no default, with its state (fails if a missing default became another calendar)", async () => {
    expect(await read({ ...ok, defaultKey: null, defaultState: "missing" })).toMatchObject({ ok: true, defaultKey: null, defaultState: "missing" });
    expect(await read({ ...ok, defaultKey: null, defaultState: "unset" })).toMatchObject({ ok: true, defaultKey: null, defaultState: "unset" });
  });

  it.each([
    ["a default that is not in the list", { ...ok, defaultKey: OTHER }],
    ["state set with no default key", { ...ok, defaultKey: null }],
    ["a default key with state missing", { ...ok, defaultState: "missing" }],
    ["a choice whose key is an id", { ...ok, choices: [{ key: "21", label: "x", kind: "google" }] }],
    ["a choice with no label", { ...ok, choices: [{ key: KEY, label: "  ", kind: "google" }] }],
    ["a label with a line break", { ...ok, choices: [{ key: KEY, label: "a\nb", kind: "google" }] }],
    ["an unknown kind", { ...ok, choices: [{ key: KEY, label: "x", kind: "outlook" }] }],
    ["more than twelve calendars", { ...ok, choices: Array.from({ length: 13 }, () => ({ key: KEY, label: "x", kind: "google" })) }],
    ["no choices list", { status: "ok" }],
  ])("%s means no list at all, never a partial one", async (_why, body) => {
    expect(await read(body)).toEqual({ ok: false, reason: "unavailable" });
  });

  it("an error status, an unreadable body, a redirect and a thrown fetch are each refused", async () => {
    expect(await read(ok, 503)).toEqual({ ok: false, reason: "unavailable" });
    expect(await writer((async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch).calendars()).toEqual({ ok: false, reason: "unavailable" });
    expect(await writer((async () => new Response(null, { status: 302 })) as unknown as typeof fetch).calendars()).toEqual({ ok: false, reason: "not_allowed" });
    expect(await writer((async () => { throw new Error("down"); }) as unknown as typeof fetch).calendars()).toEqual({ ok: false, reason: "unavailable" });
    expect(await read({ status: "signed_out" }, 503)).toEqual({ ok: false, reason: "signed_out" });
  });

  it("the Worker's calendar_required and unknown_calendar are the wall's wrong_calendar", async () => {
    for (const code of ["calendar_required", "unknown_calendar", "calendar_not_writable"]) {
      const r = await writer((async () => reply({ ok: false, error: { name: "MantelWriteError", code } }, 409)) as unknown as typeof fetch).preview({ ...GOOD, calendarKey: KEY });
      expect(r).toEqual({ ok: false, reason: "wrong_calendar" });
    }
  });
});

describe("the Pi server's /api/calendars", () => {
  let server: http.Server | undefined;
  let dir: string | undefined;
  afterEach(async () => {
    server?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
    server = dir = undefined;
  });

  async function pi(events?: EventWriter): Promise<number> {
    dir = await mkdtemp(path.join(tmpdir(), "mantel-cal-"));
    const library = new MediaLibrary(dir);
    await library.refresh();
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, events);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return (server.address() as AddressInfo).port;
  }
  const call = (port: number, method: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/api/calendars", method }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", reject);
      req.end();
    });

  it("passes the Worker's list on, read fresh each call (fails if it were cached for the process)", async () => {
    let n = 0;
    const events = writer((async () => reply({ ...calendarsFixture, choices: [{ key: KEY, label: `Calendar ${++n}`, kind: "google" }, calendarsFixture.choices[1]] })) as unknown as typeof fetch);
    const port = await pi(events);
    const a = await call(port, "GET");
    const b = await call(port, "GET");
    expect(a.status).toBe(200);
    expect(JSON.parse(a.body).choices[0].label).toBe("Calendar 1");
    expect(JSON.parse(b.body).choices[0].label).toBe("Calendar 2");
  });

  it("no list means a 503 with a reason, never an empty list", async () => {
    const port = await pi(writer((async () => reply({ status: "unavailable" }, 503)) as unknown as typeof fetch));
    const r = await call(port, "GET");
    expect(r.status).toBe(503);
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: "unavailable" });
  });

  it("without a writer the wall sees no picker, and POST is refused", async () => {
    const port = await pi(undefined);
    expect(JSON.parse((await call(port, "GET")).body)).toEqual({ ok: true, picker: false });
    expect((await call(port, "POST")).status).toBe(405);
  });
});

// ----- the wall -----

const LIST = (over: Record<string, unknown> = {}) => ({ ok: true, picker: true, choices: calendarsFixture.choices, defaultKey: KEY, defaultState: "set", sameLabels: false, ...over });
const open = (listing: unknown) => {
  const add = R.newAdd("2026-11-20", 14 * 60);
  add.calendars = R.calendarsState(listing);
  add.values = R.withDefaultCalendar(add.values, add.calendars);
  return add;
};
const sheet = (add: unknown) => R.renderAdd(add, TZ, []);
const previewDisabled = (html: string) => /data-add="preview" disabled/.test(html);

describe("the wall's add form", () => {
  it("opens on the default calendar, lit, and Preview is on (fails if the form opened empty with a default set)", () => {
    const add = open(LIST());
    expect(add.values.calendar).toBe(KEY);
    const html = sheet(add);
    expect(html).toContain(`data-add-calendar="${KEY}" aria-pressed="true">Mantel example calendar`);
    expect(html).toContain(`data-add-calendar="skylight" aria-pressed="false">No calendar`);
    expect(previewDisabled(html)).toBe(false);
  });

  it.each([["missing", "The default calendar is gone. Pick one for this event, and set a new default on the setup page."], ["unset", "No default calendar is set. Pick one for this event, and set a default on the setup page."]])(
    "with the default %s nothing is chosen, the note shows, and there is no Preview until a pick (fails if a calendar were guessed)",
    (state, note) => {
      const add = open(LIST({ defaultKey: null, defaultState: state }));
      expect(add.values.calendar).toBe("");
      const html = sheet(add);
      expect(html).toContain(note);
      expect(html).not.toContain('aria-pressed="true" data-add-calendar');
      expect(html).not.toMatch(/data-add-calendar="[^"]+" aria-pressed="true"/);
      expect(previewDisabled(html)).toBe(true);
      expect(R.calendarReady(add)).toBe(false);
      add.values = R.chooseCalendar(add.values, add.calendars, KEY);
      expect(R.calendarReady(add)).toBe(true);
      expect(previewDisabled(sheet(add))).toBe(false);
    },
  );

  it("a pick is for this event only: the next add opens on the default again (fails if the last pick were remembered)", () => {
    const listing = LIST();
    const first = open(listing);
    first.values = R.chooseCalendar(first.values, first.calendars, "skylight");
    expect(first.values.calendar).toBe("skylight");
    expect(open(listing).values.calendar).toBe(KEY);
    // And with the default gone, the next add is empty again, not on the last pick.
    const gone = LIST({ defaultKey: null, defaultState: "missing" });
    const a = open(gone);
    a.values = R.chooseCalendar(a.values, a.calendars, KEY);
    expect(open(gone).values.calendar).toBe("");
  });

  it("a key that is not in the list cannot be picked (fails if any string became the calendar)", () => {
    const add = open(LIST());
    expect(R.chooseCalendar(add.values, add.calendars, "21").calendar).toBe(KEY);
    expect(R.chooseCalendar(add.values, add.calendars, OTHER).calendar).toBe(KEY);
  });

  it("No calendar carries its note, and only when it is the pick", () => {
    const add = open(LIST());
    expect(sheet(add)).not.toContain("Stays in Skylight only");
    add.values = R.chooseCalendar(add.values, add.calendars, "skylight");
    expect(sheet(add)).toContain("Stays in Skylight only. It does not reach Google.");
  });

  it("two calendars with one name are called out", () => {
    expect(sheet(open(LIST({ sameLabels: true })))).toContain("Two calendars have the same name. Rename one in the Skylight app.");
  });

  it("calendar names are family-typed and escaped", () => {
    const html = sheet(open(LIST({ choices: [{ key: KEY, label: "<img src=x onerror=1>", kind: "google" }, calendarsFixture.choices[1]] })));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("while the list loads, or when it cannot be read, there is no Preview and the form says why (fails if an unread list allowed an add)", () => {
    const loading = R.newAdd("2026-11-20", 14 * 60);
    loading.calendars = { state: "loading" };
    expect(sheet(loading)).toContain("Reading your calendars...");
    expect(previewDisabled(sheet(loading))).toBe(true);
    const failed = open({ ok: false, reason: "unavailable" });
    expect(sheet(failed)).toContain("Can't read your calendar list right now, so nothing can be added.");
    expect(previewDisabled(sheet(failed))).toBe(true);
    expect(R.calendarReady(failed)).toBe(false);
  });

  it("with no picker (the Google backend) the form has no calendar row and Preview is on", () => {
    const add = open({ ok: true, picker: false });
    expect(sheet(add)).not.toContain("data-add-calendar");
    expect(previewDisabled(sheet(add))).toBe(false);
    expect(R.addRequest(add.values)).not.toHaveProperty("calendarKey");
  });

  it("the request carries the key, and nothing else about the calendar", () => {
    const add = open(LIST());
    expect(R.addRequest(add.values)).toMatchObject({ calendarKey: KEY });
    add.values = R.chooseCalendar(add.values, add.calendars, "skylight");
    expect(R.addRequest(add.values).calendarKey).toBe("skylight");
  });

  it("an edit has no calendar row: it acts on the event's own calendar", () => {
    const item = { id: "1", date: "2026-11-20", version: "v", title: "Dentist", start: "2026-11-20T15:00:00-08:00", end: "2026-11-20T16:00:00-08:00", allDay: false, location: null, profiles: [], recurring: false, editable: true };
    const add = R.editAdd(item, undefined, TZ, "2026-11-20");
    expect(R.renderAdd(add, TZ, [])).not.toContain("data-add-calendar");
  });

  it("the preview names the calendar and still refuses Add it without a name", () => {
    const add = open(LIST());
    add.step = "preview";
    add.preview = { title: "Dentist", start: "2026-11-20T15:00:00.000-08:00", end: "2026-11-20T16:00:00.000-08:00", allDay: false, location: null, calendar: "No calendar (Skylight only)" };
    expect(sheet(add)).toContain("<dt>Calendar</dt><dd>No calendar (Skylight only)</dd>");
    add.preview = { ...add.preview, calendar: undefined };
    expect(sheet(add)).not.toContain('data-add="commit"');
  });
});
