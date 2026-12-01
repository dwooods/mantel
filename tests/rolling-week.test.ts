/**
 * Space for what matters (rubric criterion 6), David 2026-11-19, "put both in":
 * - a rolling week: "Week starts on: Today" shows today and the next six days;
 * - on a Sunday or Monday week, when every day in the top row is over, that row shrinks to fit
 *   its rows so the days still to come get the height.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyPatch, DEFAULTS } from "../src/settings.js";
import { WeekService } from "../src/week.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const week = (today: string) => ({
  generatedAt: "", timezone: TZ, today, range: { from: "2026-11-15", to: "2026-12-05" }, sources: { skylight: "ok", google: "ok" },
  profiles: { status: "ok", items: [] }, events: { status: "ok", items: [] }, meals: { status: "ok", items: [] },
});
const dates = (html: string) => [...html.matchAll(/data-day="(\d{4}-\d{2}-\d{2})"/g)].map((m) => m[1]);
const S = (weekStart: string) => ({ ...DEFAULTS, calendar: { ...DEFAULTS.calendar, weekStart } });

describe("rolling week", () => {
  it("the setting accepts today, and still refuses anything else", () => {
    expect(applyPatch(DEFAULTS, { calendar: { weekStart: "today" } }).ok).toBe(true);
    expect(applyPatch(DEFAULTS, { calendar: { weekStart: "tuesday" } }).ok).toBe(false);
  });

  it("starts the grid on today and runs seven days (Thursday 19 to Wednesday 25)", () => {
    expect(R.weekDays("2026-11-19", "today", 0)).toEqual(["2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25"]);
    expect(dates(R.renderCalendar(week("2026-11-19"), S("today"), Date.parse("2026-11-19T08:00:00-08:00")))).toEqual(R.weekDays("2026-11-19", "today", 0));
  });

  it("moves by whole weeks from today, back and forward", () => {
    expect(R.weekDays("2026-11-19", "today", 1)[0]).toBe("2026-11-26");
    expect(R.weekDays("2026-11-19", "today", -1)[0]).toBe("2026-11-12");
  });

  it("the week bar shows the seven days from today (no prefix since 2026-11-19)", () => {
    const bar = R.weekBar("2026-11-19", "today", 0);
    expect(bar).toContain("Nov 19 – 25");
    expect(bar).not.toContain("This week");
  });

  it("the Pi server reads from today, so the reading covers what the grid shows", async () => {
    const asked: string[] = [];
    const fetchFn = (async (u: string) => { asked.push(new URL(u).searchParams.get("from")!); return new Response("{}", { status: 500 }); }) as unknown as typeof fetch;
    const w = new WeekService({ baseUrl: "https://mantel.example.com", clientId: "your_client_id.access", clientSecret: "your_client_secret", fetchFn, now: () => new Date(2026, 10, 19, 8).getTime(), weekStart: () => "today", log: () => {} });
    await w.refresh();
    await w.weekAt(2);
    expect(asked).toEqual(["2026-11-19", "2026-12-03"]);
  });

  it("the settings page offers Today as a choice", () => {
    const html = R.renderSettings(DEFAULTS, { week: { state: "ok", fetchedAt: null }, photos: 0, persistent: true }, "calendar");
    expect(html).toMatch(/data-value="today"[^>]*>Today</);
  });
});

describe("a top row that is all over shrinks", () => {
  const now = Date.parse("2026-11-19T08:00:00-08:00");
  it("on Thursday of a Sunday week, the grid is marked so the top row fits its content", () => {
    expect(R.renderCalendar(week("2026-11-19"), S("sunday"), now)).toContain('class="week week-top-past"');
  });
  it("not when today is in the top row, not on another week, not on a rolling week", () => {
    expect(R.renderCalendar(week("2026-11-17"), S("sunday"), Date.parse("2026-11-17T08:00:00-08:00"))).not.toContain("week-top-past");
    expect(R.renderCalendar(week("2026-11-19"), S("sunday"), now, -1)).not.toContain("week-top-past");
    expect(R.renderCalendar(week("2026-11-19"), S("today"), now)).not.toContain("week-top-past");
  });
  it("not when past days are not dimmed (the person asked to see past days in full)", () => {
    const s = { ...DEFAULTS, calendar: { ...DEFAULTS.calendar, weekStart: "sunday", dimPast: false } };
    expect(R.renderCalendar(week("2026-11-19"), s, now)).not.toContain("week-top-past");
  });
  it("the shrunk row fits its content up to a cap, and the other row takes the rest", () => {
    const css = readFileSync("public/panel.css", "utf8");
    expect(css).toMatch(/\.week\.week-top-past\s*\{[^}]*grid-template-rows:\s*fit-content\(\d+%\)\s+minmax\(0,\s*1fr\)/);
  });
});
