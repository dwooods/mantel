/**
 * Update and delete on the shared calendar, as GoogleSession does them in workerd against a
 * fake Google. Each test states one property: what a preview changes (nothing), what a commit
 * refuses (a stale version, a recurring event, a duplicate, bad input), and where it writes.
 */
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { build, FakeGoogle, FakeSkylight, GOOGLE_CALENDAR, SERVICE_ACCOUNT_KEY, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const BINDINGS = {
  SKYLIGHT_FRAME_ID: "1234567",
  SKYLIGHT_TIMEZONE: "America/Los_Angeles",
  GOOGLE_CALENDAR_ID: GOOGLE_CALENDAR,
  GOOGLE_SERVICE_ACCOUNT_KEY: SERVICE_ACCOUNT_KEY,
};
const EVENTS_PATH = `/calendar/v3/calendars/${encodeURIComponent(GOOGLE_CALENDAR)}/events`;
const V1 = "2026-11-01T00:00:00.000Z";

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
let google: FakeGoogle;

beforeAll(() => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
}, 120_000);

afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

async function boot(items: Record<string, unknown>[] = []): Promise<void> {
  fake = new FakeSkylight();
  google = new FakeGoogle();
  google.delayMs = 5;
  google.items = structuredClone(items);
  mf = start(built, { fake, google, bindings: BINDINGS, sessionClass: "TestSession" });
  await call("seed", google.token(HOUR));
}

