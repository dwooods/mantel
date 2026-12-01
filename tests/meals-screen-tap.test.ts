/**
 * Tapping a meal on the Meals screen opens the meal sheet at that meal (David, 2026-11-20: "i tapped all
 * over the snack and nothing happens"). The card names the day and the meal's place in the sheet's list,
 * which holds every kind in the day's order, whatever the Meals screen's filter hides.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const DAY = "2026-11-22";
const data = {
  today: "2026-11-20",
  meals: {
    status: "ok",
    items: [
      { dates: [DAY], title: "Ribeye <b>and</b> chicken", category: "Dinner", recurring: false },
      { dates: [DAY], title: "Oatmeal", category: "Breakfast", recurring: false },
      { dates: [DAY], title: "Test Meal to Add", category: "Snack", recurring: false },
    ],
  },
};
const settings = (filter: Record<string, boolean>) => ({ mealsFilter: filter, calendar: { weekStart: "sunday" } });
/** Each meal button: its attributes and its title, as the page will show them. */
function cards(html: string) {
  return [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
    .filter((m) => m[1]!.includes("data-meal-open"))
    .map((m) => ({
      open: /data-meal-open="([^"]*)"/.exec(m[1]!)?.[1],
      at: /data-meal-at="([^"]*)"/.exec(m[1]!)?.[1],
      label: /aria-label="([^"]*)"/.exec(m[1]!)?.[1],
      title: /<span class="dinner-title">([\s\S]*?)<\/span>/.exec(m[2]!)?.[1],
    }));
}
const unesc = (t = "") => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

describe("meals on the Meals screen open the sheet", () => {
  it("every shown meal is a button naming its day and its place in the sheet's list", () => {
    const html = R.renderMeals(data, settings({ breakfast: true, lunch: true, dinner: true, snack: true }));
    const sheet = R.mealsForSheet(data, DAY).map((m: { title: string }) => m.title);
    const open = cards(html);
    expect(open.map((c) => c.open)).toEqual([DAY, DAY, DAY]);
    expect(open.map((c) => sheet[Number(c.at)])).toEqual(open.map((c) => unesc(c.title)));
  });

  it("the place is in the sheet's list, not in what the filter shows (fails if it counted only shown meals)", () => {
    const html = R.renderMeals(data, settings({ breakfast: false, lunch: true, dinner: true, snack: true }));
    const open = cards(html);
    const dinner = open.find((c) => unesc(c.title) === "Ribeye <b>and</b> chicken")!;
    expect(open.map((c) => unesc(c.title))).not.toContain("Oatmeal");
    expect(R.mealsForSheet(data, DAY)[Number(dinner.at)].title).toBe("Ribeye <b>and</b> chicken");
    expect(dinner.at).not.toBe(String(open.indexOf(dinner)));
  });

  it("the title stays escaped text, and the card names the meal for a screen reader", () => {
    const html = R.renderMeals(data, settings({ breakfast: true, lunch: true, dinner: true, snack: true }));
    expect(html).not.toContain("<b>and</b>");
    expect(cards(html)).toHaveLength(3);
    expect(cards(html).every((c) => /^Open /.test(unesc(c.label)))).toBe(true);
  });

  it("the card keeps its outline and fill as a button: '#panel button' resets them unless outranked", () => {
    const css = readFileSync(new URL("../public/panel.css", import.meta.url), "utf8");
    expect(css).toMatch(/#panel button\.dinner\s*\{[^}]*border:[^}]*background:/);
  });
});
