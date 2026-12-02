/**
 * Adding a meal from the wall (David, 2026-11-20): from the meal sheet and from the Meals screen; name,
 * kind, day, who it is for and an optional weekly repeat; a preview, then Add it. Pure parts only; the
 * wiring is in panel.mjs and was run in jsdom.
 *
 * Each test names the production change that would make it fail.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TODAY = "2026-11-20";

describe("starting an add", () => {
  it("opens on the sheet's day as a dinner, for nobody, not repeating, with the keyboard on capitals", () => {
    expect(R.mealAddStart("2026-11-22", TODAY)).toEqual({ values: { title: "", category: "Dinner", date: "2026-11-22", people: [], repeat: null }, shift: true, typing: true, today: TODAY });
  });
  it("a day already past starts on today instead", () => {
    expect(R.mealAddStart("2026-11-19", TODAY).values.date).toBe(TODAY);
  });
  it("the day moves by one and never before today", () => {
    const v = R.mealAddStart(TODAY, TODAY);
    expect(R.stepMealDay(v, 1).values.date).toBe("2026-11-21");
    expect(R.stepMealDay(v, -1).values.date).toBe(TODAY);
  });
});

describe("what the page sends", () => {
  const add = (values: object) => ({ ...R.mealAddStart(TODAY, TODAY), values: { ...R.mealAddStart(TODAY, TODAY).values, ...values } });
  it("the name trimmed, the day, the kind, people only when chosen; no repeat unless one is set (repeats: meal-repeat-form.test.ts)", () => {
    expect(R.mealAddRequest(add({ title: " Pizza " }))).toEqual({ ok: true, body: { title: "Pizza", date: TODAY, category: "Dinner" } });
    expect(R.mealAddRequest(add({ title: "Pizza", category: "Lunch", people: ["Alex"], repeat: null }))).toEqual({
      ok: true, body: { title: "Pizza", date: TODAY, category: "Lunch", people: ["Alex"] },
    });
  });
  it("no name is refused before anything is sent", () => {
    expect(R.mealAddRequest(add({ title: "  " }))).toEqual({ ok: false, reason: "invalid_title" });
  });
});

describe("what the wall shows", () => {
  const item = { dates: ["2026-11-22"], title: "Tacos", category: "Dinner", recurring: false, description: null, note: null, profiles: [] };
  const view = (extra: object = {}) => R.renderMealSheet({ date: "2026-11-22", items: [item], index: null, live: "loading", step: "view", ...extra });

  it("the meal sheet offers Add a meal on a meal and on the day's list", () => {
    expect(view()).toContain('data-meal-act="add"');
    expect(R.renderMealSheet({ date: "2026-11-22", items: [item, { ...item, title: "Soup" }], index: null, live: "loading", step: "view" })).toContain('data-meal-act="add"');
  });

  it("the Meals screen has no add button of its own: the header's, where the calendar's is, adds a meal (2026-11-24)", () => {
    const data = { today: TODAY, timezone: "America/Los_Angeles", meals: { status: "ok", items: [] } };
    expect(R.renderMeals(data, { mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true }, calendar: { weekStart: "sunday" } })).not.toContain("data-meal-add-open");
  });

  it("the add form: name with a keyboard, kinds, the day with a stepper, people, no repeat switch, escaped", () => {
    const add = { ...R.mealAddStart("2026-11-22", TODAY) };
    add.values = { ...add.values, title: "<i>Pizza</i>", people: ["Alex"] };
    const html = R.renderMealSheet({ date: "2026-11-22", items: [item], index: null, live: "loading", step: "add", add }, ["Alex", "Sam"]);
    expect(html).toContain("Add a meal");
    expect(html).toContain('data-meal-kind="Dinner" aria-pressed="true"');
    expect(html).toContain('data-meal-day="-1"');
    expect(html).toContain('data-meal-day="1"');
    expect(html).toContain("Sun, Nov 22");
    expect(html).toContain('data-meal-person="Alex" aria-pressed="true"');
    // Hidden until the library can end a repeat (an open-ended series is the riskiest thing to offer).
    expect(html).not.toContain('data-meal-act="repeat"');
    expect(html).not.toMatch(/Every (Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day/);
    expect(html).toContain('data-key="q"');
    expect(html).toContain('data-meal-act="add-preview"');
    expect(html).toContain("&lt;i&gt;Pizza&lt;/i&gt;");
    expect(html).not.toContain("<i>Pizza");
  });

  it("the preview names everything that will be added, and says when it repeats", () => {
    const html = R.renderMealSheet({ date: "2026-11-22", items: [], index: null, live: "loading", step: "add-preview", add: R.mealAddStart("2026-11-22", TODAY),
      preview: { title: "Pizza", date: "2026-11-22", category: "Dinner", profiles: ["Alex"], repeat: { every: "week", interval: 1, weekdays: ["SU"], until: "2027-02-22" }, occurrences: null, notices: [] } });
    expect(html).toContain("Add this meal?");
    expect(html).toMatch(/Meal<\/dt><dd class="check-name">Pizza/);
    expect(html).toMatch(/Kind<\/dt><dd>Dinner/);
    expect(html).toMatch(/Day<\/dt><dd>Sun, Nov 22/);
    expect(html).toMatch(/For<\/dt><dd>Alex/);
    expect(html).toContain("Every Sunday, until Feb 22, 2027");
    expect(html).toContain('data-meal-act="add-commit"');
  });

  it("from + Add the form is the first step, so it has Close only; from a day's sheet it has Back too (rubric tracker row 6)", () => {
    const sheet = (fromScreen: boolean) => R.renderMealSheet({ date: TODAY, items: [], index: null, live: "none", step: "add", add: R.mealAddStart(TODAY, TODAY), fromScreen });
    const head = (h: string) => /<header class="sheet-head">[\s\S]*?<\/header>/.exec(h)![0];
    expect(head(sheet(true))).not.toContain('data-meal-act="back"');
    expect(head(sheet(true))).toContain('data-meal-act="close"');
    expect(head(sheet(false))).toContain('data-meal-act="back"');
  });

  it("a duplicate reads in plain words", () => {
    expect(R.mealProblem("duplicate")).toMatch(/already planned/);
  });
});
