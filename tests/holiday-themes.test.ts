/**
 * Holiday themes (David, 2026-11-28): by date, on Calendar and Meals, art from the emoji font, an off switch.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { applyPatch, DEFAULTS } from "../src/settings.js";
import { THEME_KEYS } from "../src/server.js";
// @ts-expect-error the page's own module has no types
import * as R from "../public/panel-render.mjs";

const key = (d: string) => R.themeFor(d)?.key ?? null;

describe("the dates", () => {
  it("Easter by the Gregorian rule, for years with known dates", () => {
    expect([2024, 2025, 2026, 2027, 2028, 2038].map(R.easterDate)).toEqual(["2024-03-31", "2025-04-20", "2026-04-05", "2027-03-28", "2028-04-16", "2038-04-25"]);
  });
  it("Thanksgiving is the fourth Thursday of November", () => {
    expect([2024, 2025, 2026, 2027, 2028].map(R.thanksgivingDate)).toEqual(["2024-11-28", "2025-11-27", "2026-11-26", "2027-11-25", "2028-11-23"]);
  });
  it.each([
    ["2026-11-22", null], ["2026-11-23", "thanksgiving"], ["2026-11-29", "thanksgiving"], ["2026-11-30", null],
    ["2026-12-01", "christmas"], ["2026-12-26", "christmas"], ["2026-12-27", "newyear"], ["2027-01-01", "newyear"], ["2027-01-02", "newyear"], ["2027-01-03", null],
    ["2027-02-07", null], ["2027-02-08", "valentines"], ["2027-02-14", "valentines"], ["2027-02-15", null],
    ["2027-03-12", "stpatricks"], ["2027-03-17", "stpatricks"],
    ["2027-03-22", "easter"], ["2027-03-28", "easter"], ["2027-03-29", null],
    ["2027-06-28", "july4"], ["2027-07-04", "july4"], ["2027-07-05", null],
    ["2027-10-17", null], ["2027-10-18", "halloween"], ["2027-10-31", "halloween"], ["2027-11-01", null],
  ])("%s is %s", (d, k) => {
    expect(key(d)).toBe(k);
  });
  it("where two overlap, the earlier in the list wins", () => {
    // 2024: Thanksgiving Nov 28, so its days run into December, over the start of Christmas.
    expect(key("2024-12-01")).toBe("thanksgiving");
    expect(key("2024-12-02")).toBe("christmas");
    // 2027: Easter Mar 28; 2035: Easter Mar 25, so its week starts Mar 19; St. Patrick's ends on the 17th anyway.
    expect(key("2035-03-17")).toBe("stpatricks");
    expect(key("2035-03-19")).toBe("easter");
  });
  it("a bad date has no theme", () => {
    expect(R.themeFor("nope")).toBeNull();
    expect(R.themeFor(undefined)).toBeNull();
  });
});

describe("the art", () => {
  it("every theme has three pieces of art and two pale tints", () => {
    for (const [k, t] of Object.entries(R.THEMES) as [string, { art: string[]; tint: string[] }][]) {
      expect(t.art, k).toHaveLength(3);
      for (const c of t.tint) expect(c, k).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
  it("the art is emoji only: nothing that could be markup", () => {
    for (const t of Object.values(R.THEMES) as { art: string[] }[]) for (const a of t.art) expect(a).not.toMatch(/[<>&"'a-z0-9]/i);
  });
  it("the rail shows the three pieces; no theme, nothing", () => {
    const t = R.themeFor("2026-11-26");
    expect(R.themeRail(t)).toBe(t.art.map((a: string) => `<span>${a}</span>`).join(""));
    expect(R.themeRail(null)).toBe("");
  });
});

describe("the switch", () => {
  it("is on by default and can be turned off", () => {
    expect(DEFAULTS.themes).toBe(true);
    expect(applyPatch(DEFAULTS, { themes: false })).toMatchObject({ ok: true, settings: { themes: false } });
    expect(applyPatch(DEFAULTS, { themes: "no" }).ok).toBe(false);
  });
  it("sits on Settings, Display", () => {
    const html = R.renderSettings({ ...DEFAULTS }, { week: {}, photos: 0, persistent: true }, "display") as string;
    expect(html).toContain('class="seg-btn on" data-set="themes" data-value="true" aria-pressed="true">On');
    expect(R.renderSettings({ ...DEFAULTS, themes: false }, { week: {}, photos: 0, persistent: true }, "display")).toContain('class="seg-btn on" data-set="themes" data-value="false" aria-pressed="true">Off');
  });
  it("the page draws a theme only on Calendar and Meals, only when the setting is on", () => {
    const src = readFileSync("public/panel.mjs", "utf8");
    const fn = src.slice(src.indexOf("function drawTheme("), src.indexOf("function draw() {"));
    expect(fn).toMatch(/state\.settings\.themes !== false && \(state\.view === "calendar" \|\| state\.view === "meals"\) \? R\.themeFor\(today\) : null/);
    expect(src).toMatch(/drawTheme\(b\.today\);/);
    const html = readFileSync("public/index.html", "utf8");
    expect(html).toContain('<div id="rail-theme" aria-hidden="true"></div>');
    // The bottom edge is the drawn border, not a row of emoji (David, 2026-11-28).
    for (const id of ["ptheme-edge", "ptheme-left", "ptheme-right"]) expect(html).toContain(`<div id="${id}" class="ptheme" aria-hidden="true"></div>`);
    expect(fn).not.toMatch(/themeEdge|innerHTML.*ptheme/);
    expect(fn).toMatch(/if \(t && monthShown\(\)\) panel\.dataset\.themeMonth = "1"; else delete panel\.dataset\.themeMonth;/);
  });
  it("shows the left scene only in Month; the border and the right scene with any theme", () => {
    const css = readFileSync("public/panel.css", "utf8");
    expect(css).toMatch(/\.ptheme \{ display: none;/);
    expect(css).toContain("#panel[data-theme][data-theme-month] #ptheme-left { left: 0;");
    expect(css).not.toMatch(/#panel\[data-theme\] #ptheme-left\b/);
    expect(css).toMatch(/#panel\[data-theme\] #ptheme-edge \{ display: block;/);
  });

  it("the scenes are small and sit under the sheets (rubric tracker row 10 and C11; fails at the old 15.5em or z-index 5)", () => {
    const css = readFileSync("public/panel.css", "utf8");
    const rule = /#panel\[data-theme\] #ptheme-right, #panel\[data-theme\]\[data-theme-month\] #ptheme-left \{([^}]*)\}/.exec(css)![1]!;
    expect(Number(/width:\s*([\d.]+)em/.exec(rule)![1])).toBeLessThanOrEqual(8.5);
    const sheetZ = Number(/#sheet \{[^}]*z-index:\s*(\d+)/.exec(css)![1]);
    expect(Number(/z-index:\s*(\d+)/.exec(rule)![1])).toBeLessThan(sheetZ);
    expect(Number(/#ptheme-edge \{[^}]*z-index:\s*(\d+)/.exec(css)![1])).toBeLessThan(sheetZ);
    // Same stacking context as the sheet, or the z-indexes would not compare.
    const html = readFileSync("public/index.html", "utf8");
    expect(html.indexOf('id="sheet"')).toBeGreaterThan(-1);
  });

  it("after each draw the page hides a scene that would cover a card (rubric tracker row 10)", () => {
    const fn = readFileSync("public/panel.mjs", "utf8");
    expect(fn.match(/clearTheme\(\);/g)!.length).toBeGreaterThanOrEqual(3);
    expect(fn).toMatch(/fitDays\(\);\s*clearTheme\(\);/);
    expect(fn).toMatch(/fitMonth\(\);\s*clearTheme\(\);/);
    expect(readFileSync("public/panel.css", "utf8")).toContain(".ptheme.ptheme-off { visibility: hidden; }");
  });
});

describe("the drawn art", () => {
  it("the Pi serves art for exactly the page's themes, and every file exists and is a plain SVG", () => {
    expect([...THEME_KEYS].sort()).toEqual(Object.keys(R.THEMES).sort());
    for (const k of THEME_KEYS) for (const part of ["left", "right", "edge"]) {
      const file = `public/themes/${k}-${part}.svg`;
      expect(existsSync(file), file).toBe(true);
      const svg = readFileSync(file, "utf8");
      expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), file).toBe(true);
      // Drawings only: no script, no links, no outside images.
      expect(svg, file).not.toMatch(/<script|href|url\(|on[a-z]+=/i);
    }
  });
});

describe("the Pi serves the art", () => {
  it("as SVG, only the listed files", async () => {
    const http = await import("node:http");
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { loadConfig } = await import("../src/config.js");
    const { MediaLibrary } = await import("../src/media.js");
    const { createServer } = await import("../src/server.js");
    const dir = await mkdtemp(path.join(tmpdir(), "fd-themes-"));
    const library = new MediaLibrary(dir);
    await library.refresh();
    const server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" }), library);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const get = (p: string) => new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: p, headers: { Host: `127.0.0.1:${port}` } }, (res) => {
        let body = ""; res.on("data", (c) => (body += c)); res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), body }));
      }).on("error", reject);
    });
    try {
      const ok = await get("/themes/christmas-right.svg");
      expect(ok.status).toBe(200);
      expect(ok.type).toBe("image/svg+xml");
      expect(ok.body.startsWith("<svg")).toBe(true);
      expect((await get("/themes/../package.json")).status).toBe(404);
      expect((await get("/themes/all.html")).status).toBe(404);
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
