/**
 * Meals on the screensaver (David, 2026-11-22): under the upcoming events, today's meals still
 * ahead, each leaving at its kind's set time (drop off, no dimming). Only the kinds ticked for the
 * calendar; nothing from tomorrow. Spec: docs/superpowers/specs/2026-11-22-screensaver-meals-design.md
 */
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const meal = (category: string, title: string, date = "2026-11-22") => ({ dates: [date], title, category, recurring: false });
const data = (meals: object[], events: object[] = []) => ({
  generatedAt: "", timezone: TZ, today: "2026-11-22", range: { from: "2026-11-22", to: "2026-11-28" },
  sources: { skylight: "ok", google: "ok" }, profiles: { status: "ok", items: [] },
  events: { status: "ok", items: events }, meals: { status: "ok", items: meals },
});
const DAY = data([
  meal("Dinner", "Pulled pork"), meal("Snack", "Fruit"), meal("Breakfast", "Eggs"), meal("Lunch", "Wraps"),
  meal("Dinner", "Tacos"), meal("Brunch", "Waffles"), meal("Dinner", "Tomorrow's", "2026-11-23"),
]);
const ALL = { breakfast: true, lunch: true, dinner: true, snack: true };
const T = { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 };
const titles = (minutes: number, shown = ALL, times = T) => R.upcomingMeals(DAY, minutes, shown, times).map((m: { title: string }) => m.title);
const at = (hhmm: string) => Date.parse(`2026-11-22T${hhmm}:00-08:00`);

describe("which meals show", () => {
  it("today's, in the calendar's order, both dinners, no unknown kind, nothing from tomorrow", () => {
    expect(titles(599)).toEqual(["Eggs", "Wraps", "Pulled pork", "Tacos", "Fruit"]);
  });
  it("a meal leaves exactly at its kind's time", () => {
    expect(titles(600)).not.toContain("Eggs");
    expect(titles(1019)).toContain("Fruit");
    expect(titles(1020)).not.toContain("Fruit");
    expect(titles(1199)).toEqual(["Pulled pork", "Tacos"]);
    expect(titles(1200)).toEqual([]);
  });
  it("only the kinds ticked for the calendar", () => {
    expect(titles(700, { breakfast: false, lunch: false, dinner: true, snack: false })).toEqual(["Pulled pork", "Tacos"]);
  });
  it("follows a changed time", () => {
    expect(titles(1230, ALL, { ...T, dinner: 1260 })).toEqual(["Pulled pork", "Tacos"]);
  });
  it("nothing without data", () => {
    expect(R.upcomingMeals(null, 600, ALL, T)).toEqual([]);
  });
});

describe("the screensaver box", () => {
  const ev = { title: "Practice", start: "2026-11-22T15:00:00-08:00", end: "2026-11-22T16:00:00-08:00", allDay: false, location: null, profiles: [], labels: [], recurring: false, seriesId: null, source: "skylight", editable: false };
  const both = data([meal("Dinner", "<b>x</b>")], [ev]);
  it("meals only when events are off, escaped, one line each", () => {
    const html = R.renderUpcoming(both, at("13:00"), { events: false, meals: true, shown: ALL, times: T });
    expect(html).not.toContain("Practice");
    expect(html).toContain('class="up up-meal"');
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain("Dinner");
  });
  it("events first, then meals, when both are on", () => {
    const html = R.renderUpcoming(both, at("13:00"), { events: true, meals: true, shown: ALL, times: T });
    expect(html.indexOf("Practice")).toBeGreaterThan(-1);
    expect(html.indexOf("Practice")).toBeLessThan(html.indexOf("up-meal"));
  });
  it("an event's time reads as the rest of the wall writes it, \"3 PM\" and \"4:30 PM\", not \"3p\" (David, 2026-12-02)", () => {
    const half = { ...ev, title: "Game", start: "2026-11-22T16:30:00-08:00", end: "2026-11-22T18:00:00-08:00" };
    const html = R.renderUpcoming(data([], [ev, half]), at("13:00"));
    expect(html).toContain('<span class="up-time">3 PM</span><span class="up-title">Practice</span>');
    expect(html).toContain('<span class="up-time">4:30 PM</span><span class="up-title">Game</span>');
  });
  it("no meals when the switch is off, and none after the time (household clock)", () => {
    expect(R.renderUpcoming(both, at("13:00"), { events: true, meals: false, shown: ALL, times: T })).not.toContain("up-meal");
    expect(R.renderUpcoming(both, at("20:00"), { events: true, meals: true, shown: ALL, times: T })).not.toContain("up-meal");
  });
  it("called the old way it draws events only, as before", () => {
    expect(R.renderUpcoming(both, at("13:00"))).not.toContain("up-meal");
    expect(R.renderUpcoming(both, at("13:00"))).toContain("Practice");
  });
  it("defaults carry the switch and times", () => {
    expect(DEFAULTS.screensaver.meals).toBe(true);
    expect(DEFAULTS.mealTimes).toEqual(T);
  });
});

describe("the Settings screen", () => {
  const settings = { ...DEFAULTS, mealTimes: { ...DEFAULTS.mealTimes } };
  const status = { week: {}, photos: 0, persistent: true };
  const html = R.renderSettings(settings, status, "screensaver");
  const mealsTab = R.renderSettings(settings, status, "meals");
  it("has a Meals switch right after Upcoming events", () => {
    const ev = html.indexOf('data-set="screensaver.events"');
    const ml = html.indexOf('data-set="screensaver.meals"');
    expect(ml).toBeGreaterThan(ev);
    expect(html.slice(ev, ml)).not.toContain("set-row\"><div class=\"set-label\">Start after");
    expect(html.slice(ev, ml)).toContain(">Meals<");
  });
  it("has Meal times: four quarter-hour steppers, Breakfast, Lunch, Snack, Dinner", () => {
    const sec = mealsTab.slice(mealsTab.indexOf("<h2>Meal times</h2>"));
    expect(mealsTab).toContain("<h2>Meal times</h2>");
    const kinds = [...sec.matchAll(/data-step="mealTimes\.(\w+)" data-by="15" data-min="15" data-max="1440"/g)].map((m) => m[1]);
    expect(kinds.slice(0, 4)).toEqual(["breakfast", "lunch", "snack", "dinner"]);
    expect(sec).toContain('data-step="mealTimes.dinner" data-by="-15"');
    expect(sec).toContain("8:00 PM");
    expect(sec).toContain("10:00 AM");
  });
});
