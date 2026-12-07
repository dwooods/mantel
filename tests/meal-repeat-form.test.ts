/**
 * The wall's repeat for adding a meal (library 1.28.0; David, 2026-11-20/21, changed 2026-11-24):
 * Skylight's units, an interval, weekdays for weeks, the date or nth weekday for months. The end: daily
 * and weekly need one (default 2 months after the first day, at most a year after it); monthly may
 * have none; yearly has none. The choices live on their own Repeats step; the form shows one line.
 * The preview shows the rule in words, the library's dates and the first-year skipped months.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TODAY = "2027-02-20";
const START = "2027-03-01"; // a Monday
const values = (over: Record<string, unknown> = {}) => ({ ...R.mealAddStart(START, TODAY).values, title: "Soup", ...over });

describe("choosing a repeat", () => {
  it("starts with no repeat, typing the name", () => {
    expect(R.mealAddStart(START, TODAY).values.repeat).toBeNull();
    expect(R.mealAddStart(START, TODAY).typing).toBe(true);
  });

  it("a unit sets sensible parts: weeks on the first day's weekday, months on its date, an end 2 months on, a year with none", () => {
    expect(R.setRepeatUnit(values(), "week").repeat).toEqual({ every: "week", interval: 1, weekdays: ["MO"], until: "2027-05-01" });
    expect(R.setRepeatUnit(values(), "month").repeat).toEqual({ every: "month", interval: 1, monthlyOn: "date", until: "2027-05-01" });
    expect(R.setRepeatUnit(values(), "day").repeat).toEqual({ every: "day", interval: 1, until: "2027-05-01" });
    expect(R.setRepeatUnit(values(), "year").repeat).toEqual({ every: "year", interval: 1, until: null });
    expect(R.setRepeatUnit(R.setRepeatUnit(values(), "week"), null).repeat).toBeNull();
  });

  it("the default end stays inside its month: Dec 31 + 2 months is Feb 28, and Feb 29 + a year is Feb 28", () => {
    const dec = { ...R.mealAddStart("2026-12-31", "2026-12-01").values, title: "Soup" };
    expect(R.setRepeatUnit(dec, "day").repeat.until).toBe("2027-02-28");
    const leap = { ...R.mealAddStart("2028-02-29", "2028-02-01").values, title: "Soup" };
    expect(R.setRepeatEnd(R.setRepeatUnit(leap, "day"), "2029-02-28").repeat.until).toBe("2029-02-28");
    expect(R.setRepeatEnd(R.setRepeatUnit(leap, "day"), "2029-03-01").repeat.until).toBe("2028-04-29");
  });

  it("changing the unit keeps the interval and the end, and drops parts the new unit does not have", () => {
    let v = R.setRepeatUnit(values(), "week");
    v = R.toggleRepeatDay(v, "WE");
    v = R.stepRepeatInterval(v, 1);
    v = R.setRepeatEnd(v, "2027-05-31");
    expect(R.setRepeatUnit(v, "month").repeat).toEqual({ every: "month", interval: 2, monthlyOn: "date", until: "2027-05-31" });
  });

  it("the interval stays from 1 to 99", () => {
    let v = R.setRepeatUnit(values(), "day");
    v = R.stepRepeatInterval(v, -1);
    expect(v.repeat.interval).toBe(1);
    for (let i = 0; i < 120; i++) v = R.stepRepeatInterval(v, 1);
    expect(v.repeat.interval).toBe(99);
  });

  it("weekdays toggle in Sunday-first order; the first day's weekday stays on", () => {
    let v = R.setRepeatUnit(values(), "week");
    v = R.toggleRepeatDay(v, "FR");
    v = R.toggleRepeatDay(v, "WE");
    expect(v.repeat.weekdays).toEqual(["MO", "WE", "FR"]);
    v = R.toggleRepeatDay(v, "WE");
    expect(v.repeat.weekdays).toEqual(["MO", "FR"]);
    expect(R.toggleRepeatDay(v, "MO").repeat.weekdays).toEqual(["MO", "FR"]);
    expect(R.toggleRepeatDay(v, "XX").repeat.weekdays).toEqual(["MO", "FR"]);
  });

  it("a month repeats on the date or on the nth weekday", () => {
    const v = R.setRepeatUnit(values(), "month");
    expect(R.setRepeatMonthlyOn(v, "weekday").repeat.monthlyOn).toBe("weekday");
    expect(R.setRepeatMonthlyOn(v, "other").repeat.monthlyOn).toBe("date");
  });

  it("the end is after the first day and at most a year after it", () => {
    const v = R.setRepeatUnit(values(), "week");
    expect(R.setRepeatEnd(v, "2028-03-01").repeat.until).toBe("2028-03-01");
    expect(R.setRepeatEnd(v, "2028-03-02").repeat.until).toBe("2027-05-01");
    expect(R.setRepeatEnd(v, START).repeat.until).toBe("2027-05-01");
    expect(R.setRepeatEnd(v, "soon").repeat.until).toBe("2027-05-01");
  });

  it("a monthly repeat may have no end, and gets the default end back; other units cannot drop theirs", () => {
    const m = R.setRepeatNoEnd(R.setRepeatUnit(values(), "month"), true);
    expect(m.repeat.until).toBeNull();
    expect(R.setRepeatNoEnd(m, false).repeat.until).toBe("2027-05-01");
    expect(R.setRepeatNoEnd(R.setRepeatUnit(values(), "week"), true).repeat.until).toBe("2027-05-01");
    expect(R.setRepeatNoEnd(R.setRepeatUnit(values(), "day"), true).repeat.until).toBe("2027-05-01");
    // A monthly rule with no end stays so when the first day moves; switching to weekly brings an end.
    const moved = R.stepMealDay({ ...R.mealAddStart(START, TODAY), values: m }, 1);
    expect(moved.values.repeat.until).toBeNull();
    expect(R.setRepeatUnit(m, "week").repeat.until).toBe("2027-05-01");
  });

  it("a yearly repeat has no end, and leaving it starts with the default end", () => {
    const y = R.setRepeatUnit(values(), "year");
    expect(R.setRepeatEnd(y, "2027-06-01").repeat.until).toBeNull();
    expect(R.setRepeatUnit(y, "month").repeat.until).toBe("2027-05-01");
    expect(R.setRepeatUnit(y, "day").repeat.until).toBe("2027-05-01");
  });

  it("moving the first day keeps the rule valid: its weekday joins the days, and an end it reaches moves on", () => {
    let add = { ...R.mealAddStart(START, TODAY), values: R.setRepeatEnd(R.setRepeatUnit(values(), "week"), "2027-03-02") };
    add = R.stepMealDay(add, 1); // Tuesday, Mar 2: the old end is no longer after it
    expect(add.values.date).toBe("2027-03-02");
    expect(add.values.repeat.weekdays).toEqual(["MO", "TU"]);
    expect(add.values.repeat.until).toBe("2027-05-02");
    let far = { ...R.mealAddStart(START, TODAY), values: R.setRepeatEnd(R.setRepeatUnit(values(), "day"), "2028-03-01") };
    far = R.stepMealDay(far, -1); // Feb 28: Mar 1 2028 is now more than a year after it
    expect(far.values.repeat.until).toBe("2028-02-28");
  });
});

describe("the end date picker", () => {
  const tappable = (html: string, ymd: string) => new RegExp(`data-meal-until="${ymd}"(?![^>]*disabled)`).test(html);
  it("offers only days after the first day, up to a year after it", () => {
    const v = R.setRepeatUnit(values(), "week");
    const mar = R.repeatEndPicker(v, "2027-03");
    expect(tappable(mar, "2027-03-01")).toBe(false);
    expect(tappable(mar, "2027-03-02")).toBe(true);
    const next = R.repeatEndPicker(v, "2028-03");
    expect(tappable(next, "2028-03-01")).toBe(true);
    expect(tappable(next, "2028-03-02")).toBe(false);
    expect(R.repeatEndPicker(v, "2027-05")).toMatch(/class="cal-day on"[^>]*data-meal-until="2027-05-01"/);
  });
  it("its month arrows stop at the first day's month and the month a year on", () => {
    const v = R.setRepeatUnit(values(), "week");
    expect(R.repeatEndPicker(v, "2027-03")).toMatch(/data-meal-until-month="-1"[^>]*disabled/);
    expect(R.repeatEndPicker(v, "2027-04")).not.toMatch(/data-meal-until-month="-1"[^>]*disabled/);
    expect(R.repeatEndPicker(v, "2028-03")).toMatch(/data-meal-until-month="1"[^>]*disabled/);
  });
});

describe("what the page sends", () => {
  it("the rule exactly as chosen, or no repeat key at all", () => {
    const one = R.mealAddRequest({ values: values() });
    expect(one).toEqual({ ok: true, body: { title: "Soup", date: START, category: "Dinner" } });
    const v = R.toggleRepeatDay(R.setRepeatUnit(values(), "week"), "WE");
    expect(R.mealAddRequest({ values: v })).toEqual({ ok: true, body: { title: "Soup", date: START, category: "Dinner", repeat: { every: "week", interval: 1, weekdays: ["MO", "WE"], until: "2027-05-01" } } });
  });
  it("no until key for a monthly repeat with no end, or a yearly one", () => {
    const m = R.setRepeatNoEnd(R.setRepeatUnit(values(), "month"), true);
    expect(R.mealAddRequest({ values: m }).body.repeat).toEqual({ every: "month", interval: 1, monthlyOn: "date" });
    expect(R.mealAddRequest({ values: R.setRepeatUnit(values(), "year") }).body.repeat).toEqual({ every: "year", interval: 1 });
  });
});

describe("a rule in words", () => {
  it.each([
    [{ every: "day", interval: 1, until: null }, "Every day"],
    [{ every: "day", interval: 3, until: "2027-03-31" }, "Every 3 days, until Mar 31, 2027"],
    [{ every: "week", interval: 1, weekdays: ["MO"], until: null }, "Every Monday"],
    [{ every: "week", interval: 1, weekdays: ["MO", "WE"], until: null }, "Every Monday and Wednesday"],
    [{ every: "week", interval: 2, weekdays: ["MO", "WE", "FR"], until: "2027-05-31" }, "Every 2 weeks on Monday, Wednesday and Friday, until May 31, 2027"],
    // Four days or more read short, so the one-line Repeats box keeps its height.
    [{ every: "week", interval: 2, weekdays: ["SU", "MO", "TU", "WE", "TH", "FR", "SA"], until: "2027-09-29" }, "Every 2 weeks on Sun\u2013Sat, until Sep 29, 2027"],
    [{ every: "week", interval: 1, weekdays: ["MO", "TU", "WE", "TH", "FR"], until: null }, "Every Mon\u2013Fri"],
    [{ every: "week", interval: 1, weekdays: ["SU", "MO", "TU", "TH"], until: null }, "Every Sun\u2013Tue and Thu"],
    [{ every: "week", interval: 1, weekdays: ["SU", "TU", "TH", "SA"], until: null }, "Every Sun, Tue, Thu and Sat"],
    [{ every: "week", interval: 1, weekdays: ["MO", "TU"], until: null }, "Every Monday and Tuesday"],
    [{ every: "month", interval: 1, monthlyOn: "date", until: null }, "Every month on the 1st"],
    [{ every: "month", interval: 2, monthlyOn: "weekday", until: null }, "Every 2 months on the first Monday"],
    [{ every: "year", interval: 1, until: null }, "Every year on March 1"],
    [{ every: "other" }, "Repeats"],
  ])("%j reads as %s", (rule, text) => {
    expect(R.describeRepeat(rule, START)).toBe(text);
  });
  it("ordinals and nth weekdays from the first day", () => {
    expect(R.describeRepeat({ every: "month", interval: 1, monthlyOn: "date", until: null }, "2027-01-22")).toBe("Every month on the 22nd");
    expect(R.describeRepeat({ every: "month", interval: 1, monthlyOn: "date", until: null }, "2027-01-13")).toBe("Every month on the 13th");
    expect(R.describeRepeat({ every: "month", interval: 1, monthlyOn: "weekday", until: null }, "2026-12-31")).toBe("Every month on the fifth Thursday");
    // Day 7 is still the first of its weekday; day 14 the second (the boundary floor() would get wrong).
    expect(R.describeRepeat({ every: "month", interval: 1, monthlyOn: "weekday", until: null }, "2027-01-07")).toBe("Every month on the first Thursday");
    expect(R.describeRepeat({ every: "month", interval: 1, monthlyOn: "weekday", until: null }, "2027-01-14")).toBe("Every month on the second Thursday");
  });
});

describe("the skipped months, as the first year only", () => {
  it("names the months from the numbers, and says it is the first year", () => {
    expect(R.skipsLine([{ code: "skips_months", months: [2, 4, 6, 9, 11] }])).toBe("In the first year, no meal in February, April, June, September and November.");
    expect(R.skipsLine([{ code: "skips_months", months: [2] }])).toBe("In the first year, no meal in February.");
    expect(R.skipsLine([])).toBe("");
    expect(R.skipsLine([{ code: "skips_months", months: [] }])).toBe("");
  });
});

describe("the add preview with a repeat", () => {
  const meal = {
    step: "add-preview", busy: false, error: null,
    preview: {
      title: "Soup", date: START, category: "Dinner", profiles: [],
      repeat: { every: "month", interval: 1, monthlyOn: "date", until: "2027-12-01" },
      occurrences: { first: ["2027-03-01", "2027-04-01", "2027-05-01", "2027-06-01", "2027-07-01"], last: "2027-12-01" },
      notices: [{ code: "skips_months", months: [2] }],
    },
  };
  it("shows the rule, the first dates, the last date, and the skipped months before Add it", () => {
    const html = R.renderMealSheet(meal);
    expect(html).toContain("Every month on the 1st, until Dec 1, 2027");
    expect(html).toContain("Mon, Mar 1");
    expect(html).toContain("Thu, Jul 1");
    expect(html).toContain("Wed, Dec 1, 2027");
    const skip = html.indexOf("In the first year, no meal in February.");
    expect(skip).toBeGreaterThan(-1);
    expect(skip).toBeLessThan(html.indexOf('data-meal-act="add-commit"'));
  });
  it("shows at most the library's first five dates, even if handed more", () => {
    const six = { ...meal.preview.occurrences, first: [...meal.preview.occurrences.first, "2027-08-01"] };
    expect(R.renderMealSheet({ ...meal, preview: { ...meal.preview, occurrences: six } })).not.toContain("Sun, Aug 1");
  });
  it("a one-off says nothing about repeating", () => {
    const html = R.renderMealSheet({ ...meal, preview: { ...meal.preview, repeat: null, occurrences: null, notices: [] } });
    expect(html).not.toMatch(/Repeats|first year/);
  });
});

describe("the meal sheet", () => {
  const base = { dates: [START], title: "Soup", category: "Dinner", recurring: true, description: null, note: null, profiles: [] };
  const sheet = (item: Record<string, unknown>) => R.renderMealSheet({ date: START, items: [item], index: 0, step: "view", live: "none" });
  it("shows a rule in words, 'Repeats' for one Mantel cannot describe, and nothing for a one-off", () => {
    expect(sheet({ ...base, repeat: { every: "week", interval: 2, weekdays: ["MO", "WE"], until: "2027-05-31" } })).toContain("Every 2 weeks on Monday and Wednesday, until May 31, 2027");
    expect(sheet({ ...base, repeat: { every: "other" } })).toMatch(/>Repeats</);
    expect(sheet({ ...base, recurring: false, repeat: null })).not.toContain("Repeats");
  });
});

describe("the form and its Repeats step", () => {
  const add = (v: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    R.renderMealSheet({ step: "add", add: { values: v, shift: false, today: TODAY, typing: false, ...over }, busy: false, error: null }, ["Alex"]);
  const step = (v: Record<string, unknown>, over: Record<string, unknown> = {}) => add(v, { repeatOpen: true, ...over });
  it("the form shows the repeat as one line only, keyboard up or down, and no repeat choices", () => {
    const v = R.toggleRepeatDay(R.setRepeatUnit(values(), "week"), "WE");
    for (const typing of [true, false]) {
      const html = add(v, { typing });
      expect(html).toMatch(/data-meal-repeat-open[^>]*>[\s\S]*Every Monday and Wednesday, until May 1, 2027/);
      expect(html).not.toMatch(/data-meal-repeat="|data-meal-interval-step|data-meal-repeat-day|data-meal-until-open/);
      expect(html).toContain('data-meal-act="add-preview"');
    }
    expect(add(values())).toMatch(/data-meal-repeat-open[^>]*>[\s\S]*Doesn&#39;t repeat/);
  });
  it("the step opens with Off chosen and nothing else when there is no repeat, with Back and no keyboard", () => {
    const html = step(values(), { typing: true });
    expect(html).toContain("<h2>Repeats</h2>");
    expect(html).toContain("data-meal-repeat-close");
    expect(html).toMatch(/data-meal-repeat="none" aria-pressed="true">Off/);
    expect(html).toMatch(/data-meal-repeat="on" aria-pressed="false">On/);
    expect(html).not.toMatch(/data-meal-interval-step|data-key=|data-meal-kind|add-preview/);
  });
  it("a weekly repeat on the step shows Every, the units, the days with the first fixed on, and the end", () => {
    const html = step(R.toggleRepeatDay(R.setRepeatUnit(values(), "week"), "WE"));
    expect(html).toMatch(/data-meal-repeat="on" aria-pressed="true"/);
    for (const u of ["day", "week", "month", "year"]) expect(html).toContain(`data-meal-repeat="${u}"`);
    expect(html).toMatch(/data-meal-repeat="week" aria-pressed="true"/);
    expect(html).toContain('data-meal-interval="1"');
    expect(html).toMatch(/data-meal-repeat-day="MO" aria-pressed="true" disabled/);
    expect(html).toMatch(/data-meal-repeat-day="WE" aria-pressed="true"/);
    expect(html).toMatch(/data-meal-until-open[^>]*>Sat, May 1, 2027/);
    expect(html).not.toContain("data-meal-no-end");
    expect(html).toContain("Every Monday and Wednesday, until May 1, 2027");
  });
  it("a monthly repeat offers the date or the nth weekday, and No end", () => {
    const m = R.setRepeatUnit(values(), "month");
    const html = step(m);
    expect(html).toMatch(/data-meal-monthly="date" aria-pressed="true">On the 1st</);
    expect(html).toMatch(/data-meal-monthly="weekday" aria-pressed="false">On the first Monday</);
    expect(html).toMatch(/data-meal-no-end aria-pressed="false">No end/);
    const open = step(R.setRepeatNoEnd(m, true));
    expect(open).toMatch(/data-meal-no-end aria-pressed="true">No end/);
    expect(open).toMatch(/data-meal-until-open aria-pressed="false">Pick an end date/);
    expect(open).toContain("Every month on the 1st</p>");
  });
  it("a yearly repeat says it has no end and offers no end date", () => {
    const html = step(R.setRepeatUnit(values(), "year"));
    expect(html).toContain("No end: every year on March 1.");
    expect(html).not.toMatch(/data-meal-until-open|data-meal-no-end/);
  });
  it("the end date opens as its own step inside Repeats, with a way back", () => {
    const html = step(R.setRepeatUnit(values(), "week"), { untilMonth: "2027-05" });
    expect(html).toContain("Repeats until");
    expect(html).toMatch(/class="cal-day on"[^>]*data-meal-until="2027-05-01"/);
    expect(html).toContain("data-meal-until-close");
    expect(html).not.toMatch(/data-meal-kind|data-meal-person|data-key=|add-preview|data-meal-repeat-close/);
    // Outside the Repeats step an end-date month left open shows the form, not the calendar.
    expect(add(R.setRepeatUnit(values(), "week"), { untilMonth: "2027-05" })).toContain('data-meal-act="add-preview"');
  });
});

// The add form must fit the wall's 1080-p screen at Large text with the keyboard up (2026-11-22: it was
// 126 px over, so Preview sat below the screen). The layout is checked in Chrome by
// scripts/sheet-fit.mjs; these pin the rows that make it fit, since the tests cannot lay out.
describe("the add form's rows, so it fits at Large text", () => {
  const sheet = (typing: boolean) =>
    R.renderMealSheet({ step: "add", add: { values: R.setRepeatUnit(values(), "week"), shift: false, today: TODAY, typing }, busy: false, error: null }, ["Alex", "Sam"]);
  /** Each <div class="add-row">…</div> in the markup, whole (nested divs counted). */
  const rows = (html: string) => {
    const out: string[] = [];
    const start = /<div class="add-row[ "]/g;
    for (let m = start.exec(html); m; m = start.exec(html)) {
      const at = m.index;
      const tag = /<div\b|<\/div>/g;
      tag.lastIndex = at;
      let depth = 0;
      for (let m = tag.exec(html); m; m = tag.exec(html)) {
        depth += m[0] === "</div>" ? -1 : 1;
        if (depth === 0) { out.push(html.slice(at, tag.lastIndex)); break; }
      }
    }
    return out;
  };
  const together = (html: string, a: string, b: string) => rows(html).some((r) => r.includes(a) && r.includes(b));
  it("Day and Kind share one row, typing or not", () => {
    for (const typing of [true, false]) expect(together(sheet(typing), "data-meal-day=", "data-meal-kind=")).toBe(true);
  });
  it("Meal and the one-line Repeats share one row, typing or not, so nothing moves when the keyboard goes", () => {
    for (const typing of [true, false]) expect(together(sheet(typing), 'data-meal-field="title"', "data-meal-repeat-open")).toBe(true);
  });
});
