/**
 * Repeats on the wall's add-event form (David, 2026-11-28): the line beside For, the meal's Repeats step
 * with the event's own rules (library 1.29.0: weekly on the event's own day only), what is sent, and the
 * preview with the library's dates. Each test names the change that would make it fail.
 */
import { describe, expect, it } from "vitest";
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const PEOPLE = ["Alex", "Sam"];
// Friday, Nov 20, 2026.
const start = () => {
  const add = R.newAdd("2026-11-20", 14 * 60);
  add.values = { ...add.values, title: "Soccer practice" };
  return add;
};

describe("the Repeats line on the add form", () => {
  it("sits in the people's row, reads Doesn't repeat, and opens the step (fails if it moved or was left out)", () => {
    const html = R.renderAdd(start(), TZ, PEOPLE);
    const row = /<div class="add-row add-row-who">([\s\S]*?)<\/div><\/div>(?=<div class="add-part"><span class="field-label">Calendar|<div class="keys|<div class="sheet-actions)/.exec(html);
    expect(html).toMatch(/<div class="add-row add-row-who"><div class="add-part"><span class="field-label">For \(optional\)/);
    expect(html).toContain('data-add-repeat-open><span class="field-label">Repeats</span><span class="field-text">Doesn&#39;t repeat &rsaquo;</span>');
    expect(row).not.toBeNull();
  });

  it("reads the rule once one is set", () => {
    const add = start();
    add.values = R.setRepeatUnit(add.values, "week");
    expect(R.renderAdd(add, TZ, PEOPLE)).toContain("Every Friday, until Jan 20, 2027 &rsaquo;");
  });

  it("is on the add form with nobody to pick too", () => {
    expect(R.renderAdd(start(), TZ, [])).toContain("data-add-repeat-open");
  });

  it("is not on the edit form: the library cannot change a repeat (fails if edits offered one)", () => {
    const add = { ...start(), edit: { ref: { id: "1", date: "2026-11-20", version: "v" } } };
    const html = R.renderAdd(add, TZ, PEOPLE);
    expect(html).not.toContain("data-add-repeat-open");
    expect(html).not.toContain("add-row-who");
  });
});

