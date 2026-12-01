/**
 * The header's bar in one place on every screen (rubric tracker row 3, 2026-12-01). Positions are measured in
 * Chrome by scripts/header-wiring.mjs; these check the rules it relies on, so a later edit cannot drop one quietly.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CSS = readFileSync("public/panel.css", "utf8");
const PANEL = readFileSync("public/panel.mjs", "utf8");
const rule = (sel: string) => {
  // At the start of a line, so "#pweek" does not match inside "#panel[...] #pweek".
  const at = CSS.indexOf(`\n${sel} {`) + 1;
  expect(at, `${sel} has a rule`).toBeGreaterThan(0);
  return CSS.slice(at, CSS.indexOf("}", at));
};

describe("the header's bar keeps its place", () => {
  it("the chips' slot keeps its width on screens with no chips", () => {
    const views = rule("#pviews");
    expect(views).toContain("width: var(--views-w)");
    expect(views).toContain("margin-left: auto");
    expect(CSS).not.toContain("#pviews:not(:empty)");
  });
  it("the arrows and label keep one width whatever the label says, and the bar keeps room for Today", () => {
    expect(rule("#pweek")).toContain("width: var(--bar-w)");
    expect(rule("#pweek")).toContain("flex: none");
    expect(rule("#pweek .week-step")).toContain("width: var(--step-w)");
    expect(rule("#phead")).toMatch(/--bar-w: calc\(var\(--step-w\) \+ 0\.6em \+ 5\.4em\)/);
  });
  it("at Large only, Today may push the bar left and the label may shorten (no room to keep its place)", () => {
    expect(rule('#panel[data-text="large"] #phead')).toContain("--bar-w: auto");
    expect(rule('#panel[data-text="large"] #pweek .week-step')).toContain("min-width: 0");
    // The page says which text size is on, for those rules.
    expect(PANEL).toMatch(/panel\.dataset\.text = TEXT\[s\.textSize\] \? s\.textSize : "medium";/);
  });
});
