/**
 * Meals are marked by a drawn icon in their kind's colour (David, 2026-11-19: icons, not letters
 * or words): a cup for breakfast, a sandwich for lunch, an apple for a snack, a knife and fork for
 * dinner. Colour still tells them apart from across the room; the icon reads without learning
 * B, L, S, D. Drawn, not emoji, because the Pi may have no emoji font. Each says its kind in
 * words for a screen reader.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TODAY = "2026-11-19";
const meal = (category: string, title: string) => ({ dates: [TODAY], title, category, recurring: false });
const data = (items: object[]) => ({ generatedAt: "", timezone: "America/Los_Angeles", today: TODAY, range: { from: "2026-11-15", to: "2026-11-28" },
  sources: { skylight: "ok", google: "ok" }, profiles: { status: "ok", items: [] }, events: { status: "ok", items: [] }, meals: { status: "ok", items } });
const ALL = { breakfast: true, lunch: true, dinner: true, snack: true };
const at = (hhmm: string) => Date.parse(`${TODAY}T${hhmm}:00-08:00`);
const marks = (html: string) => [...html.matchAll(/<b class="mk" data-kind="(\w+)"[^>]*aria-label="(\w+)"[^>]*>(<svg[\s\S]*?<\/svg>)<\/b>/g)].map((m) => ({ kind: m[1], label: m[2], svg: m[3] }));

describe("meal icons", () => {
  it("each kind has its own drawn icon and its name for a screen reader, and no letters", () => {
    const items = [meal("Breakfast", "Oatmeal"), meal("Lunch", "Sandwich"), meal("Snack", "Apple"), meal("Dinner", "Ziti")];
    const seen = new Map<string, string>();
    for (const [t, kind] of [["07:00", "breakfast"], ["11:00", "lunch"], ["15:00", "snack"]] as const) {
      const html = R.renderCalendar(data(items), { ...DEFAULTS, calendarMeals: ALL }, at(t));
      const m = marks(html);
      expect(m.map((x) => x.kind)).toEqual([kind, "dinner"]);
      for (const x of m) {
        expect(x.label.toLowerCase()).toBe(x.kind);
        seen.set(x.kind, x.svg);
      }
      expect(html).not.toMatch(/<b class="mk"[^>]*>[A-Z]<\/b>/);
    }
    // Four kinds, four different drawings.
    expect(new Set(seen.values()).size).toBe(4);
  });

  it("the icon is drawn in white on the kind's colour, large enough to read across the room", () => {
    const css = readFileSync("public/panel.css", "utf8");
    const mk = /\n\.mk \{([^}]*)\}/.exec(css)![1]!;
    expect(mk).toContain("background: var(--mc)");
    const size = Number(/width:\s*([\d.]+)em/.exec(mk)![1]);
    expect(size).toBeGreaterThanOrEqual(1.45);
    expect(css).toMatch(/\n\.mk svg \{[^}]*stroke:\s*#fff/);
  });
});
