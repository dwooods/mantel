/**
 * SkylightSession event writes: previewCreateEvent and createEvent, run in workerd against a
 * fake Skylight that stores what is posted to it. Nothing here touches real Skylight; the first
 * real write is David's, through the deployed Worker, with a test event he chooses.
 *
 * Each test names the production change that would make it fail.
 */
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { isSignedOut } from "../worker/errors";
import { build, CATEGORIES, FakeSkylight, SOURCE_CALENDARS, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const BINDINGS = { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: "America/Los_Angeles", SKYLIGHT_WRITE_CALENDAR: "21" };
const CALENDAR_SOURCE = "your_calendar_id@calendar.example.com";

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

async function boot(bindings: Record<string, string> = BINDINGS): Promise<void> {
  fake = new FakeSkylight();
  returned = [];
  mf = start(built, { fake, bindings, sessionClass: "TestSession" });
  await call("seed", fake.credential(HOUR));
}

async function post(op: string, args: unknown[]): Promise<string> {
  const res = await mf!.dispatchFetch("http://mantel.test/__test", { method: "POST", body: JSON.stringify({ op, args }) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return text;
}

/** The opaque key the session gives a calendar, by the label the fake shows. Read without recording the reply. */
async function keyOf(label = "Mantel example calendar"): Promise<string> {
  const read = (JSON.parse(await post("calendarChoices", [])) as { result: { data: { choices: { key: string; label: string }[] } } }).result;
  return read.data.choices.find((c) => c.label === label)!.key;
}

const CREATES = new Set(["previewCreateEvent", "createEvent", "twoCreates"]);

/**
 * A create names its calendar by key now, so a wish with none gets the example calendar's key. A wish
 * that sets `calendar` itself (even "") is sent as it is, which is how the refusals are tested.
 */
async function call<T = any>(op: string, ...args: unknown[]): Promise<T> {
  const first = args[0];
  if (CREATES.has(op) && typeof first === "object" && first !== null && !("calendar" in first)) args = [{ ...first, calendar: await keyOf() }, ...args.slice(1)];
  if (op === "twice" && typeof args[1] === "object" && args[1] !== null && !("calendar" in args[1]) && CREATES.has(args[0] as string)) args = [args[0], { ...(args[1] as object), calendar: await keyOf() }];
  const text = await post(op, args);
  if (op !== "raw") returned.push(text);
  return (JSON.parse(text) as { result: T }).result;
}

const DENTIST = { title: "Dentist", start: "2026-11-20T15:00", end: "2026-11-20T16:00", location: "Main St", people: ["Parent One"] };
const refused = (code: string) => ({ ok: false, error: { name: "MantelWriteError", code } });

describe("preview", () => {
  it("shows what would be written, people by name, with no ids, and writes nothing", async () => {
    await boot();
    const preview = await call("previewCreateEvent", DENTIST);
    expect(preview).toEqual({
      ok: true,
      data: {
        title: "Dentist",
        start: "2026-11-20T15:00:00.000-08:00",
        end: "2026-11-20T16:00:00.000-08:00",
        allDay: false,
        location: "Main St",
        profiles: ["Parent One"],
        calendar: "Mantel example calendar",
        warnings: [],
        repeat: null,
      },
    });
    expect(fake.creates).toEqual([]);
    // The preview must not carry a calendar id, an account id or a profile id.
    expect(returned.join()).not.toMatch(/"id"|31|your_calendar_id/);
  });

  it("takes a person's name in any case and spacing", async () => {
    await boot();
    const preview = await call("previewCreateEvent", { ...DENTIST, people: ["  parent one "] });
    expect(preview.data.profiles).toEqual(["Parent One"]);
  });
});

describe("create", () => {
  it("writes one event to the configured calendar with the person's id, and reads it back", async () => {
    await boot();
    const made = await call("createEvent", DENTIST);
    expect(made).toEqual({
      ok: true,
      data: { event: { title: "Dentist", start: "2026-11-20T15:00:00.000-08:00", end: "2026-11-20T16:00:00.000-08:00", allDay: false, location: "Main St", profiles: ["Parent One"], calendar: "Mantel example calendar" }, confirmed: true },
    });
    expect(fake.creates).toHaveLength(1);
    expect(fake.creates[0]).toMatchObject({ summary: "Dentist", all_day: false, category_ids: ["11"], calendar_id: CALENDAR_SOURCE, calendar_account_id: "31", location: "Main St" });
  });

  it("an all-day event goes to Skylight as one day", async () => {
    await boot();
    const made = await call("createEvent", { title: "Holiday", start: "2026-11-26", allDay: true });
    expect(made).toMatchObject({ ok: true, data: { event: { allDay: true, start: "2026-11-26" }, confirmed: true } });
    expect(fake.creates[0]).toMatchObject({ all_day: true, starts_at: "2026-11-26", ends_at: "2026-11-27", category_ids: [] });
  });

  it("an event for nobody has no people", async () => {
    await boot();
    await call("createEvent", { title: "Recycling", start: "2026-11-20T08:00", end: "2026-11-20T08:15" });
    expect(fake.creates[0]!.category_ids).toEqual([]);
  });
});

describe("repeat (library 1.29.0; David, 2026-11-28)", () => {
  const WEEKLY = { ...DENTIST, repeat: { every: "week", interval: 1, until: "2026-12-11" } };

  it("a preview shows the library's dates for a series, and writes nothing", async () => {
    await boot();
    const preview = await call("previewCreateEvent", WEEKLY);
    expect(preview.ok, JSON.stringify(preview)).toBe(true);
    // Fridays from Nov 20 to Dec 11: the library's dates, not Mantel's.
    expect(preview.data.repeat).toEqual({ first: ["2026-11-20", "2026-11-27", "2026-12-04", "2026-12-11"], last: "2026-12-11", skipped: [] });
    expect(fake.creates).toEqual([]);
  });

  it("a one-off's preview says it does not repeat", async () => {
    await boot();
    expect((await call("previewCreateEvent", DENTIST)).data.repeat).toBeNull();
  });

  it("a commit writes one series with the rule asked for, and reads it back", async () => {
    await boot();
    const made = await call("createEvent", WEEKLY);
    expect(made).toMatchObject({ ok: true, data: { confirmed: true } });
    expect(fake.creates).toHaveLength(1);
    const rule = (fake.creates[0]!.rrule as string[]).join(";");
    expect(rule).toContain("FREQ=WEEKLY");
    expect(rule).toContain("UNTIL=20261211T235959Z");
    expect(rule).toContain("BYDAY=FR");
  });

  it("monthly on the nth weekday reaches the library as asked", async () => {
    await boot();
    await call("createEvent", { ...DENTIST, repeat: { every: "month", interval: 1, monthlyOn: "weekday" } });
    // Nov 20, 2026 is the third Friday.
    expect((fake.creates[0]!.rrule as string[]).join(";")).toMatch(/BYSETPOS=3;BYDAY=FR/);
  });

  it("shows the months a monthly rule skips", async () => {
    await boot();
    const preview = await call("previewCreateEvent", { ...DENTIST, start: "2027-01-31T15:00", end: "2027-01-31T16:00", repeat: { every: "month", interval: 1, until: "2027-05-31" } });
    expect(preview.data.repeat.skipped).toEqual(["2027-02", "2027-04"]);
  });

  for (const [name, repeat] of [
    ["a count", { every: "week", interval: 1, count: 3 }],
    ["weekdays on a daily rule", { every: "day", interval: 1, until: "2026-12-11", weekdays: ["FR"] }],
    ["a weekday that is not a day code", { every: "week", interval: 1, until: "2026-12-11", weekdays: ["FR", "Friday"] }],
    ["an unknown unit", { every: "fortnight", interval: 1 }],
    ["a string", "weekly"],
    ["an array", [{ every: "week" }]],
    ["a bad end", { every: "week", interval: 1, until: "Dec 11" }],
    ["monthlyOn on a weekly rule", { every: "week", interval: 1, until: "2026-12-11", monthlyOn: "weekday" }],
    ["interval 0", { every: "day", interval: 0, until: "2026-12-11" }],
  ] as const) {
    it(`refuses ${name} before writing, never writing a one-off instead`, async () => {
      await boot();
      expect(await call("createEvent", { ...DENTIST, repeat })).toEqual(refused("invalid_repeat"));
      expect(fake.creates).toEqual([]);
    });
  }

  it("weekly on several days (library 1.32.0): one series, every day in the rule, the library's dates across them", async () => {
    await boot();
    const repeat = { every: "week", interval: 1, until: "2026-12-04", weekdays: ["MO", "WE", "FR"] };
    const preview = await call("previewCreateEvent", { ...DENTIST, repeat });
    expect(preview.ok, JSON.stringify(preview)).toBe(true);
    // From Friday Nov 20: no Monday or Wednesday before the start; the library works out every date.
    expect(preview.data.repeat.first).toEqual(["2026-11-20", "2026-11-23", "2026-11-25", "2026-11-27", "2026-11-30"]);
    expect(preview.data.repeat.last).toBe("2026-12-04");
    const made = await call("createEvent", { ...DENTIST, repeat });
    expect(made).toMatchObject({ ok: true, data: { confirmed: true } });
    expect(fake.creates).toHaveLength(1);
    expect((fake.creates[0]!.rrule as string[]).join(";")).toMatch(/BYDAY=MO,WE,FR(;|$)/);
  });

  it("days that leave out the first day's are the library's to refuse, and nothing is written (never a one-off)", async () => {
    await boot();
    const made = await call("createEvent", { ...DENTIST, repeat: { every: "week", interval: 1, until: "2026-12-11", weekdays: ["MO", "WE"] } });
    expect(made).toMatchObject({ ok: false, error: { code: "invalid_repeat" } });
    expect(fake.creates).toEqual([]);
  });

  it("a weekly rule with no end is the library's to refuse, and nothing is written", async () => {
    await boot();
    const made = await call("createEvent", { ...DENTIST, repeat: { every: "week", interval: 1 } });
    expect(made.ok).toBe(false);
    expect(fake.creates).toEqual([]);
  });
});

describe("people", () => {
  it("refuses a name that is not on the frame, before writing", async () => {
    await boot();
    expect(await call("createEvent", { ...DENTIST, people: ["Nobody"] })).toEqual(refused("unknown_person"));
    expect(fake.creates).toEqual([]);
  });

  it("an id is not a person: people are taken by name only", async () => {
    await boot();
    expect(await call("createEvent", { ...DENTIST, people: ["11"] })).toEqual(refused("unknown_person"));
    expect(fake.creates).toEqual([]);
  });

  it("refuses a name two people share instead of picking one", async () => {
    await boot();
    fake.categories = {
      data: [...CATEGORIES.data, { id: "15", type: "category", attributes: { label: "Parent One", color: "#445566", linked_to_profile: true } }],
    };
    expect(await call("createEvent", DENTIST)).toEqual(refused("ambiguous_person"));
    expect(fake.creates).toEqual([]);
  });

  it("a label that is not a person is not a person", async () => {
    await boot();
    // "Sports" is a label, not a profile.
    expect(await call("createEvent", { ...DENTIST, people: ["Sports"] })).toEqual(refused("unknown_person"));
    expect(fake.creates).toEqual([]);
  });
});

describe("duplicates and taps", () => {
  it("refuses an event with the same title and start as one already on the calendar, at preview and at commit", async () => {
    await boot();
    // The fake's calendar already holds "Practice" at 2026-11-09 18:00 Pacific.
    const same = { title: " practice", start: "2026-11-09T18:00", end: "2026-11-09T19:00" };
    expect(await call("previewCreateEvent", same)).toEqual(refused("duplicate"));
    expect(await call("createEvent", same)).toEqual(refused("duplicate"));
    expect(fake.creates).toEqual([]);
  });

  it("refuses an all-day event already there on the last day it repeats, which Skylight leaves out when asked from that day", async () => {
    await boot();
    const row = (id: string, summary: string, from: string, until: string) => ({
      id,
      type: "calendar_event",
      attributes: { summary, starts_at: `${from}T00:00:00.000Z`, ends_at: `${until}T00:00:00.000Z`, all_day: true, location: null, recurring: true, editable: false, source: "google" },
      relationships: { categories: { data: [] } },
    });
    fake.events = { data: [row("901", "New Year's Day", "2027-01-01", "2027-01-02"), row("902", "Pajama Day", "2026-12-31", "2027-01-01")] };
    fake.lastDays = { "901": "2027-01-01" };
    const same = { title: "New Year's Day", start: "2027-01-01", allDay: true };
    expect(await call("previewCreateEvent", same)).toEqual(refused("duplicate"));
    expect(await call("createEvent", same)).toEqual(refused("duplicate"));
    expect(fake.creates).toEqual([]);
    // Skylight is asked from a day earlier, but the same title on the day before is another event.
    expect(await call("previewCreateEvent", { title: "Pajama Day", start: "2027-01-01", allDay: true })).toMatchObject({ ok: true });
  });

  it("allows the same title at another time and another title at the same time", async () => {
    await boot();
    expect(await call("createEvent", { title: "Practice", start: "2026-11-09T19:00", end: "2026-11-09T20:00" })).toMatchObject({ ok: true });
    expect(await call("createEvent", { title: "Rehearsal", start: "2026-11-09T18:00", end: "2026-11-09T19:00" })).toMatchObject({ ok: true });
    expect(fake.creates).toHaveLength(2);
  });

  it("two taps at once make one event", async () => {
    await boot();
    fake.createDelayMs = 50;
    const [a, b] = await call<any[]>("twoCreates", DENTIST);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(fake.creates).toHaveLength(1);
  });
});

describe("limits", () => {
  it("allows 20 commits in ten minutes and refuses the 21st", async () => {
    await boot();
    for (let i = 0; i < 20; i++) {
      const made = await call("createEvent", { title: `Event ${i}`, start: "2026-12-01T09:00", end: "2026-12-01T10:00" });
      expect(made, `commit ${i}`).toMatchObject({ ok: true });
    }
    expect(await call("createEvent", { title: "One too many", start: "2026-12-01T09:00", end: "2026-12-01T10:00" })).toEqual(refused("rate_limited"));
    expect(fake.creates).toHaveLength(20);
  }, 60_000);

  it("a preview is not counted", async () => {
    await boot();
    for (let i = 0; i < 25; i++) expect(await call("previewCreateEvent", { title: `E${i}`, start: "2026-12-01T09:00", end: "2026-12-01T10:00" })).toMatchObject({ ok: true });
  }, 60_000);
});

// The calendar is chosen per event, by an opaque key (David, 2026-11-23). Fails if any of these became a fallback.
describe("which calendar", () => {
  it("a create with no key is refused calendar_required at preview and at commit, and writes nothing (fails if a missing key fell back to a default)", async () => {
    await boot();
    expect(await call("previewCreateEvent", { ...DENTIST, calendar: "" })).toEqual(refused("calendar_required"));
    expect(await call("createEvent", { ...DENTIST, calendar: "" })).toEqual(refused("calendar_required"));
    expect(fake.creates).toEqual([]);
  });

  it.each([["a forged key", "bbbbbbbbbbbbbbbbbbbbbbbb"], ["an id (ids are never keys)", "21"], ["a feed's id", "22"]])("%s is refused unknown_calendar and writes nothing", async (_why, key) => {
    await boot();
    expect(await call("previewCreateEvent", { ...DENTIST, calendar: key })).toEqual(refused("unknown_calendar"));
    expect(await call("createEvent", { ...DENTIST, calendar: key })).toEqual(refused("unknown_calendar"));
    expect(fake.creates).toEqual([]);
  });

  it("a key for a calendar removed between the list and the commit is refused, never mapped to another (fails if a stale key still wrote)", async () => {
    await boot();
    const key = await keyOf();
    fake.sourceCalendars = { data: SOURCE_CALENDARS.data.filter((c) => c.id !== "21") };
    expect(await call("createEvent", { ...DENTIST, calendar: key })).toEqual(refused("unknown_calendar"));
    expect(fake.creates).toEqual([]);
  });

  // Keys are by id: a rename keeps the key and the preview shows the new name. Fails if a name check came back.
  it("a renamed calendar keeps its key, and the preview shows its new name", async () => {
    await boot();
    const key = await keyOf();
    fake.sourceCalendars = { data: SOURCE_CALENDARS.data.map((c) => (c.id === "21" ? { ...c, attributes: { ...c.attributes, label: "Renamed" } } : c)) };
    expect(await call("previewCreateEvent", { ...DENTIST, calendar: key })).toMatchObject({ ok: true, data: { calendar: "Renamed" } });
    expect(await call("createEvent", { ...DENTIST, calendar: key })).toMatchObject({ ok: true, data: { event: { calendar: "Renamed" } } });
    expect(fake.creates).toHaveLength(1);
  });

  it("lists the writable calendars and No calendar, as key, label and kind, with no id, account id or address anywhere", async () => {
    await boot();
    const text = await post("calendarChoices", []);
    const { data } = (JSON.parse(text) as { result: any }).result;
    expect(data.choices).toEqual([
      { key: expect.stringMatching(/^[0-9a-f]{24}$/), label: "Mantel example calendar", kind: "google" },
      { key: "skylight", label: "No calendar", kind: "skylight" },
    ]);
    expect(text).not.toMatch(/"id"|"21"|"31"|your_calendar_id|calendar\.example\.com/);
    expect(JSON.stringify(data)).not.toContain("Team schedule");
    expect(JSON.stringify(data)).not.toContain("Shared with us");
  });

  it("a key is the same on every read (so a form can hold it) and differs per calendar", async () => {
    await boot();
    const a = await keyOf();
    expect(await keyOf()).toBe(a);
    const extra = { ...SOURCE_CALENDARS.data[0]!, id: "24", attributes: { ...SOURCE_CALENDARS.data[0]!.attributes, label: "Second", source_id: "second@calendar.example.com" } };
    fake.sourceCalendars = { data: [...SOURCE_CALENDARS.data, extra] };
    expect(await keyOf("Second")).not.toBe(a);
    expect(await keyOf()).toBe(a);
  });

  it("a calendar added in Skylight shows up on the next read with no config", async () => {
    await boot();
    const extra = { ...SOURCE_CALENDARS.data[0]!, id: "24", attributes: { ...SOURCE_CALENDARS.data[0]!.attributes, label: "New synced", source_id: "new@calendar.example.com" } };
    fake.sourceCalendars = { data: [...SOURCE_CALENDARS.data, extra] };
    const { data } = await call("calendarChoices");
    expect(data.choices.map((c: { label: string }) => c.label)).toEqual(["Mantel example calendar", "New synced", "No calendar"]);
  });

  it("two calendars with the same label are reported, so the screens can say so", async () => {
    await boot();
    const twin = { ...SOURCE_CALENDARS.data[0]!, id: "24", attributes: { ...SOURCE_CALENDARS.data[0]!.attributes, source_id: "twin@calendar.example.com" } };
    fake.sourceCalendars = { data: [...SOURCE_CALENDARS.data, twin] };
    expect((await call("calendarChoices")).data.sameLabels).toBe(true);
  });

  it("a calendar Skylight names by an address keeps that name on the form and the preview (library labels: as-is, David 2026-11-24)", async () => {
    await boot();
    const personal = { ...SOURCE_CALENDARS.data[0]!, id: "25", attributes: { ...SOURCE_CALENDARS.data[0]!.attributes, label: "parent.one@example.com", source_id: "parent.one@example.com" } };
    fake.sourceCalendars = { data: [...SOURCE_CALENDARS.data, personal] };
    const { data } = await call("calendarChoices");
    const labels = data.choices.map((c: { label: string }) => c.label);
    expect(labels).toEqual(["Mantel example calendar", "parent.one@example.com", "No calendar"]);
    expect(labels).not.toContain("Google calendar");
    // The default is still Mantel's own, not whatever Skylight preselects.
    expect(data.defaultKey).toBe(await keyOf());
    const preview = await call("previewCreateEvent", { ...DENTIST, calendar: await keyOf("parent.one@example.com") });
    expect(preview).toMatchObject({ ok: true, data: { calendar: "parent.one@example.com" } });
    expect(fake.creates).toEqual([]);
  });

  it("No calendar writes with the library's calendar: skylight, not to a Google calendar (fails if the key mapped to a Google id)", async () => {
    await boot();
    const preview = await call("previewCreateEvent", { ...DENTIST, calendar: "skylight" });
    expect(preview).toMatchObject({ ok: true, data: { calendar: "No calendar (Skylight only)" } });
    expect(fake.creates).toEqual([]);
  });
});

describe("the default calendar", () => {
  it("is carried over once from the old setting, if that calendar is still writable", async () => {
    await boot();
    const first = (await call("calendarChoices")).data;
    expect(first).toMatchObject({ defaultState: "set", defaultKey: await keyOf() });
    // Stored now: the setting no longer matters, and a deleted calendar is "missing", never another one.
    fake.sourceCalendars = { data: SOURCE_CALENDARS.data.filter((c) => c.id !== "21") };
    const gone = (await call("calendarChoices")).data;
    expect(gone).toMatchObject({ defaultState: "missing", defaultKey: null });
  });

  it.each([["not set", {}], ["a feed", { SKYLIGHT_WRITE_CALENDAR: "22" }], ["not digits", { SKYLIGHT_WRITE_CALENDAR: "skylight" }]])("is unset when the old setting is %s (nothing falls back)", async (_why, extra) => {
    await boot({ SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: "America/Los_Angeles", ...extra });
    expect((await call("calendarChoices")).data).toMatchObject({ defaultState: "unset", defaultKey: null });
  });

  it("is saved by key, can be No calendar, and a forged key or an id is refused without changing it", async () => {
    await boot({ SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: "America/Los_Angeles" });
    expect(await call("setDefaultCalendar", "21")).toEqual(refused("unknown_calendar"));
    expect(await call("setDefaultCalendar", "")).toEqual(refused("calendar_required"));
    expect((await call("calendarChoices")).data.defaultState).toBe("unset");
    expect(await call("setDefaultCalendar", await keyOf())).toEqual({ ok: true, data: { saved: true } });
    expect((await call("calendarChoices")).data).toMatchObject({ defaultState: "set", defaultKey: await keyOf() });
    expect(await call("setDefaultCalendar", "skylight")).toMatchObject({ ok: true });
    expect((await call("calendarChoices")).data).toMatchObject({ defaultState: "set", defaultKey: "skylight" });
  });

  it("a create never changes the default (fails if a pick on a form became the default)", async () => {
    await boot();
    const before = (await call("calendarChoices")).data;
    await call("createEvent", { ...DENTIST, calendar: "skylight" });
    expect((await call("calendarChoices")).data.defaultKey).toBe(before.defaultKey);
  });
});

describe("when Skylight does not cooperate", () => {
  it("a refusal and an unknown outcome cross as a name and a code, never Skylight's text", async () => {
    await boot();
    fake.createStatus = 403;
    expect(await call("createEvent", DENTIST)).toEqual({ ok: false, error: { name: "SkylightWriteError", code: "skylight_refused" } });
    fake.createStatus = 500;
    expect(await call("createEvent", { ...DENTIST, title: "Another" })).toEqual({ ok: false, error: { name: "SkylightWriteError", code: "outcome_unknown" } });
    expect(returned.join()).not.toContain("leak-check");
  });

  it("a failed read of the day before writing is read_failed with nothing written, at preview and at commit, with no Skylight text", async () => {
    // Mantel's own duplicate check reads the day; a failure there is read_failed like the library's,
    // never outcome_unknown, because nothing was sent.
    await boot();
    fake.failing.add("/calendar_events");
    for (const op of ["previewCreateEvent", "createEvent"]) {
      expect(await call(op, DENTIST), op).toEqual({ ok: false, error: { name: expect.stringMatching(/^(Mantel|Skylight)WriteError$/), code: "read_failed" } });
    }
    expect(fake.apiCalls().filter((c) => c.method !== "GET")).toEqual([]);
    expect(returned.join()).not.toContain("upstream error");
  });

  it("a sign-in lost during that read stays signed out, not read_failed, and nothing is written", async () => {
    await boot();
    fake.revokeOn.add("/calendar_events");
    const r = await call("createEvent", DENTIST);
    expect(r.ok).toBe(false);
    expect(isSignedOut(r.error), JSON.stringify(r)).toBe(true);
    expect(fake.apiCalls().filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("an event that does not show on read-back is an error to check, not a success", async () => {
    await boot();
    fake.hideWritten = true;
    expect(await call("createEvent", DENTIST)).toEqual({ ok: false, error: { name: "SkylightWriteError", code: "not_confirmed" } });
    // It was sent once, and the commit counted against the limit.
    expect(fake.creates).toHaveLength(1);
  }, 30_000);

  it("signed out is a signed-out error and nothing is posted", async () => {
    await boot();
    const calendar = await keyOf();
    await call("signOut");
    const made = await call("createEvent", { ...DENTIST, calendar });
    expect(made).toMatchObject({ ok: false, error: { name: "AuthenticationError" } });
    expect(fake.creates).toEqual([]);
  });
});
