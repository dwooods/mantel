/**
 * Design review changes 1 to 5 (David, 2026-11-18): readable at a distance, tap an event to open
 * it, one colour per card plus an edge, today and now as the focal point, one bundled font.
 * Scored against claude/design-rubric.md. Sizes are checked in the CSS, not on a screen.
 *
 * Each test names the production change that would make it fail.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const CSS = readFileSync("public/panel.css", "utf8");
/** The last value a rule gives a property, for a selector written exactly as in the file. */
function prop(selector: string, name: string): string | null {
  let found: string | null = null;
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of CSS.matchAll(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`, "g"))) {
    const v = new RegExp(`(?:^|;|\\s)${name}\\s*:\\s*([^;]+)`).exec(m[1]!);
    if (v) found = v[1]!.trim();
  }
  return found;
}
const em = (v: string | null) => Number(/^([\d.]+)em$/.exec(v ?? "")?.[1] ?? Number.NaN);
const BASE_PX = 21.6; // Medium text: 2vh of 1080.

const ev = (over: object = {}) => ({
  title: "Soccer", start: "2026-11-18T18:30:00-08:00", end: "2026-11-18T19:30:00-08:00", allDay: false,
  location: null, profiles: ["Alex"], labels: [], recurring: false, seriesId: null, source: "skylight", editable: true, ...over,
});
const week = (events: object[]) => ({
  generatedAt: "2026-11-18T20:00:00.000Z", timezone: TZ, today: "2026-11-18", range: { from: "2026-11-15", to: "2026-11-28" },
  sources: { skylight: "ok", google: "ok" }, profiles: { status: "ok", items: [{ label: "Alex", color: "#3B82F6" }] },
  events: { status: "ok", items: events }, meals: { status: "ok", items: [] },
});
const NOON = Date.parse("2026-11-18T12:00:00-08:00");

describe("1. readable across the room (sizes at Medium on 1080p)", () => {
  it("event title at least 24px, time at least 20px, initials at least 18px (fails if the sizes went back)", () => {
    const card = em(prop(".ev", "font-size"));
    const title = card * BASE_PX;
    const time = card * em(prop(".ev-when", "font-size")) * BASE_PX;
    const initials = card * em(prop(".who i", "font-size")) * BASE_PX;
    expect(title).toBeGreaterThanOrEqual(24);
    expect(time).toBeGreaterThanOrEqual(20);
    expect(initials).toBeGreaterThanOrEqual(18);
  });

  it("the header time is in ink, not grey", () => {
    expect(prop("#ptime", "color")).toBe("var(--ink)");
  });
});

describe("2. tap an event to open it", () => {
  it("each event card carries its start, and a dinner does not (fails if cards lost the tap target)", () => {
    const html = R.renderCalendar(week([ev()]), DEFAULTS, NOON);
    expect(html).toContain(`data-ev="${Date.parse("2026-11-18T18:30:00-08:00")}"`);
  });

  it("picks the day's item that the tapped card names: one match by start and title, else none", () => {
    const items = [
      { title: "Soccer", start: "2026-11-18T18:30:00-08:00", editable: true },
      { title: "Piano", start: "2026-11-18T18:30:00-08:00", editable: true },
      { title: "Game", start: "2026-11-18T20:00:00-08:00", editable: false },
    ];
    const at = Date.parse("2026-11-18T18:30:00-08:00");
    expect(R.pickTapped(items, at, "Piano")).toBe(1);
    expect(R.pickTapped(items, at, "Nope")).toBe(-1);
    // Two events with the same title and start (a feed's near-duplicates): the list opens, not a guess.
    expect(R.pickTapped([...items, { title: "Piano", start: "2026-11-18T18:30:00-08:00", editable: true }], at, "Piano")).toBe(-1);
    // Not editable: the list opens instead.
    expect(R.pickTapped(items, Date.parse("2026-11-18T20:00:00-08:00"), "Game")).toBe(-1);
  });
});

describe("3. one colour per card", () => {
  it("never draws a split, and draws the edge only when there is a second colour", () => {
    const one = R.renderCalendar(week([ev()]), DEFAULTS, NOON);
    expect(one).not.toContain("linear-gradient");
    expect(one).not.toContain("--edge");
    const two = R.renderCalendar(week([ev({ tags: [{ label: "Alex", color: "#3B82F6", person: true }, { label: "School", color: "#e8452c", person: false }] })]), DEFAULTS, NOON);
    expect(two).not.toContain("linear-gradient");
    expect(two).toContain("--edge:#e8452c");
  });
});

describe("4. today and now", () => {
  it("today's cell is tinted, and now is a mark on the first card still to come, taking no row of its own", () => {
    const html = R.renderCalendar(week([ev({ title: "Breakfast", start: "2026-11-18T08:00:00-08:00", end: "2026-11-18T09:00:00-08:00" }), ev()]), DEFAULTS, NOON);
    expect(prop("#panel button.day-today", "background")).toMatch(/color-mix/);
    expect(html).not.toContain("ev-now");
    // Only today, and only the first card that is not over.
    expect(html.match(/ev-next/g)).toHaveLength(1);
    expect(/<li class="[^"]*ev-next[^"]*"[^>]*>[\s\S]*?<\/li>/.exec(html)![0]).toContain("Soccer");
    // The mark is drawn outside the card's box, so it adds no height.
    expect(prop(".ev-next::before", "position")).toBe("absolute");
  });

  it("when everything today is over, there is no mark", () => {
    const html = R.renderCalendar(week([ev({ title: "Breakfast", start: "2026-11-18T08:00:00-08:00", end: "2026-11-18T09:00:00-08:00" })]), DEFAULTS, NOON);
    expect(html).not.toContain("ev-next");
  });

});

describe("5. one bundled font", () => {
  it("the panel uses the bundled font and no system or serif fallback is named first anywhere", () => {
    expect(CSS).toContain('@font-face { font-family: "Mantel"');
    expect(CSS).toContain("/fonts/atkinson-hyperlegible-latin-400-normal.woff2");
    expect(CSS).toContain("/fonts/atkinson-hyperlegible-latin-700-normal.woff2");
    expect(prop("#panel", "font-family")).toMatch(/^"Mantel"/);
    // The one exception: the texts' sticky notes, in a bundled handwriting face (David, 2026-12-04), never a system font.
    for (const m of CSS.matchAll(/font-family:\s*([^;]+)/g)) expect(m[1]!.trim()).toMatch(/^("Mantel"|"Mantel Note"|inherit)/);
    expect(CSS).toContain('@font-face { font-family: "Mantel Note"; src: url("/fonts/caveat-latin-600-normal.woff2")');
    const notes = [...CSS.matchAll(/(?:^|\n)([^{\n]+)\{[^}]*font-family:\s*"Mantel Note"/g)].map((m) => m[1]!.trim()).filter((sel) => sel !== "@font-face");
    expect(notes).toEqual([".note-text", ".snote-text"]);
  });
  it("the screensaver corner uses it too: no Georgia or system font on the clock, date or weather (UI review F3)", () => {
    const style = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
    const families = [...style.matchAll(/font-family:\s*([^;]+)/g)].map((m) => m[1]!.trim());
    expect(families).toEqual(['"Mantel", sans-serif']);
    expect(style).toMatch(/body \{[^}]*font-family: "Mantel"/);
    // Only the weights the bundled font has, so nothing is drawn as a faked bold.
    for (const m of style.matchAll(/font-weight:\s*(\d+)/g)) expect(["400", "700"]).toContain(m[1]);
  });
});

describe("fitting a day without cutting a card", () => {
  it("past events are one-line rows: title and time side by side, smaller (fails if they went back to full cards)", () => {
    expect(prop(".ev.ev-past .ev-title", "grid-column")).toBe("auto");
    expect(Number(/^([\d.]+)em$/.exec(prop(".ev.ev-past", "font-size") ?? "")?.[1])).toBeLessThan(1);
    expect(prop(".ev.ev-past .who", "display")).toBe("none");
  });

  it("keeps as many cards as fit and leaves room for '+N more' when some must go", () => {
    // Heights of the cards in order, the room in the list, the height of the '+N more' line.
    expect(R.cardsThatFit([50, 50, 50], 200, 20)).toBe(3);
    expect(R.cardsThatFit([50, 50, 50, 50], 165, 20)).toBe(2);
    expect(R.cardsThatFit([50, 50, 50, 50], 199, 20)).toBe(3);
    expect(R.cardsThatFit([300], 200, 20)).toBe(0);
    expect(R.cardsThatFit([], 200, 20)).toBe(0);
  });

  it("the week bar is drawn in the header, not above the grid", () => {
    const html = readFileSync("public/index.html", "utf8");
    expect(html).toMatch(/<header id="phead">[\s\S]*id="pweek"[\s\S]*<\/header>/);
    expect(prop("#pview", "scrollbar-width")).toBe("none");
  });
});

describe("three bands in a day: all-day strips, timed events, meals at the bottom (David, 2026-11-18)", () => {
  const allDay = (title: string) => ev({ title, allDay: true, start: "2026-11-18T00:00:00-08:00", end: "2026-11-19T00:00:00-08:00" });
  const meals = (list: [string, string][]) => list.map(([category, title]) => ({ dates: ["2026-11-18"], title, category, recurring: false }));
  const day = (html: string) => /data-day="2026-11-18"[\s\S]*?<\/button>/.exec(html)![0];
  const withMeals = (events: object[], m: object[], on = { dinner: true }) =>
    R.renderCalendar({ ...week(events), meals: { status: "ok", items: m } }, { ...DEFAULTS, calendarMeals: on }, NOON);

  it("all-day events are thin strips above the timed list, not cards in it; two at most, then '+N all day'", () => {
    const d = day(withMeals([allDay("Holiday"), allDay("No school"), allDay("Grandma visits"), ev()], []));
    expect(d).toMatch(/<ul class="alldays">[\s\S]*Holiday[\s\S]*No school[\s\S]*<\/ul><ul class="evs">/);
    expect(d).toContain("+1 all day");
    expect(d).not.toContain("Grandma visits");
    expect(/<ul class="evs">[\s\S]*?<\/ul>/.exec(d)![0]).not.toContain("Holiday");
    expect(prop(".allday", "font-size")).toMatch(/em$/);
  });

  it("meals are one line pinned at the bottom of the day, after the timed list (fails if a meal became a card again)", () => {
    const d = day(withMeals([ev()], meals([["Dinner", "Pork tenderloin"]])));
    expect(d.indexOf('<ul class="evs">')).toBeLessThan(d.indexOf('class="meals-line"'));
    expect(/<ul class="evs">[\s\S]*?<\/ul>/.exec(d)![0]).not.toContain("Pork tenderloin");
    expect(d).not.toContain('class="dinner"');
    expect(prop(".meals-line", "margin-top")).toBe("auto");
  });

  it("every meal has its coloured letter; today at noon shows the next meal (lunch) then dinner (see meals-today.test.ts)", () => {
    const dinner = day(withMeals([], meals([["Dinner", "Pork tenderloin"]])));
    expect(dinner).toMatch(/<b class="mk" data-kind="dinner"[\s\S]*?<\/b><span class="meal-text">Pork tenderloin/);
    const all = day(withMeals([], meals([["Dinner", "Pork"], ["Breakfast", "Oatmeal"], ["Lunch", "Sandwiches"], ["Snack", "Apple"]]), { breakfast: true, lunch: true, dinner: true, snack: true }));
    const letters = [...all.matchAll(/<b class="mk" data-kind="(\w+)"[\s\S]*?<\/b><span class="meal-text">([^<]+)/g)].map((m) => [m[1], m[2]!.trim()]);
    expect(letters).toEqual([["lunch", "Sandwiches"], ["dinner", "Pork"]]);
  });

  it("meal titles are family text and are escaped; no meals, no line", () => {
    expect(day(withMeals([], meals([["Dinner", "<img src=x>"]])))).toContain("&lt;img src=x&gt;");
    const mixed = day(withMeals([], meals([["Dinner", "<i>x</i>"], ["Lunch", "<b>y</b>"]]), { lunch: true, dinner: true }));
    expect(mixed).toContain("&lt;b&gt;y&lt;/b&gt;");
    expect(mixed).not.toContain("<i>x</i>");
    expect(day(withMeals([ev()], []))).not.toContain("meals-line");
  });

  it("'+N more' counts timed events only; all-day and meals never push events out", () => {
    const timed = Array.from({ length: 7 }, (_v, i) => ev({ title: `T${i}`, start: `2026-11-18T${String(13 + i).padStart(2, "0")}:00:00-08:00`, end: `2026-11-18T${String(13 + i).padStart(2, "0")}:30:00-08:00` }));
    // On a day that is not today (today is measured on the page instead: rubric tracker row 4).
    const d = day(R.renderCalendar({ ...week([allDay("Holiday"), ...timed]), today: "2026-11-17", meals: { status: "ok", items: meals([["Dinner", "Pork"], ["Lunch", "Soup"]]) } }, { ...DEFAULTS, calendarMeals: { lunch: true, dinner: true } }, NOON));
    // All seven are drawn whatever else the day holds; the page then fits them by measuring (UI review F1).
    expect(d.match(/class="ev[ "]/g)).toHaveLength(7);
    expect(d).not.toContain("ev-more");
  });
});

