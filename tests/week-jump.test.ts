/**
 * Jump to a week (David, 2026-11-21): tapping the week's dates opens a month calendar; a day
 * jumps to its week. The wall reaches 4 weeks back and 52 ahead (David, 2026-11-21: "12 months
 * ahead, 4 weeks back"), so only days in those weeks can be tapped, and the month arrows stop at
 * the months the range touches.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TODAY = "2026-11-21"; // a Saturday; with Sunday weeks this week is Nov 15 - 21.

describe("which week a day is in", () => {
  it("counts whole weeks from this week's first day, for each week start", () => {
    expect(R.weekOffsetFor(TODAY, "sunday", "2027-01-08")).toBe(7); // week of Sun Jan 3
    expect(R.weekOffsetFor(TODAY, "sunday", "2026-11-15")).toBe(0);
    expect(R.weekOffsetFor(TODAY, "sunday", "2026-11-21")).toBe(0);
    expect(R.weekOffsetFor(TODAY, "sunday", "2026-11-22")).toBe(1);
    expect(R.weekOffsetFor(TODAY, "sunday", "2026-11-14")).toBe(-1);
    expect(R.weekOffsetFor(TODAY, "sunday", "2026-11-01")).toBe(-2);
    expect(R.weekOffsetFor(TODAY, "monday", "2027-01-08")).toBe(7); // week of Mon Jan 4
    expect(R.weekOffsetFor(TODAY, "monday", "2026-11-15")).toBe(-1); // a Sunday ends the week before
    expect(R.weekOffsetFor(TODAY, "today", "2027-01-08")).toBe(6); // rolling weeks from today
    expect(R.weekOffsetFor(TODAY, "today", "2026-11-20")).toBe(-1);
  });
});

describe("the month picker", () => {
  const tappable = (html: string) => [...html.matchAll(/<button[^>]*data-week-to="(-?\d+)"[^>]*data-ymd="([\d-]+)"(?![^>]*disabled)/g)].map((m) => m[2]);
  const offsetOf = (html: string, ymd: string) => new RegExp(`data-week-to="(-?\\d+)"[^>]*data-ymd="${ymd}"`).exec(html)?.[1];
  const disabled = (html: string, ymd: string) => new RegExp(`data-ymd="${ymd}"[^>]*disabled`).test(html);

  it("lets you tap exactly the days from 4 weeks back to 52 ahead (fails if the range were wider or narrower)", () => {
    const oct = R.weekJumpPicker(TODAY, "sunday", 0, "2026-10");
    expect(disabled(oct, "2026-10-17")).toBe(true);
    expect(disabled(oct, "2026-10-18")).toBe(false); // first day of week -4
    expect(offsetOf(oct, "2026-10-18")).toBe("-4");
    const jan = R.weekJumpPicker(TODAY, "sunday", 0, "2027-01");
    expect(disabled(jan, "2027-01-17")).toBe(false); // the old end (week +8) is now well inside
    expect(offsetOf(jan, "2027-01-08")).toBe("7");
    expect(tappable(jan)).toHaveLength(31);
    const nov = R.weekJumpPicker(TODAY, "sunday", 0, "2027-11");
    expect(disabled(nov, "2027-11-20")).toBe(false); // last day of week +52
    expect(offsetOf(nov, "2027-11-20")).toBe("52");
    expect(disabled(nov, "2027-11-21")).toBe(true);
    expect(tappable(nov)).toHaveLength(20);
  });

  it("follows the week start: with Monday weeks the range moves by a day", () => {
    const oct = R.weekJumpPicker(TODAY, "monday", 0, "2026-10");
    expect(disabled(oct, "2026-10-18")).toBe(true);
    expect(disabled(oct, "2026-10-19")).toBe(false);
    const nov = R.weekJumpPicker(TODAY, "monday", 0, "2027-11");
    expect(disabled(nov, "2027-11-21")).toBe(false);
    expect(disabled(nov, "2027-11-22")).toBe(true);
  });

  it("marks the week on screen and today", () => {
    const html = R.weekJumpPicker(TODAY, "sunday", 7, "2027-01");
    for (const d of ["03", "04", "05", "06", "07", "08", "09"]) expect(html).toMatch(new RegExp(`class="cal-day in-week"[^>]*data-ymd="2027-01-${d}"`));
    expect(html).not.toMatch(/class="cal-day in-week"[^>]*data-ymd="2027-01-10"/);
    expect(R.weekJumpPicker(TODAY, "sunday", 0, "2026-11")).toMatch(/class="cal-day in-week today"[^>]*data-ymd="2026-11-21"/);
  });

  it("stops the month arrows at the months the range touches", () => {
    const back = (html: string) => /data-week-month="-1"[^>]*disabled/.test(html);
    const fwd = (html: string) => /data-week-month="1"[^>]*disabled/.test(html);
    expect(back(R.weekJumpPicker(TODAY, "sunday", 0, "2026-10"))).toBe(true);
    expect(fwd(R.weekJumpPicker(TODAY, "sunday", 0, "2026-10"))).toBe(false);
    expect(back(R.weekJumpPicker(TODAY, "sunday", 0, "2026-11"))).toBe(false);
    expect(fwd(R.weekJumpPicker(TODAY, "sunday", 0, "2026-12"))).toBe(false);
    expect(fwd(R.weekJumpPicker(TODAY, "sunday", 0, "2027-01"))).toBe(false);
    expect(fwd(R.weekJumpPicker(TODAY, "sunday", 0, "2027-10"))).toBe(false);
    expect(fwd(R.weekJumpPicker(TODAY, "sunday", 0, "2027-11"))).toBe(true);
  });

  it("titles the month and has a Close button", () => {
    const html = R.weekJumpPicker(TODAY, "sunday", 0, "2026-12");
    expect(html).toContain("December 2026");
    expect(html).toMatch(/<button type="button" class="btn" data-week-pick="close">Close<\/button>/);
  });
});

describe("the week bar opens it", () => {
  it("the dates are a button that opens the picker, and the picker shows only when open", () => {
    const shut = R.weekBar(TODAY, "sunday", 0);
    expect(shut).toMatch(/<button type="button" class="week-range" data-week-pick="open" aria-label="Pick a week" aria-expanded="false">Nov 15 – 21<\/button>/);
    expect(shut).not.toContain("data-week-to");
    const open = R.weekBar(TODAY, "sunday", 0, "2026-11");
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('data-week-to="0"');
  });

  it("the month it opens on is the shown week's first day's month", () => {
    expect(R.weekPickerMonth(TODAY, "sunday", 7)).toBe("2027-01");
    expect(R.weekPickerMonth(TODAY, "sunday", 0)).toBe("2026-11");
    expect(R.weekPickerMonth("2026-11-30", "sunday", 0)).toBe("2026-11"); // week of Nov 29 - Dec 5
  });
});

describe("weeks kept in the page", () => {
  it("drops weeks read more than five minutes ago, except the one on screen and any still loading", () => {
    const now = 1_000_000_000;
    const keep = 5 * 60 * 1000;
    const weeks = new Map<number, { at: number; loading: boolean }>([
      [3, { at: now - keep - 1, loading: false }], // old: dropped
      [4, { at: now - 1000, loading: false }], // fresh: kept
      [5, { at: now - keep - 1, loading: false }], // old but on screen: kept
      [6, { at: now - keep - 1, loading: true }], // still loading: kept
    ]);
    R.pruneWeeks(weeks, now, keep, 5);
    expect([...weeks.keys()].sort()).toEqual([4, 5, 6]);
  });
});
