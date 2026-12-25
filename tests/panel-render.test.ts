/**
 * The panel's pure renderer. No DOM: the functions return HTML strings. The property that
 * matters most is that family-typed text can never become markup or a style.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const ev = (over: object = {}) => ({
  title: "Soccer", start: "2026-11-11T18:30:00-08:00", end: "2026-11-11T19:30:00-08:00", allDay: false,
  location: null, profiles: ["Alex"], labels: [], recurring: false, seriesId: null, source: "skylight", editable: false, ...over,
});
const week = (events: object[] = [ev()], meals: object[] = []) => ({
  generatedAt: "2026-11-11T20:00:00.000Z", timezone: TZ, today: "2026-11-11",
  range: { from: "2026-11-08", to: "2026-11-21" }, sources: { skylight: "ok", google: "ok" },
  profiles: { status: "ok", items: [{ label: "Alex", color: "#3B82F6" }, { label: "Sam", color: null }] },
  events: { status: "ok", items: events }, meals: { status: "ok", items: meals },
});
const NOON = Date.parse("2026-11-11T12:00:00-08:00");
const HOSTILE = `<img src=x onerror=alert(1)>"'\`&`;

describe("untrusted text", () => {
  it("never reaches the page as markup, in any view", () => {
    const data = week(
      [ev({ title: HOSTILE, location: HOSTILE }), ev({ title: HOSTILE, start: "2026-11-18T10:00:00-08:00", end: "2026-11-18T11:00:00-08:00" })],
      [{ dates: ["2026-11-11"], title: HOSTILE, category: "Dinner", recurring: false }, { dates: ["2026-11-12"], title: "x", category: HOSTILE, recurring: false }],
    );
    const all = [
      R.renderCalendar(data, DEFAULTS, NOON), R.renderCalendar(data, DEFAULTS, NOON, true),
      R.renderMeals(data, DEFAULTS), R.renderUpcoming(data, NOON),
    ].join("");
    expect(all).not.toContain("<img");
    expect(all).not.toMatch(/onerror=alert\(1\)>/);
    expect(all).toContain("&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&#96;&amp;");
  });

  it("escapes the characters that end text, attributes and template strings", () => {
    expect(R.esc(`<>&"'\``)).toBe("&lt;&gt;&amp;&quot;&#39;&#96;");
    expect(R.esc(null)).toBe("");
    expect(R.esc(5)).toBe("5");
  });

  it("uses a colour only when it is six-digit hex, whatever the profile says", () => {
    for (const bad of ["red", "#fff", "#3b82f6;background:url(//x)", "url(x)", "#3b82f6 ", 7, null, undefined]) {
      const data = week();
      data.profiles.items[0].color = bad as never;
      const html = R.renderCalendar(data, DEFAULTS, NOON);
      expect(html).not.toContain("url(");
      expect(html).not.toContain("background");
      expect(html).toContain('style="--c:#8a8f98;--t:#1d2129"');
      expect(html).toContain('style="--bg:color-mix(in srgb, #8a8f98 62%, #fff)"');
    }
    expect(R.safeColor("#3B82F6")).toBe("#3b82f6");
  });

  it("draws an event in its first known person's colour, and Mantel's own calendar in a fixed one", () => {
    const profiles = week().profiles.items;
    expect(R.colorFor(ev(), profiles)).toBe("#3b82f6");
    expect(R.colorFor(ev({ profiles: ["Sam", "Alex"] }), profiles)).toBe("#3b82f6");
    expect(R.colorFor(ev({ profiles: [], source: "google", editable: true }), profiles)).toBe(R.MANTEL_COLOR);
    expect(R.colorFor(ev({ profiles: [], source: "feed" }), profiles)).toBe("#8a8f98");
    expect(R.colorFor(ev({ profiles: ["Nobody"] }), profiles)).toBe("#8a8f98");
  });

  it("never puts settings values it did not expect into the settings page", () => {
    const html = R.renderSettings(DEFAULTS, { week: { state: "<b>", fetchedAt: "x" }, photos: "<i>", persistent: true }, "general");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<i>");
  });
});

describe("which days are shown", () => {
  it("starts the week on Sunday or Monday as set", () => {
    expect(R.weekDays("2026-11-11", "sunday")).toEqual(["2026-11-08", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14"]);
    expect(R.weekDays("2026-11-11", "monday")[0]).toBe("2026-11-09");
    expect(R.weekDays("2026-11-15", "sunday")[0]).toBe("2026-11-15");
    expect(R.weekDays("2026-11-15", "monday")[0]).toBe("2026-11-09");
    expect(R.weekDays("2026-11-11", "sunday", 1)[0]).toBe("2026-11-15");
  });
  it("crosses month, year and clock-change boundaries by the calendar", () => {
    expect(R.addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(R.addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(R.addDays("2026-11-01", 1)).toBe("2026-11-02"); // the day US clocks go back
    expect(R.weekDays("2026-03-08", "sunday")).toHaveLength(7); // the day US clocks go forward
    expect(new Set(R.weekDays("2026-03-08", "sunday")).size).toBe(7);
  });
  it("marks today and shows each date once", () => {
    const html = R.renderCalendar(week(), DEFAULTS, NOON);
    expect(html.match(/class="day day-today"/g)).toHaveLength(1);
    expect(html.match(/<button type="button" class="day(?! day-other)[^"]*" data-day="\d{4}-\d{2}-\d{2}"/g)).toHaveLength(7);
    expect(html).toContain("Next week");
  });
});

describe("which events land on a day", () => {
  it("puts a timed event on the household's date, not UTC's", () => {
    // 11 PM Pacific on the 11th is the 12th in UTC.
    const late = ev({ start: "2026-11-12T07:00:00Z", end: "2026-11-12T08:00:00Z" });
    expect(R.eventsOn([late], "2026-11-11", TZ)).toHaveLength(1);
    expect(R.eventsOn([late], "2026-11-12", TZ)).toHaveLength(0);
    expect(R.timeLabel(late.start, TZ)).toBe("11p");
  });
  it("treats an all-day event's end as the day after its last day", () => {
    const one = ev({ allDay: true, start: "2026-11-12T00:00:00-08:00", end: "2026-11-13T00:00:00-08:00" });
    expect(R.eventsOn([one], "2026-11-12", TZ)).toHaveLength(1);
    expect(R.eventsOn([one], "2026-11-13", TZ)).toHaveLength(0);
    const three = ev({ allDay: true, start: "2026-11-12T00:00:00-08:00", end: "2026-11-15T00:00:00-08:00" });
    expect(["2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15"].map((d) => R.eventsOn([three], d, TZ).length)).toEqual([0, 1, 1, 1, 0]);
    const noEnd = ev({ allDay: true, start: "2026-11-12T00:00:00-08:00", end: null });
    expect(R.eventsOn([noEnd], "2026-11-12", TZ)).toHaveLength(1);
  });
  it("lists all-day first, then by time, and keeps two events that share a title", () => {
    const list = R.eventsOn(
      [ev({ title: "B", start: "2026-11-11T15:00:00-08:00" }), ev({ title: "A", start: "2026-11-11T09:00:00-08:00" }),
        ev({ title: "A", start: "2026-11-11T09:00:00-08:00" }), ev({ title: "All", allDay: true, start: "2026-11-11T00:00:00-08:00", end: "2026-11-12T00:00:00-08:00" })],
      "2026-11-11", TZ,
    );
    expect(list.map((e: { title: string }) => e.title)).toEqual(["All", "A", "A", "B"]);
  });
  it("skips an event whose start cannot be read instead of failing", () => {
    expect(R.eventsOn([ev({ start: "soon" }), ev({ start: null }), ev()], "2026-11-11", TZ)).toHaveLength(1);
    expect(R.timeLabel("soon", TZ)).toBe("");
  });
  it("writes times the short way", () => {
    expect(R.timeLabel("2026-11-11T18:30:00-08:00", TZ)).toBe("6:30p");
    expect(R.timeLabel("2026-11-11T09:00:00-08:00", TZ)).toBe("9a");
    expect(R.timeLabel("2026-11-11T12:00:00-08:00", TZ)).toBe("12p");
    expect(R.timeLabel("2026-11-11T00:05:00-08:00", TZ)).toBe("12:05a");
  });
  it("draws every event of a full day at every text size: the page measures and fits it, not a row count (UI review F1)", () => {
    // Before 2026-12-02 another day was cut to 5 rows at Medium ("+10 more") however much room it had.
    const many = Array.from({ length: 14 }, (_v, i) => ev({ title: `E${i}`, start: `2026-11-12T${String(8 + i).padStart(2, "0")}:00:00-08:00`, end: null }));
    for (const textSize of ["small", "medium", "large"]) {
      const html = R.renderCalendar(week(many), { ...DEFAULTS, textSize }, NOON);
      const day = /data-day="2026-11-12"[\s\S]*?<\/button>/.exec(html)![0];
      expect(day.match(/class="ev[ "]/g)).toHaveLength(14);
      expect(day).not.toContain("ev-more");
    }
  });
  it("on a full today, hides what is over before what is still to come, and counts it as earlier", () => {
    const mk = (h: number) => ev({ title: `E${h}`, start: `2026-11-11T${String(h).padStart(2, "0")}:00:00-08:00`, end: `2026-11-11T${String(h).padStart(2, "0")}:30:00-08:00` });
    const day = Array.from({ length: 14 }, (_v, i) => mk(7 + i)); // 7:00 to 20:00; five are over by noon
    const today = R.fitEvents(day, 11, true, NOON);
    expect(today.shown.map((e: { title: string }) => e.title)).toEqual(["E11", "E12", "E13", "E14", "E15", "E16", "E17", "E18", "E19", "E20"]);
    // The four dropped are over: "earlier", not "more" (rubric tracker row 4).
    expect(today.earlier).toBe(4);
    expect(today.more).toBe(0);
    // Another day keeps the earliest, and a day that fits is left alone.
    const other = R.fitEvents(day, 11, false, NOON);
    expect(other.shown[0].title).toBe("E7");
    expect(other.earlier).toBe(0);
    expect(R.fitEvents(day.slice(0, 5), 11, true, NOON)).toEqual({ shown: day.slice(0, 5), more: 0, earlier: 0 });
    // With only two over, both go (earlier) and the rest is cut from the end (more).
    const late = R.fitEvents(day, 11, true, Date.parse("2026-11-11T09:00:00-08:00"));
    expect(late.shown[0].title).toBe("E9");
    expect(late.shown).toHaveLength(10);
    expect(late.earlier).toBe(2);
    expect(late.more).toBe(2);
  });
  it("one note says what is hidden: earlier at the top, more at the bottom, both at the bottom", () => {
    expect(R.hiddenNote(0, 0)).toBeNull();
    expect(R.hiddenNote(0, 3)).toEqual({ top: false, text: "+3 more" });
    expect(R.hiddenNote(2, 0)).toEqual({ top: true, text: "+2 earlier" });
    expect(R.hiddenNote(1, 3)).toEqual({ top: false, text: "+1 earlier \u00b7 +3 more" });
  });
  it("today is not cut by a row count, so the page can use the room and hide what is over first", () => {
    const mk = (h: number) => ev({ title: `T${h}`, start: `2026-11-11T${String(h).padStart(2, "0")}:00:00-08:00`, end: `2026-11-11T${String(h).padStart(2, "0")}:30:00-08:00` });
    const html = R.renderCalendar(week(Array.from({ length: 9 }, (_v, i) => mk(8 + i))), DEFAULTS, NOON);
    const today = /class="day day-today[\s\S]*?<\/button>/.exec(html)![0];
    expect(today.match(/class="ev[ "]/g)).toHaveLength(9);
    expect(today).not.toContain("ev-more");
    // What is over carries data-over, so the page knows what to hide first; nothing else does.
    expect(today.match(/data-over="1"/g)).toHaveLength(4);
    // An event over on another day carries no mark.
    const yesterday = R.renderCalendar(week([ev({ title: "Old", start: "2026-11-10T08:00:00-08:00", end: "2026-11-10T09:00:00-08:00" })]), DEFAULTS, NOON);
    expect(yesterday).toContain(">Old<");
    expect(yesterday).not.toContain("data-over");
  });
  it("measured: today hides what is over first, earliest first, then cuts from the end, with one note row", () => {
    // Four cards: two over (small, 20), two to come (40). Note row 10.
    const over = [true, true, false, false];
    const h = [20, 20, 40, 40];
    // Everything fits: nothing hidden.
    expect(R.todayCardsThatFit(h, over, 120, 10)).toEqual({ kept: [true, true, true, true], compact: [false, false, false, false], earlier: 0, more: 0 });
    // A little short: the earliest over goes first, and the note takes a row.
    expect(R.todayCardsThatFit(h, over, 115, 10)).toEqual({ kept: [false, true, true, true], compact: [false, false, false, false], earlier: 1, more: 0 });
    expect(R.todayCardsThatFit(h, over, 100, 10)).toEqual({ kept: [false, false, true, true], compact: [false, false, false, false], earlier: 2, more: 0 });
    // Much shorter: both over go, then the last to come.
    expect(R.todayCardsThatFit(h, over, 55, 10)).toEqual({ kept: [false, false, true, false], compact: [false, false, false, false], earlier: 2, more: 1 });
    // Counts the drawing already hid are kept, and a note row is already owed.
    expect(R.todayCardsThatFit([40, 40], [false, false], 50, 10, { earlier: 3, more: 0 })).toEqual({ kept: [true, false], compact: [false, false], earlier: 3, more: 1 });
  });
  it("measured, a busy morning: after what is over, later events become one-line rows before any is hidden (UI review F1)", () => {
    // One over (a one-line past row, 20), six to come: full cards 40, one-line rows 20. Note row 10.
    const over = [true, false, false, false, false, false, false];
    const h = [20, 40, 40, 40, 40, 40, 40];
    const c = [20, 20, 20, 20, 20, 20, 20];
    // Room for everything as full cards: nothing changes.
    expect(R.todayCardsThatFit(h, over, 260, 10, undefined, c)).toEqual({ kept: h.map(() => true), compact: h.map(() => false), earlier: 0, more: 0 });
    // A little short: the swim that is over goes first, before anything to come is made smaller.
    expect(R.todayCardsThatFit(h, over, 250, 10, undefined, c)).toEqual({ kept: [false, true, true, true, true, true, true], compact: h.map(() => false), earlier: 1, more: 0 });
    // Shorter: the latest events become one-line rows, latest first, and every event still shows.
    expect(R.todayCardsThatFit(h, over, 210, 10, undefined, c)).toEqual({
      kept: [false, true, true, true, true, true, true], compact: [false, false, false, false, false, true, true], earlier: 1, more: 0,
    });
    // Shorter still: every later one is a row, but the next one stays a full card under the now line.
    expect(R.todayCardsThatFit(h, over, 150, 10, undefined, c)).toEqual({
      kept: [false, true, true, true, true, true, true], compact: [false, false, true, true, true, true, true], earlier: 1, more: 0,
    });
    // Only then is anything to come hidden, from the end, as rows, and counted as "more".
    expect(R.todayCardsThatFit(h, over, 110, 10, undefined, c)).toEqual({
      kept: [false, true, true, true, true, false, false], compact: [false, false, true, true, true, false, false], earlier: 1, more: 2,
    });
  });
  it("dims what is over when asked to, and not otherwise", () => {
    const data = week([ev({ title: "Done", start: "2026-11-11T08:00:00-08:00", end: "2026-11-11T09:00:00-08:00" }), ev({ title: "Later" })]);
    const on = R.renderCalendar(data, DEFAULTS, NOON);
    expect(on.match(/ev-past/g)).toHaveLength(1);
    expect(on).toMatch(/class="ev ev-past" data-ev="\d+" data-over="1" style="--bg:color-mix\(in srgb, #3b82f6 62%, #fff\)"><span class="ev-title">Done<\/span>/);
    const off = R.renderCalendar(data, { ...DEFAULTS, calendar: { ...DEFAULTS.calendar, dimPast: false } }, NOON);
    expect(off).not.toContain("ev-past");
    expect(off).not.toContain("day-past");
  });
});

describe("event cards", () => {
  const profiles = [{ label: "Alex", color: "#3B82F6" }, { label: "Sam", color: "#e67e22" }, { label: "Pat", color: null }];
  it("fills a card with its first person's colour, and gives the next colour an edge, never a split", () => {
    expect(R.fillFor(ev(), profiles)).toBe("color-mix(in srgb, #3b82f6 62%, #fff)");
    expect(R.fillFor(ev({ profiles: ["Sam", "Alex"] }), profiles)).toBe("color-mix(in srgb, #e67e22 62%, #fff)");
    expect(R.edgeFor(ev({ profiles: ["Sam", "Alex"] }), profiles)).toBe("#3b82f6");
    expect(R.edgeFor(ev(), profiles)).toBeNull();
    // Two people with the same colour, or one with none, are not a split.
    expect(R.fillFor(ev({ profiles: ["Alex", "Alex"] }), profiles)).toBe("color-mix(in srgb, #3b82f6 62%, #fff)");
    expect(R.fillFor(ev({ profiles: ["Alex", "Pat"] }), profiles)).toBe("color-mix(in srgb, #3b82f6 62%, #fff)");
    expect(R.fillFor(ev({ profiles: [], source: "google", editable: true }), profiles)).toBe(`color-mix(in srgb, ${R.MANTEL_COLOR} 62%, #fff)`);
  });
  it("never lets a profile's colour text into the fill unless it is hex", () => {
    const bad = [{ label: "Alex", color: "red;background:url(//x)" }, { label: "Sam", color: "#e67e22) , url(//x" }];
    const fill = R.fillFor(ev({ profiles: ["Alex", "Sam"] }), bad);
    expect(fill).toBe("color-mix(in srgb, #8a8f98 62%, #fff)");
  });
  it("shows each person's initial in their colour, escaped, four at most", () => {
    expect(R.peopleOn(ev({ profiles: ["Sam", "Alex", "Pat"] }), profiles)).toEqual([
      { initial: "S", color: "#e67e22", ink: "#1d2129" }, { initial: "A", color: "#3b82f6", ink: "#1d2129" }, { initial: "P", color: "#8a8f98", ink: "#1d2129" },
    ]);
    expect(R.peopleOn(ev({ profiles: ["a", "b", "c", "d", "e"] }), profiles)).toHaveLength(4);
    // A tag that is not a person (a feed's calendar name) gets a badge but no colour, and does not split the card.
    const tagged = ev({ profiles: ["Alex"], labels: ["Team schedule"] });
    expect(R.peopleOn(tagged, profiles)).toEqual([{ initial: "A", color: "#3b82f6", ink: "#1d2129" }, { initial: "T", color: "#8a8f98", ink: "#1d2129" }]);
    expect(R.fillFor(tagged, profiles)).toBe("color-mix(in srgb, #3b82f6 62%, #fff)");
    const html = R.renderCalendar(week([ev({ profiles: ["<b>", "Alex"] })]), DEFAULTS, NOON);
    expect(html).toContain('<i style="--c:#8a8f98;--t:#1d2129">&lt;</i><i style="--c:#3b82f6;--t:#1d2129">A</i>');
  });
  it("writes the time range the short way", () => {
    const t = (start: string, end: string | null) => R.timeRange({ start: `2026-11-11T${start}:00-08:00`, end: end && `2026-11-11T${end}:00-08:00` }, TZ);
    expect(t("15:15", "16:15")).toBe("3:15 \u2013 4:15 PM");
    expect(t("18:30", "20:00")).toBe("6:30 \u2013 8 PM");
    expect(t("11:00", "13:00")).toBe("11 AM \u2013 1 PM");
    expect(t("18:00", null)).toBe("6 PM");
    expect(t("18:00", "18:00")).toBe("6 PM");
    expect(R.timeRange({ start: "soon", end: null }, TZ)).toBe("");
  });
  it("orders a day as all-day strips, then timed events, then the meals line at the bottom, and counts its events", () => {
    const data = week(
      [ev({ title: "Timed" }), ev({ title: "Whole", allDay: true, start: "2026-11-11T00:00:00-08:00", end: "2026-11-12T00:00:00-08:00" })],
      [{ dates: ["2026-11-11"], title: "Tacos", category: "Dinner", recurring: false }],
    );
    const html = R.renderCalendar(data, DEFAULTS, NOON);
    expect(html.indexOf("Whole")).toBeLessThan(html.indexOf("Timed"));
    expect(html.indexOf("Timed")).toBeLessThan(html.indexOf("Tacos"));
    expect(html).toContain('<span class="day-count">2 events</span>');
    // An empty day: no count, and "Nothing planned" in its body, the words Meals uses (rubric tracker row 14).
    expect(html).toContain('<span class="day-count"></span>');
    expect(html).not.toContain("No events");
    expect(html).toContain('<li class="ev-none">Nothing planned</li>');
    expect(R.renderCalendar(week([ev()]), DEFAULTS, NOON).match(/>Nothing planned</g)).toHaveLength(6); // 7 days, one with an event
    expect(R.renderCalendar(week([ev()]), DEFAULTS, NOON)).toContain('<span class="day-count">1 event</span>');
    expect(html).toContain('class="meals-line"');
  });
});

describe("meals", () => {
  const meals = [
    { dates: ["2026-11-11"], title: "Tacos", category: "Dinner", recurring: false },
    { dates: ["2026-11-11"], title: "Apple", category: "snack", recurring: false },
    { dates: ["2026-11-11"], title: "Pasta", category: "Dinner", recurring: false },
    { dates: ["2026-11-11"], title: "Toast", category: " Breakfast ", recurring: false },
    { dates: ["2026-11-11"], title: "Soup", category: "Lunch", recurring: false },
    { dates: ["2026-11-11"], title: "Mystery", category: "Brunch<b>", recurring: false },
    { dates: ["2026-11-12"], title: "Other day", category: "Dinner", recurring: false },
  ];
  const titles = (list: { title: string }[]) => list.map((m) => m.title);

  it("recognises the four kinds whatever the capitals or spaces, and calls anything else other", () => {
    expect(R.mealKind(meals[3]).key).toBe("breakfast");
    expect(R.mealKind(meals[1]).key).toBe("snack");
    expect(R.mealKind(meals[5]).key).toBe("other");
    expect(R.mealKind({}).key).toBe("other");
  });
  it("lists a day's meals in the day's order, keeping both dinners in the order given", () => {
    expect(titles(R.mealsOn(meals, "2026-11-11", null, true))).toEqual(["Toast", "Soup", "Tacos", "Pasta", "Apple", "Mystery"]);
  });
  it("keeps only the kinds switched on, and an unknown kind only where asked", () => {
    expect(titles(R.mealsOn(meals, "2026-11-11", { dinner: true }))).toEqual(["Tacos", "Pasta"]);
    expect(titles(R.mealsOn(meals, "2026-11-11", { lunch: true, snack: true }))).toEqual(["Soup", "Apple"]);
    expect(titles(R.mealsOn(meals, "2026-11-11", {}))).toEqual([]);
    expect(titles(R.mealsOn(meals, "2026-11-11", {}, true))).toEqual(["Mystery"]);
  });
  it("shows only dinners on the calendar by default, and other kinds when switched on, each in its own colour", () => {
    const html = R.renderCalendar(week([], meals), DEFAULTS, NOON);
    expect(html).toContain("Tacos");
    expect(html).toContain("Pasta");
    expect(html).not.toContain("Toast");
    expect(html).not.toContain("Mystery");
    // Dinners share one line, under their letter.
    expect(html).toMatch(/class="meals-line"[^>]*><div class="meal-row"><b class="mk" data-kind="dinner" style="--mc:#dc8f2e"[\s\S]*?<\/b><span class="meal-text">Tacos · Pasta<\/span>/);
    // Today before 10 AM with only breakfast switched on: the breakfast.
    const more = R.renderCalendar(week([], meals), { ...DEFAULTS, calendarMeals: { breakfast: true, lunch: false, dinner: false, snack: false } }, Date.parse("2026-11-11T08:00:00-08:00"));
    expect(more).toMatch(/<b class="mk" data-kind="breakfast" style="--mc:#d9573f"[\s\S]*?<\/b><span class="meal-text">Toast/);
    expect(more).not.toContain("Tacos");
  });
  it("lists every kind in the meals view, with a filter that hides a kind when switched off", () => {
    const html = R.renderMeals(week([], meals), DEFAULTS);
    for (const t of ["Toast", "Soup", "Tacos", "Pasta", "Apple", "Mystery"]) expect(html).toContain(t);
    expect(html.match(/Nothing planned/g)).toHaveLength(12);
    expect(html).toContain('data-set="mealsFilter.lunch" data-value="false" aria-pressed="true"');
    const off = R.renderMeals(week([], meals), { ...DEFAULTS, mealsFilter: { ...DEFAULTS.mealsFilter, lunch: false } });
    expect(off).not.toContain("Soup");
    expect(off).toContain("Tacos");
    expect(off).toContain('data-set="mealsFilter.lunch" data-value="true" aria-pressed="false"');
  });
  it("labels a meal by our own word for its kind, never by the category text it came with", () => {
    const html = R.renderMeals(week([], meals), DEFAULTS);
    expect(html).not.toContain("Brunch");
    expect(html).toContain('<span class="dinner-tag">Meal</span>');
  });
});

describe("the line above the calendar", () => {
  const data = week();
  it("says nothing when all is well", () => {
    expect(R.banner({ state: "ok", fetchedAt: "2026-11-11T20:00:00.000Z", data })).toBe("");
  });
  it.each([
    ["unavailable", "Can't reach"], ["signed_out", "signed out"], ["access_denied", "calendar can't be opened"], ["not_configured", "isn't set up"],
  ])("explains %s, and with an old week says how old it is", (state, words) => {
    const none = R.banner({ state, fetchedAt: null, data: null });
    expect(none).toContain(words);
    expect(none).toContain("banner-bad");
    const stale = R.banner({ state, fetchedAt: "2026-11-11T18:42:00.000Z", data });
    expect(stale).toContain(words);
    expect(stale).toContain("as it was at 10:42 AM");
    expect(stale).toContain("banner-stale");
  });
  it("treats a missing or odd reading as a problem, not as fine", () => {
    expect(R.banner(null)).toContain("Can't reach");
    expect(R.banner({ state: "weird", data: null })).toContain("Can't reach");
  });
  it("says so when Skylight is signed out but Mantel's calendar still shows", () => {
    expect(R.banner({ state: "ok", fetchedAt: "x", data: { ...data, sources: { skylight: "signed_out", google: "ok" } } })).toContain("Skylight is signed out");
  });
  const reading = (events: object, state = "ok") => ({ state, fetchedAt: "2026-11-11T20:00:00.000Z", data: { ...data, events: { ...data.events, ...events } } });
  const lost = reading({ status: "partial" });
  const held = reading({ status: "partial", heldAt: "2026-11-11T18:42:00.000Z" });
  it("says when Skylight's events are kept from an earlier read, and only then", () => {
    expect(R.banner(held)).toContain("Some events could not be read just now. Showing them as they were at 10:42 AM.");
    expect(R.banner(lost)).toContain("Some events could not be read just now.<");
  });
  it("shows over the month when any of its weeks is short of events, a failed read first, never claiming kept events a week lacks", () => {
    const ok = reading({});
    expect(R.monthBanner([null, ok, ok])).toBe("");
    expect(R.monthBanner([ok, held])).toContain("as they were at 10:42 AM");
    expect(R.monthBanner([ok, held, lost])).toBe(R.banner(lost));
    expect(R.monthBanner([lost, { state: "unavailable", fetchedAt: null, data: null }])).toContain("Can't reach");
    expect(R.monthBanner([{ ...ok, data: { ...data, sources: { skylight: "signed_out" } } }])).toContain("signed out");
  });
});

describe("the corner of the slideshow", () => {
  it("lists what is still to come today, soonest first, at most three, and nothing all-day or over", () => {
    const data = week([
      ev({ title: "Over", start: "2026-11-11T08:00:00-08:00", end: "2026-11-11T09:00:00-08:00" }),
      ev({ title: "Now", start: "2026-11-11T11:30:00-08:00", end: "2026-11-11T12:30:00-08:00" }),
      ev({ title: "All", allDay: true, start: "2026-11-11T00:00:00-08:00", end: "2026-11-12T00:00:00-08:00" }),
      ev({ title: "C", start: "2026-11-11T20:00:00-08:00", end: "2026-11-11T21:00:00-08:00" }),
      ev({ title: "A", start: "2026-11-11T14:00:00-08:00", end: "2026-11-11T15:00:00-08:00" }),
      ev({ title: "B", start: "2026-11-11T17:00:00-08:00", end: "2026-11-11T18:00:00-08:00" }),
      ev({ title: "Tomorrow", start: "2026-11-12T10:00:00-08:00", end: "2026-11-12T11:00:00-08:00" }),
    ]);
    expect(R.upcomingToday(data, NOON).map((e: { title: string }) => e.title)).toEqual(["Now", "A", "B"]);
    expect(R.upcomingToday(null, NOON)).toEqual([]);
  });
});

describe("calendar or slideshow", () => {
  const s = DEFAULTS.schedule;
  // 2026-11-11 is a Wednesday, 2026-11-14 a Saturday.
  it("is inside a weekday window, start included and end excluded", () => {
    expect(R.inCalendarWindow(s, new Date(2026, 10, 11, 6, 30))).toBe(true);
    expect(R.inCalendarWindow(s, new Date(2026, 10, 11, 8, 29))).toBe(true);
    expect(R.inCalendarWindow(s, new Date(2026, 10, 11, 8, 30))).toBe(false);
    expect(R.inCalendarWindow(s, new Date(2026, 10, 11, 12, 0))).toBe(false);
    expect(R.inCalendarWindow(s, new Date(2026, 10, 11, 16, 0))).toBe(true);
  });
  it("applies a time only on its own days, and nothing with no times (2026-12-09: each time has its days)", () => {
    const only = { times: [{ from: 600, to: 660, days: [0, 6] }, { from: 420, to: 480, days: [3] }] };
    expect(R.inCalendarWindow(only, new Date(2026, 10, 14, 10, 30))).toBe(true); // Saturday
    expect(R.inCalendarWindow(only, new Date(2026, 10, 14, 7, 0))).toBe(false); // Saturday, the Wednesday time
    expect(R.inCalendarWindow(only, new Date(2026, 10, 15, 10, 30))).toBe(true); // Sunday
    expect(R.inCalendarWindow(only, new Date(2026, 10, 11, 10, 30))).toBe(false); // Wednesday, the weekend time
    expect(R.inCalendarWindow(only, new Date(2026, 10, 11, 7, 0))).toBe(true); // Wednesday
    expect(R.inCalendarWindow(only, new Date(2026, 10, 12, 7, 0))).toBe(false); // Thursday
    expect(R.inCalendarWindow({ times: [] }, new Date(2026, 10, 11, 7, 0))).toBe(false);
    expect(R.inCalendarWindow({ times: [{ from: 420, to: 480, days: [] }] }, new Date(2026, 10, 11, 7, 0))).toBe(false);
    // An old-shaped schedule (the page before a reload) shows the calendar at no time rather than throwing.
    expect(R.inCalendarWindow({ enabled: true, weekdays: [{ from: 0, to: 1440 }], weekends: [] }, new Date(2026, 10, 11, 7, 0))).toBe(false);
  });

  const base = { mode: "panel", manualShow: false, inWindow: false, wasInWindow: false, idleMs: 0, idleLimitMs: 300_000 };
  it("starts the slideshow only after the idle time, and never during a calendar window", () => {
    expect(R.nextMode({ ...base, idleMs: 299_000 }).mode).toBe("panel");
    expect(R.nextMode({ ...base, idleMs: 300_000 }).mode).toBe("show");
    expect(R.nextMode({ ...base, idleMs: 900_000, inWindow: true, wasInWindow: true }).mode).toBe("panel");
  });
  it("brings the calendar back when a window starts, even over photos someone chose", () => {
    expect(R.nextMode({ ...base, mode: "show", inWindow: true, wasInWindow: false }).mode).toBe("panel");
    expect(R.nextMode({ ...base, mode: "show", manualShow: true, inWindow: true, wasInWindow: false })).toEqual({ mode: "panel", manualShow: false });
  });
  it("leaves photos someone chose during a window alone until they touch the screen", () => {
    expect(R.nextMode({ ...base, mode: "show", manualShow: true, inWindow: true, wasInWindow: true })).toEqual({ mode: "show", manualShow: true });
    expect(R.nextMode({ ...base, mode: "show", manualShow: false, inWindow: true, wasInWindow: true }).mode).toBe("panel");
    expect(R.nextMode({ ...base, mode: "show", idleMs: 0 }).mode).toBe("show");
  });
});

describe("sleep", () => {
  const night = { enabled: true, from: 1200, to: 420 }; // 8:00 PM to 7:00 AM
  const at = (h: number, m = 0) => new Date(2026, 10, 11, h, m);
  it("is dark across midnight, start included and end excluded", () => {
    expect(R.asleep(night, at(19, 59))).toBe(false);
    expect(R.asleep(night, at(20, 0))).toBe(true);
    expect(R.asleep(night, at(23, 59))).toBe(true);
    expect(R.asleep(night, at(0, 0))).toBe(true);
    expect(R.asleep(night, at(6, 59))).toBe(true);
    expect(R.asleep(night, at(7, 0))).toBe(false);
    expect(R.asleep(night, at(12, 0))).toBe(false);
  });
  it("handles a time that does not cross midnight, and is never dark when off or unset", () => {
    const nap = { enabled: true, from: 780, to: 900 }; // 1:00 to 3:00 PM
    expect(R.asleep(nap, at(13, 30))).toBe(true);
    expect(R.asleep(nap, at(15, 0))).toBe(false);
    expect(R.asleep(nap, at(2, 0))).toBe(false);
    expect(R.asleep({ ...night, enabled: false }, at(23, 0))).toBe(false);
    expect(R.asleep(undefined, at(23, 0))).toBe(false);
    expect(R.asleep({ enabled: true, from: 300, to: 300 }, at(5, 0))).toBe(false);
  });

  const base = { mode: "show", manualShow: false, inWindow: false, wasInWindow: false, idleMs: 600_000, idleLimitMs: 300_000, asleep: true };
  it("goes dark from the slideshow or the panel once idle, even inside a calendar time", () => {
    expect(R.nextMode(base).mode).toBe("sleep");
    expect(R.nextMode({ ...base, mode: "panel" }).mode).toBe("sleep");
    expect(R.nextMode({ ...base, mode: "panel", inWindow: true, wasInWindow: true }).mode).toBe("sleep");
    expect(R.nextMode({ ...base, mode: "panel", inWindow: true, wasInWindow: false }).mode).toBe("sleep");
  });
  it("stays awake after a touch until the idle time passes, and does not start the slideshow by itself", () => {
    expect(R.nextMode({ ...base, mode: "panel", idleMs: 10_000 }).mode).toBe("panel");
    expect(R.nextMode({ ...base, mode: "sleep", idleMs: 10_000 }).mode).toBe("panel");
    expect(R.nextMode({ ...base, mode: "show", manualShow: true, idleMs: 10_000 })).toEqual({ mode: "show", manualShow: true });
    expect(R.nextMode({ ...base, mode: "show", manualShow: true, idleMs: 300_000 }).mode).toBe("sleep");
  });
  it("wakes by itself when sleep ends: to the calendar in a calendar time, else the slideshow", () => {
    expect(R.nextMode({ ...base, mode: "sleep", asleep: false, inWindow: true, wasInWindow: true }).mode).toBe("panel");
    expect(R.nextMode({ ...base, mode: "sleep", asleep: false }).mode).toBe("show");
  });
  it("shows the sleep times on the settings page", () => {
    const html = R.renderSettings(DEFAULTS, { week: {}, photos: 0, persistent: true }, "screen");
    expect(html).toContain('aria-checked="true" aria-label="Dark at night" data-set="sleep.enabled" data-value="false"');
    expect(html).toContain("8:00 PM");
    expect(html).toContain('data-clock="sleep.to" data-by="30"');
  });
});

describe("settings page", () => {
  it("marks the choices in force and offers the others", () => {
    // One page per tab now: the switches and the schedule are on three of the five.
    const html = ["display", "calendar", "general"].map((tab) => R.renderSettings(DEFAULTS, { week: { state: "ok", fetchedAt: null }, photos: 12, persistent: true }, tab)).join("");
    expect(html).toContain('data-set="calendar.weekStart" data-value="sunday" aria-pressed="true"');
    expect(html).toContain('data-set="calendar.weekStart" data-value="monday" aria-pressed="false"');
    expect(html).toContain('aria-checked="true" aria-label="Dark at night" data-set="sleep.enabled" data-value="false"');
    expect(html).toContain("6:30 to 8:30 AM, weekdays");
    expect(html).toContain("5:00 to 7:00 PM, weekends");
    expect(html).toContain("Kept after a restart");
    // The times say what they do (2026-11-28: the owner did not recognise his own schedule; 2026-12-09 heading).
    expect(html).toContain("<h3>Calendar instead of screensaver</h3>");
  });
  it("warns when settings will not survive a restart", () => {
    expect(R.renderSettings(DEFAULTS, { week: {}, photos: 0, persistent: false }, "general")).toContain("Lost after a restart");
  });
  it("writes clock times for minutes", () => {
    expect(R.minutesLabel(0)).toBe("12:00 AM");
    expect(R.minutesLabel(390)).toBe("6:30 AM");
    expect(R.minutesLabel(720)).toBe("12:00 PM");
    expect(R.minutesLabel(1140)).toBe("7:00 PM");
    expect(R.minutesLabel(1440)).toBe("12:00 AM");
  });
});

describe("adding an event", () => {
  const TZ = "America/Los_Angeles";
  const bad = `<img src=x onerror="alert(1)">"'&`;

  it("starts on today at the next half hour, one hour long, title first", () => {
    const a = R.newAdd("2026-11-15", 13 * 60 + 36);
    expect(a.values).toEqual({ title: "", location: "", date: "2026-11-15", allDay: false, start: 840, end: 900, people: [], repeat: null });
    expect(a.step).toBe("form");
    expect(a.field).toBe("title");
    // On the half hour it moves to the next one; late at night it stays inside the day.
    expect(R.newAdd("2026-11-15", 840).values.start).toBe(870);
    const late = R.newAdd("2026-11-15", 23 * 60 + 50).values;
    expect(late.start).toBe(1320);
    expect(late.end).toBe(1380);
  });

  it("sends the form as the server's closed set of fields, times as HH:MM", () => {
    const v = { title: "Dentist", location: "", date: "2026-11-16", allDay: false, start: 545, end: 600, extra: "x" };
    expect(R.addRequest(v)).toEqual({ title: "Dentist", date: "2026-11-16", allDay: false, startTime: "09:05", endTime: "10:00", location: "" });
    expect(R.minutesToClock(0)).toBe("00:00");
    expect(R.minutesToClock(1425)).toBe("23:45");
  });

  it("keeps the end after the start and both inside the day when stepping", () => {
    const v = { title: "", location: "", date: "2026-11-16", allDay: false, start: 600, end: 660 };
    expect(R.stepTime(v, "start", 15)).toMatchObject({ start: 615, end: 675 });
    expect(R.stepTime(v, "end", -15)).toMatchObject({ start: 600, end: 645 });
    // The end stops a quarter hour after the start.
    expect(R.stepTime({ ...v, end: 615 }, "end", -15)).toMatchObject({ start: 600, end: 615 });
    // The start stops at midnight and at 11:30 PM; the end at 11:45 PM.
    expect(R.stepTime({ ...v, start: 0, end: 60 }, "start", -15)).toMatchObject({ start: 0, end: 60 });
    expect(R.stepTime({ ...v, start: 1410, end: 1425 }, "start", 15)).toMatchObject({ start: 1410, end: 1425 });
    expect(R.stepTime({ ...v, start: 1380, end: 1425 }, "end", 15)).toMatchObject({ end: 1425 });
    const s = R.stepTime({ ...v, start: 1395, end: 1425 }, "start", 15);
    expect(s.end).toBeGreaterThan(s.start);
    expect(v.start).toBe(600);
  });

  it("types one character at a time, with shift, delete and a length limit", () => {
    expect(R.typeKey("", "d", true)).toBe("D");
    expect(R.typeKey("D", "e", false)).toBe("De");
    expect(R.typeKey("De", "space", false)).toBe("De ");
    expect(R.typeKey("De", "back", false)).toBe("D");
    expect(R.typeKey("", "back", false)).toBe("");
    expect(R.typeKey("a", "<script>", false)).toBe("a");
    expect(R.typeKey("x".repeat(200), "y", false)).toHaveLength(200);
  });

  it("explains each refusal in words and treats anything unknown as unreachable", () => {
    expect(R.addProblem("duplicate")).toMatch(/already on the calendar/);
    expect(R.addProblem("not_allowed")).toMatch(/isn't allowed/);
    expect(R.addProblem("<b>x</b>")).toBe(R.addProblem("unavailable"));
    expect(R.addProblem("constructor")).toBe(R.addProblem("unavailable"));
  });

  it("draws the form with everything typed escaped, and the keyboard", () => {
    const a = R.newAdd("2026-11-16", 600);
    a.values.title = bad;
    a.values.location = bad;
    const html = R.renderAdd(a, TZ);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&quot;&#39;&amp;");
    expect(html).toContain("Mon, Nov 16");
    expect(html).toContain(`data-key="q"`);
    expect(html).toContain(`data-add="preview"`);
    expect(html).toContain(`data-add-time="start"`);
    expect(html).not.toContain(`data-add="commit"`);
    // Shift shows capitals; all-day hides the times.
    expect(html).toContain(">Q<");
    a.shift = false;
    a.values.allDay = true;
    const plain = R.renderAdd(a, TZ);
    expect(plain).toContain(">q<");
    expect(plain).not.toContain(`data-add-time`);
  });

  it("shows a refusal on the form, in our words only", () => {
    const a = R.newAdd("2026-11-16", 600);
    a.error = "end_before_start";
    expect(R.renderAdd(a, TZ)).toContain("The end has to be after the start.");
    a.error = `<script>alert(1)</script>`;
    const html = R.renderAdd(a, TZ);
    expect(html).not.toContain("<script");
    expect(html).toContain("Can&#39;t reach the calendar");
  });

  it("previews exactly what the server said it would add, escaped, before anything is added", () => {
    const a = R.newAdd("2026-11-16", 600);
    a.step = "preview";
    a.preview = { title: bad, start: "2026-11-16T18:30:00-08:00", end: "2026-11-16T20:00:00-08:00", allDay: false, location: bad, calendar: "Our calendar" };
    const html = R.renderAdd(a, TZ);
    expect(html).not.toContain("<img");
    expect(html).toContain("Mon, Nov 16, 6:30");
    expect(html).toContain(`data-add="commit"`);
    expect(html).toContain(`data-add="edit"`);
    expect(html).not.toContain(`data-key=`);
    a.preview = { title: "Gpa bday", start: "2026-11-18T00:00:00-08:00", end: "2026-11-19T00:00:00-08:00", allDay: true, location: null };
    const day = R.renderAdd(a, TZ);
    expect(day).toContain("Wed, Nov 18, all day");
    expect(day).not.toContain("Where");
  });

  it("draws nothing when no event is being added", () => {
    expect(R.renderAdd(null, TZ)).toBe("");
  });
});

describe("picking a date and typing a time", () => {
  const TZ = "America/Los_Angeles";
  it("reads typed digits as a time", () => {
    expect(R.parseTyped("805", false)).toBe(485);
    expect(R.parseTyped("805", true)).toBe(1205);
    expect(R.parseTyped("8", true)).toBe(1200);
    expect(R.parseTyped("12", false)).toBe(0);
    expect(R.parseTyped("1230", true)).toBe(750);
    expect(R.parseTyped("1159", true)).toBe(1439);
    for (const bad of ["", "0", "13", "860", "1300", "099", "12345", "8a", "-1"]) expect(R.parseTyped(bad, false)).toBeNull();
    expect(R.typedLabel("805")).toBe("8:05");
    expect(R.typedLabel("8")).toBe("8");
  });

  it("sets a start keeping the length, and refuses an end that is not after the start", () => {
    const v = { title: "", location: "", date: "2026-11-17", allDay: false, start: 600, end: 675 };
    expect(R.setTime(v, "start", 485)).toMatchObject({ start: 485, end: 560 });
    expect(R.setTime(v, "end", 605)).toMatchObject({ start: 600, end: 605 });
    expect(R.setTime(v, "end", 600)).toBeNull();
    expect(R.setTime(v, "end", 300)).toBeNull();
    expect(R.setTime(v, "start", 1430)).toMatchObject({ start: 1430, end: 1439 });
    expect(R.setTime(v, "start", 1439)).toBeNull();
    expect(v.start).toBe(600);
  });

  it("moves between months across a year end", () => {
    expect(R.addMonths("2026-11", 1)).toBe("2026-12");
    expect(R.addMonths("2026-12", 1)).toBe("2027-01");
    expect(R.addMonths("2027-01", -1)).toBe("2026-12");
  });

  it("draws a month with past days off and the chosen day marked", () => {
    const a = R.newAdd("2026-11-15", 600);
    a.picker = "date";
    a.values.date = "2026-11-17";
    const html = R.renderAdd(a, TZ);
    expect(html).toContain("November 2026");
    expect(html).toContain(`data-add-day="2026-11-14" disabled`);
    expect(html).toContain(`class="cal-day today" data-add-day="2026-11-15">15<`);
    expect(html).toContain(`class="cal-day on" data-add-day="2026-11-17">17<`);
    expect(html).toContain(`data-add-day="2026-11-30"`);
    expect(html).not.toContain(`data-add-day="2026-11-31"`);
    // November 2026 starts on a Sunday: no blank cells before the 1st.
    expect(html).toContain(`Sat</span><button type="button" class="cal-day" data-add-day="2026-11-01"`);
    // This month is the earliest; the keyboard gives way to the month.
    expect(html).toContain(`data-add-month="-1" disabled`);
    expect(html).not.toContain(`data-key="q"`);
  });

  it("draws the time pad, with Set off until the digits are a time", () => {
    const a = R.newAdd("2026-11-15", 600);
    a.picker = "start";
    expect(R.renderAdd(a, TZ)).toContain(`data-time-set="1" disabled`);
    a.typed = "805";
    const html = R.renderAdd(a, TZ);
    expect(html).toContain("8:05");
    expect(html).toContain(`data-time-set="1">Set`);
    // The page only ever puts digits here; if anything else got in, it is still text.
    a.typed = "<i";
    expect(R.renderAdd(a, TZ)).toContain("&lt;i");
  });
});

describe("event colours from the Worker's tags", () => {
  const ev = (tags: unknown, over = {}) => ({ title: "x", start: "2026-11-15T15:15:00-08:00", end: null, allDay: false, profiles: [], labels: [], tags, source: "feed", editable: false, ...over });

  it("a person and a label: the person fills the card, the label is the edge (fails if labels took half the card again)", () => {
    const e = ev([{ label: "Team feed", color: "#aed581", person: false }, { label: "Sam", color: "#E8452C", person: true }]);
    expect(R.peopleOn(e, [])).toEqual([{ initial: "T", color: "#aed581", ink: "#1d2129" }, { initial: "S", color: "#e8452c", ink: "#1d2129" }]);
    expect(R.fillFor(e, [])).toBe("color-mix(in srgb, #e8452c 62%, #fff)");
    expect(R.edgeFor(e, [])).toBe("#aed581");
    expect(R.colorFor(e, [])).toBe("#e8452c");
  });

  it("gives a holiday its label's one colour", () => {
    const e = ev([{ label: "US Holidays", color: "#FDB305", person: false }]);
    expect(R.fillFor(e, [])).not.toContain("linear-gradient");
    expect(R.colorFor(e, [])).toBe("#fdb305");
  });

  it("uses the tags, not a same-named profile, and never puts an unsafe colour in a style", () => {
    const e = ev([{ label: "Sam", color: "red;background:url(x)", person: true }]);
    const fill = R.fillFor(e, [{ label: "Sam", color: "#123456" }]);
    expect(fill).not.toContain("url(");
    expect(fill).not.toContain("123456");
  });

  it("keeps the fixed colour for a shared-calendar event Skylight has not tagged yet, and the old path for an older Worker", () => {
    expect(R.colorFor(ev([], { source: "google", editable: true }), [])).toBe(R.MANTEL_COLOR);
    const old = { ...ev(null), profiles: ["Sam"] };
    expect(R.colorFor(old, [{ label: "Sam", color: "#123456" }])).toBe("#123456");
  });
});

describe("choosing who an event is for", () => {
  const NAMES = ["Alex", "Sam", HOSTILE];
  it("starts with nobody, and the request carries the names only when some are chosen", () => {
    const a = R.newAdd("2026-11-16", 600);
    expect(a.values.people).toEqual([]);
    expect("people" in R.addRequest(a.values)).toBe(false);
    expect(R.addRequest({ ...a.values, people: ["Alex"] }).people).toEqual(["Alex"]);
  });
  it("toggles a name on and off, only for names Skylight listed, ten at most", () => {
    const v = R.newAdd("2026-11-16", 600).values;
    const on = R.togglePerson(v, "Alex", NAMES);
    expect(on.people).toEqual(["Alex"]);
    expect(R.togglePerson(on, "Alex", NAMES).people).toEqual([]);
    expect(R.togglePerson(v, "Mallory", NAMES).people).toEqual([]);
    const many = Array.from({ length: 12 }, (_x, i) => `P${i}`);
    let cur = v;
    for (const n of many) cur = R.togglePerson(cur, n, many);
    expect(cur.people).toHaveLength(10);
  });
  it("shows a button per person, marks the chosen ones, and escapes every name", () => {
    const a = R.newAdd("2026-11-16", 600);
    a.values.people = ["Sam"];
    const html = R.renderAdd(a, TZ, NAMES);
    expect(html).toContain('data-add-person="Alex" aria-pressed="false"');
    expect(html).toContain('data-add-person="Sam" aria-pressed="true"');
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(R.renderAdd(a, TZ, [])).not.toContain("data-add-person");
    expect(R.renderAdd(a, TZ)).not.toContain("data-add-person");
  });
  it("names the people on the preview, and warns when the calendar did not keep them", () => {
    const a = R.newAdd("2026-11-16", 600);
    a.values.people = ["Alex"];
    a.step = "preview";
    a.preview = { title: "Dentist", start: "2026-11-20T15:00:00.000-08:00", end: "2026-11-20T16:00:00.000-08:00", allDay: false, location: null, profiles: ["Alex", HOSTILE] };
    const kept = R.renderAdd(a, TZ, NAMES);
    expect(kept).toContain("<dt>For</dt><dd>Alex, &lt;img");
    expect(kept).not.toContain("<img");
    a.preview = { ...a.preview, profiles: undefined };
    expect(R.renderAdd(a, TZ, NAMES)).toContain("People can't be saved on this calendar");
    a.values.people = [];
    expect(R.renderAdd(a, TZ, NAMES)).not.toContain("People can't be saved");
  });
  // Event writes are pinned to one calendar (David, 2026-11-22): the preview names it, escaped, and
  // with no name there is no Add it.
  it("the add preview names the calendar, escaped; without one it offers no Add it", () => {
    const a = R.newAdd("2026-11-20", 600);
    a.step = "preview";
    a.preview = { title: "Dentist", start: "2026-11-20T15:00:00.000-08:00", end: "2026-11-20T16:00:00.000-08:00", allDay: false, location: null, calendar: "Our <b>calendar</b>" };
    const html = R.renderAdd(a, TZ, NAMES);
    expect(html).toContain("<dt>Calendar</dt><dd>Our &lt;b&gt;calendar&lt;/b&gt;</dd>");
    expect(html).toContain('data-add="commit"');
    a.preview = { ...a.preview, calendar: undefined };
    expect(R.renderAdd(a, TZ, NAMES)).not.toContain('data-add="commit"');
  });
  it("explains the new refusals in words of their own", () => {
    for (const reason of ["unknown_person", "ambiguous_person", "not_confirmed", "outcome_unknown", "wrong_calendar"]) {
      expect(R.addProblem(reason)).not.toBe(R.addProblem("unavailable"));
    }
    expect(R.addProblem("not_confirmed")).toContain("Check the calendar");
    expect(R.addProblem("outcome_unknown")).toContain("Check the calendar");
  });
});

describe("initial badges stay readable", () => {
  it("picks dark text on pale or bright colours and white on dark ones", () => {
    expect(R.inkOn("#fdb305")).toBe("#1d2129");
    expect(R.inkOn("#f5e6a8")).toBe("#1d2129");
    expect(R.inkOn("#8a8f98")).toBe("#1d2129");
    expect(R.inkOn("#1f3a5f")).toBe("#ffffff");
    expect(R.inkOn("#7a1c17")).toBe("#ffffff");
  });
  it("only ever returns one of two fixed colours, whatever it is given", () => {
    for (const bad of [null, undefined, "red", "url(x)", "#12", "#12345g", `#fff;}</style>`]) expect(["#1d2129", "#ffffff"]).toContain(R.inkOn(bad));
  });
  it("puts the chosen text colour on every badge", () => {
    const data = week([ev({ tags: [{ label: "Pale", color: "#f5e6a8", person: true }, { label: "Navy", color: "#1f3a5f", person: true }] })]);
    const html = R.renderCalendar(data, DEFAULTS, NOON);
    expect(html).toContain("--c:#f5e6a8;--t:#1d2129");
    expect(html).toContain("--c:#1f3a5f;--t:#ffffff");
    expect(readFileSync("public/panel.css", "utf8")).toMatch(/\.who i \{[^}]*color: var\(--t, #fff\)/);
  });
});

describe("a photo opened from the Photos page", () => {
  it("is a clean slideshow, and the idle screensaver is not", () => {
    expect(R.cleanShow("show", true)).toBe(true);
    expect(R.cleanShow("show", false)).toBe(false);
    expect(R.cleanShow("panel", true)).toBe(false);
    expect(R.cleanShow("sleep", true)).toBe(false);
  });
  const css = readFileSync("public/panel.css", "utf8");
  it("hides the clock, date, weather and coming events only in that case", () => {
    const rule = /body\.clean-show[^{]*\{[^}]*\}/.exec(css)?.[0] ?? "";
    for (const id of ["#clock", "#date", "#weather", "#upnext"]) expect(rule).toContain(id);
    expect(rule).toContain("display: none");
    expect(css).not.toMatch(/(^|\n)#(clock|date|weather|upnext)\s*[,{][^}]*display: none/);
  });
  it("keeps the add button in the header row, out of the week's tiles", () => {
    const html = readFileSync("public/index.html", "utf8");
    const header = /<header id="phead">[\s\S]*?<\/header>/.exec(html)?.[0] ?? "";
    expect(header).toContain('id="addbtn"');
    expect(/#panel \.btn-add \{[^}]*\}/.exec(css)?.[0] ?? "").not.toContain("position: absolute");
  });
});

describe("address search on the add sheet (2026-11-28)", () => {
  const HOST = `<img src=x onerror=alert(1)>"'\`&`;
  it("offers Find next to Where, off until 3 letters are typed, and not at all once search is known to be off (fails if Find showed with nothing to search)", () => {
    const a = R.newAdd("2026-11-16", 600);
    expect(R.renderAdd(a, TZ)).toMatch(/data-add="find" disabled/);
    a.values.location = "main st";
    expect(R.renderAdd(a, TZ)).toMatch(/data-add="find">/);
    a.noFind = true;
    expect(R.renderAdd(a, TZ)).not.toContain(`data-add="find"`);
  });

  it("findState keeps at most 5 texts and turns anything else into a named problem (fails if a bad answer became a list)", () => {
    expect(R.findState("main st", { ok: true, suggestions: ["A", "B", "C", "D", "E", "F"] })).toEqual({ query: "main st", status: "ok", list: ["A", "B", "C", "D", "E"] });
    expect(R.findState("main st", { ok: true, suggestions: [] })).toEqual({ query: "main st", status: "none" });
    expect(R.findState("main st", { ok: true, suggestions: [5, "", "x".repeat(201)] })).toEqual({ query: "main st", status: "none" });
    expect(R.findState("main st", { ok: false, reason: "over_limit" })).toEqual({ query: "main st", status: "error", reason: "over_limit" });
    expect(R.findState("main st", null)).toEqual({ query: "main st", status: "error", reason: "unavailable" });
    expect(R.placeProblem("constructor")).toBe(R.placeProblem("unavailable"));
    expect(R.placeProblem("<b>")).toBe(R.placeProblem("unavailable"));
  });

  it("the step lists the addresses as buttons, escaped, with Back, and says each problem in words (fails if an address became markup)", () => {
    const a = R.newAdd("2026-11-16", 600);
    a.step = "find";
    a.find = { query: HOST, status: "ok", list: [HOST, "Main St, Peoria, IL, USA"] };
    const html = R.renderAdd(a, TZ);
    expect(html).not.toContain("<img");
    expect(html).toContain("Pick the address");
    expect(html).toContain(`data-add-place="0"`);
    expect(html).toContain(`data-add-place="1"`);
    expect(html).toContain(`data-add="find-back"`);
    expect(html).not.toContain(`data-add="preview"`);
    a.find = { query: "main st", status: "loading" };
    expect(R.renderAdd(a, TZ)).toContain("Looking up addresses");
    a.find = { query: "main st", status: "none" };
    expect(R.renderAdd(a, TZ)).toContain("No addresses found");
    a.find = { query: "main st", status: "error", reason: "over_limit" };
    expect(R.renderAdd(a, TZ)).toContain("used a lot today");
    expect(R.renderAdd(null, TZ)).toBe("");
  });
});

describe("Where's type-ahead (2026-11-28)", () => {
  const HOST = `<img src=x onerror=alert(1)>`;
  it("a place matches when every typed word starts one of its words, case ignored (fails if it matched mid-word or needed every word)", () => {
    expect(R.placeMatches("main den", "Main Street Dental")).toBe(true);
    expect(R.placeMatches("SCH", "Springfield School")).toBe(true);
    expect(R.placeMatches("ain", "Main Street")).toBe(false);
    expect(R.placeMatches("main zoo", "Main Street")).toBe(false);
    expect(R.placeMatches("", "Main Street")).toBe(false);
  });

  it("own places first (at most 2), then Google's for exactly these letters, no repeats, at most 3 (fails if Google's old answer showed or own places were not first)", () => {
    const mine = ["Main Street Dental", "Main Library", "Mainline Gym", "School"];
    const g = { query: "main", list: ["main street dental", "Main St, Peoria, IL, USA", "Main St, Clayton, CA, USA"] };
    expect(R.suggestPlaces("main", mine, g)).toEqual([
      { text: "Main Street Dental", mine: true }, { text: "Main Library", mine: true }, { text: "Main St, Peoria, IL, USA", mine: false },
    ]);
    expect(R.suggestPlaces("main", [], g)).toEqual([
      { text: "main street dental", mine: false }, { text: "Main St, Peoria, IL, USA", mine: false }, { text: "Main St, Clayton, CA, USA", mine: false },
    ]);
    expect(R.suggestPlaces("main s", mine, g)).toEqual([{ text: "Main Street Dental", mine: true }]);
    expect(R.suggestPlaces("School", mine, null)).toEqual([]);
    expect(R.suggestPlaces("  ", mine, g)).toEqual([]);
  });

  it("drops down under Where only while Where is being typed, escaped, and closes when told (fails if it showed on Title or as markup)", () => {
    const a = R.newAdd("2026-11-16", 600);
    a.field = "location";
    a.values.location = "lib";
    a.mine = [`${HOST} Library`];
    let html = R.renderAdd(a, TZ);
    expect(html).toContain(`data-add-suggest="0"`);
    expect(html).toContain("Used before");
    expect(html).not.toContain("<img");
    a.suggestOff = true;
    expect(R.renderAdd(a, TZ)).not.toContain("data-add-suggest");
    a.suggestOff = false;
    a.field = "title";
    expect(R.renderAdd(a, TZ)).not.toContain("data-add-suggest");
    a.field = "location";
    a.picker = "date";
    expect(R.renderAdd(a, TZ)).not.toContain("data-add-suggest");
    a.picker = null;
    a.gplaces = { query: "lib", list: ["Library Rd, Peoria, IL, USA"] };
    a.mine = [];
    html = R.renderAdd(a, TZ);
    expect(html).toContain("Library Rd, Peoria");
    expect(html).not.toContain("Used before");
  });
});

describe("Home (Settings, Display; 2026-11-28)", () => {
  const HOST = `<img src=x onerror=alert(1)>`;
  it("the Town line names the town, or says the display sets it (fails if a blank line showed)", () => {
    expect(R.homeLabel(null)).toBe("Set during setup");
    expect(R.homeLabel({ name: "Springfield, Illinois, United States", lat: 39.81, lon: -89.66 })).toBe("Springfield, Illinois, United States");
    const html = R.renderSettings({ ...DEFAULTS, home: { name: HOST, lat: 1, lon: 2 } }, { week: {} }, "general");
    expect(html).toContain("data-home-open");
    expect(html).not.toContain("<img");
  });

  it("a Search answer becomes at most 5 towns rounded to 2 decimals, or a named problem (fails if a bad answer became a list)", () => {
    const six = Array.from({ length: 6 }, (_v, i) => ({ name: `T${i}`, lat: 1.234, lon: 5.678 }));
    expect(R.homeResults({ ok: true, results: six })).toEqual({ status: "ok", reason: null, results: six.slice(0, 5).map((t) => ({ name: t.name, lat: 1.23, lon: 5.68 })) });
    expect(R.homeResults({ ok: true, results: [{ name: "X", lat: 99, lon: 0 }, { name: 5, lat: 0, lon: 0 }] })).toEqual({ status: "none", reason: null, results: [] });
    expect(R.homeResults({ ok: false, reason: "unavailable" })).toEqual({ status: "error", reason: "unavailable", results: null });
    expect(R.homeResults(null).status).toBe("error");
    expect(R.homeProblem("constructor")).toBe(R.homeProblem("unavailable"));
  });

  it("the three steps: type with Search off under 2 letters, pick (escaped), confirm with Save (fails if a town became markup or Save showed early)", () => {
    const h = R.newHome(null);
    let html = R.renderHome(h);
    expect(html).toMatch(/data-home="search" disabled/);
    expect(html).toContain('data-key="q"');
    expect(html).not.toContain('data-home="save"');
    h.text = "spring";
    expect(R.renderHome(h)).toMatch(/data-home="search">/);
    h.step = "pick";
    Object.assign(h, R.homeResults({ ok: true, results: [{ name: HOST, lat: 1, lon: 2 }] }));
    html = R.renderHome(h);
    expect(html).not.toContain("<img");
    expect(html).toContain('data-home-pick="0"');
    expect(html).toContain('data-home="back"');
    expect(html).not.toContain('data-key="q"');
    h.step = "confirm";
    h.pick = h.results[0];
    html = R.renderHome(h);
    expect(html).toContain('data-home="save"');
    expect(html).not.toContain("<img");
    h.busy = true;
    expect(R.renderHome(h)).toContain("Saving...");
    expect(R.renderHome(null)).toBe("");
  });
});
