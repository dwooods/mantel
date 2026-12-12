/**
 * Today in history on the screensaver (David, 2026-12-12). Each test names the production change that would make it fail.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULTS, applyPatch } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const data = {
  days: {
    "12-12": [
      { y: 1901, t: "Marconi received the first radio signal across the Atlantic." },
      { y: -44, t: "A line from long ago." },
      { y: 1963, t: "Kenya became independent." },
    ],
    "12-13": [{ y: 1903, t: "Ice cream cone mould patented." }],
  },
};

describe("which line shows", () => {
  it("picks the household's day, not the runtime's (fails if the time zone were ignored)", () => {
    // 2026-12-13 05:00 UTC is still Dec 12 in Los Angeles.
    const now = new Date("2026-12-13T05:00:00Z");
    expect(R.monthDayKey(now, "America/Los_Angeles")).toBe("12-12");
    expect(R.monthDayKey(now, "UTC")).toBe("12-13");
    expect(R.historyLine(data, now, "America/Los_Angeles").y).toBeTypeOf("number");
    expect(R.historyLine(data, now, "UTC").y).toBe(1903);
  });

  it("falls back to the runtime's zone for an unknown zone (fails if a bad zone threw)", () => {
    expect(() => R.monthDayKey(new Date(), "Not/AZone")).not.toThrow();
  });

  it("takes turns every ten minutes through the day's lines (fails if the rotation stuck on one line)", () => {
    const base = Date.UTC(2026, 11, 12, 18, 0, 0);
    const seen = new Set<number>();
    for (let i = 0; i < 3; i++) seen.add(R.historyLine(data, new Date(base + i * R.HISTORY_ROTATE_MS), "UTC").y);
    expect(seen.size).toBe(3);
    expect(R.HISTORY_ROTATE_MS).toBe(600000);
    // Same ten minutes, same line.
    expect(R.historyLine(data, new Date(base + 1000), "UTC")).toEqual(R.historyLine(data, new Date(base + 59000), "UTC"));
  });

  it("shows nothing for a missing file, a day with no lines, or malformed lines (fails if any of these threw or drew junk)", () => {
    const now = new Date("2026-12-20T12:00:00Z");
    expect(R.historyLine(null, now, "UTC")).toBeNull();
    expect(R.historyLine({}, now, "UTC")).toBeNull();
    expect(R.historyLine(data, now, "UTC")).toBeNull();
    expect(R.historyLine({ days: { "12-20": [{ y: "x", t: "bad" }, { y: 2000, t: "  " }, null] } }, now, "UTC")).toBeNull();
  });
});

describe("the markup", () => {
  it("escapes the text (fails if a line were drawn as markup)", () => {
    const html = R.renderHistory({ y: 2000, t: "<img src=x onerror=alert(1)> & co" });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain("&amp; co");
  });

  it("names the year, with BC for negative years (fails if -44 showed as a negative number)", () => {
    expect(R.renderHistory({ y: 1901, t: "x" })).toContain("On this day in 1901");
    expect(R.renderHistory({ y: -44, t: "x" })).toContain("On this day in 44 BC");
    expect(R.renderHistory(null)).toBe("");
  });
});

describe("the setting", () => {
  it("is on by default and takes only Off and On (fails if the default or the schema changed)", () => {
    expect(DEFAULTS.history).toBe(true);
    expect(applyPatch(DEFAULTS, { history: false })).toMatchObject({ ok: true });
    expect(applyPatch(DEFAULTS, { history: "yes" })).toMatchObject({ ok: false });
  });

  it("has its switch on Display, under Slideshow (fails if the row went missing)", () => {
    const html = R.renderSettings({ ...DEFAULTS, history: false }, { week: { state: "ok", fetchedAt: null }, photos: 3, persistent: true }, "display");
    expect(html).toContain('data-set="history"');
    expect(html).toContain("Today in history");
  });
});

describe("the bundled file", () => {
  it("has every day of the year, each with at least one well-formed line (fails if a day were missing or empty)", async () => {
    const file = JSON.parse(await readFile(path.join(import.meta.dirname, "../public/history/on-this-day.json"), "utf8"));
    expect(file.licence).toBe("CC BY-SA 4.0");
    const keys = Object.keys(file.days);
    expect(keys.length).toBe(366);
    for (const k of keys) {
      expect(k).toMatch(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
      const lines = file.days[k];
      expect(lines.length, k).toBeGreaterThan(0);
      for (const l of lines) {
        expect(Number.isInteger(l.y), k).toBe(true);
        expect(l.t.length, k).toBeGreaterThan(10);
        expect(l.t.length, k).toBeLessThanOrEqual(240);
      }
    }
  });

  it("holds none of the words the family filter drops (fails if the filter were skipped)", async () => {
    const file = JSON.parse(await readFile(path.join(import.meta.dirname, "../public/history/on-this-day.json"), "utf8"));
    const BLOCK = /\b(kill(ed|ing|s)?|murder\w*|massacre\w*|assassinat\w*|executed|execution|bomb(ed|ing|s)?|terror\w*|genocide|war|battle|attack\w*|died|dies|death\w*|dead|disaster|crash(ed|es)?|shot|shooting|rape\w*|suicide|hijack\w*|invade\w*|invasion|riot\w*)\b/i;
    for (const [k, lines] of Object.entries(file.days) as [string, { t: string }[]][]) {
      for (const l of lines) expect(BLOCK.test(l.t), `${k}: ${l.t}`).toBe(false);
    }
  });
});