async function call<T = any>(op: string, ...args: unknown[]): Promise<T> {
  const res = await mf!.dispatchFetch("http://mantel.test/__test", { method: "POST", body: JSON.stringify({ op: `google:${op}`, args }) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return (JSON.parse(text) as { result: T }).result;
}

const event = (id: string, summary: string, start: string, end: string, extra: Record<string, unknown> = {}) => ({
  id, status: "confirmed", updated: V1, summary, start: { dateTime: start }, end: { dateTime: end }, ...extra,
});
const DENTIST = event("ev1", "Dentist", "2026-11-12T15:00:00-08:00", "2026-11-12T16:00:00-08:00", { location: "Main St" });
const MOVED = { eventId: "ev1", version: V1, title: "Dentist", start: "2026-11-12T16:00:00-08:00", end: "2026-11-12T17:00:00-08:00", location: "Main St" };
const calendarCalls = () => google.seen.filter((s) => s.host !== "oauth2.googleapis.com");
const patches = () => google.seen.filter((s) => s.method === "PATCH");
const deletes = () => google.seen.filter((s) => s.method === "DELETE");

describe("update", () => {
  it("a preview changes nothing and shows before and after", async () => {
    await boot([DENTIST]);
    const result = await call("previewUpdateEvent", MOVED);
    expect(result).toEqual({
      ok: true,
      data: {
        action: "update",
        before: { title: "Dentist", start: "2026-11-12T15:00:00-08:00", end: "2026-11-12T16:00:00-08:00", allDay: false, location: "Main St" },
        after: { title: "Dentist", start: "2026-11-12T16:00:00-08:00", end: "2026-11-12T17:00:00-08:00", allDay: false, location: "Main St" },
      },
    });
    expect(patches()).toEqual([]);
    expect(google.patches).toEqual([]);
  });

  it("a commit patches that one event on the configured calendar, and reads it back", async () => {
    await boot([DENTIST]);
    const result = await call("updateEvent", MOVED);
    expect(result).toMatchObject({ ok: true, data: { confirmed: true, event: { googleEventId: "ev1", start: "2026-11-12T16:00:00-08:00", end: "2026-11-12T17:00:00-08:00" } } });
    expect(patches()).toHaveLength(1);
    expect(patches()[0]).toMatchObject({ path: `${EVENTS_PATH}/ev1`, method: "PATCH" });
    expect(google.patches[0]).toMatchObject({ summary: "Dentist", location: "Main St" });
    expect((result as any).data.event.version).not.toBe(V1);
  });

  it("refuses an edit made from a stale version, and writes nothing", async () => {
    await boot([DENTIST]);
    expect(await call("updateEvent", MOVED)).toMatchObject({ ok: true });
    // The same version again: the event has changed since it was read.
    expect(await call("updateEvent", { ...MOVED, title: "Other" })).toMatchObject({ ok: false, error: { code: "stale" } });
    expect(patches()).toHaveLength(1);
  });

  it("two edits started together make one change", async () => {
    await boot([DENTIST]);
    const [a, b] = await Promise.all([call("updateEvent", MOVED), call("updateEvent", MOVED)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(patches()).toHaveLength(1);
  });

  it("refuses a recurring event", async () => {
    await boot([event("ev1", "Practice", "2026-11-12T15:00:00-08:00", "2026-11-12T16:00:00-08:00", { recurringEventId: "series1" })]);
    expect(await call("previewUpdateEvent", MOVED)).toMatchObject({ ok: false, error: { code: "recurring_not_supported" } });
    expect(await call("updateEvent", MOVED)).toMatchObject({ ok: false, error: { code: "recurring_not_supported" } });
    expect(patches()).toEqual([]);
  });

  it("refuses a change that would duplicate another event", async () => {
    await boot([DENTIST, event("ev2", "Dentist", "2026-11-12T16:00:00-08:00", "2026-11-12T17:00:00-08:00")]);
    expect(await call("updateEvent", MOVED)).toMatchObject({ ok: false, error: { code: "duplicate" } });
    expect(patches()).toEqual([]);
  });

  it("an event is not a duplicate of itself", async () => {
    await boot([DENTIST]);
    expect(await call("updateEvent", { ...MOVED, start: "2026-11-12T15:00:00-08:00", end: "2026-11-12T16:00:00-08:00", location: "Elm St" })).toMatchObject({ ok: true });
  });

  it("refuses bad input the same way a create does", async () => {
    await boot([DENTIST]);
    expect(await call("updateEvent", { ...MOVED, title: "  " })).toMatchObject({ ok: false, error: { code: "invalid_title" } });
    expect(await call("updateEvent", { ...MOVED, start: "tomorrow" })).toMatchObject({ ok: false, error: { code: "invalid_time" } });
    expect(await call("updateEvent", { ...MOVED, end: "2026-11-12T14:00:00-08:00" })).toMatchObject({ ok: false, error: { code: "end_before_start" } });
    expect(patches()).toEqual([]);
  });

  it("refuses an id that is not an event id before asking Google anything", async () => {
    await boot([DENTIST]);
    for (const eventId of ["../x", "ev1/instances", "", "a b", 7]) {
      expect(await call("updateEvent", { ...MOVED, eventId })).toMatchObject({ ok: false, error: { code: "invalid_event" } });
    }
    expect(calendarCalls()).toEqual([]);
  });

  it("says not found for an event that is not on the calendar", async () => {
    await boot([DENTIST]);
    expect(await call("updateEvent", { ...MOVED, eventId: "nope" })).toMatchObject({ ok: false, error: { code: "GOOGLE_NOT_FOUND" } });
  });

  it("turning a timed event into an all-day one clears the time", async () => {
    await boot([DENTIST]);
    const result = await call("updateEvent", { eventId: "ev1", version: V1, title: "Dentist", start: "2026-11-12", end: "2026-11-12", allDay: true });
    expect(result).toMatchObject({ ok: true, data: { confirmed: true, event: { allDay: true } } });
    expect(google.patches[0]).toMatchObject({ start: { date: "2026-11-12", dateTime: null }, end: { date: "2026-11-13", dateTime: null }, location: null });
  });
});

describe("delete", () => {
  it("a preview shows the event and changes nothing", async () => {
    await boot([DENTIST]);
    expect(await call("previewDeleteEvent", { eventId: "ev1", version: V1 })).toEqual({
      ok: true,
      data: { action: "delete", event: { title: "Dentist", start: "2026-11-12T15:00:00-08:00", end: "2026-11-12T16:00:00-08:00", allDay: false, location: "Main St" } },
    });
    expect(deletes()).toEqual([]);
  });

  it("a commit deletes that one event and confirms it is gone", async () => {
    await boot([DENTIST, event("ev2", "Other", "2026-11-13T09:00:00-08:00", "2026-11-13T10:00:00-08:00")]);
    expect(await call("deleteEvent", { eventId: "ev1", version: V1 })).toMatchObject({ ok: true, data: { confirmed: true, event: null } });
    expect(google.deletes).toEqual(["ev1"]);
    expect(deletes()[0]).toMatchObject({ path: `${EVENTS_PATH}/ev1` });
    expect(google.items.map((e) => e.id)).toEqual(["ev2"]);
  });

  it("refuses a delete from a stale version, and a recurring event, and deletes nothing", async () => {
    await boot([DENTIST, event("ev3", "Practice", "2026-11-14T09:00:00-08:00", "2026-11-14T10:00:00-08:00", { recurringEventId: "series1" })]);
    expect(await call("deleteEvent", { eventId: "ev1", version: "1999-01-01T00:00:00.000Z" })).toMatchObject({ ok: false, error: { code: "stale" } });
    expect(await call("deleteEvent", { eventId: "ev3", version: V1 })).toMatchObject({ ok: false, error: { code: "recurring_not_supported" } });
    expect(deletes()).toEqual([]);
  });

  it("two deletes started together make one delete", async () => {
    await boot([DENTIST]);
    const [a, b] = await Promise.all([call("deleteEvent", { eventId: "ev1", version: V1 }), call("deleteEvent", { eventId: "ev1", version: V1 })]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(deletes()).toHaveLength(1);
  });
});

describe("limits", () => {
  it("allows 20 commits in ten minutes and refuses the 21st", async () => {
    await boot([]);
    google.delayMs = 0;
    for (let i = 0; i < 20; i++) {
      const made = await call("createEvent", { title: `Event ${i}`, start: "2026-11-20", end: "2026-11-20", allDay: true });
      expect(made, `commit ${i}`).toMatchObject({ ok: true });
    }
    expect(await call("createEvent", { title: "One too many", start: "2026-11-20", end: "2026-11-20", allDay: true })).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect(google.posts().length).toBe(20);
  });

  it("a preview is not counted", async () => {
    await boot([]);
    google.delayMs = 0;
    for (let i = 0; i < 25; i++) expect(await call("previewCreateEvent", { title: `E${i}`, start: "2026-11-20", end: "2026-11-20", allDay: true })).toMatchObject({ ok: true });
  });
});
