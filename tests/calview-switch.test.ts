/**
 * Week / Month keeps the date being looked at (David, 2026-12-04: "swipe to next week, select month, select week:
 * should I be on the week I was on?"). The click wiring is checked by scripts/month-wiring.mjs.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error the page's own module has no types
import * as R from "../public/panel-render.mjs";

const TODAY = "2026-12-04"; // a Friday
const SUN = "sunday";

describe("calSwitch", () => {
  it("this week goes to this month and back to this week", () => {
    expect(R.calSwitch(TODAY, SUN, "month", 0, 0, null)).toEqual({ weekOffset: 0, monthOffset: 0 });
    expect(R.calSwitch(TODAY, SUN, "week", 0, 0, { weekOffset: 0, monthOffset: 0 })).toEqual({ weekOffset: 0, monthOffset: 0 });
  });

  it("next week then Month then Week returns to next week", () => {
    const m = R.calSwitch(TODAY, SUN, "month", 1, 0, null);
    expect(m.monthOffset).toBe(0); // Dec 6-12 is in December
    expect(R.calSwitch(TODAY, SUN, "week", 1, m.monthOffset, { weekOffset: 1, monthOffset: m.monthOffset }).weekOffset).toBe(1);
  });

  it("a week in a later month opens that month", () => {
    // Offset 5: Jan 3-9 2027.
    expect(R.calSwitch(TODAY, SUN, "month", 5, 0, null).monthOffset).toBe(1);
  });

  it("a week across two months opens the month most of it is in", () => {
    // Offset 3: Dec 20-26 (all December); offset 4: Dec 27 - Jan 2 (five days December).
    expect(R.calSwitch(TODAY, SUN, "month", 4, 0, null).monthOffset).toBe(0);
    // Offset 8: Jan 24-30; offset 9: Jan 31 - Feb 6 (six days February).
    expect(R.calSwitch(TODAY, SUN, "month", 9, 0, null).monthOffset).toBe(2);
  });

  it("after moving the month, Week opens that month's first week that is mostly in it", () => {
    // February 2027: Feb 1 is a Monday; Jan 31 - Feb 6 is mostly February, offset 9.
    expect(R.calSwitch(TODAY, SUN, "week", 1, 2, { weekOffset: 1, monthOffset: 0 })).toEqual({ weekOffset: 9, monthOffset: 2 });
    // March 2027: Mar 1 is a Monday too; Feb 28 - Mar 6, offset 13.
    expect(R.calSwitch(TODAY, SUN, "week", 0, 3, null).weekOffset).toBe(13);
    // May 2027: May 1 is a Saturday, so Apr 25 - May 1 is mostly April; May 2-8 is offset 22.
    expect(R.calSwitch(TODAY, SUN, "week", 0, 5, null).weekOffset).toBe(22);
  });

  it("moved back to this month, Week is this week", () => {
    expect(R.calSwitch(TODAY, SUN, "week", 3, 0, { weekOffset: 3, monthOffset: 1 })).toEqual({ weekOffset: 0, monthOffset: 0 });
    // Late in the month too, where the month's first week is weeks back.
    expect(R.calSwitch("2026-12-20", SUN, "week", 0, 0, null).weekOffset).toBe(0);
  });

  it("a past month opens a past week, kept inside what the wall may read", () => {
    expect(R.calSwitch(TODAY, SUN, "week", 0, -1, null).weekOffset).toBe(-4); // Nov 1-7
    expect(R.calSwitch(TODAY, SUN, "week", 0, 13, null).weekOffset).toBe(R.WEEKS_FORWARD);
  });

  it("Monday weeks use Monday weeks", () => {
    // Monday start: this week is Nov 30 - Dec 6; offset 5 is Jan 4-10.
    expect(R.calSwitch(TODAY, "monday", "month", 5, 0, null).monthOffset).toBe(1);
    expect(R.calSwitch(TODAY, "monday", "week", 0, 1, null).weekOffset).toBe(5);
  });
});
