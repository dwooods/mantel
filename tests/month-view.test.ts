/**
 * The month view (David, 2026-11-27): the calendar month, chosen with Week / Month chips left of the bar.
 * The wiring is checked in jsdom by scripts/month-wiring.mjs (not in `npm test`).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyPatch, DEFAULTS } from "../src/settings.js";
// @ts-expect-error the page's own module has no types
import * as R from "../public/panel-render.mjs";

const TODAY = "2026-11-27"; // a Friday
const TZ = "America/Los_Angeles";
const SETTINGS = {
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "month" },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  textSize: "medium",
};
const ad = (title: string, from: string, to: string, id = title + from) => ({ id, title, start: `${from}T00:00:00-08:00`, end: `${to}T00:00:00-08:00`, allDay: true, tags: [] });
const ev = (title: string, date: string, h: number) => ({ id: title + date, title, start: `${date}T${String(h).padStart(2, "0")}:00:00-08:00`, end: `${date}T${String(h + 1).padStart(2, "0")}:00:00-08:00`, allDay: false, tags: [] });
const data = (events: unknown[], meals: unknown[] = []) => ({
  today: TODAY,
  timezone: TZ,
  events: { status: "ok", items: events },
  meals: { status: "ok", items: meals },
  profiles: { status: "ok", items: [] },
  labels: { status: "ok", items: [] },
});
const html = (d: unknown, offset = 0) => R.renderMonth(d, SETTINGS, Date.parse("2026-11-27T16:00:00-08:00"), offset) as string;
const cell = (out: string, date: string) => {
  const at = out.indexOf(`data-day="${date}"`);
  return at === -1 ? "" : out.slice(at, out.indexOf("</button>", at));
};

describe("the month grid", () => {
  it("is the calendar month in whole weeks, Sunday first", () => {
    const g = R.monthGrid(TODAY, "sunday", 0);
    expect(g.ym).toBe("2026-11");
    expect(g.rows).toHaveLength(5);
    expect(g.rows[0][0]).toBe("2026-11-01");
    expect(g.rows[4][6]).toBe("2026-12-05");
  });
  it("starts on Monday when the week does, and on Sunday for a rolling week", () => {
    expect(R.monthGrid(TODAY, "monday", 0).rows[0][0]).toBe("2026-10-26");
    expect(R.monthGrid(TODAY, "today", 0).rows[0][0]).toBe("2026-11-01");
  });
  it("takes six rows when the month needs them, and moves by months", () => {
    const may = R.monthGrid(TODAY, "sunday", 6);
    expect(may.ym).toBe("2027-05");
    expect(may.rows).toHaveLength(6);
    expect(R.monthGrid(TODAY, "sunday", 1).ym).toBe("2026-12");
    expect(R.monthGrid(TODAY, "sunday", 2).ym).toBe("2027-01");
  });
});

describe("what the month reads", () => {
  it("asks for every week it shows, two weeks at a time, and no more", () => {
    const g = R.monthGrid(TODAY, "sunday", 0);
    const w = R.monthWindows(TODAY, "sunday", g) as number[];
    expect(w).toEqual([-3, -1, 1]);
    // Each reading covers its week and the next: together every row, from -3 to +1.
    const covered = new Set(w.flatMap((k) => [k, k + 1]));
    for (let k = -3; k <= 1; k++) expect(covered.has(k)).toBe(true);
  });
  it("never asks for a week the Pi will not read (4 back, 52 ahead)", () => {
    for (let m = -1; m <= 13; m++) {
      for (const k of R.monthWindows(TODAY, "sunday", R.monthGrid(TODAY, "sunday", m)) as number[]) {
        expect(k).toBeGreaterThanOrEqual(-4);
        expect(k).toBeLessThanOrEqual(52);
      }
    }
  });
  it("goes only to months it can read whole: this one, and the next twelve", () => {
    expect(R.monthReadable(TODAY, "sunday", 0)).toBe(true);
    expect(R.monthReadable(TODAY, "sunday", 12)).toBe(true);
    expect(R.monthReadable(TODAY, "sunday", 13)).toBe(false);
    expect(R.monthReadable(TODAY, "sunday", -1)).toBe(false);
  });
  it("this month is always shown, with days before what can be read marked, not shown as empty", () => {
    // Sunday Aug 31, 2025: the month's first row (from Jul 27) is five weeks back.
    const today = "2025-08-31";
    expect(R.monthReadable(today, "sunday", 0)).toBe(true);
    const d = { ...data([ev("Old", "2025-07-28", 9), ev("Seen", "2025-08-04", 9)]), today };
    const out = R.renderMonth(d, SETTINGS, Date.parse("2025-08-31T12:00:00-07:00"), 0) as string;
    expect(out.match(/mday-unread/g)).toHaveLength(7);
    expect(out).toContain("Seen");
    expect(out).not.toContain("Old");
  });
});

describe("how often the month's other weeks are read", () => {
  it("every 15 minutes while someone touched the screen in the last 15, every hour otherwise", () => {
    expect(R.monthKeepMs(0)).toBe(15 * 60_000);
    expect(R.monthKeepMs(15 * 60_000 - 1)).toBe(15 * 60_000);
    expect(R.monthKeepMs(15 * 60_000)).toBe(60 * 60_000);
    expect(R.monthKeepMs(8 * 3600_000)).toBe(60 * 60_000);
  });
});

describe("merging the readings", () => {
  it("inside this week and next, only the wall's own fresh reading counts", () => {
    const old = data([ev("Practice", "2026-11-24", 12), ev("Later game", "2026-12-10", 18)], [{ title: "Old tacos", category: "Dinner", dates: ["2026-11-24", "2026-12-10"], recurring: true }]);
    // Since the old reading, the practice moved to 1 PM.
    const now = data([{ ...ev("Practice", "2026-11-24", 13) }], [{ title: "Tacos", category: "Dinner", dates: ["2026-11-24"], recurring: false }]);
    const m = R.mergeReadings([old], { data: now, from: "2026-11-22", to: "2026-12-05" });
    const titles = m.events.items.map((e: { title: string; start: string }) => `${e.title} ${e.start.slice(11, 13)}`).sort();
    expect(titles).toEqual(["Later game 18", "Practice 13"]);
    expect(m.meals.items.map((x: { title: string; dates: string[] }) => `${x.title} ${x.dates.join(",")}`).sort()).toEqual(["Old tacos 2026-12-10", "Tacos 2026-11-24"]);
  });
  it("an all-day event that reaches into this week comes only from the fresh reading", () => {
    const span = ad("Break", "2026-11-20", "2026-11-25");
    const m = R.mergeReadings([data([span])], { data: data([]), from: "2026-11-22", to: "2026-12-05" });
    expect(m.events.items).toHaveLength(0);
  });
  it("keeps each event once, even one that runs across two readings", () => {
    const school = ad("No school", "2026-11-28", "2026-12-02");
    const a = data([school, ev("Game", "2026-11-28", 18)]);
    const b = data([school, ev("Practice", "2026-12-01", 12)]);
    const m = R.mergeReadings([a, b]);
    expect(m.events.items.map((e: { title: string }) => e.title).sort()).toEqual(["Game", "No school", "Practice"]);
  });
  it("reports a reading that failed", () => {
    const a = data([]);
    const b = { ...data([]), events: { status: "unavailable", items: [] } };
    expect(R.mergeReadings([a, b]).events.status).toBe("unavailable");
    expect(R.mergeReadings([])).toBe(null);
  });
});

describe("drawing the month", () => {
  it("draws an all-day event as one bar across the days it covers, within the week", () => {
    const out = html(data([ad("No school", "2026-11-23", "2026-11-28")]));
    expect(out).toMatch(/class="mbar[^"]*" style="grid-column:2 \/ 7;--lane:0;/);
    expect(out.match(/No school/g)).toHaveLength(1);
  });
  it("splits a bar at the end of the week", () => {
    const out = html(data([ad("Break", "2026-11-26", "2026-12-02")]));
    expect(out).toMatch(/grid-column:5 \/ 8;--lane:0/);
    expect(out).toMatch(/grid-column:1 \/ 4;--lane:0/);
  });
  it("draws at most two rows of bars; the rest count in each day's \"+N more\"", () => {
    const out = html(data([ad("A", "2026-11-23", "2026-11-25"), ad("B", "2026-11-23", "2026-11-24"), ad("C", "2026-11-23", "2026-11-24")]));
    expect(out.match(/class="mbar/g)).toHaveLength(2);
    expect(cell(out, "2026-11-23")).toContain("+1 more");
    expect(cell(out, "2026-11-25")).not.toContain("more");
  });
  it("lists a day's timed events with their start, then its meals last, one line each (UI review F2)", () => {
    const out = html(data([ev("Practice", "2026-11-24", 12)], [{ title: "Tacos", category: "Dinner", dates: ["2026-11-24"], recurring: false }]));
    const c = cell(out, "2026-11-24");
    expect(c.indexOf("Practice")).toBeLessThan(c.indexOf("Tacos"));
    expect(c).toMatch(/<span class="mev-time">12 PM<\/span><span class="ev-title">Practice<\/span>/);
  });
  it("pins dinner, and only dinner, so the page never hides it behind \"+N more\" (David, 2026-12-02)", () => {
    const d = data([ev("Practice", "2026-11-24", 12)], [
      { title: "Tacos", category: "Dinner", dates: ["2026-11-24"], recurring: false },
      { title: "Eggs", category: "Breakfast", dates: ["2026-11-24"], recurring: false },
    ]);
    const out = R.renderMonth(d, { ...SETTINGS, calendarMeals: { ...SETTINGS.calendarMeals, breakfast: true } }, Date.parse("2026-11-27T16:00:00-08:00"), 0) as string;
    const c = cell(out, "2026-11-24");
    expect(c).toMatch(/<li class="mmeal" style="[^"]*"><span class="ev-title">Eggs</);
    expect(c).toMatch(/<li class="mmeal" data-pin="1"[^>]*><span class="ev-title">Tacos</);
    expect(c.match(/data-pin/g)).toHaveLength(1);
    expect(c).not.toContain("data-pin=\"1\" style=\"--bg");
  });
  it("marks today's events already over, and only today's, so the page hides them first (UI review F2)", () => {
    // 4 PM on today: the 6 AM swim is over, the 5 PM practice is not; yesterday's 6 AM is over but not today.
    const out = html(data([ev("Swim", TODAY, 6), ev("Practice", TODAY, 17), ev("Old", "2026-11-26", 6)]));
    const today = cell(out, TODAY);
    expect(today).toMatch(/class="mev[^"]*" data-over="1"[^>]*><span class="mev-time">6 AM<\/span><span class="ev-title">Swim</);
    expect(today.match(/data-over/g)).toHaveLength(1);
    expect(cell(out, "2026-11-26")).not.toContain("data-over");
  });
  it("marks today, and every day opens its sheet", () => {
    const out = html(data([]));
    expect(out).toContain(`class="mday mday-today" style="grid-column:6" data-day="${TODAY}"`);
    expect(out.match(/data-day="/g)).toHaveLength(35);
  });
  it("escapes what the family typed", () => {
    const out = html(data([ev('<img src=x onerror=1>', "2026-11-24", 9), ad("<b>x</b>", "2026-11-24", "2026-11-25")]));
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<b>x</b>");
  });
});

describe("the header in the month view", () => {
  it("names the month, steps by months, and shows Today away from this month", () => {
    const here = R.monthBar(TODAY, "sunday", 0) as string;
    expect(here).toContain("November 2026");
    expect(here).toMatch(/data-month="-1" aria-label="Month before" disabled/);
    expect(here).not.toContain('data-month="today"');
    const later = R.monthBar(TODAY, "sunday", 12) as string;
    expect(later).toContain("November 2027");
    expect(later).toMatch(/data-month="1" aria-label="Month after" disabled/);
    expect(later).toContain('data-month="today"');
  });
  it("Week and Month are two chips, the shown one lit", () => {
    expect(R.viewSwitch("month")).toMatch(/data-cal-view="month" aria-pressed="true"/);
    expect(R.viewSwitch("month")).toMatch(/data-cal-view="week" aria-pressed="false"/);
  });
  it("sit left of the week bar in the header", () => {
    const page = readFileSync("public/index.html", "utf8");
    expect(page.indexOf('id="pviews"')).toBeGreaterThan(-1);
    expect(page.indexOf('id="pviews"')).toBeLessThan(page.indexOf('id="pweek"'));
  });
});

describe("the setting", () => {
  it("starts on Week, keeps Month, and refuses anything else", () => {
    expect(DEFAULTS.calendar.view).toBe("week");
    const r = applyPatch(DEFAULTS, { calendar: { view: "month" } });
    expect(r.ok && r.settings.calendar.view).toBe("month");
    expect(r.ok && r.settings.calendar.weekStart).toBe(DEFAULTS.calendar.weekStart);
    expect(applyPatch(DEFAULTS, { calendar: { view: "day" } })).toEqual({ ok: false, error: "invalid" });
  });
});

describe("the page's wiring (source checks; behaviour in scripts/month-wiring.mjs)", () => {
  const src = readFileSync("public/panel.mjs", "utf8");
  it("reads the month's other weeks by how recently the screen was touched, and never while dark", () => {
    expect(src).toContain("const keepMs = R.monthKeepMs(Date.now() - state.lastInput);");
    expect(src).toMatch(/if \(state\.mode === "panel"\) ensureWeek\(k, keepMs\);/);
  });
  it("a touch on a month left alone reads its old weeks at once, without redrawing under the finger", () => {
    const input = src.slice(src.indexOf("function onInput("), src.indexOf("function wakePanel"));
    expect(input).toMatch(/idleFor >= R\.MONTH_KEEP_MS\) for \(const k of monthOffsets\(\)\) if \(k !== 0\) ensureWeek\(k, R\.MONTH_KEEP_MS\)/);
    expect(input).not.toMatch(/draw\(\);\s*\n\s*if \(state\.mode === "show"/);
  });
  it("this week and next come from the wall's own 5-minute reading", () => {
    expect(src).toContain("R.mergeReadings(readings.map((r) => (r && r.state === \"ok\" ? r.data : null)), fresh)");
  });
  it("left alone, it keeps Month but goes back to this month", () => {
    const tick = src.slice(src.indexOf("function tick()"), src.indexOf("const setPath"));
    // The idle block only: the mode change further down resets the month too.
    const idle = tick.slice(tick.indexOf("Left alone"), tick.indexOf("if (next.mode !== state.mode)"));
    expect(idle).toContain("state.monthOffset !== 0");
    expect(idle).toContain("state.monthOffset = 0;");
    expect(tick).not.toMatch(/view: "week"/);
  });
});
