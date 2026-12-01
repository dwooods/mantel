/**
 * The Meals screen moves through weeks (David, 2026-11-24: "where is my date picker on the meal page").
 * It shows two weeks from the week bar's offset, as the calendar does; the reading for that offset holds
 * both weeks. Today in a reading is the real today, so the days are worked out from it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TODAY = "2026-11-24"; // a Tuesday
const ALL = { breakfast: true, lunch: true, dinner: true, snack: true };
const settings = (weekStart = "sunday") => ({ mealsFilter: ALL, calendar: { weekStart } });
const data = (items: { dates: string[]; title: string; category: string }[]) => ({ today: TODAY, meals: { status: "ok", items: items.map((m) => ({ ...m, recurring: false })) } });
const headings = (html: string) => [...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
const days = (html: string) => [...html.matchAll(/<span class="meal-date">([^<]*)<\/span>/g)].map((m) => m[1]);

describe("Meals screen weeks", () => {
  it("unchanged at this week: This week and Next week, from Sunday Nov 22", () => {
    const html = R.renderMeals(data([]), settings());
    expect(headings(html)).toEqual(["This week", "Next week"]);
    expect(days(html)[0]).toBe("Sun 22");
    expect(days(html)).toHaveLength(14);
  });

  it("two weeks ahead shows those two weeks, titled by their dates, with their meals", () => {
    const html = R.renderMeals(data([{ dates: ["2026-12-09"], title: "Lasagna", category: "Dinner" }, { dates: ["2026-11-25"], title: "Not this week", category: "Dinner" }]), settings(), 2);
    expect(headings(html)).toEqual(["Dec 6 – 12", "Dec 13 – 19"]);
    expect(days(html)[0]).toBe("Sun 6");
    expect(days(html)[13]).toBe("Sat 19");
    expect(html).toContain("Lasagna");
    expect(html).not.toContain("Not this week");
    expect(html).not.toContain("meal-today");
  });

  it("one week back is Last week then This week, and today is still marked", () => {
    const html = R.renderMeals(data([]), settings(), -1);
    expect(headings(html)).toEqual(["Last week", "This week"]);
    expect(days(html)[0]).toBe("Sun 15");
    expect(html).toContain("meal-today");
  });

  it("a week crossing a month is titled with both months", () => {
    expect(headings(R.renderMeals(data([]), settings(), 1))).toEqual(["Next week", "Dec 6 – 12"]);
    expect(headings(R.renderMeals(data([]), settings(), 5))).toEqual(["Dec 27 – Jan 2", "Jan 3 – 9"]);
  });

  it("follows the week start (Monday)", () => {
    expect(days(R.renderMeals(data([]), settings("monday"), 2))[0]).toBe("Mon 7");
  });

  it("is held to the calendar's range (4 back, 52 ahead)", () => {
    expect(headings(R.renderMeals(data([]), settings(), 99))).toEqual(headings(R.renderMeals(data([]), settings(), 52)));
    expect(headings(R.renderMeals(data([]), settings(), -99))).toEqual(headings(R.renderMeals(data([]), settings(), -4)));
  });

  it("the page puts the week bar on the Meals screen and draws it from that week's reading", () => {
    // The wiring lives in panel.mjs (a browser module); these are the lines that make it so.
    const src = readFileSync("public/panel.mjs", "utf8");
    expect(src).toMatch(/state\.view === "calendar" \|\| state\.view === "meals" \? R\.weekBar\(/);
    expect(src).toContain("R.renderMeals(shownReading.data, state.settings, state.weekOffset)");
    // A week read on demand redraws the screen showing it (the month view also redraws, 2026-11-27).
    expect(src).toMatch(/state\.weekOffset === offset && \(state\.view === "calendar" \|\| state\.view === "meals"\)\) \|\| \(monthShown\(\) && monthOffsets\(\)\.includes\(offset\)\)\) draw\(\)/);
  });
});
