/**
 * More meals than the two lines show (David, 2026-11-19, options 2 and 3): the last meal line ends
 * with "+N meals", counting only planned meals not shown and, on today, not yet over; tapping a
 * day's meals opens the meal sheet (see meal-sheet.test.ts).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const ALL = { breakfast: true, lunch: true, dinner: true, snack: true };
const TODAY = "2026-11-19";
const meal = (date: string, category: string, title: string) => ({ dates: [date], title, category, recurring: false });
const MEALS = [
  meal(TODAY, "Breakfast", "Oatmeal"), meal(TODAY, "Lunch", "Turkey sandwich"), meal(TODAY, "Snack", "Apple"), meal(TODAY, "Dinner", "Ziti"),
  meal("2026-11-20", "Breakfast", "Waffles"), meal("2026-11-20", "Lunch", "Soup"), meal("2026-11-20", "Dinner", "Ribeye"),
  meal("2026-11-21", "Dinner", "Pork"),
  meal("2026-12-03", "Lunch", "Far lunch"), meal("2026-12-03", "Dinner", "Far dinner"),
];
const data = { generatedAt: "", timezone: TZ, today: TODAY, range: { from: "2026-11-15", to: "2026-12-12" }, sources: { skylight: "ok", google: "ok" },
  profiles: { status: "ok", items: [] }, events: { status: "ok", items: [] }, meals: { status: "ok", items: MEALS } };
const at = (hhmm: string) => Date.parse(`${TODAY}T${hhmm}:00-08:00`);
const cal = (hhmm: string, on: object = ALL, offset = 0) => R.renderCalendar(data, { ...DEFAULTS, calendarMeals: on }, at(hhmm), offset);
const dayOf = (html: string, date: string) => new RegExp(`data-day="${date}"[\\s\\S]*?</button>`).exec(html)![0];
const more = (day: string) => /<span class="meal-more">([^<]*)<\/span>/.exec(day)?.[1] ?? null;

describe("+N meals", () => {
  it("today at 7:30 AM: breakfast and dinner show, lunch and snack are still to come: +2 meals", () => {
    expect(more(dayOf(cal("07:30"), TODAY))).toBe("+2 meals");
  });
  it("today at 11 AM: breakfast is over and not counted; lunch shows; the snack is +1 meal", () => {
    expect(more(dayOf(cal("11:00"), TODAY))).toBe("+1 meal");
  });
  it("today from 2 PM: snack and dinner show, nothing left to count", () => {
    expect(more(dayOf(cal("14:00"), TODAY))).toBeNull();
    expect(more(dayOf(cal("18:00"), TODAY))).toBeNull();
  });
  it("another day shows dinner and counts the rest", () => {
    expect(more(dayOf(cal("07:30"), "2026-11-20"))).toBe("+2 meals");
    expect(more(dayOf(cal("07:30"), "2026-11-21"))).toBeNull();
  });
  it("kinds switched off are not counted", () => {
    expect(more(dayOf(cal("07:30", { breakfast: false, lunch: false, snack: false, dinner: true }), "2026-11-20"))).toBeNull();
  });
  it("sits on the last meal line", () => {
    const d = dayOf(cal("07:30"), "2026-11-20");
    expect(d).toMatch(/Ribeye<\/span><span class="meal-more">\+2 meals<\/span><\/div><\/div>/);
  });
});

describe("tap the meals to see them all", () => {
  it("a day's meals carry their date", () => {
    expect(dayOf(cal("07:30"), "2026-11-20")).toContain('class="meals-line" data-meals="2026-11-20"');
  });
  // Since the meal sheet (2026-11-19) every day with meals is a target: see meal-sheet.test.ts.
  it("the page sends a tap on the meals to the Meals screen before the day's own tap", () => {
    const panel = readFileSync("public/panel.mjs", "utf8");
    const click = /panel\.addEventListener\("click"[\s\S]*?\n\}\);/.exec(panel)![0];
    expect(click).toContain('closest("[data-meals]")');
    expect(click.indexOf('closest("[data-meals]")')).toBeLessThan(click.indexOf("openDay("));
  });
});
