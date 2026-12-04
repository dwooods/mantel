/**
 * The phone's Add event page starts filled in like the wall (David's Safari screenshot, 2026-12-02: an empty date
 * or time field showed a grey example value that read as set). Pure part only; the route is in skylight-routes.
 */
import { describe, expect, it } from "vitest";
import { freshWhen } from "../worker/fresh-when";
// @ts-expect-error plain .mjs module without types
import * as R from "../public/panel-render.mjs";

const LA = "America/Los_Angeles";
const at = (iso: string) => new Date(iso);

describe("freshWhen", () => {
  it.each([
    ["2026-12-02T09:34:00-08:00", "2026-12-02", "10:00", "11:00"],
    ["2026-12-02T10:00:00-08:00", "2026-12-02", "10:30", "11:30"],
    ["2026-12-02T10:29:00-08:00", "2026-12-02", "10:30", "11:30"],
    ["2026-12-02T23:50:00-08:00", "2026-12-02", "22:00", "23:00"],
    // The household's day, not the server's: 1 AM UTC on the 3rd is still the 2nd in Los Angeles.
    ["2026-12-03T01:00:00Z", "2026-12-02", "17:30", "18:30"],
  ])("at %s: %s %s to %s", (now, date, start, end) => {
    expect(freshWhen(LA, at(now))).toEqual({ date, startTime: start, endTime: end });
  });

  it("matches the wall's own start (fails if the two rules drift)", () => {
    for (const hhmm of ["06:00", "09:34", "12:59", "17:30", "21:45", "23:10"]) {
      const [h, m] = hhmm.split(":").map(Number) as [number, number];
      const wall = R.newAdd("2026-12-02", h * 60 + m).values;
      const phone = freshWhen(LA, at(`2026-12-02T${hhmm}:00-08:00`)) as { startTime: string; endTime: string };
      const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
      expect([mins(phone.startTime), mins(phone.endTime)], hhmm).toEqual([wall.start, wall.end]);
    }
  });

  it("with no timezone, or a bad one, leaves the fields empty", () => {
    expect(freshWhen("")).toEqual({});
    expect(freshWhen("Not/AZone")).toEqual({});
  });
});
