/**
 * The add-meal form's day, picked from a month (David, 2026-11-22). Before this the day moved one
 * tap at a time, and a day with no meals has no meal sheet to start from, so a meal in March took
 * about 99 taps. The event form and the repeat's end already have a month to pick from; the meal's
 * day now does too, as its own small step. The + and - stay.
 *
 * Each test names the production change that would make it fail.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TODAY = "2026-11-22"; // a Sunday
const start = () => ({ ...R.mealAddStart(TODAY, TODAY), typing: false });
const sheet = (add: object) => R.renderMealSheet({ step: "add", add, busy: false, error: null }, ["Alex"]);

describe("setting the meal's day directly", () => {
  it("jumps straight to a day months away (fails if setMealDay is missing or only steps one day)", () => {
    expect(R.setMealDay(start(), "2027-03-01").values.date).toBe("2027-03-01");
  });
  it("never before today, and ignores anything that is not a date (fails if the guard goes)", () => {
    const a = start();
    expect(R.setMealDay(a, "2026-11-21")).toBe(a);
    expect(R.setMealDay(a, "2027-3-1")).toBe(a);
    expect(R.setMealDay(a, "")).toBe(a);
    expect(R.setMealDay(a, TODAY).values.date).toBe(TODAY);
  });
  it("a weekly repeat keeps the new first day's weekday on, and its end is refitted (fails if the repeat is not refitted)", () => {
    const a = { ...start(), values: R.setRepeatUnit(start().values, "week") }; // weekly on SU, until Feb 22
    const moved = R.setMealDay(a, "2027-03-01"); // a Monday, after the old end
    expect(moved.values.repeat.weekdays).toContain("MO");
    expect(moved.values.repeat.until > "2027-03-01").toBe(true);
    expect(moved.values.repeat.until <= "2028-03-01").toBe(true);
  });
  it("stepping by one still behaves as before (fails if stepMealDay stops using the same rules)", () => {
    expect(R.stepMealDay(start(), 1).values.date).toBe("2026-11-23");
    expect(R.stepMealDay(start(), -1).values.date).toBe(TODAY);
  });
});

describe("the form and its day step", () => {
  it("the day on the form is a button that opens the month (fails if it stays plain text)", () => {
    expect(sheet(start())).toMatch(/<button[^>]*data-meal-day-open[^>]*>Sun, Nov 22<\/button>/);
    expect(sheet(start())).toContain('data-meal-day="1"');
  });
  it("the day step shows a month: past days off, the chosen day marked, no earlier month, a way back, nothing else", () => {
    const html = sheet({ ...start(), dayMonth: "2026-11" });
    expect(html).toContain("Meal day");
    expect(html).toMatch(/data-meal-day-pick="2026-11-21" disabled/);
    expect(html).toMatch(/class="cal-day on[^"]*" data-meal-day-pick="2026-11-22"/);
    expect(html).toMatch(/data-meal-day-month="-1"[^>]*disabled/);
    expect(html).not.toMatch(/data-meal-day-month="1"[^>]*disabled/);
    expect(html).toContain("data-meal-day-close");
    expect(html).not.toMatch(/data-key=|add-preview|data-meal-kind/);
  });
  it("a later month has every day open", () => {
    const html = sheet({ ...start(), dayMonth: "2027-03" });
    expect(html).toContain("March 2027");
    expect(html).toMatch(/data-meal-day-pick="2027-03-01">1</);
    expect(html).not.toMatch(/data-meal-day-pick="2027-03-\d\d" disabled/);
    expect(html).not.toMatch(/data-meal-day-month="-1"[^>]*disabled/);
  });
});

describe("the Skylight MCP chat's repeat check can be built in a few taps", () => {
  it("Mon Mar 1 2027, every 2 weeks on Mon and Wed, until Mar 31: the request the Pi gets", () => {
    let a = R.setMealDay(start(), "2027-03-01");
    a = { ...a, values: { ...a.values, title: "ZZ wall repeat check" } };
    a = { ...a, values: R.setRepeatUnit(a.values, "week") };
    a = { ...a, values: R.stepRepeatInterval(a.values, 1) };
    a = { ...a, values: R.toggleRepeatDay(a.values, "WE") };
    a = { ...a, values: R.setRepeatEnd(a.values, "2027-03-31") };
    expect(R.mealAddRequest(a)).toEqual({
      ok: true,
      body: { title: "ZZ wall repeat check", date: "2027-03-01", category: "Dinner", repeat: { every: "week", interval: 2, weekdays: ["MO", "WE"], until: "2027-03-31" } },
    });
  });
});
