/**
 * The meal sheet (David, 2026-11-19): tapping a day's meals opens a sheet over the calendar. One
 * meal goes straight to its details; several are listed in the day's order, and a tap opens one.
 * Back goes one step back, Close goes to the calendar. Show-only until the library gives Mantel
 * meal writes; the description and note come with a later library version.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const meal = (category: string, title: string, recurring = false) => ({
  dates: ["2026-11-19"], title, category, recurring,
  repeat: recurring ? { every: "week", interval: 1, weekdays: ["TH"], until: null } : null,
});
const RAW = [meal("Dinner", "Tofu baked ziti", true), meal("Breakfast", "Test breakfast"), meal("Snack", "Test snack"), meal("Lunch", "Test lunch")];
// The page hands the sheet the day's meals in the day's order (mealsForSheet), as below.
const FOUR = R.mealsForSheet({ meals: { items: RAW } }, "2026-11-19");

describe("one meal: straight to its details", () => {
  // The page opens the sheet with no meal picked; one meal is shown at once.
  const html = R.renderMealSheet({ date: "2026-11-19", items: [meal("Dinner", "Tofu baked ziti", true)], index: null });
  it("names the meal, its kind with its icon, and the day", () => {
    expect(html).toContain("<h2>Tofu baked ziti</h2>");
    expect(html).toMatch(/data-kind="dinner"[\s\S]*Dinner/);
    expect(html).toContain("Thu, Nov 19");
  });
  it("says how it repeats, in words", () => {
    expect(html).toContain("Every Thursday");
  });
  it("has Close and no Back (there is no list to go back to), and no Edit or Delete yet", () => {
    expect(html).toContain('data-meal-act="close"');
    expect(html).not.toContain('data-meal-act="back"');
    expect(html).not.toMatch(/Edit|Delete/);
  });
});

describe("several meals: a list first", () => {
  const list = R.renderMealSheet({ date: "2026-11-19", items: FOUR, index: null });
  it("lists them in the day's order, each with its icon, and each opens its details", () => {
    const rows = [...list.matchAll(/data-meal-pick="(\d)"[\s\S]*?data-kind="(\w+)"[\s\S]*?<span class="ev-title">([^<]+)</g)].map((m) => [m[1], m[2], m[3]]);
    expect(rows.map((r) => r[1])).toEqual(["breakfast", "lunch", "dinner", "snack"]);
    expect(rows.map((r) => r[2])).toEqual(["Test breakfast", "Test lunch", "Tofu baked ziti", "Test snack"]);
  });
  it("the heading is the day, with Close", () => {
    expect(list).toContain("<h2>Thu, Nov 19</h2>");
    expect(list).toContain('data-meal-act="close"');
  });
  it("a picked meal shows its details with Back to the list", () => {
    const one = R.renderMealSheet({ date: "2026-11-19", items: FOUR, index: 2 });
    expect(one).toContain("<h2>Tofu baked ziti</h2>");
    expect(one).toContain('data-meal-act="back"');
  });
  it("the items handed to the sheet are in the day's order", () => {
    const data = { meals: { items: RAW } };
    expect(R.mealsForSheet(data, "2026-11-19").map((m: { title: string }) => m.title)).toEqual(["Test breakfast", "Test lunch", "Tofu baked ziti", "Test snack"]);
  });
});

describe("safety", () => {
  it("titles are family text, escaped", () => {
    const html = R.renderMealSheet({ date: "2026-11-19", items: [meal("Lunch", "<img src=x>")], index: 0 });
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).not.toContain("<img src=x>");
  });
  it("titles in the list are escaped too", () => {
    const html = R.renderMealSheet({ date: "2026-11-19", items: [meal("Lunch", "<b>x</b>"), meal("Dinner", "y")], index: null });
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toContain("<b>x</b>");
  });
  it("a bad index or no meals draws nothing broken", () => {
    expect(R.renderMealSheet(null)).toBe("");
    expect(R.renderMealSheet({ date: "2026-11-19", items: [], index: null })).toContain("Nothing planned");
  });
});

describe("the calendar's meals open the sheet", () => {
  it("every day with meals is a target, not only this week and next", () => {
    const data = { generatedAt: "", timezone: "America/Los_Angeles", today: "2026-11-19", range: { from: "2026-11-15", to: "2026-12-12" }, sources: { skylight: "ok", google: "ok" },
      profiles: { status: "ok", items: [] }, events: { status: "ok", items: [] }, meals: { status: "ok", items: [{ dates: ["2026-12-03"], title: "Far dinner", category: "Dinner", recurring: false }] } };
    expect(R.renderCalendar(data, DEFAULTS, Date.parse("2026-11-19T08:00:00-08:00"), 2)).toContain('data-meals="2026-12-03"');
  });
  it("the page opens the meal sheet from a tap on the meals, and the sheet shows for it", () => {
    const panel = readFileSync("public/panel.mjs", "utf8");
    expect(panel).toMatch(/if \(meals && d\.day\) \{ openMealSheet\(meals\.dataset\.meals\); return; \}/);
    expect(panel).toMatch(/sheet\.hidden = !state\.add && !state\.day && !state\.meal;/);
  });
});
