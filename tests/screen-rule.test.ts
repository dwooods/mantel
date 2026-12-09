/**
 * The Screen tab says which rule wins (David, 2026-12-09: sleep and the calendar times were on two tabs and he
 * couldn't tell which one wins). The words come from fixed rules, and they must agree with what the wall does:
 * `asleep` (sleep hours) beats the calendar times in `nextMode`.
 *
 * Each test names the production change that would make it fail.
 */
import { describe, expect, it } from "vitest";
import { DEFAULTS, type Settings } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const at = (m: number) => new Date(2026, 11, 9, Math.floor(m / 60), m % 60);
const with_ = (patch: Partial<Settings>): Settings => ({ ...DEFAULTS, ...patch });

describe("inSleep: the part of a calendar time in sleep hours", () => {
  it("names exactly the minutes the wall keeps dark, for sleep that crosses midnight and sleep that does not (fails if the overlap were off by a span or ignored midnight)", () => {
    const sleeps = [{ enabled: true, from: 1260, to: 390 }, { enabled: true, from: 1200, to: 420 }, { enabled: true, from: 60, to: 300 }, { enabled: true, from: 1380, to: 30 }];
    const wins = [{ from: 360, to: 510 }, { from: 0, to: 1440 }, { from: 1230, to: 1440 }, { from: 390, to: 420 }, { from: 600, to: 700 }];
    for (const sleep of sleeps) {
      for (const w of wins) {
        const spans = R.inSleep(sleep, w) as [number, number][];
        for (let m = w.from; m < w.to; m++) {
          const named = spans.some(([a, b]) => m >= a && m < b);
          expect(named, `${JSON.stringify(sleep)} ${JSON.stringify(w)} minute ${m}`).toBe(R.asleep(sleep, at(m)));
        }
      }
    }
  });
});

describe("screenRule: which one wins, in words", () => {
  it("David's case: dark until 6:30, a 6:00 calendar time stays dark until 6:30 (fails if the clash were not named)", () => {
    const s = with_({ sleep: { enabled: true, from: 1260, to: 390 }, schedule: { times: [{ from: 360, to: 510, days: [1, 2, 3, 4, 5] }] } });
    expect(R.screenRule(s)).toEqual(["Sleep wins: 6:00 AM to 6:30 AM (weekdays) stays dark."]);
  });

  it("with no clash still says sleep wins (fails if the precedence line went)", () => {
    expect(R.screenRule(with_({ sleep: { enabled: true, from: 1260, to: 390 } }))).toEqual(["Sleep wins if a time above falls in sleep hours."]);
    // The defaults do not clash (2026-12-09: sleep ends at 6:30 AM as the first weekday time starts; it ran to 7:00 before).
    expect(R.screenRule(DEFAULTS)).toEqual(["Sleep wins if a time above falls in sleep hours."]);
  });

  it("names several clashes, one running to midnight (fails if 1440 printed as a bad time)", () => {
    const s = with_({ sleep: { enabled: true, from: 1320, to: 420 }, schedule: { times: [{ from: 1260, to: 1440, days: [0, 6] }, { from: 360, to: 480, days: [3] }] } });
    expect(R.screenRule(s)).toEqual(["Sleep wins: 10:00 PM to 12:00 AM (weekends), 6:00 AM to 7:00 AM (Wed) stay dark."]);
  });

  it("says nothing with Sleep off or no times, or a time with no days (fails if it claimed a rule that is not in force)", () => {
    expect(R.screenRule(with_({ sleep: { ...DEFAULTS.sleep, enabled: false } }))).toEqual([]);
    expect(R.screenRule(with_({ schedule: { times: [] } }))).toEqual([]);
    expect(R.screenRule(with_({ sleep: { enabled: true, from: 1260, to: 390 }, schedule: { times: [{ from: 360, to: 510, days: [] }] } }))).toEqual([]);
  });

  it("is drawn under Sleep's times on Display (fails if the rule were not on the page)", () => {
    const html = R.renderSettings(DEFAULTS, { week: {}, photos: 0, persistent: true }, "display") as string;
    expect(html).toMatch(/\+ Add a time<\/button><p class="set-rule">Sleep wins if a time above falls in sleep hours\.<\/p><\/section>/);
  });
});

describe("the words for a time's days, and the time", () => {
  it("says every day, weekdays, weekends, no days, or the days Monday first", () => {
    expect(R.daysLabel([0, 1, 2, 3, 4, 5, 6])).toBe("every day");
    expect(R.daysLabel([1, 2, 3, 4, 5])).toBe("weekdays");
    expect(R.daysLabel([6, 0])).toBe("weekends");
    expect(R.daysLabel([])).toBe("no days");
    expect(R.daysLabel([0, 1, 3])).toBe("Mon, Wed, Sun");
  });
  it("drops the first AM or PM when both ends share it", () => {
    expect(R.calendarTimeLabel({ from: 390, to: 510, days: [1] })).toBe("6:30 to 8:30 AM, Mon");
    expect(R.calendarTimeLabel({ from: 660, to: 780, days: [1] })).toBe("11:00 AM to 1:00 PM, Mon");
    expect(R.calendarTimeLabel({ from: 1380, to: 1440, days: [1] })).toBe("11:00 PM to 12:00 AM, Mon");
  });
});

describe("a calendar time's sheet", () => {
  const sleep = { enabled: true, from: 1260, to: 390 };
  it("shows its times, Monday-first day chips with its days pressed, and Save; Remove only for one that exists", () => {
    const html = R.renderCalendarTime({ i: 2, from: 450, to: 600, days: [0, 6] }, sleep) as string;
    const chips = [...html.matchAll(/data-ct-day="(\d)" aria-pressed="(true|false)">(\w+)</g)].map((m) => `${m[3]}:${m[2]}`);
    expect(chips).toEqual(["Mon:false", "Tue:false", "Wed:false", "Thu:false", "Fri:false", "Sat:true", "Sun:true"]);
    expect(html).toContain('data-ct="remove"');
    expect(html).toContain('data-ct="save">Save<');
    const fresh = R.renderCalendarTime({ i: null, from: 420, to: 480, days: [0, 1, 2, 3, 4, 5, 6] }, sleep) as string;
    expect(fresh).not.toContain('data-ct="remove"');
    expect(fresh).toContain('data-ct="save">Add<');
  });
  it("names the part in sleep hours, and will not save with no days (fails if a dead time could be saved)", () => {
    expect(R.renderCalendarTime({ i: 0, from: 360, to: 510, days: [1] }, sleep)).toContain("Sleep wins: 6:00 AM to 6:30 AM is in sleep hours");
    expect(R.renderCalendarTime({ i: 0, from: 360, to: 510, days: [1] }, { ...sleep, enabled: false })).toContain("The calendar stays up at this time");
    const none = R.renderCalendarTime({ i: 0, from: 600, to: 660, days: [] }, sleep) as string;
    expect(none).toContain("Pick at least one day.");
    expect(none).toContain('data-ct="save" disabled');
  });
});
