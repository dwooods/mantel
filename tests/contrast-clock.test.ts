/**
 * Rubric criterion 5 (contrast) and 9 (current), 2026-11-18 21:38 re-score: past rows on past
 * days measured 2.8 to 3.3:1 because the day's opacity stacked on the row's; the now line said
 * 9:37 while the header said 9:38 because the grid redrew a minute after page load, not on the
 * minute. Each test names the change that would make it fail.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const CSS = readFileSync("public/panel.css", "utf8");
function prop(selector: string, name: string): string | null {
  let found: string | null = null;
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of CSS.matchAll(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`, "g"))) {
    const v = new RegExp(`(?:^|;|\\s)${name}\\s*:\\s*([^;]+)`).exec(m[1]!);
    if (v) found = v[1]!.trim();
  }
  return found;
}

type RGB = [number, number, number];
const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
/** color-mix(in srgb, a p%, b): a straight mix of the sRGB values. */
const mix = (a: RGB, p: number, b: RGB): RGB => a.map((v, i) => v * p + b[i]! * (1 - p)) as RGB;
const lum = (c: RGB) => {
  const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
};
const ratio = (a: RGB, b: RGB) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
const WHITE = hex("#ffffff");
const pct = (v: string | null) => Number(/(\d+)%/.exec(v ?? "")?.[1]) / 100;

// Strong colours a family might pick in Skylight: the darkest fills are the hardest case for dark text.
const PALETTE = ["#1d4ed8", "#b91c1c", "#047857", "#7c3aed", "#be185d", "#c2410c", "#0f766e", "#334155", "#3b82f6", "#e8452c"];

describe("criterion 5: past events keep 4.5:1", () => {
  it("nothing past is faded with opacity, which would stack (fails if the day or row opacity came back)", () => {
    for (const sel of [".day-past", ".ev-past", ".ev.ev-past", ".day-past .meals-line"]) {
      const o = prop(sel, "opacity");
      expect(o === null || Number(o) === 1, `${sel} opacity ${o}`).toBe(true);
    }
  });

  it("a past row's title and time are at least 4.5:1 on its own lighter fill, for strong colours", () => {
    const fill = pct(R.fillFor({ profiles: ["A"], labels: [] }, [{ label: "A", color: "#1d4ed8" }]));
    const past = pct(prop(".ev.ev-past", "background"));
    expect(past).toBeGreaterThan(0);
    for (const c of PALETTE) {
      const bg = mix(mix(hex(c), fill, WHITE), past, WHITE);
      for (const sel of [".ev.ev-past", ".ev.ev-past .ev-when"]) {
        const fg = prop(sel, "color");
        expect(fg, sel).toMatch(/^#[0-9a-f]{6}$/i);
        expect(ratio(hex(fg!), bg), `${sel} on ${c}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("a past day's name is at least 4.5:1 on the white card", () => {
    const fg = prop(".day-past .day-name", "color");
    expect(fg).toMatch(/^#[0-9a-f]{6}$/i);
    expect(ratio(hex(fg!), WHITE)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("criterion 9: the now line agrees with the header clock", () => {
  it("the next grid redraw is just after the next minute starts", () => {
    const t = Date.parse("2026-11-18T21:37:45.000-08:00");
    const wait = R.msToNextMinute(t);
    expect(wait).toBeGreaterThan(15_000);
    expect(wait).toBeLessThanOrEqual(15_000 + 250);
    expect(new Date(t + wait).getSeconds()).toBe(0);
  });

  it("on the minute exactly, it waits for the next one, never zero", () => {
    const t = Date.parse("2026-11-18T21:38:00.000-08:00");
    const wait = R.msToNextMinute(t);
    expect(wait).toBeGreaterThan(59_000);
    expect(wait).toBeLessThanOrEqual(60_250);
  });

  it("the page schedules the grid by the minute, not by a fixed interval from load", () => {
    const panel = readFileSync("public/panel.mjs", "utf8");
    expect(panel).toMatch(/R\.msToNextMinute\(/);
    expect(panel).not.toMatch(/setInterval\(\(\) => \{ if \(state\.view === "calendar" && state\.mode === "panel"\) draw\(\)/);
  });
});

describe("criterion 5: secondary text keeps 4.5:1 on every surface it sits on (wall review 2026-12-01)", () => {
  const ROOT = /--soft:\s*(#[0-9a-fA-F]{6})/g;
  const PAPER = hex(/--paper:\s*(#[0-9a-fA-F]{6})/.exec(CSS)![1]!);
  const ACCENT = hex(/--accent:\s*(#[0-9a-fA-F]{6})/.exec(CSS)![1]!);
  // Today's cell: color-mix(in srgb, var(--accent) N%, #fff).
  const tintPct = pct(/button\.day-today\s*\{[^}]*color-mix\(in srgb, var\(--accent\) (\d+%)/.exec(CSS)?.[1] ?? null);
  const TINT = mix(ACCENT, tintPct, WHITE);

  it("every --soft the wall defines passes on the card, the page and today's tinted cell (fails at the old #6b7280)", () => {
    const softs = [...CSS.matchAll(ROOT)].map((m) => m[1]!);
    expect(softs.length).toBeGreaterThan(0);
    expect(tintPct).toBeGreaterThan(0);
    for (const s of softs) {
      for (const [name, bg] of [["card", WHITE], ["page", PAPER], ["today", TINT]] as const) {
        expect(ratio(hex(s), bg), `${s} on ${name}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("the now line's red reads at 4.5:1 as text on today's tint and white on it (fails at the old #c8372d, 4.2:1 on the tint)", () => {
    const now = hex(/--now:\s*(#[0-9a-fA-F]{6})/.exec(CSS)![1]!);
    expect(ratio(now, TINT), "now time on today's tint").toBeGreaterThanOrEqual(4.5);
    expect(ratio(WHITE, now), "white time on the now pill").toBeGreaterThanOrEqual(4.5);
  });

  it("an empty meal day says so in the secondary colour, not a paler grey (fails at #a3a9b3)", () => {
    const c = prop(".meal-none", "color");
    expect(c === "var(--soft)" || (c !== null && c.startsWith("#") && ratio(hex(c), WHITE) >= 4.5), String(c)).toBe(true);
  });
});

describe("month view: today's label fits its marker on the 1st (wall review 2026-12-01)", () => {
  it("the marker is drawn on the label itself and can grow, not a fixed circle behind the cell's corner", () => {
    expect(prop(".mday-today .mnum", "background")).toBeNull();
    expect(prop(".mday-today .mnum-n", "background")).toBe("var(--accent)");
    expect(prop(".mday-today .mnum-n", "width")).toBeNull();
    expect(prop(".mday-today .mnum-n", "white-space")).toBe("nowrap");
    // It stays inside the number's row, so it never touches the first item under it (seen on the wall 2026-12-01).
    expect(prop(".mday-today .mnum-n", "height")).toMatch(/^calc\(var\(--numh\) - [\d.]+em\)$/);
  });
});