describe("the Repeats step for an event", () => {
  const open = (unit: string | null) => {
    const add = start();
    if (unit) add.values = R.setRepeatUnit(add.values, unit);
    return { ...add, repeatOpen: true };
  };

  it("is the meal's step with the add form's taps (fails if it sent meal taps to the event)", () => {
    const html = R.renderAdd(open(null), TZ, PEOPLE);
    expect(html).toContain("<h2>Repeats</h2>");
    expect(html).toContain("data-add-repeat-close");
    expect(html).toContain('data-add-repeat="on"');
    expect(html).not.toContain("data-meal-");
    // A step shows no keyboard.
    expect(html).not.toContain('class="key"');
  });

  it("weekly offers the seven days, the first day's on and locked (library 1.32.0)", () => {
    const html = R.renderAdd(open("week"), TZ, PEOPLE);
    expect(html.match(/data-add-repeat-day="/g)).toHaveLength(7);
    expect(html).toContain('data-add-repeat-day="FR" aria-pressed="true" disabled');
    expect(html).toContain('data-add-repeat-day="MO" aria-pressed="false">');
    expect(html).not.toContain("For more days, add another event.");
  });

  it("a day tapped on joins the rule in Sunday-first order; the first day's can't be tapped off", () => {
    let v = open("week").values;
    v = R.toggleRepeatDay(v, "WE");
    v = R.toggleRepeatDay(v, "MO");
    expect(v.repeat.weekdays).toEqual(["MO", "WE", "FR"]);
    expect(R.toggleRepeatDay(v, "FR").repeat.weekdays).toEqual(["MO", "WE", "FR"]);
    expect(R.toggleRepeatDay(v, "WE").repeat.weekdays).toEqual(["MO", "FR"]);
  });

  it("monthly offers the date or the nth weekday, and No end", () => {
    const html = R.renderAdd(open("month"), TZ, PEOPLE);
    expect(html).toContain('data-add-monthly="weekday"');
    expect(html).toContain("On the third Friday");
    expect(html).toContain("data-add-no-end");
  });

  it("the end date is a step of its own, with the add form's taps", () => {
    const add = { ...open("day"), untilMonth: "2026-11" };
    const html = R.renderAdd(add, TZ, PEOPLE);
    expect(html).toContain("<h2>Repeats until</h2>");
    expect(html).toContain("data-add-until-close");
    expect(html).toContain('data-add-until="2026-11-21">');
    expect(html).toContain('data-add-until-month="1"');
    // Not on or before the first day.
    expect(html).toMatch(/data-add-until="2026-11-20" disabled/);
  });

  it("the meal's step keeps its own taps (fails if the shared step broke the meal)", () => {
    const meal = R.mealAddStart("2026-11-20", "2026-11-20");
    meal.values = R.setRepeatUnit(meal.values, "week");
    const html = R.renderMealSheet({ date: "2026-11-20", items: [], step: "add", add: { ...meal, repeatOpen: true }, error: null, busy: false }, []);
    expect(html).toContain("data-meal-repeat-day");
    expect(html).not.toContain("data-add-");
  });
});

describe("the day and the repeat", () => {
  it("a weekly repeat keeps its days on a new day and turns the new day's weekday on", () => {
    let v = R.setRepeatUnit(start().values, "week");
    v = R.toggleRepeatDay(v, "MO");
    v = R.setEventDay(v, "2026-11-24");
    expect(v.date).toBe("2026-11-24");
    expect(v.repeat.weekdays).toEqual(["MO", "TU", "FR"]);
  });

  it("the end stays after the day and within a year of it", () => {
    let v = R.setRepeatUnit(start().values, "day");
    v = R.setRepeatEnd(v, "2026-11-25");
    v = R.setEventDay(v, "2026-11-26");
    expect(v.repeat.until > "2026-11-26").toBe(true);
    v = R.setRepeatEnd(v, "2027-11-26");
    expect(v.repeat.until).toBe("2027-11-26");
  });

  it("a one-off stays a one-off when the day moves", () => {
    expect(R.setEventDay(start().values, "2026-11-22").repeat).toBeNull();
  });
});

describe("what is sent", () => {
  it("no weekdays, never a count, monthlyOn only on a monthly rule (fails if the meal's body were reused)", () => {
    const weekly = R.addRequest(R.setRepeatUnit(start().values, "week"));
    expect(weekly.repeat).toEqual({ every: "week", interval: 1, until: "2027-01-20" });
    const monthly = R.addRequest(R.setRepeatNoEnd(R.setRepeatUnit(start().values, "month"), true));
    expect(monthly.repeat).toEqual({ every: "month", interval: 1, monthlyOn: "date" });
    const yearly = R.addRequest(R.setRepeatUnit(start().values, "year"));
    expect(yearly.repeat).toEqual({ every: "year", interval: 1 });
  });

  it("a one-off sends no repeat", () => {
    expect("repeat" in R.addRequest(start().values)).toBe(false);
  });
});

describe("the preview of a repeating event", () => {
  const preview = (repeat: unknown) => {
    const add = start();
    add.values = R.setRepeatUnit(add.values, "month");
    return R.renderAdd({ ...add, step: "preview", preview: { title: "Soccer practice", start: "2026-11-20T14:00:00-08:00", end: "2026-11-20T15:00:00-08:00", allDay: false, location: null, calendar: "Family", repeat } }, TZ, []);
  };

  it("names the rule, the library's first dates and its last", () => {
    const html = preview({ first: ["2026-11-20", "2026-12-20"], last: "2027-01-20", skipped: [] });
    expect(html).toContain("<dt>Repeats</dt><dd>Every month on the 20th, until Jan 20, 2027</dd>");
    expect(html).toContain("<dt>First</dt>");
    expect(html).toContain("<dt>Last</dt>");
    expect(html).toContain('data-add="commit"');
  });

  it("says No end when the library has no last date", () => {
    expect(preview({ first: ["2026-11-20"], last: null, skipped: [] })).toContain("<dt>Last</dt><dd>No end</dd>");
  });

  it("says what the library skips", () => {
    expect(preview({ first: ["2026-11-20"], last: null, skipped: ["2027-02"] })).toContain("No repeat in February 2027: that month has no such day.");
  });

  it("with no dates from the library there is no Add it (fail closed)", () => {
    const html = preview(undefined);
    expect(html).not.toContain('data-add="commit"');
    expect(html).toContain("Can&#39;t reach the calendar right now. Nothing was added.");
  });
});

describe("what a series skips, in words", () => {
  it.each([
    [[], ""],
    [["2027-04"], "No repeat in April 2027: that month has no such day."],
    [["2027-04", "2027-06"], "No repeat in April 2027 and June 2027: those months have no such day."],
    [["2027", "2029"], "No repeat in 2027 and 2029: no February 29."],
    [["junk", 5], ""],
  ])("%j", (list, words) => {
    expect(R.eventSkipsLine(list)).toBe(words);
  });
});

describe("a repeating event's sheet on the wall (library 1.32.0)", () => {
  const item = { id: "1", date: "2027-04-07", version: "v", title: "Practice", start: "2027-04-07T19:00:00-07:00", end: "2027-04-07T20:00:00-07:00", allDay: false, location: null, profiles: [], recurring: true, editable: true };
  const sheet = (it: object) => R.renderDay({ date: "2027-04-07", step: "event", items: [it], index: 0 }, TZ);

  it("names the series' days from the library's rule (fails if the sheet still said only Yes)", () => {
    const html = sheet({ ...item, repeat: { every: "week", interval: 1, weekdays: ["MO", "WE", "FR"], until: "2027-04-23" } });
    expect(html).toContain("<dt>Repeats</dt><dd>Every Monday, Wednesday and Friday, until Apr 23, 2027</dd>");
  });

  it("says Yes when there is no rule Mantel reads", () => {
    expect(sheet(item)).toContain("<dt>Repeats</dt><dd>Yes</dd>");
    expect(sheet({ ...item, repeat: { every: "other" } })).toContain("<dt>Repeats</dt><dd>Yes</dd>");
  });
});
