/**
 * Which ones, in words that cannot be read as "daily" (David, 2026-11-22): "Only Mon, Mar 1",
 * "Mar 1 and later repeats", "All repeats", and "Every repeat of this meal will be deleted."
 * Meals and events, wherever the choice or its note appears.
 *
 * Each test names the production change that would make it fail.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const MEAL_DAY = "2027-03-01"; // a Monday
const SERIES = { dates: [MEAL_DAY], title: "Soup", category: "Dinner", recurring: true, repeat: { every: "week", interval: 2, weekdays: ["MO", "WE"], until: "2027-03-31" }, profiles: [] };
const meal = (extra: object) => R.renderMealSheet({ date: MEAL_DAY, items: [SERIES], index: 0, live: [], ...extra }) as string;
const labels = (html: string, attr: string) => [...html.matchAll(new RegExp(`data-${attr}="(\\w+)">([^<]*)<`, "g"))].map((m) => [m[1], m[2]]);

const EVENT_DAY = "2026-11-12"; // a Thursday
const PRACTICE = { id: "501", date: EVENT_DAY, version: "0123456789abcdef", title: "Practice", start: "2026-11-12T12:00:00-08:00", end: "2026-11-12T13:00:00-08:00", allDay: false, location: null, profiles: [], recurring: true, editable: true };
const day = (extra: object) => R.renderDay({ date: EVENT_DAY, items: [PRACTICE], index: 0, ...extra }, TZ) as string;

describe("a repeating meal's choices", () => {
  it("name the real day, the day and later, and all repeats, in this order (fails if the old words came back)", () => {
    const html = meal({ step: "scope", action: "delete" });
    expect(labels(html, "meal-scope")).toEqual([["one", "Only Mon, Mar 1"], ["future", "Mar 1 and later repeats"], ["all", "All repeats"]]);
    expect(html).not.toMatch(/Every day|Only this day|every later one/);
  });

  it("are the same for a change", () => {
    expect(labels(meal({ step: "scope", action: "edit" }), "meal-scope")).toEqual([["one", "Only Mon, Mar 1"], ["future", "Mar 1 and later repeats"], ["all", "All repeats"]]);
  });
});

describe("what a meal delete reaches", () => {
  const confirm = (scope: string) => meal({ step: "confirm", scope, preview: { before: { title: "Soup", category: "Dinner", profiles: [] } } });
  it("says it in the same words (fails if a note still said every day)", () => {
    expect(confirm("one")).toContain("Only Mon, Mar 1 will be deleted.");
    expect(confirm("future")).toContain("Mar 1 and later repeats will be deleted.");
    expect(confirm("all")).toContain("Every repeat of this meal will be deleted.");
    for (const s of ["one", "future", "all"]) expect(confirm(s)).not.toMatch(/Every day|this day/);
  });
});

describe("what a meal change reaches", () => {
  const form = (scope: string) => meal({ step: "preview", scope, preview: { before: { title: "Soup", category: "Dinner", profiles: [] }, after: { title: "Stew" } } });
  it("says it in the same words", () => {
    expect(form("one")).toContain("Changing only Mon, Mar 1. It becomes its own meal.");
    expect(form("future")).toContain("Changing Mar 1 and later repeats.");
    expect(form("all")).toContain("Changing all repeats of this meal.");
    for (const s of ["one", "future", "all"]) expect(form(s)).not.toMatch(/every day|this day/i);
  });
});

describe("a repeating event's choices", () => {
  it("a delete offers the same three, with the event's own day", () => {
    const html = day({ step: "scope", action: "delete" });
    expect(labels(html, "day-scope")).toEqual([["one", "Only Thu, Nov 12"], ["future", "Nov 12 and later repeats"], ["all", "All repeats"]]);
    expect(html).not.toMatch(/Only this one|every later one|in the series/);
  });

  it("a change offers the day and all repeats", () => {
    expect(labels(day({ step: "scope", action: "edit" }), "day-scope")).toEqual([["one", "Only Thu, Nov 12"], ["all", "All repeats"]]);
  });

  it("says what a delete reaches", () => {
    const confirm = (scope: string) => day({ step: "confirm", action: "delete", scope, preview: { before: PRACTICE, scope } });
    expect(confirm("one")).toContain("Only Thu, Nov 12 will be deleted.");
    expect(confirm("future")).toContain("Nov 12 and later repeats will be deleted.");
    expect(confirm("all")).toContain("Every repeat of this event will be deleted.");
  });

  it("says what a change reaches", () => {
    const note = (scope: string) => {
      const add = R.editAdd(PRACTICE, scope, TZ, "2026-11-10");
      add.step = "preview";
      add.preview = { before: PRACTICE, after: { title: "Late" }, scope, google: false };
      return R.renderAdd(add, TZ) as string;
    };
    expect(note("one")).toContain("Changing only Thu, Nov 12. It becomes its own event.");
    expect(note("future")).toContain("Changing Nov 12 and later repeats.");
    expect(note("all")).toContain("Changing all repeats of this event, including any changed on their own.");
  });

  it("an unreadable date falls back to plain words and never throws", () => {
    const html = R.renderDay({ date: "not-a-date", items: [PRACTICE], index: 0, step: "scope", action: "delete" }, TZ) as string;
    expect(labels(html, "day-scope")).toEqual([["one", "Only this one"], ["future", "This one and later repeats"], ["all", "All repeats"]]);
  });
});

describe("the edit forms say it too", () => {
  it("an event's form names the day it changes (fails if the note on the form ignored the date)", () => {
    const form = R.renderAdd(R.editAdd(PRACTICE, "one", TZ, "2026-11-10"), TZ) as string;
    expect(form).toContain("Changing only Thu, Nov 12. It becomes its own event.");
    expect(R.renderAdd(R.editAdd(PRACTICE, "all", TZ, "2026-11-10"), TZ)).toContain("Changing all repeats of this event, including any changed on their own.");
  });

  it("a meal's form names the day it changes (fails if the note on the form ignored the date)", () => {
    const live = { id: "802", date: MEAL_DAY, version: "0123456789abcdef", title: "Soup", category: "Dinner", recurring: true, detached: false, profiles: [] };
    const form = R.mealEditStart(live);
    const html = meal({ step: "form", form, scope: "one", live: [live], target: live });
    expect(html).toContain("Changing only Mon, Mar 1. It becomes its own meal.");
    expect(meal({ step: "form", form, scope: "all", live: [live], target: live })).toContain("Changing all repeats of this meal.");
  });
});
