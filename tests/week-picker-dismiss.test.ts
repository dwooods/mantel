/**
 * The week picker is a pop-over on the calendar (David, 2026-11-22): with it open, a tap on an event
 * under it opened the event's sheet behind the picker, and the picker's Close then did nothing,
 * because the click router returns early while a sheet is open. A tap outside an open picker now
 * only closes it, before any other routing, so no sheet can open under it.
 * The behaviour itself was checked in jsdom against the real page (throwaway script, not in the repo).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync("public/panel.mjs", "utf8");
const listener = src.slice(src.indexOf('panel.addEventListener("click"'));
const body = listener.slice(0, listener.indexOf("\n});"));

describe("a tap outside the open week picker", () => {
  const guard = body.search(/if \(state\.weekPick && !event\.target\.closest\("\.week-picker, \[data-week-pick\]"\)\)/);
  it("is caught at the top of the click router", () => {
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(body.indexOf('event.target.closest("button")'));
  });
  it("closes the picker, redraws and stops there", () => {
    const line = body.slice(guard, body.indexOf("\n", guard));
    expect(line).toMatch(/state\.weekPick = null;\s*draw\(\);\s*return;/);
  });
});
