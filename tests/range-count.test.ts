/**
 * Seen on the Pi 2026-11-19 11:30: "+1 meal" cut tonight's dinner to "Tofu baked z…", and the
 * header cut the week to "This week, Nov 15 to …". The count now sits on the top line when there
 * are two (dinner is never cut to make room), and the week range is short: "Nov 15 – 21".
 */
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TODAY = "2026-11-19";
const meal = (date: string, category: string, title: string) => ({ dates: [date], title, category, recurring: false });
const data = (items: object[]) => ({ generatedAt: "", timezone: "America/Los_Angeles", today: TODAY, range: { from: "2026-11-15", to: "2026-11-28" },
  sources: { skylight: "ok", google: "ok" }, profiles: { status: "ok", items: [] }, events: { status: "ok", items: [] }, meals: { status: "ok", items } });
const ALL = { breakfast: true, lunch: true, dinner: true, snack: true };
const dayOf = (html: string, date: string) => new RegExp(`data-day="${date}"[\\s\\S]*?</button>`).exec(html)![0];
const rowsOf = (day: string) => [...day.matchAll(/<div class="meal-row[^"]*">([\s\S]*?)<\/div>/g)].map((m) => m[1]!);

describe("where '+N meals' goes", () => {
  const items = [meal(TODAY, "Lunch", "Test lunch"), meal(TODAY, "Snack", "Test snack"), meal(TODAY, "Dinner", "Tofu baked ziti"),
    meal("2026-11-20", "Lunch", "Soup"), meal("2026-11-20", "Dinner", "Ribeye")];
  const html = R.renderCalendar(data(items), { ...DEFAULTS, calendarMeals: ALL }, Date.parse(`${TODAY}T11:30:00-08:00`));

  it("with two lines, on the top line, so dinner keeps the whole width", () => {
    const [top, dinner] = rowsOf(dayOf(html, TODAY));
    expect(top).toContain('class="meal-more">+1 meal<');
    expect(dinner).not.toContain("meal-more");
  });
  it("with one line, at its end", () => {
    const [only] = rowsOf(dayOf(html, "2026-11-20"));
    expect(only).toContain('class="meal-more">+1 meal<');
  });
});

describe("a short week range", () => {
  it("same month: Nov 15 – 21", () => {
    expect(R.weekBar("2026-11-19", "sunday", 0)).toMatch(/class="week-range"[^>]*>Nov 15 – 21</);
  });
  it("across months: Nov 29 – Dec 5", () => {
    expect(R.weekBar("2026-11-19", "sunday", 2)).toMatch(/class="week-range"[^>]*>Nov 29 – Dec 5</);
  });
  it("no 'This week,' or 'Next 7 days,' prefix; the Today button already shows when you are away", () => {
    for (const ws of ["sunday", "today"]) {
      const bar = R.weekBar("2026-11-19", ws, 0);
      expect(bar).not.toMatch(/This week|Next 7 days/);
      expect(bar).not.toContain('data-week="today"');
    }
    expect(R.weekBar("2026-11-19", "sunday", 1)).toContain('data-week="today"');
  });
  it("the week-after tile uses the same short range", () => {
    const html = R.renderCalendar(data([]), DEFAULTS, Date.parse(`${TODAY}T11:30:00-08:00`));
    expect(html).toContain('<span class="day-range">Nov 22 – 28</span>');
  });
});
