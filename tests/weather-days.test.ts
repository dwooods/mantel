/**
 * Weather on each day, in its own colours (David, 2026-11-27): a coloured icon and the high on each day
 * of the week, the icon on each day of the month, for the 7 days the Pi reads.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
// @ts-expect-error the page's own module has no types
import * as R from "../public/panel-render.mjs";

const TODAY = "2026-11-27";
const SETTINGS = { calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" }, calendarMeals: { dinner: true }, textSize: "medium" };
const DATA = { today: TODAY, timezone: "America/Los_Angeles", events: { status: "ok", items: [] }, meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [] }, labels: { status: "ok", items: [] } };
const WEATHER = { tempF: 60, highF: 62, lowF: 45, kind: "clear", tz: "America/Los_Angeles", days: [
  { date: "2026-11-27", kind: "clear", highF: 62, lowF: 45 },
  { date: "2026-11-28", kind: "rain", highF: 55, lowF: 47 },
  { date: "2026-11-29", kind: "partly", highF: 58, lowF: 44 },
] };
const NOW = Date.parse("2026-11-27T12:00:00-08:00");

/** app.js's own copy of the drawings and colours, read the way the browser would. */
function appCopy() {
  const src = readFileSync("public/app.js", "utf8");
  const icons = /var ICONS = (\{[\s\S]*?\n  \});/.exec(src)![1];
  const tones = /var TONES = (\{[\s\S]*?\n  \});/.exec(src)![1];
  return vm.runInNewContext(`({ icons: ${icons}, tones: ${tones} })`);
}

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const contrast = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

