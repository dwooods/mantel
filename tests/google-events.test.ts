/**
 * The pure rules for Google events: what counts as a valid new event, where a local
 * day starts, and when two events are the same event.
 */
import { describe, expect, it } from "vitest";
import { localDate, sameEventKey, startOfDay, toLocalIso, validateCreate } from "../worker/google-events";

const TZ = "America/Los_Angeles";
const good = { title: "Dentist", start: "2026-11-12T15:00:00-08:00", end: "2026-11-12T16:00:00-08:00" };

describe("validateCreate", () => {
  it("accepts a timed event and trims its text", () => {
    const result = validateCreate({ ...good, title: "  Dentist  ", location: " Main St " });
    expect(result).toEqual({
      ok: true,
      event: { title: "Dentist", location: "Main St", allDay: false, startMs: Date.parse(good.start), endMs: Date.parse(good.end), startDate: null, endDate: null },
    });
  });

  it("accepts an all-day event whose last day is the first day", () => {
    const result = validateCreate({ title: "Field trip", start: "2026-11-12", end: "2026-11-12", allDay: true });
    expect(result.ok && result.event).toMatchObject({ allDay: true, startDate: "2026-11-12", endDate: "2026-11-12", startMs: null });
  });

  it.each([
    ["an empty title", { ...good, title: "   " }, "invalid_title"],
    ["a missing title", { start: good.start, end: good.end }, "invalid_title"],
    ["a title with a newline", { ...good, title: "Dentist\nsecond line" }, "invalid_title"],
    ["a title over 200 characters", { ...good, title: "x".repeat(201) }, "invalid_title"],
    ["a location that is not text", { ...good, location: 5 }, "invalid_location"],
    ["a location with a control character", { ...good, location: "Gym\u0007" }, "invalid_location"],
    ["a start that is a word", { ...good, start: "tomorrow" }, "invalid_time"],
    ["a start with no offset", { ...good, start: "2026-11-12T15:00:00" }, "invalid_time"],
    ["a date where a time is needed", { ...good, start: "2026-11-12" }, "invalid_time"],
    ["an impossible all-day date", { title: "x", start: "2026-02-30", end: "2026-03-01", allDay: true }, "invalid_time"],
    ["a year far in the past", { ...good, start: "1900-01-01T10:00:00Z", end: "1900-01-01T11:00:00Z" }, "invalid_time"],
    ["allDay that is not true or false", { ...good, allDay: "yes" }, "invalid_time"],
    ["an end equal to the start", { ...good, end: good.start }, "end_before_start"],
    ["an end before the start", { ...good, end: "2026-11-12T14:00:00-08:00" }, "end_before_start"],
    ["an all-day end before its start", { title: "x", start: "2026-11-12", end: "2026-11-11", allDay: true }, "end_before_start"],
    ["a timed event over 14 days", { ...good, end: "2026-11-27T15:00:01-08:00" }, "too_long"],
    ["an all-day event over 31 days", { title: "x", start: "2026-11-01", end: "2026-12-02", allDay: true }, "too_long"],
    ["nothing at all", null, "invalid_title"],
  ])("refuses %s", (_name, input, code) => {
    expect(validateCreate(input)).toEqual({ ok: false, code });
  });
});

