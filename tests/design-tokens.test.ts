/** The phone site's colours: enough contrast in light and dark, and no page with a colour of its own for text or controls. */
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { DARK, LIGHT } from "../worker/design-tokens";

const lum = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
const mix = (c: string, share: number, base: string): string =>
  `#${[1, 3, 5].map((i) => Math.round(parseInt(c.slice(i, i + 2), 16) * share + parseInt(base.slice(i, i + 2), 16) * (1 - share)).toString(16).padStart(2, "0")).join("")}`;

describe.each([["light", LIGHT], ["dark", DARK]] as const)("%s", (_name, set) => {
  const t = set as Record<string, string>;
  it("text has at least 4.5 to 1 on everything it sits on (WCAG 1.4.3)", () => {
    const pairs: [string, string][] = [];
    for (const on of ["paper", "card", "sunk"]) for (const ink of ["ink", "soft", "accent"]) pairs.push([ink, on]);
    for (const on of ["paper", "card"]) for (const ink of ["bad", "ok", "flame-ink"]) pairs.push([ink, on]);
    pairs.push(["on-fill", "fill"], ["on-fill", "bad-fill"], ["on-fill", "ok-fill"], ["on-deep", "deep"], ["on-deep-soft", "deep"], ["flame", "deep"], ["on-flame", "flame"], ["ink", "flame-wash"], ["ink", "bad-wash"], ["bad", "bad-wash"]);
    for (const [ink, on] of pairs) expect(ratio(t[ink]!, t[on]!), `${ink} on ${on}`).toBeGreaterThanOrEqual(4.5);
  });
  it("a control's edge has at least 3 to 1 (WCAG 1.4.11)", () => {
    for (const on of ["paper", "card"]) for (const edge of ["edge", "fill", "accent"]) if (!(edge === "fill" && set === DARK)) expect(ratio(t[edge]!, t[on]!), `${edge} on ${on}`).toBeGreaterThanOrEqual(3);
  });
  it("an event's title stays readable on the wash of any person's colour", () => {
    for (const c of ["#000000", "#ffffff", "#ffff00", "#0000ff", "#ff0000", "#00ff00", "#3b82f6", "#f59e0b"]) expect(ratio(t["ink"]!, mix(c, 0.26, t["card"]!)), c).toBeGreaterThanOrEqual(4.5);
  });
});

it("no page sets a text or button colour of its own: they come from the tokens, so dark mode holds", () => {
  const own = fs.readdirSync("worker").filter((f) => /(-page|page-shell|page-style|event-row|setup-status|texts-people|home-setup|setup)\.ts$/.test(f)).flatMap((f) =>
    [...fs.readFileSync(`worker/${f}`, "utf8").matchAll(/(?:color|background):#[0-9a-f]{3,6}/g)].map((m) => `${f} ${m[0]}`));
  // Trivia's four answers keep the wall's colours, with their own white text and dark letter.
  expect(own.filter((o) => !o.startsWith("trivia-page.ts"))).toEqual([]);
});
