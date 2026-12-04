/**
 * Titles get two lines only on a day with room (David, 2026-11-19): a quiet day shows the whole
 * title, a busy day keeps one line, and the week-after tile is always one line. The layout itself
 * is measured in a browser (fitDays); these check the rules it relies on.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CSS = readFileSync("public/panel.css", "utf8");
const PANEL = readFileSync("public/panel.mjs", "utf8");
const rule = (sel: string) => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...CSS.matchAll(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[1]).join(";");
};

describe("two-line titles on a day with room", () => {
  it("titles are one line unless the day is marked two-line", () => {
    expect(rule(".ev-title")).toMatch(/white-space:\s*nowrap/);
  });

  it("a two-line day lets a live event's title wrap to at most two lines", () => {
    const r = rule(".evs.two-line .ev:not(.ev-past):not(.ev-later) .ev-title");
    expect(r).toMatch(/white-space:\s*normal/);
    expect(r).toMatch(/-webkit-line-clamp:\s*2/);
  });

  it("past events and the week-after tile never get the rule", () => {
    const selectors = [...CSS.matchAll(/(?:^|\n)([^{}\n]*two-line[^{]*)\{/g)].map((m) => m[1]!.trim());
    expect(selectors.length).toBeGreaterThan(0);
    for (const sel of selectors) {
      expect(sel).toContain(":not(.ev-past)");
      expect(sel).not.toContain("ev-compact");
    }
  });

  it("the page tries two lines first and drops back to one when the day overflows", () => {
    const fit = /function fitDays\(\) \{[\s\S]*?\n\}/.exec(PANEL)![0];
    expect(fit).toContain('classList.add("two-line")');
    expect(fit).toContain('classList.remove("two-line")');
    // The drop back happens before any card is hidden.
    expect(fit.indexOf('classList.remove("two-line")')).toBeLessThan(fit.indexOf("cardsThatFit"));
  });
});

describe("deploy script", () => {
  it("no longer tells you to reload the kiosk by hand", () => {
    const s = readFileSync("scripts/deploy-pi.sh", "utf8");
    expect(s).not.toMatch(/Reload the kiosk page \(Ctrl\+R\) to pick up/);
  });
});