describe("local days", () => {
  it("starts a day at local midnight, in winter and in summer", () => {
    expect(new Date(startOfDay("2026-11-12", TZ)).toISOString()).toBe("2026-11-12T08:00:00.000Z");
    expect(new Date(startOfDay("2026-07-04", TZ)).toISOString()).toBe("2026-07-04T07:00:00.000Z");
  });

  it("gets the days the clocks change right", () => {
    // 2026: clocks go forward on 8 March and back on 1 November in this zone.
    expect(new Date(startOfDay("2026-03-08", TZ)).toISOString()).toBe("2026-03-08T08:00:00.000Z");
    expect(new Date(startOfDay("2026-03-09", TZ)).toISOString()).toBe("2026-03-09T07:00:00.000Z");
    expect(new Date(startOfDay("2026-11-01", TZ)).toISOString()).toBe("2026-11-01T07:00:00.000Z");
    expect(new Date(startOfDay("2026-11-02", TZ)).toISOString()).toBe("2026-11-02T08:00:00.000Z");
  });

  it("gets the change day right in a zone ahead of UTC, where the first guess lands on the wrong side", () => {
    // Sydney's clocks go forward at 2 AM on 4 October 2026, after local midnight but before midnight UTC.
    expect(new Date(startOfDay("2026-10-04", "Australia/Sydney")).toISOString()).toBe("2026-10-03T14:00:00.000Z");
    expect(new Date(startOfDay("2026-10-05", "Australia/Sydney")).toISOString()).toBe("2026-10-04T13:00:00.000Z");
  });

  it("writes an instant as local time with its offset", () => {
    expect(toLocalIso(Date.parse("2026-11-13T02:00:00Z"), TZ)).toBe("2026-11-12T18:00:00-08:00");
    expect(toLocalIso(Date.parse("2026-07-04T19:30:00Z"), TZ)).toBe("2026-07-04T12:30:00-07:00");
    expect(toLocalIso(Date.parse("2026-07-04T19:30:00Z"), "Asia/Kolkata")).toBe("2026-07-05T01:00:00+05:30");
  });

  it("names the local date of an instant", () => {
    expect(localDate(Date.parse("2026-11-13T02:00:00Z"), TZ)).toBe("2026-11-12");
  });
});

describe("sameEventKey", () => {
  it("matches the same instant written with different offsets", () => {
    const a = sameEventKey({ title: "Practice", start: "2026-11-09T18:00:00-08:00", end: "2026-11-09T19:00:00-08:00", allDay: false }, TZ);
    const b = sameEventKey({ title: " Practice ", start: "2026-11-10T02:00:00Z", end: "2026-11-10T03:00:00Z", allDay: false }, TZ);
    expect(a).not.toBeNull();
    expect(a).toBe(b);
  });

  it("does not match a different title, start or end", () => {
    const base = { title: "Practice", start: "2026-11-09T18:00:00-08:00", end: "2026-11-09T19:00:00-08:00", allDay: false };
    const key = sameEventKey(base, TZ);
    expect(sameEventKey({ ...base, title: "practice" }, TZ)).not.toBe(key);
    expect(sameEventKey({ ...base, start: "2026-11-09T18:30:00-08:00" }, TZ)).not.toBe(key);
    expect(sameEventKey({ ...base, end: "2026-11-09T19:30:00-08:00" }, TZ)).not.toBe(key);
    expect(sameEventKey({ ...base, allDay: true }, TZ)).not.toBe(key);
  });

  it("matches all-day events by their first local day, whatever the end convention", () => {
    const a = sameEventKey({ title: "Field trip", start: "2026-11-12T00:00:00-08:00", end: "2026-11-13T00:00:00-08:00", allDay: true }, TZ);
    const b = sameEventKey({ title: "Field trip", start: "2026-11-12T00:00:00-08:00", end: "2026-11-12T23:59:59-08:00", allDay: true }, TZ);
    expect(a).toBe(b);
  });

  it("never matches an event whose time cannot be read", () => {
    expect(sameEventKey({ title: "x", start: "soon", end: "later", allDay: false }, TZ)).toBeNull();
  });
});

describe("wallTimeToIso", () => {
  const TZ = "America/Los_Angeles";
  it("reads a wall-clock time in the household's timezone", async () => {
    const { wallTimeToIso } = await import("../worker/google-events");
    expect(wallTimeToIso("2026-11-13", "19:00", TZ)).toBe("2026-11-13T19:00:00-08:00");
    expect(wallTimeToIso("2026-07-04", "09:30", TZ)).toBe("2026-07-04T09:30:00-07:00");
  });
  it("handles the days the clocks change", async () => {
    const { wallTimeToIso } = await import("../worker/google-events");
    expect(wallTimeToIso("2026-03-08", "12:00", TZ)).toBe("2026-03-08T12:00:00-07:00");
    expect(wallTimeToIso("2026-11-01", "12:00", TZ)).toBe("2026-11-01T12:00:00-08:00");
  });
  it("refuses what is not a date or a HH:MM time", async () => {
    const { wallTimeToIso } = await import("../worker/google-events");
    for (const [d, t] of [["2026-02-30", "10:00"], ["2026-11-13", "24:00"], ["2026-11-13", "7pm"], ["2026-11-13", ""], ["", "10:00"]]) expect(wallTimeToIso(d, t, TZ)).toBeNull();
  });
});
