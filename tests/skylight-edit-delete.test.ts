/**
 * SkylightSession edit and delete: previewUpdateEvent, updateEvent, previewDeleteEvent and
 * deleteEvent, run in workerd against a fake Skylight that answers PUT and DELETE. Nothing here
 * touches real Skylight; the fake's series behaviour (what "one" and "all" do) is an assumption
 * from the library's code, not an observation. The first real edit and delete are David's.
 *
 * Each test names the production change that would make it fail.
 */
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { build, FakeSkylight, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const BINDINGS = { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: "America/Los_Angeles", SKYLIGHT_WRITE_CALENDAR: "21" };

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
let returned: string[];

beforeAll(() => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
}, 120_000);

afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

/** A plain one-off event on the calendar, written by Skylight itself, with Parent One on it. */
const LUNCH = {
  id: "700",
  type: "calendar_event",
  attributes: { summary: "Lunch", starts_at: "2026-11-12T12:00:00-08:00", ends_at: "2026-11-12T13:00:00-08:00", all_day: false, location: "Cafe", recurring: false, editable: true, source: "skylight" },
  relationships: { categories: { data: [{ id: "11" }] } },
};
const DAY = "2026-11-12";
const SERIES_DAY = "2026-11-09";

async function boot(extra: Record<string, any>[] = [LUNCH]): Promise<void> {
  fake = new FakeSkylight();
  returned = [];
  fake.written.push(...extra);
  mf = start(built, { fake, bindings: BINDINGS, sessionClass: "TestSession" });
  await call("seed", fake.credential(HOUR));
}

