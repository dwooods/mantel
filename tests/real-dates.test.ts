/**
 * Dates sent to a calendar or meal write must exist. The shape "YYYY-MM-DD" lets "2026-11-31" through and
 * `Date.parse` rolls it over to Dec 1 without a word, so a write could land a day after the one shown.
 * Every write the wall can make refuses a date that does not exist.
 */
import { describe, expect, it } from "vitest";
import { isRealDate } from "../src/dates.js";
import { checkEdit } from "../src/edits.js";
import { checkEventRepeat, checkNewEvent } from "../src/events.js";
import { checkMealAdd } from "../src/meal-edits.js";

const NOT_REAL = ["2026-11-31", "2026-02-29", "2026-02-30", "2026-04-31", "2026-13-01", "2026-00-10", "2026-11-00", "2026-1-05", "26-11-05", ""];

describe("isRealDate", () => {
  it("accepts dates that exist, leap days included", () => {
    for (const d of ["2026-11-30", "2026-12-31", "2028-02-29", "2000-02-29", "2026-01-01"]) expect(isRealDate(d), d).toBe(true);
  });
  it("refuses dates that do not exist or are not in the shape", () => {
    for (const d of [...NOT_REAL, "1900-02-29", null, 20261130]) expect(isRealDate(d), String(d)).toBe(false);
  });
});

describe("every write refuses a date that does not exist", () => {
  it("a meal's day and a meal repeat's end", () => {
    const meal = { title: "Soup", date: "2026-11-30", category: "Dinner" };
    expect(checkMealAdd(meal).ok).toBe(true);
    expect(checkMealAdd({ ...meal, date: "2026-11-31" })).toEqual({ ok: false, reason: "invalid_date" });
    const repeat = (until: string) => checkMealAdd({ ...meal, repeat: { every: "day", interval: 1, until } });
    expect(repeat("2026-12-31").ok).toBe(true);
    expect(repeat("2027-02-29").ok).toBe(false);
    expect(repeat("2026-12-32").ok).toBe(false);
    expect(repeat("2026-11-31").ok).toBe(false);
  });

  it("a new event's day and an event repeat's end", () => {
    const ev = { title: "Book club", date: "2026-11-13", startTime: "19:00", endTime: "20:00", allDay: false, location: "" };
    expect(checkNewEvent(ev).ok).toBe(true);
    expect(checkNewEvent({ ...ev, date: "2026-11-31" }).ok).toBe(false);
    expect(checkEventRepeat({ every: "week", interval: 1, until: "2027-01-15" }, "2026-11-13")).not.toBeNull();
    expect(checkEventRepeat({ every: "week", interval: 1, until: "2027-02-29" }, "2026-11-13")).toBeNull();
  });

  it("an event edit's day", () => {
    const ref = { id: "700", date: "2026-11-12", version: "0123456789abcdef" };
    expect(checkEdit({ ref, changes: { allDay: true, date: "2026-11-13" } }).ok).toBe(true);
    expect(checkEdit({ ref, changes: { allDay: true, date: "2026-11-31" } }).ok).toBe(false);
  });
});
