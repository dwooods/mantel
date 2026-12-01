/**
 * Rubric criterion 4 (one visual language), 2026-11-19: the header's ‹ › looked like pale squares
 * and the + was a floating shadowed circle. Every button now shares one shape (0.7em corners), two
 * kinds (light: secondary; filled: the one main action), one height, and touch targets of at least
 * 48px at Medium on 1080p (criterion 7's code check). Fields keep a border and white fill, so they
 * never look like buttons.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const CSS = readFileSync("public/panel.css", "utf8");
const HTML = readFileSync("public/index.html", "utf8");
function prop(selector: string, name: string): string | null {
  let found: string | null = null;
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of CSS.matchAll(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`, "g"))) {
    const v = new RegExp(`(?:^|;|\\s)${name}\\s*:\\s*([^;]+)`).exec(m[1]!);
    if (v) found = v[1]!.trim();
  }
  return found;
}
const em = (v: string | null) => Number(/^([\d.]+)em$/.exec(v ?? "")?.[1] ?? Number.NaN);
const BASE_PX = 21.6; // Medium: 2vh of 1080.

describe("one button shape", () => {
  it("buttons, the rail and the week control share 0.7em corners", () => {
    for (const sel of ["#panel .btn", "#rail button", "#panel .week-step"]) expect(prop(sel, "border-radius"), sel).toBe("0.7em");
  });

  it("the add button is a labelled main-action button in the header, not a floating circle", () => {
    const btn = /<button[^>]*id="addbtn"[^>]*>([\s\S]*?)<\/button>/.exec(HTML)!;
    expect(btn[0]).toMatch(/class="btn btn-primary btn-add"/);
    expect(btn[1]).toContain("Add");
    expect(CSS).not.toMatch(/\.fab\b/);
    expect(prop("#panel .btn-add", "box-shadow")).toBeNull();
  });

  it("the arrows and the dates are one joined control, with Today as a plain button beside it", () => {
    const bar = R.weekBar("2026-11-19", "sunday", 1);
    expect(bar).toMatch(/<div class="week-bar"><div class="week-step">/);
    expect(bar).toMatch(/class="week-arrow"[^>]*data-week="-1"/);
    expect(bar).toMatch(/class="btn" data-week="today"/);
    expect(prop("#panel .week-step", "background")).toBe("#e6edf5");
  });

  it("every header control is the same height as a button", () => {
    expect(prop("#panel .btn", "min-height")).toBe("2.8em");
    expect(prop("#panel .week-step", "height")).toBe("2.8em");
  });
});

describe("touch targets of at least 48px at Medium (criterion 7)", () => {
  it("buttons, week arrows and rail buttons", () => {
    expect(em(prop("#panel .btn", "min-height")) * BASE_PX).toBeGreaterThanOrEqual(48);
    expect(em(prop("#panel .week-arrow", "min-width")) * BASE_PX).toBeGreaterThanOrEqual(48);
    expect(em(prop("#panel .week-step", "height")) * BASE_PX).toBeGreaterThanOrEqual(48);
    const rail = em(prop("#rail button", "font-size")) * em(prop("#rail button", "min-height")) * BASE_PX;
    expect(rail).toBeGreaterThanOrEqual(48);
  });
});

describe("fields do not look like buttons", () => {
  it("a field has a border and the card's white, a button has neither", () => {
    expect(prop("#panel .field", "border")).toMatch(/solid/);
    expect(prop("#panel .btn", "border") ?? "none").not.toMatch(/solid/);
    expect(prop("#panel .btn", "background")).not.toBe("var(--card)");
  });
});
