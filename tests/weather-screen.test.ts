/**
 * The Weather screen (David, 2026-11-28): today large, the hours, seven days (tap a day for its hours) and the
 * day's details, on Mantel's own cards. The taps are checked in jsdom by scripts/weather-wiring.mjs.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error the page's own module has no types
import * as R from "../public/panel-render.mjs";

const TODAY = "2026-11-28";
const addDays = (d: string, n: number) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const day = (i: number, over: Record<string, unknown> = {}) => ({
  date: addDays(TODAY, i), kind: "clear", highF: 60 + i, lowF: 40 + i, rainPct: 0, sunrise: "06:58", sunset: "16:51", uvMax: 2.4, windMaxMph: 12, feelsHighF: 58, feelsLowF: 39, ...over,
});
const hoursOf = (date: string) => Array.from({ length: 24 }, (_v, h) => ({ time: `${date}T${String(h).padStart(2, "0")}:00`, kind: h < 7 || h > 17 ? "night" : "clear", tempF: 40 + h, rainPct: h, humidity: 50 + h }));
const DAYS = Array.from({ length: 7 }, (_v, i) => day(i));
const W = { tempF: 55, highF: 60, lowF: 40, kind: "partly", feelsF: 53, humidity: 64, windMph: 7.4, windDeg: 270, aqi: 42, tz: "America/Los_Angeles", days: DAYS, hours: DAYS.flatMap((d) => hoursOf(d.date)) };
const html = (w: unknown, opts: Record<string, unknown> = {}) => R.renderWeather(w, { nowHour: `${TODAY}T10`, ...opts }) as string;
const labels = (out: string) => [...out.matchAll(/class="wx-hlabel">([^<]*)</g)].map((m) => m[1]);
const tiles = (out: string) => Object.fromEntries([...out.matchAll(/wx-tlabel">([^<]*)<\/div><div class="wx-tsub">([^<]*)<\/div><div class="wx-tvalue">([^<]*)</g)].map((m) => [m[1], [m[3], m[2]]]));

describe("the Weather screen", () => {
  it("shows the loading line, never an empty screen, while there is no reading", () => {
    expect(html(null)).toContain("Reading the weather...");
    expect(html({ ...W, tempF: "warm" })).toContain("Reading the weather...");
  });

  it("with no town set, says how to get the weather instead of loading forever (2026-12-14)", () => {
    const out = html(null, { placed: false });
    expect(out).not.toContain("Reading the weather...");
    expect(out).toContain("Pick your town to see the weather.");
    expect(out).toContain("data-home-open");
    // Not known yet (the first read hasn't answered), or a town is set: still the loading line.
    expect(html(null, { placed: null })).toContain("Reading the weather...");
    expect(html(null, { placed: true })).toContain("Reading the weather...");
    // A reading always wins.
    expect(html(W, { placed: false })).toContain('class="wx-now"');
  });

  it("shows today large: the temperature, words, high and low, feels like and air quality", () => {
    const out = html(W);
    const now = out.slice(out.indexOf('class="wx-now"'), out.indexOf('class="wx-hours"'));
    expect(now).toContain('class="wx-now-temp">55°');
    expect(now).toContain("Partly cloudy");
    expect(now).toContain("H: 60°&ensp;L: 40°");
    expect(now).toContain("Feels like 53°");
    expect(now).toContain("Air quality 42, Good");
  });

  it("leaves out feels like and air quality when they are missing", () => {
    const out = html({ ...W, feelsF: null, aqi: null });
    expect(out).not.toContain("Feels like 5");
    expect(out).not.toContain("Air quality");
  });

  it("shows today in 8 columns: now and the next 3 hours, then every 2 hours", () => {
    expect(labels(html(W))).toEqual(["Now", "11 AM", "12 PM", "1 PM", "3 PM", "5 PM", "7 PM", "9 PM"]);
  });

  it("stops at 11 PM: no small hours (David's wall at noon, 11-28)", () => {
    expect(labels(html(W, { nowHour: `${TODAY}T12` }))).toEqual(["Now", "1 PM", "2 PM", "3 PM", "5 PM", "7 PM", "9 PM", "11 PM"]);
  });

  it("late in the evening, the rest are tomorrow from 7 AM, marked once", () => {
    const out = html(W, { nowHour: `${TODAY}T20` });
    expect(labels(out)).toEqual(["Now", "9 PM", "10 PM", "11 PM", "7 AM", "9 AM", "11 AM", "1 PM"]);
    expect([...out.matchAll(/class="wx-hday">Tomorrow</g)]).toHaveLength(1);
    expect(out).toContain('<div class="wx-hour wx-next"><div class="wx-hday">Tomorrow</div><div class="wx-hlabel">7 AM</div>');
    expect(labels(html(W, { nowHour: `${TODAY}T23` }))).toEqual(["Now", "7 AM", "9 AM", "11 AM", "1 PM", "3 PM", "5 PM", "7 PM"]);
  });

  it("no tomorrow marker while all the columns are today", () => {
    expect(html(W)).not.toContain("wx-hday");
  });

  it("a missing hour is left out, not guessed", () => {
    const hours = W.hours.filter((h) => h.time !== `${TODAY}T12:00`);
    expect(labels(html({ ...W, hours }))).toEqual(["Now", "11 AM", "1 PM", "3 PM", "5 PM", "7 PM", "9 PM"]);
  });

  it("the rain bars show only when some column reaches 10%", () => {
    const dry = { ...W, hours: W.hours.map((h) => ({ ...h, rainPct: 5 })) };
    expect(html(dry)).not.toContain("wx-rrow");
    const wet = { ...W, hours: dry.hours.map((h) => (h.time === `${TODAY}T15:00` ? { ...h, rainPct: 40 } : h)) };
    expect(html(wet)).toContain("wx-rrow");
  });

  it("a tapped day shows 7 AM to 9 PM every 2 hours, and is the one marked", () => {
    const sel = addDays(TODAY, 3);
    const out = html(W, { selected: sel });
    expect(labels(out)).toEqual(["7 AM", "9 AM", "11 AM", "1 PM", "3 PM", "5 PM", "7 PM", "9 PM"]);
    expect(out).toContain("Tuesday, Dec 1, by the hour");
    expect([...out.matchAll(/class="wx-day on"/g)]).toHaveLength(1);
    expect(out).toContain(`class="wx-day on" data-wx-day="${sel}" aria-pressed="true"`);
  });

  it("a selected day that is not in the reading falls back to today", () => {
    const out = html(W, { selected: "2027-01-01" });
    expect(out).toContain(`class="wx-day on" data-wx-day="${TODAY}"`);
    expect(out).toContain("Today, by the hour");
  });

  it("shows seven day cards, today named Today, each with its high and low", () => {
    const out = html(W);
    expect([...out.matchAll(/data-wx-day="/g)]).toHaveLength(7);
    expect(out).toContain('<span class="wx-dname">Today</span>');
    expect(out).toContain('<span class="wx-dname">Sun</span> <span class="wx-ddate">Nov 29</span>');
    expect(out).toContain("<b>66°</b> 46°");
  });

  it("shows a chance of rain from 10% up, and nothing under it", () => {
    const out = html({ ...W, days: [day(0, { rainPct: 9 }), day(1, { rainPct: 10 }), day(2, { rainPct: 85 })] });
    const rain = [...out.matchAll(/<span class="wx-rain">([^<]*)<\/span><\/button>/g)].map((m) => m[1]);
    expect(rain).toEqual(["", "10%", "85%"]);
  });

  it("draws each day's range on one scale for the week", () => {
    const out = html({ ...W, days: [day(0, { lowF: 40, highF: 60 }), day(1, { lowF: 50, highF: 80 })] });
    const bars = [...out.matchAll(/left:([\d.]+)%;width:([\d.]+)%/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(bars).toEqual([[0, 50], [25, 75]]);
  });

  it("today's details: rain, now's wind, UV, feels like, now's humidity and daylight; six, no more", () => {
    const t = tiles(html(W));
    expect(Object.keys(t)).toEqual(["Chance of rain", "Wind", "UV index", "Feels like", "Humidity", "Daylight"]);
    expect(t["Humidity"]).toEqual(["64%", "Now"]);
    expect(t["Daylight"]).toEqual(["9h 53m", "6:58 AM to 4:51 PM"]);
    expect(t["Wind"]).toEqual(["7 mph", "From the west"]);
    expect(t["UV index"]).toEqual(["2", "Low"]);
    expect(t["Feels like"]).toEqual(["53°", "High 58°, low 39°"]);
    expect(t["Chance of rain"]).toEqual(["23%", "Rest of today"]);
  });

  it("sunrise and sunset sit in the Daylight tile, not the hours' heading (David, 2026-12-03)", () => {
    expect(html(W)).not.toContain("wx-sun");
    expect(tiles(html({ ...W, days: [day(0, { sunrise: null, sunset: null })] }))["Daylight"]).toEqual(["–", "Not available"]);
    expect(tiles(html({ ...W, days: [day(0, { sunrise: "17:00", sunset: "07:00" })] }))["Daylight"]).toEqual(["–", "Not available"]);
  });
  it("on another day, humidity is that day's hourly average", () => {
    const t = tiles(html(W, { selected: DAYS[1].date }));
    expect(t["Humidity"]).toEqual(["62%", "Average that day"]);
    expect(tiles(html({ ...W, humidity: null, hours: [] }))["Humidity"]).toEqual(["–", "Not available"]);
  });

  it("the tap hint shows on today only", () => {
    expect(html(W)).toContain("Tap a day below for its hours");
    expect(html(W, { selected: addDays(TODAY, 1) })).not.toContain("Tap a day below");
  });

  it("the UV word matches the number shown (2.6 shows as 3, Moderate)", () => {
    const t = tiles(html({ ...W, days: [day(0, { uvMax: 2.6 }), day(1, { uvMax: 2.4 })] }));
    expect(t["UV index"]).toEqual(["3", "Moderate"]);
    expect(tiles(html({ ...W, days: [day(0, { uvMax: 2.4 })] }))["UV index"]).toEqual(["2", "Low"]);
  });

  it("another day's tiles show that day's values, not now's", () => {
    const t = tiles(html(W, { selected: addDays(TODAY, 2) }));
    expect(t["Wind"]).toEqual(["12 mph", "Strongest that day"]);
    expect(t["Feels like"]).toEqual(["58°", "Low 39°"]);
  });

  it("a missing detail shows a dash and says so, never a guess", () => {
    const t = tiles(html({ ...W, windMph: null, hours: [], days: [day(0, { sunrise: null, sunset: null, uvMax: null, windMaxMph: null, rainPct: null })] }));
    expect(t["UV index"]).toEqual(["–", "Not available"]);
    expect(t["Wind"]).toEqual(["–", "Not available"]);
    expect(t["Chance of rain"]).toEqual(["–", "Not available"]);
  });

  it("never puts text from the reading into the page as markup", () => {
    const evil = "<img src=x onerror=alert(1)>";
    const out = html({ ...W, kind: evil, days: [day(0, { sunrise: evil, date: evil }), day(1, { kind: evil })], hours: [{ time: evil, kind: "clear", tempF: 50 }] });
    expect(out).not.toContain("<img");
  });
});

describe("the hours' temperature line", () => {
  it("puts the warmest hour highest and the coldest lowest, inside the box", () => {
    const pts = R.hourPoints([50, 60, 40]) as { x: number; y: number }[];
    expect(pts[1]!.y).toBeLessThan(pts[0]!.y);
    expect(pts[2]!.y).toBeGreaterThan(pts[0]!.y);
    for (const p of pts) { expect(p.y).toBeGreaterThanOrEqual(0); expect(p.y).toBeLessThanOrEqual(100); expect(p.x).toBeGreaterThan(0); expect(p.x).toBeLessThan(100); }
  });
  it("a flat day draws a flat line", () => {
    const pts = R.hourPoints([50, 50, 50]) as { y: number }[];
    expect(new Set(pts.map((p) => p.y)).size).toBe(1);
  });
});

describe("words", () => {
  it.each([[0, "12 AM"], [9, "9 AM"], [12, "12 PM"], [23, "11 PM"]])("hour %i is %s", (h, w) => {
    expect(R.hourLabel(`2026-11-28T${String(h).padStart(2, "0")}:00`)).toBe(w);
  });
  it.each([["06:58", "6:58 AM"], ["00:05", "12:05 AM"], ["12:30", "12:30 PM"], ["16:51", "4:51 PM"], ["6:58", "–"], [null, "–"]])("clock %s is %s", (c, w) => {
    expect(R.clockLabel(c)).toBe(w);
  });
  it.each([[0, "north"], [44, "northeast"], [90, "east"], [180, "south"], [270, "west"], [337, "northwest"], [359, "north"], [360, "north"]])("wind from %i° is %s", (d, w) => {
    expect(R.windFrom(d)).toBe(w);
  });
  it("no wind direction for nonsense", () => {
    expect(R.windFrom(-1)).toBeNull();
    expect(R.windFrom("west")).toBeNull();
  });
  it.each([[0, "Low"], [2.9, "Low"], [3, "Moderate"], [6, "High"], [8, "Very high"], [11, "Extreme"]])("UV %s is %s", (uv, w) => {
    expect(R.uvWord(uv)).toBe(w);
  });
  it.each([[0, "Good"], [50, "Good"], [51, "Moderate"], [101, "Unhealthy for sensitive groups"], [151, "Unhealthy"], [201, "Very unhealthy"], [301, "Hazardous"]])("air quality %i is %s", (a, w) => {
    expect(R.aqiWord(a)).toBe(w);
  });
});

describe("the rail", () => {
  it("has Weather after Meals and before Photos, with a word under its icon", () => {
    const page = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    const views = [...page.matchAll(/data-view="([a-z]+)"/g)].map((m) => m[1]);
    // Apps below Photos and Home (David, 2026-12-02).
    expect(views).toEqual(["calendar", "meals", "weather", "photos", "house", "apps", "settings"]);
    expect(page).toMatch(/data-view="weather"><svg[^>]*aria-hidden="true">[\s\S]*?<span>Weather<\/span>/);
  });
});

describe("the summary sentence (David, 2026-11-28)", () => {
  const hrs = (temps: number[], kinds: string[] | string = "cloudy", rain: number[] = []) =>
    temps.map((t, i) => ({ time: `${TODAY}T${String(10 + i).padStart(2, "0")}:00`, kind: Array.isArray(kinds) ? kinds[i] : kinds, tempF: t, rainPct: rain[i] ?? 0, humidity: 60 }));
  const days = (rain: number[], kinds: string[] = []) => rain.map((r, i) => day(i, { rainPct: r, kind: kinds[i] ?? "cloudy" }));
  const say = (h: unknown[], d: unknown[]) => R.weatherSummary({ ...W, hours: h, days: d }, `${TODAY}T10`) as string[];

  it("says the rest of today and the rain ahead, as on the wall on 11-28", () => {
    expect(say(hrs([57, 58, 59, 59, 60, 59, 58, 55, 53, 51, 50, 50]), days([1, 90, 39, 39, 0, 14, 21]))).toEqual([
      "Cloudy, high of 60° around 2 PM, 50° by 9 PM.",
      "Rain likely tomorrow (90%); a chance Mon and Tue.",
    ]);
  });
  it("a falling day says cooling, a flat one says staying near", () => {
    expect(say(hrs([60, 58, 55, 52]), days([0]))[0]).toBe("Cloudy, cooling to 52° by 1 PM.");
    expect(say(hrs([60, 61, 60, 59], "clear"), days([0]))[0]).toBe("Clear, staying near 60°.");
  });
  it("rain coming today says from when, with the highest chance", () => {
    const out = say(hrs([55, 55, 54, 54, 53], ["cloudy", "cloudy", "rain", "rain", "rain"], [10, 30, 60, 80, 70]), days([80]));
    expect(out).toEqual(["Rain, staying near 55°.", "Rain likely from 12 PM (80%)."]);
  });
  it("snow and storms are named as such", () => {
    expect(say(hrs([30, 30, 30]), days([0, 70], ["cloudy", "snow"]))[1]).toBe("Snow likely tomorrow (70%).");
    expect(say(hrs([60, 60, 60]), days([0, 10, 80], ["cloudy", "cloudy", "thunder"]))[1]).toBe("Storms likely Monday (80%).");
  });
  it("several rainy days are listed after the first", () => {
    expect(say(hrs([60, 60, 60]), days([0, 0, 60, 70, 55]))[1]).toBe("Rain likely Monday (60%), and Tue and Wed.");
  });
  it("49% is a chance, 50% is likely", () => {
    expect(say(hrs([60, 60, 60]), days([0, 49]))[1]).toBe("A chance of rain tomorrow.");
    expect(say(hrs([60, 60, 60]), days([0, 50]))[1]).toBe("Rain likely tomorrow (50%).");
  });
  it("only a chance: says so; a dry week: says so", () => {
    expect(say(hrs([60, 60, 60]), days([0, 35, 5]))[1]).toBe("A chance of rain tomorrow.");
    expect(say(hrs([60, 60, 60]), days([0, 0, 5, 9, 0, 0, 0]))[1]).toBe("No rain expected the rest of the week.");
  });
  it("says nothing about the week when a day's chance is unknown", () => {
    expect(say(hrs([60, 60, 60]), [day(0), day(1, { rainPct: null })])).toHaveLength(1);
  });
  it("shows in today's card, and not at all with no days", () => {
    expect(html(W)).toContain('<p class="wx-say">');
    expect(R.weatherSummary({ ...W, days: [] }, `${TODAY}T10`)).toEqual([]);
  });
});

describe("the rain tile", () => {
  it("under 10% says None, not a small number", () => {
    expect(tiles(html({ ...W, hours: [], days: [day(0, { rainPct: 1 })] }))["Chance of rain"]).toEqual(["None", "Today, under 10%"]);
    expect(tiles(html({ ...W, hours: [], days: [day(0, { rainPct: 10 })] }))["Chance of rain"]).toEqual(["10%", "Today"]);
  });
  it("today's chance of rain covers only the hours still ahead (David, 2026-12-03)", () => {
    // A wet morning (99% for the day) and a dry evening: at 5 PM the tile follows the evening.
    const hours = hoursOf(TODAY).map((h, i) => ({ ...h, rainPct: i < 12 ? 99 : 3 }));
    const wet = { ...W, hours, days: [day(0, { rainPct: 99 }), ...W.days.slice(1)] };
    expect(tiles(html(wet, { nowHour: `${TODAY}T17` }))["Chance of rain"]).toEqual(["None", "Rest of today, under 10%"]);
    expect(tiles(html(wet, { nowHour: `${TODAY}T09` }))["Chance of rain"]).toEqual(["99%", "Rest of today"]);
    // Another day keeps the day's own figure.
    expect(tiles(html(wet, { nowHour: `${TODAY}T17`, selected: W.days[1].date }))["Chance of rain"][1]).toMatch(/^That day/);
  });
});

describe("what to wear and take (David, 2026-11-28)", () => {
  const hrs = (temps: number[], rain: number[] = [], from = 10) =>
    temps.map((t, i) => ({ time: `${TODAY}T${String(from + i).padStart(2, "0")}:00`, kind: "cloudy", tempF: t, rainPct: rain[i] ?? 0, humidity: 60 }));
  const tips = (w: Record<string, unknown>) => (R.weatherAdvice({ ...W, feelsF: null, aqi: null, ...w }, `${TODAY}T10`) as { text: string }[]).map((t) => t.text);

  it.each([[40, "Warm coat"], [44, "Warm coat"], [45, "Jacket"], [57, "Jacket"], [58, "Light layer"], [65, "Light layer"]])("coldest %i° says %s", (t, word) => {
    expect(tips({ hours: hrs([70, t, 70]), days: [day(0, { uvMax: 1, windMaxMph: 5 })] })).toEqual([word]);
  });
  it("66° and warmer needs nothing to wear", () => {
    expect(tips({ hours: hrs([66, 70, 75]), days: [day(0, { uvMax: 1, windMaxMph: 5 })] })).toEqual([]);
  });
  it("feels like counts as the coldest when it is", () => {
    expect(tips({ feelsF: 44, hours: hrs([70, 70]), days: [day(0, { uvMax: 1, windMaxMph: 5 })] })).toEqual(["Warm coat"]);
  });
  it("hours after 9 PM do not count toward what to wear today", () => {
    expect(tips({ hours: hrs([70, 70, 30], [], 20), days: [day(0, { uvMax: 1, windMaxMph: 5 })] }).filter((t) => /coat|Jacket|layer/.test(t))).toEqual([]);
  });
  it("an umbrella from the first hour rain is likely, now if it is now, maybe from 30%", () => {
    const d = [day(0, { uvMax: 1, windMaxMph: 5 })];
    expect(tips({ hours: hrs([70, 70, 70, 70], [0, 20, 55, 80]), days: d })).toEqual(["Umbrella from 12 PM"]);
    expect(tips({ hours: hrs([70, 70], [60, 0]), days: d })).toEqual(["Umbrella now"]);
    expect(tips({ hours: hrs([70, 70], [30, 0]), days: d })).toEqual(["Maybe an umbrella"]);
    expect(tips({ hours: hrs([70, 70], [29, 0]), days: d })).toEqual([]);
  });
  it("sunscreen from UV 6 as shown, wind from 25 mph, poor air over 100", () => {
    expect(tips({ hours: hrs([70]), days: [day(0, { uvMax: 5.6, windMaxMph: 25 })], aqi: 101 })).toEqual(["Sunscreen", "Windy, up to 25 mph", "Poor air: less time outside"]);
    expect(tips({ hours: hrs([70]), days: [day(0, { uvMax: 5.4, windMaxMph: 24 })], aqi: 100 })).toEqual([]);
  });
  it("shows as words in today's card, never as buttons", () => {
    const out = html({ ...W, feelsF: 50 });
    expect(out).toMatch(/<span class="wx-tip"><span aria-hidden="true">[^<]+<\/span>Jacket<\/span>/);
    expect(out.slice(out.indexOf('class="wx-tips"'), out.indexOf("</section>", out.indexOf('class="wx-tips"')))).not.toContain("<button");
  });
});

describe("no list of the week's events on Weather (David, 2026-12-03)", () => {
  it("draws no events card, even when the calendar has timed events this week", () => {
    const events = [{ title: "Game", start: `${addDays(TODAY, 1)}T17:00:00-08:00`, allDay: false }];
    const out = R.renderWeather(W, { nowHour: `${TODAY}T10`, events, tz: "America/Los_Angeles" } as never) as string;
    expect(out).not.toContain("wx-events");
    expect(out).not.toContain("Your week in the weather");
    expect(out).not.toContain("Game");
    expect(out).toMatch(/<div class="wx-bottom"><section class="wx-tiles"/);
    expect((R as Record<string, unknown>).eventsInWeather).toBeUndefined();
  });
});

describe("weather alerts on the screen", () => {
  const A = (event: string, severity = "Moderate", until: string | null = `${TODAY}T22:00:00-08:00`) => ({ event, severity, until });
  const out = (alerts: unknown[]) => html({ ...W, alerts }, { tz: "America/Los_Angeles" });

  it("shows nothing and keeps the layout without alerts", () => {
    expect(out([])).not.toContain("wx-alerts");
    expect(out([])).toContain('<div class="weather">');
  });
  it("names each alert with when it ends, and the source", () => {
    const o = out([A("Wind Advisory"), A("Flood Watch", "Moderate", `${addDays(TODAY, 1)}T06:00:00-08:00`), A("Frost Advisory", "Minor", null)]);
    expect(o).toContain('<div class="weather has-alerts">');
    expect(o).toContain('<span class="wx-alert">Wind Advisory until 10 PM</span>');
    expect(o).toContain('<span class="wx-alert">Flood Watch until Sun 6 AM</span>');
    expect(o).toContain('<span class="wx-alert">Frost Advisory</span>');
    expect(o).toContain("National Weather Service");
    expect(o).not.toContain("wx-alerts severe");
  });
  it("a severe or extreme alert turns the strip red", () => {
    expect(out([A("High Wind Warning", "Severe")])).toContain('class="wx-alerts severe"');
  });
  it("escapes the alert's name", () => {
    expect(out([A("<img src=x>")])).not.toContain("<img");
  });
});

describe("today's tint and the hours' rain bars", () => {
  it.each([["clear", "sun"], ["partly", "sun"], ["night", "night"], ["nightPartly", "night"], ["cloudy", "cloud"], ["fog", "fog"], ["drizzle", "rain"], ["heavy", "rain"], ["sleet", "snow"], ["snow", "snow"], ["thunder", "storm"], ["hail", "storm"], ["unknown", "cloud"]])("%s tints as %s", (kind, sky) => {
    expect(R.skyGroup(kind)).toBe(sky);
  });
  it("today's card carries its tint", () => {
    expect(html({ ...W, kind: "rain" })).toContain('<section class="wx-now" data-sky="rain">');
  });
  it("each column's bar is as tall as its chance of rain, nothing under 10%", () => {
    const hours = W.hours.map((h) => (h.time === `${TODAY}T10:00` ? { ...h, rainPct: 64 } : h.time === `${TODAY}T11:00` ? { ...h, rainPct: 9 } : h));
    // (W's own hours have chances up to 23%, so the row shows.)
    const o = html({ ...W, hours });
    const bars = [...o.matchAll(/wx-rbar" aria-hidden="true"><span style="height:(\d+)%/g)].map((m) => Number(m[1]));
    expect(bars.slice(0, 2)).toEqual([64, 0]);
  });
});
