/**
 * The write trace (2026-11-24, for live tests): while LOG_WRITE_RESULTS holds an end time up to 24 hours
 * ahead (it switches itself off after, David 2026-11-24), each event write call to the
 * library logs what was sent and what came back, so a live test has raw returns in `wrangler tail`.
 * Run in workerd against a fake Skylight; nothing here touches real Skylight.
 *
 * The properties that matter: off unless set to an end time still ahead and at most 24 hours away (so "on"
 * is off); one line per call with the event's id, date
 * and version; never a calendar id or an address; a refusal logs its code; the write itself is unchanged.
 */
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { build, FakeSkylight, SOURCE_CALENDARS, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
/** An end time two hours ahead, as the runbook's command sets it. */
const soon = () => new Date(Date.now() + 2 * HOUR).toISOString().replace(/[-:]/g, "").replace(/\d\d\.\d+Z$/, "Z");
const BASE = { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: "America/Los_Angeles", SKYLIGHT_WRITE_CALENDAR: "21" };
const LUNCH = {
  id: "700",
  type: "calendar_event",
  attributes: { summary: "Lunch", starts_at: "2026-11-12T12:00:00-08:00", ends_at: "2026-11-12T13:00:00-08:00", all_day: false, location: "Cafe", recurring: false, editable: true, source: "skylight" },
  relationships: { categories: { data: [{ id: "11" }] } },
};
const DAY = "2026-11-12";
const DENTIST = { title: "Dentist", start: "2026-12-01T09:00", end: "2026-12-01T09:30" };

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
let logs: string[];

beforeAll(() => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
}, 120_000);
afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

async function boot(trace: string | undefined): Promise<void> {
  fake = new FakeSkylight();
  logs = [];
  fake.written.push(LUNCH);
  // An address-named writable calendar, so a trace that let an address through would show it.
  const personal = { ...SOURCE_CALENDARS.data[0]!, id: "25", attributes: { ...SOURCE_CALENDARS.data[0]!.attributes, label: "parent.one@example.com", source_id: "parent.one@example.com" } };
  fake.sourceCalendars = { data: [...SOURCE_CALENDARS.data, personal] };
  mf = start(built, { fake, bindings: trace === undefined ? BASE : { ...BASE, LOG_WRITE_RESULTS: trace }, sessionClass: "TestSession", logs });
  await call("seed", fake.credential(HOUR));
}

async function call<T = any>(op: string, ...args: unknown[]): Promise<T> {
  const res = await mf!.dispatchFetch("http://mantel.test/__test", { method: "POST", body: JSON.stringify({ op, args }) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return (JSON.parse(text) as { result: T }).result;
}
const traces = () => logs.filter((l) => l.includes('"write-trace"')).map((l) => JSON.parse(l.slice(l.indexOf("{"))));
const keyFor = async (label: string) => (await call("calendarChoices")).data.choices.find((c: { label: string }) => c.label === label).key as string;
async function ref(id: string, date: string) {
  const read = await call("events", { from: date, to: date });
  return { id, date, version: read.data.find((e: any) => e.id === id).version as string };
}

describe("write trace", () => {
  it("is off by default: no trace line for a preview, a create, an edit or a delete", async () => {
    await boot(undefined);
    await call("previewCreateEvent", { ...DENTIST, calendar: await keyFor("Mantel example calendar") });
    await call("createEvent", { ...DENTIST, calendar: await keyFor("Mantel example calendar") });
    await call("updateEvent", { ...(await ref("700", DAY)), changes: { title: "Late lunch" } });
    await call("deleteEvent", await ref("700", DAY));
    expect(traces()).toEqual([]);
  });

  it.each([
    ["off", "off"], ["on (the old switch)", "on"], ["true", "true"], ["1", "1"],
    ["an end time already past", new Date(Date.now() - HOUR).toISOString()],
    ["an end time more than 24 hours ahead", new Date(Date.now() + 25 * HOUR).toISOString()],
    ["an end time without the Z", new Date(Date.now() + 2 * HOUR).toISOString().slice(0, 19)],
  ])("stays off for %s", async (_name, value) => {
    await boot(value);
    await call("previewCreateEvent", { ...DENTIST, calendar: await keyFor("Mantel example calendar") });
    expect(traces()).toEqual([]);
  });

  it("when on, logs each call with what was sent and what came back, including the edit's version", async () => {
    await boot(soon());
    const create = await call("createEvent", { ...DENTIST, calendar: await keyFor("Mantel example calendar") });
    expect(create.ok).toBe(true);
    const r = await ref("700", DAY);
    await call("previewUpdateEvent", { ...r, changes: { title: "Late lunch" } });
    await call("updateEvent", { ...r, changes: { title: "Late lunch" } });
    const r2 = await ref("700", DAY);
    await call("previewDeleteEvent", r2);
    await call("deleteEvent", r2);
    const t = traces();
    expect(t.map((x) => x.op)).toEqual(["previewCreate", "create", "previewUpdate", "previewUpdate", "update", "previewDelete", "previewDelete", "delete"]);
    const update = t.find((x) => x.op === "update");
    expect(update.args).toMatchObject({ id: "700", date: DAY, version: r.version, changes: { title: "Late lunch" } });
    expect(update.result).toMatchObject({ title: "Late lunch" });
    expect(typeof update.result.version).toBe("string");
    expect(t.find((x) => x.op === "delete").result).toBeTruthy();
  });

  it("never logs a calendar id or an address, even for an address-named calendar", async () => {
    await boot(soon());
    await call("previewCreateEvent", { ...DENTIST, calendar: await keyFor("parent.one@example.com") });
    await call("previewCreateEvent", { ...DENTIST, calendar: await keyFor("Mantel example calendar") });
    const text = traces().map((x) => JSON.stringify(x)).join("\n");
    expect(traces()).toHaveLength(2);
    expect(text).toContain("<calendar id>");
    expect(text).not.toMatch(/"(21|25)"/);
    expect(text).not.toContain("parent.one@example.com");
    expect(text).toContain("<address>");
  });

  it("keeps the library's literal skylight calendar (No calendar), which is not an id", async () => {
    await boot(soon());
    await call("previewCreateEvent", { ...DENTIST, calendar: "skylight" });
    expect(traces()[0].args.calendar).toBe("skylight");
  });

  it("logs a refusal by its code and still refuses", async () => {
    await boot(soon());
    const r = await ref("700", DAY);
    const stale = await call("previewUpdateEvent", { ...r, version: "not-the-version", changes: { title: "x" } });
    expect(stale.ok).toBe(false);
    const t = traces();
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ op: "previewUpdate", error: stale.error.code });
    expect(t[0].result).toBeUndefined();
  });
});