describe("the icons' colours", () => {
  it("the screensaver and the calendar draw the same icons in the same colours", () => {
    const app = appCopy();
    expect(JSON.parse(JSON.stringify(app.icons))).toEqual(R.WEATHER_ICONS);
    expect(JSON.parse(JSON.stringify(app.tones))).toEqual(R.WEATHER_TONES);
  });
  it("the sun and the bolt are yellow, the cloud grey, the rain blue", () => {
    expect(R.WEATHER_TONES.sun[0]).toBe("#f5b301");
    expect(R.WEATHER_TONES.bolt[0]).toBe("#f5b301");
    expect(R.WEATHER_TONES.cloud[0]).toBe("#c9d0d8");
    expect(R.WEATHER_TONES.drop[0]).toBe("#2f7fd0");
  });
  it("every part stands out from the light screen by 3:1 at least, by its fill or its edge", () => {
    for (const bg of ["#ffffff", "#eef1f5", "#e6edf5"]) {
      for (const [name, [fill, edge]] of Object.entries(R.WEATHER_TONES) as [string, [string, string | null]][]) {
        expect(Math.max(contrast(fill, bg), edge ? contrast(edge, bg) : 0), `${name} on ${bg}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
  it("every kind the Pi can send has a drawing", () => {
    const kinds = ["clear", "night", "partly", "nightPartly", "cloudy", "fog", "drizzle", "rain", "heavy", "sleet", "snow", "thunder", "hail"];
    for (const k of kinds) expect(R.weatherIcon({ kind: k, highF: 50 }), k).toMatch(/^<svg[^>]*aria-label="[A-Z][a-z ]+, high 50°">/);
    expect(Object.keys(R.WEATHER_ICONS).sort()).toEqual([...kinds].sort());
    // The weather service's own list of kinds: each one (bar "unknown") has a drawing.
    const ts = readFileSync("src/weather.ts", "utf8");
    const declared = [.../export type WeatherKind =([\s\S]*?);/.exec(ts)![1]!.matchAll(/"(\w+)"/g)].map((m) => m[1]).filter((k) => k !== "unknown");
    expect(declared.sort()).toEqual([...kinds].sort());
    expect(R.weatherIcon({ kind: "unknown", highF: 50 })).toBe("");
    expect(R.weatherIcon(undefined)).toBe("");
  });
  it("says the weather in words for a screen reader", () => {
    expect(R.weatherIcon({ kind: "rain", highF: 55 })).toContain('aria-label="Rain, high 55°"');
  });
});

describe("the forecast by date", () => {
  it("keeps only well-formed days", () => {
    const by = R.weatherByDate({ days: [...WEATHER.days, { date: "nope", kind: "rain", highF: 1, lowF: 1 }, { date: "2026-12-01", kind: "lava", highF: 1, lowF: 1 }, null] });
    expect(Object.keys(by)).toEqual(["2026-11-27", "2026-11-28", "2026-11-29"]);
    expect(R.weatherByDate(null)).toEqual({});
    expect(R.weatherByDate({})).toEqual({});
  });
});

describe("the fog icon reads as weather", () => {
  it("is a cloud with lines under it, not lines alone", () => {
    expect(R.WEATHER_ICONS.fog.map((p: [string, string]) => p[1])).toEqual(["cloud", "mist"]);
  });
  it("every icon has some colour: no kind is drawn in grey alone", () => {
    for (const [k, parts] of Object.entries(R.WEATHER_ICONS) as [string, [string, string][]][]) {
      if (k === "cloudy" || k === "fog") continue;
      expect(parts.some(([, t]) => !["cloud", "mist"].includes(t)), k).toBe(true);
    }
  });
});

describe("the Next week box", () => {
  const ev = (title: string, date: string, h: number) => ({ id: title + date, title, start: `${date}T${String(h).padStart(2, "0")}:00:00-08:00`, end: `${date}T${String(h + 1).padStart(2, "0")}:00:00-08:00`, allDay: false, tags: [] });
  const data = { ...DATA, today: "2026-11-27", events: { status: "ok", items: [ev("Game", "2026-11-29", 17), ev("Dinner", "2026-11-29", 19), ev("Practice", "2026-11-30", 18), ev("Recital", "2026-12-05", 18)] } };
  const wx = R.weatherByDate({ days: [
    { date: "2026-11-29", kind: "rain", highF: 55, lowF: 47 },
    { date: "2026-11-30", kind: "snow", highF: 40, lowF: 30 },
  ] });
  const tile = (html: string) => html.slice(html.indexOf('class="day day-other"'));
  it("shows a day's icon on its first row only, and none for days without a forecast", () => {
    const rows = tile(R.renderCalendar(data, SETTINGS, NOW, 0, wx) as string).split('<li class="ev ev-compact"').slice(1);
    expect(rows.map((r) => /aria-label="(\w+)/.exec(r)?.[1] ?? null)).toEqual(["Rain", null, "Snow", null]);
    expect(rows[0]).toMatch(/<span class="ev-title">Game<\/span><span class="nw-wx"><svg class="wx"/);
  });
  it("shows no icons when there is no forecast", () => {
    expect(tile(R.renderCalendar(data, SETTINGS, NOW, 0) as string)).not.toContain("nw-wx");
  });
});

describe("on the week and the month", () => {
  const cellOf = (html: string, date: string) => { const a = html.indexOf(`data-day="${date}"`); return a === -1 ? "" : html.slice(a, html.indexOf("</button>", a)); };
  it("each forecast day of the week shows its icon and high; other days show none", () => {
    const html = R.renderCalendar(DATA, SETTINGS, NOW, 0, R.weatherByDate(WEATHER)) as string;
    expect(cellOf(html, "2026-11-28")).toMatch(/<span class="day-wx"><svg class="wx"[^>]*aria-label="Rain, high 55°"[\s\S]*<span class="day-wx-hi" aria-hidden="true">55°<\/span>/);
    expect(cellOf(html, "2026-11-25")).not.toContain("day-wx");
  });
  it("each forecast day of the month shows its icon by the date", () => {
    const html = R.renderMonth(DATA, { ...SETTINGS, calendar: { ...SETTINGS.calendar, view: "month" } }, NOW, 0, R.weatherByDate(WEATHER)) as string;
    expect(cellOf(html, "2026-11-29")).toMatch(/<span class="mnum"><span class="mwx"><svg class="wx"[^>]*aria-label="Partly cloudy, high 58°"/);
    expect(cellOf(html, "2026-11-30")).not.toContain("mwx");
  });
  it("with no forecast, both look as before", () => {
    expect(R.renderCalendar(DATA, SETTINGS, NOW, 0)).not.toContain("day-wx");
    expect(R.renderMonth(DATA, SETTINGS, NOW, 0)).not.toContain("mwx");
  });
  it("the page passes the forecast to both, and redraws when a new one arrives", () => {
    const src = readFileSync("public/panel.mjs", "utf8");
    expect(src).toContain("R.renderCalendar(R.forPerson(shownReading.data, state.person), state.settings, Date.now(), state.weekOffset, weatherDays())");
    expect(src).toContain("R.renderMonth(R.forPerson(merged, state.person), state.settings, Date.now(), state.monthOffset, weatherDays(), ");
    expect(src).toMatch(/addEventListener\("mantel-weather", \(\) => \{[^}]*draw\(\);/);
  });
});