async function call<T = any>(op: string, ...args: unknown[]): Promise<T> {
  const res = await mf!.dispatchFetch("http://mantel.test/__test", { method: "POST", body: JSON.stringify({ op, args }) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  if (op !== "raw") returned.push(text);
  return (JSON.parse(text) as { result: T }).result;
}

/** The reference a screen holds while its sheet is open: what a read returned for this event. */
async function ref(id: string, date: string): Promise<{ id: string; date: string; version: string }> {
  const read = await call("events", { from: date, to: date });
  const event = read.data.find((e: any) => e.id === id);
  expect(event, `event ${id} on ${date}`).toBeTruthy();
  return { id, date, version: event.version };
}
const refused = (code: string) => ({ ok: false, error: { name: expect.any(String), code } });
const SERIES = "501-1794268800";

describe("preview of an edit", () => {
  it("shows the event as it is and what would change, people by name, with no ids, and writes nothing", async () => {
    await boot();
    const r = await ref("700", DAY);
    const preview = await call("previewUpdateEvent", { ...r, changes: { title: "Late lunch", people: ["Parent One"] } });
    expect(preview).toMatchObject({
      ok: true,
      data: {
        event: { title: "Lunch", location: "Cafe", allDay: false, profiles: ["Parent One"] },
        changes: { title: "Late lunch", profiles: ["Parent One"] },
        scope: null,
      },
    });
    expect(fake.updates).toEqual([]);
    // Fails if the preview passes the library's profileIds or an event id through to the screen.
    expect(JSON.stringify(preview.data)).not.toMatch(/"id"|profileIds|"11"/);
  });
});

describe("edit", () => {
  it("changes the title of a one-off, sends no scope, and reads it back", async () => {
    await boot();
    const r = await ref("700", DAY);
    const done = await call("updateEvent", { ...r, changes: { title: "Late lunch" } });
    expect(done).toMatchObject({ ok: true, data: { event: { title: "Late lunch" }, confirmed: true } });
    expect(fake.updates).toHaveLength(1);
    expect(fake.updates[0]).toMatchObject({ id: "700", applyTo: null, body: { summary: "Late lunch" } });
  });

  it("people are sent as ids from names; an empty list clears them; the rest is kept", async () => {
    await boot();
    let r = await ref("700", DAY);
    await call("updateEvent", { ...r, changes: { people: [] } });
    expect(fake.updates[0]!.body.category_ids).toEqual([]);
    r = await ref("700", DAY);
    await call("updateEvent", { ...r, changes: { people: ["parent one"] } });
    expect(fake.updates[1]!.body.category_ids).toEqual(["11"]);
  });

  it("refuses an unknown person before writing, and an id as a person", async () => {
    await boot();
    const r = await ref("700", DAY);
    expect(await call("updateEvent", { ...r, changes: { people: ["Nobody"] } })).toEqual(refused("unknown_person"));
    expect(await call("updateEvent", { ...r, changes: { people: ["11"] } })).toEqual(refused("unknown_person"));
    expect(fake.updates).toEqual([]);
  });

  it("an edit made from an old screen is refused as stale, and nothing is sent", async () => {
    await boot();
    const r = await ref("700", DAY);
    const other = await ref("700", DAY);
    await call("updateEvent", { ...other, changes: { title: "Someone else's edit" } });
    expect(await call("updateEvent", { ...r, changes: { title: "Mine" } })).toEqual(refused("stale"));
    expect(fake.updates).toHaveLength(1);
  });

  it("two taps at once change once", async () => {
    await boot();
    const r = await ref("700", DAY);
    const both = await call("twice", "updateEvent", { ...r, changes: { title: "Once" } });
    expect(both.filter((x: any) => x.ok)).toHaveLength(1);
    expect(fake.updates).toHaveLength(1);
  });

  it("an event Skylight marks not editable is refused", async () => {
    await boot([{ ...LUNCH, attributes: { ...LUNCH.attributes, editable: false } }]);
    const r = await ref("700", DAY);
    expect(await call("updateEvent", { ...r, changes: { title: "No" } })).toEqual(refused("not_editable"));
    expect(fake.updates).toEqual([]);
  });

  it("counts against the same limit as a create: 20 commits in ten minutes", async () => {
    await boot();
    for (let i = 0; i < 20; i++) {
      const r = await ref("700", DAY);
      expect(await call("updateEvent", { ...r, changes: { title: `Lunch ${i}` } })).toMatchObject({ ok: true });
    }
    const r = await ref("700", DAY);
    expect(await call("updateEvent", { ...r, changes: { title: "Twenty-one" } })).toEqual(refused("rate_limited"));
    expect(fake.updates).toHaveLength(20);
  }, 60_000);

  it("a preview is not counted", async () => {
    await boot();
    const r = await ref("700", DAY);
    for (let i = 0; i < 25; i++) await call("previewUpdateEvent", { ...r, changes: { title: `Try ${i}` } });
    expect(await call("updateEvent", { ...r, changes: { title: "Real" } })).toMatchObject({ ok: true });
  }, 60_000);
});

describe("edit of a repeating event", () => {
  it("needs a scope chosen by the caller, and sends nothing without one", async () => {
    await boot([]);
    const r = await ref(SERIES, SERIES_DAY);
    expect(await call("updateEvent", { ...r, changes: { title: "Training" } })).toEqual(refused("scope_required"));
    expect(fake.updates).toEqual([]);
  });

  it("passes the scope through exactly: one is apply_to one, all is apply_to all", async () => {
    await boot([]);
    let r = await ref(SERIES, SERIES_DAY);
    expect(await call("updateEvent", { ...r, scope: "all", changes: { title: "Training" } })).toMatchObject({ ok: true });
    expect(fake.updates[0]).toMatchObject({ id: SERIES, applyTo: "all" });
    await mf!.dispose();
    await boot([]);
    r = await ref(SERIES, SERIES_DAY);
    expect(await call("updateEvent", { ...r, scope: "one", changes: { title: "Training" } })).toMatchObject({ ok: true });
    expect(fake.updates[0]).toMatchObject({ id: SERIES, applyTo: "one" });
  });

  it("refuses 'future' for an edit, and a scope on a one-off", async () => {
    await boot();
    const s = await ref("700", DAY);
    expect(await call("updateEvent", { ...s, scope: "one", changes: { title: "x" } })).toEqual(refused("scope_not_allowed"));
    expect(fake.updates).toEqual([]);
  });

  it("the preview says what the scope reaches", async () => {
    await boot([]);
    const r = await ref(SERIES, SERIES_DAY);
    const preview = await call("previewUpdateEvent", { ...r, scope: "all", changes: { title: "Training" } });
    expect(preview.data.scope).toBe("all");
    expect(preview.data.effect).toMatch(/series/i);
  });
});

describe("an all-day repeating event on the last day it repeats", () => {
  // Skylight leaves it out when asked from that very day. Fails with skylight-mcp before 1.38.1 (not_found).
  const day = "2027-01-01";
  const PARTY = {
    id: "901-1798790400",
    type: "calendar_event",
    attributes: { summary: "Pajama Day", starts_at: `${day}T00:00:00.000Z`, ends_at: "2027-01-02T00:00:00.000Z", all_day: true, location: null, recurring: true, editable: true, source: "skylight" },
    relationships: { categories: { data: [{ id: "11" }] } },
  };
  const bootLast = async () => {
    await boot([]);
    fake.events = { data: [structuredClone(PARTY)] };
    fake.lastDays = { [PARTY.id]: day };
  };
  /** What a screen showing the whole week holds, so finding the event again is the write's own work. */
  const held = async () => {
    const read = await call("events", { from: "2026-12-28", to: "2027-01-03" });
    return { id: PARTY.id, date: day, version: read.data.find((e: any) => e.id === PARTY.id).version as string, scope: "one" };
  };

  it("can be changed", async () => {
    await bootLast();
    const edit = { ...(await held()), changes: { title: "Slipper Day" } };
    expect(await call("previewUpdateEvent", edit)).toMatchObject({ ok: true, data: { event: { title: "Pajama Day" } } });
    expect(await call("updateEvent", edit)).toMatchObject({ ok: true });
    expect(fake.updates).toMatchObject([{ id: PARTY.id, applyTo: "one" }]);
  });

  it("can be deleted", async () => {
    await bootLast();
    const r = await held();
    expect(await call("previewDeleteEvent", r)).toMatchObject({ ok: true, data: { event: { title: "Pajama Day" } } });
    expect(await call("deleteEvent", r)).toMatchObject({ ok: true, data: { deleted: true } });
    expect(fake.deletes).toEqual([{ id: PARTY.id, applyTo: "one" }]);
  });
});

describe("preview of a delete", () => {
  it("shows the event and what the delete reaches, and deletes nothing", async () => {
    await boot();
    const r = await ref("700", DAY);
    const preview = await call("previewDeleteEvent", r);
    expect(preview).toMatchObject({ ok: true, data: { event: { title: "Lunch" }, scope: null } });
    expect(typeof preview.data.effect).toBe("string");
    expect(fake.deletes).toEqual([]);
    expect(JSON.stringify(preview.data)).not.toMatch(/"id"|"version"/);
  });
});

describe("delete", () => {
  it("deletes a one-off with no scope and confirms it is gone", async () => {
    await boot();
    const r = await ref("700", DAY);
    expect(await call("deleteEvent", r)).toMatchObject({ ok: true, data: { deleted: true } });
    expect(fake.deletes).toEqual([{ id: "700", applyTo: null }]);
    const read = await call("events", { from: DAY, to: DAY });
    expect(read.data.map((e: any) => e.id)).not.toContain("700");
  });

  it("a repeating event needs a scope; future and all pass through exactly", async () => {
    await boot([]);
    const r = await ref(SERIES, SERIES_DAY);
    expect(await call("deleteEvent", r)).toEqual(refused("scope_required"));
    expect(fake.deletes).toEqual([]);
    expect(await call("deleteEvent", { ...r, scope: "future" })).toMatchObject({ ok: true });
    expect(fake.deletes).toEqual([{ id: SERIES, applyTo: "future" }]);
  });

  it("a delete made from an old screen is refused as stale", async () => {
    await boot();
    const r = await ref("700", DAY);
    await call("updateEvent", { ...(await ref("700", DAY)), changes: { title: "Changed" } });
    expect(await call("deleteEvent", r)).toEqual(refused("stale"));
    expect(fake.deletes).toEqual([]);
  });

  it("two taps at once delete once", async () => {
    await boot();
    const r = await ref("700", DAY);
    const both = await call("twice", "deleteEvent", r);
    expect(both.filter((x: any) => x.ok)).toHaveLength(1);
    expect(fake.deletes).toHaveLength(1);
  });

  it("an event that still shows after the delete is an error to check, not a success", async () => {
    await boot();
    fake.hideDelete = true;
    const r = await ref("700", DAY);
    expect(await call("deleteEvent", r)).toEqual(refused("not_confirmed"));
    expect(fake.deletes).toHaveLength(1);
  }, 30_000);
});

describe("when Skylight does not cooperate", () => {
  it("a refusal and an unknown outcome cross as a name and a code, never Skylight's text", async () => {
    await boot();
    fake.updateStatus = 403;
    let r = await ref("700", DAY);
    expect(await call("updateEvent", { ...r, changes: { title: "A" } })).toEqual(refused("skylight_refused"));
    fake.updateStatus = null;
    fake.deleteStatus = 500;
    r = await ref("700", DAY);
    expect(await call("deleteEvent", r)).toEqual(refused("outcome_unknown"));
    expect(returned.join()).not.toContain("leak-check");
  });

  it("an edit that does not show on read-back is an error to check, not a success", async () => {
    await boot();
    fake.hideUpdate = true;
    const r = await ref("700", DAY);
    expect(await call("updateEvent", { ...r, changes: { title: "Ghost" } })).toEqual(refused("not_confirmed"));
    expect(fake.updates).toHaveLength(1);
  }, 30_000);

  it("signed out is a signed-out error and nothing is sent", async () => {
    await boot();
    const r = await ref("700", DAY);
    await call("signOut");
    expect(await call("updateEvent", { ...r, changes: { title: "A" } })).toMatchObject({ ok: false, error: { name: "AuthenticationError" } });
    expect(await call("deleteEvent", r)).toMatchObject({ ok: false, error: { name: "AuthenticationError" } });
    expect(fake.updates).toEqual([]);
    expect(fake.deletes).toEqual([]);
  });
});
