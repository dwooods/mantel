/**
 * A day with several meals (David, 2026-11-19, option C): today shows the next meal by the clock
 * and dinner, on at most two lines; every other day shows dinner. Meals that are over drop off.
 * Cut-offs (household zone): breakfast until 10:00, lunch until 14:00, snack until 16:30.
 */
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const ALL = { breakfast: true, lunch: true, dinner: true, snack: true };
const meal = (date: string, category: string, title: string) => ({ dates: [date], title, category, recurring: false });
const TODAY = "2026-11-19";
const MEALS = [
  meal(TODAY, "Breakfast", "Oatmeal"), meal(TODAY, "Lunch", "Turkey sandwich"), meal(TODAY, "Snack", "Apple"), meal(TODAY, "Dinner", "Tofu baked ziti"),
  meal("2026-11-20", "Breakfast", "Waffles"), meal("2026-11-20", "Lunch", "Soup"), meal("2026-11-20", "Dinner", "Grilled ribeye"),
  meal("2026-11-21", "Lunch", "Only lunch planned"),
];
const data = { generatedAt: "", timezone: TZ, today: TODAY, range: { from: "2026-11-15", to: "2026-11-28" }, sources: { skylight: "ok", google: "ok" },
  profiles: { status: "ok", items: [] }, events: { status: "ok", items: [] }, meals: { status: "ok", items: MEALS } };
const at = (hhmm: string) => Date.parse(`${TODAY}T${hhmm}:00-08:00`);
const render = (hhmm: string, on: object = ALL) => R.renderCalendar(data, { ...DEFAULTS, calendarMeals: on }, at(hhmm));
const dayOf = (html: string, date: string) => new RegExp(`data-day="${date}"[\\s\\S]*?</button>`).exec(html)![0];
const rows = (day: string) => [...day.matchAll(/<div class="meal-row[^"]*">([\s\S]*?)<\/div>/g)].map((m) => m[1]!.replace(/<span class="meal-more">[^<]*<\/span>/, "").replace(/<svg[\s\S]*?<\/svg>/, "D ").replace(/<b class="mk" data-kind="(\w)\w*"[\s\S]*?<\/b>/, (_m, c: string) => c.toUpperCase() + " ").replace(/<[^>]+>/g, "").trim());

describe("today: the next meal by the clock, then dinner", () => {
  it("at 7:30 AM: breakfast, then dinner", () => {
    expect(rows(dayOf(render("07:30"), TODAY))).toEqual(["B Oatmeal", "D Tofu baked ziti"]);
  });
  it("at 10:00 AM breakfast is over: lunch, then dinner", () => {
    expect(rows(dayOf(render("10:00"), TODAY))).toEqual(["L Turkey sandwich", "D Tofu baked ziti"]);
  });
  it("at 2:00 PM lunch is over: snack, then dinner", () => {
    expect(rows(dayOf(render("14:00"), TODAY))).toEqual(["S Apple", "D Tofu baked ziti"]);
  });
  it("from 4:30 PM: dinner only", () => {
    expect(rows(dayOf(render("16:30"), TODAY))).toEqual(["D Tofu baked ziti"]);
    expect(rows(dayOf(render("21:00"), TODAY))).toEqual(["D Tofu baked ziti"]);
  });
  it("never more than two lines, and dinner is never cut to make room", () => {
    for (const t of ["06:00", "09:59", "12:00", "15:00", "19:00"]) {
      const r = rows(dayOf(render(t), TODAY));
      expect(r.length).toBeLessThanOrEqual(2);
      expect(r.at(-1)).toBe("D Tofu baked ziti");
    }
  });
  it("a kind switched off is skipped: lunch off at 10 AM goes straight to the snack", () => {
    expect(rows(dayOf(render("10:00", { ...ALL, lunch: false }), TODAY))).toEqual(["S Apple", "D Tofu baked ziti"]);
  });
  it("uses the household's clock, not the Pi's: 9:30 in Los Angeles is breakfast whatever the machine's zone", () => {
    expect(R.minutesNow(at("09:30"), TZ)).toBe(9 * 60 + 30);
  });
});

describe("other days: dinner only", () => {
  it("tomorrow with breakfast, lunch and dinner planned shows just dinner", () => {
    expect(rows(dayOf(render("07:30"), "2026-11-20"))).toEqual(["D Grilled ribeye"]);
  });
  it("a day with no dinner but another meal planned shows that meal, so a planned day is never blank", () => {
    expect(rows(dayOf(render("07:30"), "2026-11-21"))).toEqual(["L Only lunch planned"]);
  });
  it("with dinner switched off, nothing shows where only dinner was planned", () => {
    const html = render("07:30", { breakfast: false, lunch: false, snack: false, dinner: false });
    expect(dayOf(html, TODAY)).not.toContain("meal-row");
  });
});

describe("one marker for every meal", () => {
  it("dinner gets its letter like the others, and no icon is drawn", () => {
    const html = render("10:00");
    const today = dayOf(html, TODAY);
    expect(today).not.toContain("meal-icon");
    expect(today).toMatch(/<b class="mk" data-kind="dinner" style="--mc:#dc8f2e"[\s\S]*?<\/b><span class="meal-text">Tofu baked ziti/);
    expect(dayOf(html, "2026-11-20")).not.toContain("meal-icon");
  });
});

describe("escaping", () => {
  it("meal titles are family text", () => {
    const d = { ...data, meals: { status: "ok", items: [meal(TODAY, "Lunch", "<img src=x>"), meal(TODAY, "Dinner", "<b>y</b>")] } };
    const html = R.renderCalendar(d, { ...DEFAULTS, calendarMeals: ALL }, at("11:00"));
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).toContain("&lt;b&gt;y&lt;/b&gt;");
    expect(html).not.toContain("<img src=x>");
  });
});
