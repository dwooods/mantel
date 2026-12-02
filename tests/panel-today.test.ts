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

describe("criterion 2: the glance lands on today and the time now", () => {
  it("the now mark names the time in the household's zone (fails if the time label went)", () => {
    const html = R.renderCalendar(week([ev()]), DEFAULTS, Date.parse("2026-11-18T12:05:00-08:00"));
    const next = /<li class="[^"]*ev-next[^"]*"[^>]*>/.exec(html)![0];
    expect(next).toContain('data-now="12:05 PM"');
    expect(prop(".ev-next::after", "content")).toBe("attr(data-now)");
  });

  it("the now mark is thicker than before (at least 0.24em)", () => {
    const line = /border-top:\s*([\d.]+)em/.exec(prop(".ev-next::before", "border-top") ? `border-top: ${prop(".ev-next::before", "border-top")}` : "")!;
    expect(Number(line[1])).toBeGreaterThanOrEqual(0.24);
  });

  it("when today has nothing left, the now line still shows the time, below the day's events", () => {
    const html = R.renderCalendar(week([ev({ start: "2026-11-18T08:00:00-08:00", end: "2026-11-18T09:00:00-08:00" })]), DEFAULTS, Date.parse("2026-11-18T19:40:00-08:00"));
    expect(html).not.toContain("ev-next");
    const today = /<button[^>]*day-today[\s\S]*?<\/button>/.exec(html)![0];
    expect(today).toMatch(/<div class="now-end">[^<]*7:40 PM[^<]*<\/div>/);
    // Outside the list the page trims to fit, so it is never hidden behind "+N more".
    expect(today.indexOf("now-end")).toBeGreaterThan(today.indexOf("</ul>"));
  });

  it("only today gets a now line or a now time", () => {
    const html = R.renderCalendar(week([ev({ start: "2026-11-19T18:30:00-08:00", end: "2026-11-19T19:30:00-08:00" })]), DEFAULTS, NOON);
    const others = html.replace(/<button[^>]*day-today[\s\S]*?<\/button>/, "");
    expect(others).not.toContain("data-now");
    expect(others).not.toContain("now-end");
  });

  it("today's card is tinted at least 14% and outlined at least 0.2em (fails if it went back to faint)", () => {
    const bg = prop("#panel button.day-today", "background")!;
    expect(Number(/var\(--accent\)\s+(\d+)%/.exec(bg)![1])).toBeGreaterThanOrEqual(14);
    expect(em(prop("#panel button.day-today", "border")!.split(" ")[0]!)).toBeGreaterThanOrEqual(0.2);
  });

  it("today has one marker in its header, the date in the accent, and says Today to a screen reader (rubric tracker rows 5, 13)", () => {
    const html = R.renderCalendar(week([]), DEFAULTS, NOON);
    const head = /<button[^>]*day-today[\s\S]*?<\/header>/.exec(html)![0];
    expect(head).not.toContain(">Today<");
    expect(head).not.toContain("day-tag");
    expect(head).toMatch(/<span class="day-num" aria-label="Today, \d+">/);
    expect(prop(".day-today .day-num", "background")).toBe("var(--accent)");
  });

  it("red has one job: the now line, through --now (rubric tracker row 13)", () => {
    expect(CSS).not.toMatch(/#c8372d/i);
    expect(CSS).toMatch(/--now: #[0-9a-f]{6};/i);
    for (const sel of [".ev-next::before", ".ev-next::after", ".now-end", ".now-end::before"]) expect(prop(sel, sel === ".now-end" ? "color" : sel === ".ev-next::after" ? "background" : "border-top")).toContain("var(--now)");
  });

  it("today's dinner is in ink, not the muted brown of other days", () => {
    expect(prop(".day-today .meals-line", "color")).toBe("var(--ink)");
  });
});
