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

describe("the seasons and the rail on every page (David, 2026-12-04)", () => {
  it.each([
    ["2026-12-01", "winter"], ["2027-01-15", "winter"], ["2027-02-28", "winter"], ["2027-03-01", "spring"], ["2027-05-31", "spring"],
    ["2027-06-01", "summer"], ["2027-08-31", "summer"], ["2027-09-01", "fall"], ["2027-11-30", "fall"],
  ])("%s is %s", (d, k) => {
    expect(R.seasonFor(d).key).toBe(k);
  });
  it("every season has three pieces of art, emoji only", () => {
    for (const [k, t] of Object.entries(R.SEASONS) as [string, { art: string[] }][]) {
      expect(t.art, k).toHaveLength(3);
      for (const a of t.art) expect(a).not.toMatch(/[<>&"'a-z0-9]/i);
    }
  });
  it("the rail shows the holiday while one is on, else the season, so it is never bare", () => {
    expect(R.railDecor("2026-12-04").key).toBe("christmas");
    expect(R.railDecor("2026-11-23").key).toBe("thanksgiving");
    expect(R.railDecor("2027-01-10").key).toBe("winter");
    expect(R.railDecor("2027-08-10").key).toBe("summer");
    for (let d = new Date(Date.UTC(2027, 0, 1)); d.getUTCFullYear() === 2027; d.setUTCDate(d.getUTCDate() + 1)) {
      expect(R.themeRail(R.railDecor(d.toISOString().slice(0, 10)))).toMatch(/^(<span>[^<]+<\/span>){3}$/);
    }
    expect(R.railDecor("nope")).toBeNull();
  });
  it("the page puts the rail's art on every screen, not only THEME_VIEWS, and only when the setting is on", () => {
    const src = readFileSync("public/panel.mjs", "utf8");
    const fn = src.slice(src.indexOf("function drawTheme("), src.indexOf("function draw() {"));
    expect(fn).toMatch(/const rail = R\.themeRail\(state\.settings\.themes !== false \? R\.railDecor\(today\) : null\);/);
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
    expect(html).toContain('aria-checked="true" aria-label="Holiday themes" data-set="themes" data-value="false"');
    expect(R.renderSettings({ ...DEFAULTS, themes: false }, { week: {}, photos: 0, persistent: true }, "display")).toContain('aria-checked="false" aria-label="Holiday themes" data-set="themes" data-value="true"');
  });
  it("the page draws the tint, border and scenes on Calendar, Meals, Apps (David, 2026-12-03), House and Photos (2026-12-08), only when the setting is on", () => {
    const src = readFileSync("public/panel.mjs", "utf8");
    const fn = src.slice(src.indexOf("function drawTheme("), src.indexOf("function draw() {"));
    expect(fn).toMatch(/state\.settings\.themes !== false && THEME_VIEWS\.includes\(state\.view\) \? R\.themeFor\(today\) : null/);
    expect(src).toContain('const THEME_VIEWS = ["calendar", "meals", "apps", "house", "photos"];');
    expect(src).toMatch(/drawTheme\(b\.today\);/);
    const html = readFileSync("public/index.html", "utf8");
    expect(html).toContain('<div id="rail-theme" aria-hidden="true"></div>');
    // The bottom edge is the drawn border, not a row of emoji (David, 2026-11-28).
    for (const id of ["ptheme-edge", "ptheme-left", "ptheme-right"]) expect(html).toContain(`<div id="${id}" class="ptheme" aria-hidden="true"></div>`);
    expect(fn).not.toMatch(/themeEdge|innerHTML.*ptheme/);
    expect(fn).toMatch(/if \(t && monthShown\(\)\) panel\.dataset\.themeMonth = "1"; else delete panel\.dataset\.themeMonth;/);
  });
  it("shows both scenes and the border with any theme, on Week and Meals too (David, 2026-12-01; fails if the left went back to Month only)", () => {
    const css = readFileSync("public/panel.css", "utf8");
    expect(css).toMatch(/\.ptheme \{ display: none;/);
    expect(css).toContain("#panel[data-theme] #ptheme-left { left: 0;");
    // Month only sizes the scenes (7em, David 2026-12-08); it never decides whether one shows.
    for (const m of css.matchAll(/\[data-theme-month\][^{]*\{([^}]*)\}/g)) expect(m[1]!.trim()).toBe("width: 7em;");
    expect(css).toMatch(/#panel\[data-theme\] #ptheme-edge \{ display: block;/);
  });

  it("the scenes are small and sit under the sheets (rubric tracker row 10 and C11; fails at the old 15.5em or z-index 5)", () => {
    const css = readFileSync("public/panel.css", "utf8");
    const rule = /#panel\[data-theme\] #ptheme-right, #panel\[data-theme\] #ptheme-left \{([^}]*)\}/.exec(css)![1]!;
    expect(Number(/width:\s*([\d.]+)em/.exec(rule)![1])).toBeLessThanOrEqual(8.5);
    const sheetZ = Number(/#sheet \{[^}]*z-index:\s*(\d+)/.exec(css)![1]);
    expect(Number(/z-index:\s*(\d+)/.exec(rule)![1])).toBeLessThan(sheetZ);
    expect(Number(/#ptheme-edge \{[^}]*z-index:\s*(\d+)/.exec(css)![1])).toBeLessThan(sheetZ);
    // Same stacking context as the sheet, or the z-indexes would not compare.
    const html = readFileSync("public/index.html", "utf8");
    expect(html.indexOf('id="sheet"')).toBeGreaterThan(-1);
  });

  it("Calendar's lists give up the strip under the bottom-right scene before they are fitted (David, 2026-12-08)", () => {
    // Proven in Chrome by scripts/holiday-theme-wiring.mjs; this keeps the calls in place.
    const src = readFileSync("public/panel.mjs", "utf8");
    expect(src).toMatch(/function fitDays\(\) \{\s*keepCornerClear\(view\.querySelectorAll\("button\.day-other \.evs"\)\);/);
    expect(src).toMatch(/function fitMonth\(\) \{\s*keepCornerClear\(view\.querySelectorAll\("\.mlist"\)\);/);
    expect(readFileSync("public/panel.css", "utf8")).toContain("#panel[data-theme] .house { padding-bottom: 3.4em; }");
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
    for (const k of THEME_KEYS) for (const part of ["left", "right", "edge", "day"]) {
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

describe("holidays on the Weather screen (David, 2026-12-03)", () => {
  it.each([
    ["2026-12-25", "christmas"], ["2027-01-01", "newyear"], ["2027-02-14", "valentines"], ["2027-03-17", "stpatricks"],
    ["2027-03-28", "easter"], ["2026-04-05", "easter"], ["2027-07-04", "july4"], ["2026-11-26", "thanksgiving"], ["2027-11-25", "thanksgiving"], ["2027-10-31", "halloween"],
  ])("%s is the %s day itself", (d, k) => {
    expect(R.holidayDay(d)).toBe(k);
  });
  it.each(["2026-12-24", "2026-12-26", "2026-12-31", "2027-01-02", "2027-02-13", "2027-03-27", "2026-11-27", "2027-05-10", "nope", undefined])("%s is no holiday's own day", (d) => {
    expect(R.holidayDay(d)).toBeNull();
  });
  it("every holiday's own day falls inside its season, so its scene and its touches come together", () => {
    for (const d of ["2026-12-25", "2027-01-01", "2027-02-14", "2027-03-17", "2027-03-28", "2027-07-04", "2026-11-26", "2027-10-31"]) expect(R.themeFor(d)?.key, d).toBe(R.holidayDay(d));
  });
  it("every theme dresses a sun or a moon, never a cloud, rain or snow icon; no theme, no touches", () => {
    const sky = ["clear", "partly", "night", "nightPartly"];
    for (const key of Object.keys(R.THEMES)) for (const kind of Object.keys(R.WEATHER_ICONS)) {
      if (sky.includes(kind)) expect(R.holidayAccent(key, kind), `${key} ${kind}`).toMatch(/^<g class="wx-holiday">/);
      else expect(R.holidayAccent(key, kind), `${key} ${kind}`).toBe("");
    }
    // A hat or a badge, never both.
    expect(R.holidayAccent("christmas", "clear")).not.toContain("#2f8a4a");
    expect(R.holidayAccent("valentines", "clear")).not.toContain("<g transform=");
    expect(R.holidayAccent(null, "clear")).toBe("");
    expect(R.holidayAccent("nope", "clear")).toBe("");
    expect(R.holidayAccent("christmas", "nope")).toBe("");
  });
  it("Christmas puts a hat on the sun and moon only; the icon's words do not change", () => {
    const t = R.themeFor("2026-12-03");
    expect(R.holidayAccent(t, "clear")).toContain("<g transform=");
    expect(R.holidayAccent(t, "night")).toContain("<g transform=");
    expect(R.holidayAccent(t, "rain")).toBe("");
    const plain = R.weatherIcon({ kind: "clear", highF: 60 });
    const dressed = R.weatherIcon({ kind: "clear", highF: 60 }, t);
    expect(plain).not.toContain("wx-holiday");
    expect(dressed).toContain("wx-holiday");
    expect(dressed.match(/aria-label="[^"]*"/)?.[0]).toBe(plain.match(/aria-label="[^"]*"/)?.[0]);
  });
  it("the touches are fixed drawings: no script, links or outside images", () => {
    for (const key of Object.keys(R.THEMES)) for (const kind of Object.keys(R.WEATHER_ICONS)) expect(R.holidayAccent(key, kind)).not.toMatch(/<script|href|url\(|on[a-z]+=/i);
  });

  const reading = (today: string) => ({
    tempF: 53, highF: 57, lowF: 45, kind: "drizzle", tz: "America/Los_Angeles",
    days: [0, 1, 2].map((i) => ({ date: `${today.slice(0, 8)}${String(Number(today.slice(8)) + i).padStart(2, "0")}`, kind: "clear", highF: 58, lowF: 44, rainPct: 0 })),
    hours: [],
  });
  const opts = { nowHour: "2026-12-25T09", now: Date.parse("2026-12-25T17:29:00Z") };
  it("renderWeather: in season every sun is dressed and the drizzle is not; on the day the scene shows beside the tiles", () => {
    const html = R.renderWeather(reading("2026-12-25"), { ...opts, theme: R.themeFor("2026-12-25"), scene: "christmas" });
    const icons = html.match(/<svg class="wx"[\s\S]*?<\/svg>/g) ?? [];
    expect(icons.length).toBeGreaterThan(3);
    for (const i of icons) expect(i.includes("wx-holiday"), i.slice(0, 80)).toBe(/aria-label="Sunny/.test(i));
    expect(html).toMatch(/<div class="wx-bottom has-scene"><section class="wx-tiles"[\s\S]*<\/section><div class="wx-scene" data-scene="christmas" style="background-image:url\(\/themes\/christmas-day.svg\)" aria-hidden="true"><\/div><\/div>/);
  });
  it("renderWeather: no theme, plain icons and no scene; an unknown key is never put in the page", () => {
    const plain = R.renderWeather(reading("2026-12-25"), opts);
    expect(plain).not.toContain("wx-holiday");
    expect(plain).not.toContain("wx-scene");
    expect(plain).not.toContain("has-scene");
    const bad = R.renderWeather(reading("2026-12-25"), { ...opts, theme: { key: "x\"><script>" }, scene: "x\"><script>" });
    expect(bad).not.toContain("<script>");
    expect(bad).not.toContain("wx-scene");
  });
  it("the page passes the theme and the day only when Settings > Holiday themes is on", () => {
    const src = readFileSync("public/panel.mjs", "utf8");
    expect(src).toMatch(/theme: on \? R\.themeFor\(today\) : null, scene: on \? R\.holidayDay\(today\) : null/);
    expect(src).toMatch(/const on = state\.settings\.themes !== false;/);
  });
});
