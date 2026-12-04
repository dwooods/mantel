/**
 * The day sheet on a busy day (David, 2026-12-02): the list pages, never scrolls. The page measures the rows and
 * hands renderDay where each page starts; these test the pure parts. The page's own wiring (measuring, the arrows,
 * Back to the right page) is checked in Chrome by scripts/sheet-fit.mjs and scripts/month-wiring.mjs.
 *
 * Each test names the production change that would make it fail.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const ev = (i: number, editable = true) => ({
  title: `Event ${i}`, start: `2027-03-01T${String(8 + (i % 12)).padStart(2, "0")}:00:00-08:00`, end: `2027-03-01T${String(9 + (i % 12)).padStart(2, "0")}:00:00-08:00`,
  allDay: false, recurring: false, editable,
});
const twenty = Array.from({ length: 20 }, (_v, i) => ev(i));
const shown = (html: string) => [...html.matchAll(/data-day-item="(\d+)"/g)].map((m) => Number(m[1]));

describe("dayPages", () => {
  it("is one page when every row fits (a page bar on a short day would be noise)", () => {
    // Fails if: a page is started when the rows exactly fill the room.
    expect(R.dayPages([50, 50, 50], 150)).toEqual([0]);
    expect(R.dayPages([], 100)).toEqual([0]);
  });
  it("starts a page at the first row that does not fit, and fills each page in order", () => {
    // Fails if: rows are cut by a count, or a page is filled past its room.
    expect(R.dayPages([50, 50, 50, 50, 50], 120)).toEqual([0, 2, 4]);
    expect(R.dayPages([40, 90, 40, 40], 130)).toEqual([0, 2]);
  });
  it("gives a row taller than the room a page of its own instead of an empty page or a lost row", () => {
    // Fails if: the `used > 0` guard goes (an empty first page), or a tall row is dropped.
    expect(R.dayPages([300, 50, 50], 120)).toEqual([0, 1]);
    expect(R.dayPages([50, 300, 50], 120)).toEqual([0, 1, 2]);
  });
  it("dayPageOf finds the page holding a row", () => {
    // Fails if: Back lands on page 1 whatever event was open.
    expect(R.dayPageOf([0, 7, 14], 0)).toBe(0);
    expect(R.dayPageOf([0, 7, 14], 7)).toBe(1);
    expect(R.dayPageOf([0, 7, 14], 19)).toBe(2);
  });
});

describe("renderDay paging", () => {
  it("draws every row once, marked to be measured, with the bar, until the pages are known", () => {
    // Fails if: the measuring draw leaves rows out (the page could not measure them) or leaves the bar out (the
    // room would be measured without it, and the last row of a page would fall under it).
    const html = R.renderDay({ date: "2027-03-01", step: "list", items: twenty }, TZ);
    expect(shown(html)).toEqual(twenty.map((_e, i) => i));
    expect(html).toContain("data-measure");
    expect(html).toContain('data-day-page="1"');
  });
  it("shows only the rows of the current page, with their real indexes, and Page N of M", () => {
    // Fails if: rows are numbered from 0 on each page (a tap would open the wrong event).
    const html = R.renderDay({ date: "2027-03-01", step: "list", items: twenty, pages: [0, 8, 16], page: 1 }, TZ);
    expect(shown(html)).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
    expect(html).toContain("Page 2 of 3");
    expect(html).not.toContain("data-measure");
    expect(html).toContain('data-day-act="add"');
  });
  it("dims the arrow at each end", () => {
    // Fails if: ‹ works on page 1 or › on the last page.
    const first = R.renderDay({ date: "2027-03-01", step: "list", items: twenty, pages: [0, 8, 16], page: 0 }, TZ);
    expect(first).toMatch(/data-day-page="-1"[^>]*disabled/);
    expect(first).not.toMatch(/data-day-page="1"[^>]*disabled/);
    const last = R.renderDay({ date: "2027-03-01", step: "list", items: twenty, pages: [0, 8, 16], page: 2 }, TZ);
    expect(shown(last)).toEqual([16, 17, 18, 19]);
    expect(last).toMatch(/data-day-page="1"[^>]*disabled/);
  });
  it("has no bar when the day is one page, and keeps a page number past the end in range", () => {
    // Fails if: a one-page day shows "Page 1 of 1", or a stale page number shows an empty list.
    const one = R.renderDay({ date: "2027-03-01", step: "list", items: twenty.slice(0, 3), pages: [0] }, TZ);
    expect(one).not.toContain("data-day-page");
    expect(shown(one)).toEqual([0, 1, 2]);
    const stale = R.renderDay({ date: "2027-03-01", step: "list", items: twenty, pages: [0, 8, 16], page: 9 }, TZ);
    expect(shown(stale)).toEqual([16, 17, 18, 19]);
  });
});
