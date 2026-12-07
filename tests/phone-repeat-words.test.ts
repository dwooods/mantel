/**
 * The phone's repeat words are the wall's (David, 2026-12-06: the phone should have the wall's repeat choices). The
 * phone ports the wall's describeRepeat, eventSkipsLine and default end; these tests fail if the two drift apart.
 * Pure functions only; the routes are in skylight-routes.test.ts.
 */
import { describe, expect, it } from "vitest";
import { defaultUntil, seriesOf, eventRepeatWords, skipsWords, storedRepeatWords, type RepeatUnit, type Weekday } from "../worker/repeat-words";
// @ts-expect-error plain .mjs module without types
import * as R from "../public/panel-render.mjs";

const DAYS = ["2026-11-20", "2026-01-31", "2026-02-28", "2028-02-29", "2026-12-06", "2026-03-15", "2027-10-29", "2026-11-30"];
const CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

describe("the phone says a repeat as the wall does", () => {
  it("every unit, interval, monthly choice and end matches the wall's describeRepeat (fails if either side's words change alone)", () => {
    let checked = 0;
    for (const date of DAYS) {
      for (const every of ["day", "week", "month", "year"] as RepeatUnit[]) {
        for (const interval of [1, 2, 3, 12]) {
          for (const monthlyOn of ["date", "weekday"] as const) {
            for (const until of [undefined, "2027-01-15"]) {
              const wall = R.describeRepeat(
                { every, interval, monthlyOn, until: until ?? null, ...(every === "week" ? { weekdays: [CODES[new Date(date + "T12:00:00Z").getUTCDay()]] } : {}) },
                date,
              );
              const phone = eventRepeatWords({ every, interval, ...(every === "month" ? { monthlyOn } : {}), ...(until ? { until } : {}) }, date);
              expect(phone, `${every} ${interval} ${monthlyOn} ${until} from ${date}`).toBe(wall);
              checked++;
            }
          }
        }
      }
    }
    expect(checked).toBe(DAYS.length * 4 * 4 * 2 * 2);
  });

  it("weekly on any set of days matches the wall's words (library 1.32.0; all 128 sets, every 1 and 2 weeks)", () => {
    let checked = 0;
    for (let mask = 1; mask < 128; mask++) {
      const weekdays = CODES.filter((_, i) => mask & (1 << i)) as Weekday[];
      for (const interval of [1, 2]) {
        const wall = R.describeRepeat({ every: "week", interval, weekdays, until: "2027-01-15" }, "2026-11-20");
        expect(eventRepeatWords({ every: "week", interval, weekdays, until: "2027-01-15" }, "2026-11-20"), weekdays.join()).toBe(wall);
        checked++;
      }
    }
    expect(checked).toBe(254);
    expect(eventRepeatWords({ every: "week", interval: 1, weekdays: ["MO", "WE", "FR"] }, "2026-11-20")).toBe("Every Monday, Wednesday and Friday");
  });

  it("a stored series says its rule as the library read it, and only says it repeats when the rule is not one Mantel reads", () => {
    const repeat = { every: "week", interval: 1, weekdays: ["MO", "WE", "FR"], until: "2027-04-23" };
    expect(storedRepeatWords(repeat, "2027-04-07")).toBe("Every Monday, Wednesday and Friday, until Apr 23, 2027");
    expect(storedRepeatWords({ every: "month", interval: 1, monthlyOn: "weekday", until: null }, "2026-12-07")).toBe("Every month on the first Monday");
    // The same words the wall's sheet uses for the same stored rule.
    expect(storedRepeatWords(repeat, "2027-04-07")).toBe(R.storedEventRepeat({ repeat, date: "2027-04-07" }));
    for (const raw of [null, undefined, { every: "other" }, { every: "week", interval: 1 }, { every: "week", weekdays: ["Friday"] }, "weekly"]) {
      expect(storedRepeatWords(raw, "2027-04-07"), JSON.stringify(raw)).toBeNull();
      expect(R.storedEventRepeat({ repeat: raw, date: "2027-04-07" })).toBe("Yes");
    }
  });

  it("spells a few rules the way the family reads them", () => {
    expect(eventRepeatWords({ every: "week", interval: 1, until: "2026-12-31" }, "2026-11-20")).toBe("Every Friday, until Dec 31, 2026");
    expect(eventRepeatWords({ every: "month", interval: 2, monthlyOn: "weekday" }, "2026-12-07")).toBe("Every 2 months on the first Monday");
    expect(eventRepeatWords({ every: "year", interval: 1 }, "2026-03-04")).toBe("Every year on March 4");
  });

  it("what a series skips matches the wall's eventSkipsLine", () => {
    for (const list of [[], ["2027-02"], ["2027-02", "2027-04"], ["2027"], ["2027-02", "2029", "2030"], ["bad", 4]]) {
      expect(skipsWords(list)).toBe(R.eventSkipsLine(list));
    }
  });

  it("a fresh form's end is the wall's default end (fails if the two defaults drift)", () => {
    for (const date of [...DAYS, "2026-12-31", "2026-10-31"]) {
      expect(defaultUntil(date), date).toBe(R.setRepeatUnit({ date, repeat: null }, "week").repeat.until);
    }
    expect(defaultUntil("")).toBe("");
  });
});

describe("a repeating preview needs the library's dates", () => {
  it("no dates, or none that read as days, means no series to show, so no Add (fails if Mantel showed a series with no dates)", () => {
    expect(seriesOf(undefined)).toBeNull();
    expect(seriesOf(null)).toBeNull();
    expect(seriesOf({ first: [], last: null, skipped: [] })).toBeNull();
    expect(seriesOf({ first: ["soon"], last: "2026-12-18" })).toBeNull();
    expect(seriesOf({ first: ["2026-11-20", "x"], last: "2026-12-18", skipped: ["2027-02"] })).toEqual({ first: ["2026-11-20"], last: "2026-12-18", skipped: ["2027-02"] });
  });
});
