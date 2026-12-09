/**
 * Settings > Schedule (David, 2026-12-09: "they are on different pages and not knowing which one wins"): the wall's
 * sleep hours, the calendar's times and the screensaver in one tab, with what the screen does now and next in words,
 * and a note where a calendar time falls in sleep hours (sleep wins, so that part stays dark).
 *
 * Each test names the production change that would make it fail.
 */
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

// David's own case: dark 9 PM to 6:30 AM, the calendar kept up 6 to 8:30 AM on weekdays.
const DAVID = {
  ...DEFAULTS,
  sleep: { enabled: true, from: 1260, to: 390 },
  schedule: { enabled: true, weekdays: [{ from: 360, to: 510 }, { from: 960, to: 1140 }], weekends: [{ from: 450, to: 600 }] },
  idleSeconds: 300,
};
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m); // December 2026: the 9th is a Wednesday.

describe("what the screen does now and next", () => {
  it("at 6 AM on a weekday with sleep until 6:30: dark until 6:30, then the calendar (fails if the calendar's time won over sleep)", () => {
    expect(R.screenPlan(DAVID, at(9, 6, 0))).toEqual({ now: "Dark until 6:30 AM", next: "Calendar up until 8:30 AM" });
  });

  it("between calendar times: the screensaver, with its idle minutes, until the next one", () => {
    expect(R.screenPlan(DAVID, at(9, 10, 17))).toEqual({ now: "Screensaver after 5 min with no touch, until 4:00 PM", next: "Calendar up until 7:00 PM" });
  });

  it("names tomorrow and later days (fails if a time on another day read as today)", () => {
    expect(R.screenPlan(DAVID, at(9, 22, 0))).toEqual({ now: "Dark until 6:30 AM tomorrow", next: "Calendar up until 8:30 AM tomorrow" });
    // Friday night: the weekend's calendar starts at 7:30, after sleep, so the screensaver runs in between.
    expect(R.screenPlan(DAVID, at(11, 22, 0)).next).toBe("Screensaver after 5 min with no touch, until 7:30 AM tomorrow");
    expect(R.screenPlan({ ...DAVID, sleep: { ...DAVID.sleep, enabled: false }, schedule: { enabled: true, weekdays: [], weekends: [{ from: 600, to: 660 }] } }, at(9, 12)))
      .toEqual({ now: "Screensaver after 5 min with no touch, until 10:00 AM Sat", next: "Calendar up until 11:00 AM Sat" });
  });

  it("with sleep and the schedule off, nothing changes: the screensaver all the time and no Next", () => {
    const off = { ...DAVID, sleep: { ...DAVID.sleep, enabled: false }, schedule: { ...DAVID.schedule, enabled: false } };
    expect(R.screenPlan(off, at(9, 6))).toEqual({ now: "Screensaver after 5 min with no touch, all the time", next: null });
  });

  it("agrees with the wall's own rule (nextMode) at every minute of a week (fails if either changed which one wins)", () => {
    const mode = { sleep: "dark", panel: "calendar", show: "screensaver" } as Record<string, string>;
    for (let i = 0; i < 7 * 1440; i++) {
      const t = new Date(at(6, 0).getTime() + i * 60_000);
      const inWindow = R.inCalendarWindow(DAVID.schedule, t);
      const left = R.nextMode({ mode: "panel", manualShow: false, manualSleep: false, inWindow, wasInWindow: inWindow, idleMs: Infinity, idleLimitMs: 300_000, asleep: R.asleep(DAVID.sleep, t) });
      expect(R.screenAt(DAVID, t), t.toString()).toBe(mode[left.mode]);
    }
  });
});

describe("calendar times inside sleep hours", () => {
  it("names the part that stays dark (fails if overlaps went unnoticed)", () => {
    expect(R.sleepOverlaps(DAVID)).toEqual(["weekdays 6:00 AM to 6:30 AM"]);
  });

  it("says it once when weekdays and weekends overlap the same", () => {
    expect(R.sleepOverlaps({ ...DAVID, schedule: { ...DAVID.schedule, weekends: DAVID.schedule.weekdays } })).toEqual(["every day 6:00 AM to 6:30 AM"]);
  });

  it("finds calendar times on both sides of midnight when sleep crosses it (fails if the overnight rule were read as one span)", () => {
    const s = { ...DAVID, schedule: { enabled: true, weekdays: [{ from: 1200, to: 1290 }], weekends: [{ from: 0, to: 60 }] } };
    expect(R.sleepOverlaps(s)).toEqual(["weekdays 9:00 PM to 9:30 PM", "weekends 12:00 AM to 1:00 AM"]);
  });

  it("is empty when nothing overlaps, or sleep or the schedule is off", () => {
    expect(R.sleepOverlaps({ ...DAVID, sleep: { ...DAVID.sleep, to: 360 } })).toEqual([]);
    expect(R.sleepOverlaps({ ...DAVID, sleep: { ...DAVID.sleep, enabled: false } })).toEqual([]);
    expect(R.sleepOverlaps({ ...DAVID, schedule: { ...DAVID.schedule, enabled: false } })).toEqual([]);
  });
});

describe("the Schedule tab", () => {
  const STATUS = { week: {}, photos: 0, persistent: true };
  const tab = (s: object, now: Date) => R.renderSettings(s, { ...STATUS, now }, "schedule") as string;

  it("shows Now and Next for the wall's clock (fails if the plan were not drawn, or drawn for another time)", () => {
    const html = tab(DAVID, at(9, 6));
    expect(html).toContain('<span class="set-fixed set-plan-now">Dark until 6:30 AM</span>');
    expect(html).toContain("Calendar up until 8:30 AM");
  });

  it("shows the amber note in place of the plain rule when a calendar time is in sleep hours, and only then", () => {
    const html = tab(DAVID, at(9, 6));
    expect(html).toContain('<p class="set-warn">Dark anyway, because sleep comes first: weekdays 6:00 AM to 6:30 AM.</p>');
    expect(html).not.toContain("Sleep comes first, then the calendar's times.");
    const clear = tab({ ...DAVID, sleep: { ...DAVID.sleep, to: 360 } }, at(9, 6));
    expect(clear).not.toContain("set-warn");
    expect(clear).toContain("Sleep comes first, then the calendar's times.");
  });

  it("has Sleep, the screensaver's start and the calendar's times all on it (fails if one went back to another tab)", () => {
    const html = tab(DAVID, at(9, 6));
    for (const c of ['data-set="sleep.enabled"', 'data-clock="sleep.from"', 'data-clock="sleep.to"', 'data-step="idleSeconds"', 'data-set="schedule.enabled"', 'data-win-add="weekdays"']) expect(html, c).toContain(c);
  });
});
