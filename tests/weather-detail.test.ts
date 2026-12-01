/**
 * The Weather screen's reading (David, 2026-11-28): hours, the day's details, now's details and air quality.
 * Every extra value is checked on its own: a bad one is null, it never drops the day or the reading.
 */
import { describe, expect, it } from "vitest";
import { WeatherService, daytimeKind, forecastHours, parseAqi, type WeatherHour, type WeatherKind } from "../src/weather.js";

const BASE = {
  timezone: "America/Los_Angeles",
  current: { temperature_2m: 60, weather_code: 3, is_day: 1, apparent_temperature: 57.6, relative_humidity_2m: 71, wind_speed_10m: 8.4, wind_direction_10m: 251 },
  daily: {
    time: ["2026-11-28", "2026-11-29"],
    weather_code: [3, 61],
    temperature_2m_max: [62, 58],
    temperature_2m_min: [45, 47],
    precipitation_probability_max: [10, 85],
    sunrise: ["2026-11-28T06:58", "2026-11-29T06:59"],
    sunset: ["2026-11-28T16:51", "2026-11-29T16:51"],
    uv_index_max: [2.45, 1.2],
    wind_speed_10m_max: [11.6, 18],
    apparent_temperature_max: [60, 55],
    apparent_temperature_min: [41, 44],
  },
  hourly: {
    time: ["2026-11-28T17:00", "2026-11-28T18:00"],
    temperature_2m: [55.4, 53],
    weather_code: [0, 61],
    is_day: [0, 0],
    precipitation_probability: [5, 60],
    relative_humidity_2m: [70, 80],
  },
};

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function service(forecast: unknown, aqi: unknown | (() => Response), now?: () => number): WeatherService {
  return new WeatherService({
    lat: 1, lon: 2, now,
    fetchFn: async (input) => {
      const host = new URL(String(input)).hostname;
      if (host === "api.open-meteo.com") return reply(forecast);
      if (host === "air-quality-api.open-meteo.com") return typeof aqi === "function" ? (aqi as () => Response)() : reply(aqi);
      throw new Error("unexpected host");
    },
  });
}

describe("the forecast request", () => {
  it("asks for the hours, the day's details and miles per hour", async () => {
    const urls: URL[] = [];
    const w = new WeatherService({ lat: 1, lon: 2, fetchFn: async (i) => { urls.push(new URL(String(i))); return reply(BASE); } });
    await w.refresh();
    const u = urls.find((x) => x.hostname === "api.open-meteo.com")!;
    expect(u.searchParams.get("wind_speed_unit")).toBe("mph");
    expect(u.searchParams.get("hourly")!.split(",")).toEqual(["temperature_2m", "weather_code", "is_day", "precipitation_probability", "relative_humidity_2m"]);
    for (const f of ["precipitation_probability_max", "sunrise", "sunset", "uv_index_max", "wind_speed_10m_max", "apparent_temperature_max", "apparent_temperature_min"]) {
      expect(u.searchParams.get("daily")!.split(",")).toContain(f);
    }
    const a = urls.find((x) => x.hostname === "air-quality-api.open-meteo.com")!;
    expect(a.pathname).toBe("/v1/air-quality");
    expect(a.searchParams.get("current")).toBe("us_aqi");
  });
});

describe("now's details", () => {
  it("reads feels like, humidity and wind, rounded", async () => {
    const w = service(BASE, { current: { us_aqi: 42 } });
    await w.refresh();
    expect(w.current()).toMatchObject({ feelsF: 58, humidity: 71, windMph: 8, windDeg: 251, aqi: 42 });
  });

  it.each([
    ["text", "71"], ["negative", -1], ["over 100", 101], ["not finite", null],
  ])("a %s humidity is null and the reading stays", async (_n, h) => {
    const w = service({ ...BASE, current: { ...BASE.current, relative_humidity_2m: h } }, {});
    await w.refresh();
    expect(w.current()!.humidity).toBeNull();
    expect(w.current()!.tempF).toBe(60);
  });

  it("a wind direction outside 0 to 360 is null", async () => {
    const w = service({ ...BASE, current: { ...BASE.current, wind_direction_10m: 400 } }, {});
    await w.refresh();
    expect(w.current()!.windDeg).toBeNull();
  });
});

describe("the day's details", () => {
  it("reads each day's rain chance, sun times, UV, wind and feels like", async () => {
    const w = service(BASE, {});
    await w.refresh();
    expect(w.current()!.days[0]).toEqual({
      // The icon comes from the daytime hours (17:00 clear; one rainy hour is not enough): see below.
      date: "2026-11-28", kind: "clear", highF: 62, lowF: 45, rainPct: 10, sunrise: "06:58", sunset: "16:51",
      uvMax: 2.5, windMaxMph: 12, feelsHighF: 60, feelsLowF: 41,
    });
  });

  it("a bad detail is null and the day stays", async () => {
    const daily = { ...BASE.daily, precipitation_probability_max: [500, 85], sunrise: ["06:58", "2026-11-28T06:59"], uv_index_max: ["high", 99], sunset: [42, "2026-11-29T16:51"] };
    const w = service({ ...BASE, daily }, {});
    await w.refresh();
    const [a, b] = w.current()!.days;
    expect(a).toMatchObject({ date: "2026-11-28", highF: 62, rainPct: null, sunrise: null, sunset: null, uvMax: null });
    // A sunrise for another day is not this day's sunrise.
    expect(b).toMatchObject({ date: "2026-11-29", rainPct: 85, sunrise: null, sunset: "16:51", uvMax: null });
  });
});

describe("the hours", () => {
  it("reads each hour, with the moon after dark", () => {
    expect(forecastHours(BASE.hourly)).toEqual([
      { time: "2026-11-28T17:00", kind: "night", tempF: 55, rainPct: 5, humidity: 70 },
      { time: "2026-11-28T18:00", kind: "rain", tempF: 53, rainPct: 60, humidity: 80 },
    ]);
  });

  it("leaves out an hour with a bad time, icon or temperature, and keeps the rest", () => {
    const h = {
      time: ["2026-11-28T17:00", "5 PM", "2026-11-28T19:00", "2026-11-28T20:00", "2026-11-28T21:00"],
      temperature_2m: [55, 54, 900, 52, 51],
      weather_code: [0, 0, 0, 3.5, 3],
      is_day: [1, 1, 1, 1, 1],
    };
    expect(forecastHours(h).map((x) => x.time)).toEqual(["2026-11-28T17:00", "2026-11-28T21:00"]);
    expect(forecastHours(h)[0]).toMatchObject({ rainPct: null, humidity: null });
  });

  it("never more than seven days of hours", () => {
    const n = 7 * 24 + 5;
    const h = { time: Array.from({ length: n }, (_v, i) => `2026-11-${String(28 + Math.floor(i / 24)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00`), temperature_2m: Array(n).fill(50), weather_code: Array(n).fill(0), is_day: Array(n).fill(1) };
    expect(forecastHours(h)).toHaveLength(7 * 24);
  });

  it("is empty for anything but an object with a list of times", () => {
    expect(forecastHours(null)).toEqual([]);
    expect(forecastHours("x")).toEqual([]);
    expect(forecastHours({ time: "2026-11-28T17:00" })).toEqual([]);
  });

  it("a copy each time", async () => {
    const w = service(BASE, {});
    await w.refresh();
    w.current()!.hours[0]!.tempF = -40;
    expect(w.current()!.hours[0]!.tempF).toBe(55);
  });
});

describe("air quality", () => {
  it.each([
    [{ current: { us_aqi: 42.4 } }, 42],
    [{ current: { us_aqi: 501 } }, null],
    [{ current: { us_aqi: "42" } }, null],
    [{ current: {} }, null],
    [{}, null],
    ["x", null],
  ])("%j reads as %s", (body, aqi) => {
    expect(parseAqi(body)).toBe(aqi);
  });

  it("a failed air-quality read keeps the forecast and the last good value", async () => {
    let fail = false;
    const w = service(BASE, () => (fail ? reply({}, 500) : reply({ current: { us_aqi: 30 } })));
    await w.refresh();
    fail = true;
    await w.refresh();
    expect(w.current()).toMatchObject({ tempF: 60, aqi: 30 });
  });

  it("a thrown air-quality read keeps the forecast", async () => {
    const w = service(BASE, () => { throw new Error("offline"); });
    await w.refresh();
    expect(w.current()).toMatchObject({ tempF: 60, aqi: null });
  });

  it("stops showing an air-quality value older than the limit", async () => {
    let t = 1_000_000;
    let ok = true;
    const w = service(BASE, () => (ok ? reply({ current: { us_aqi: 30 } }) : reply({}, 500)), () => t);
    await w.refresh();
    ok = false;
    t += 2 * 3600_000;
    await w.refresh(); // The forecast is new; the air quality is the old one.
    expect(w.current()!.aqi).toBe(30);
    t += 3600_000 + 1;
    await w.refresh();
    expect(w.current()!.tempF).toBe(60);
    expect(w.current()!.aqi).toBeNull();
  });

  it("does not follow a redirect", async () => {
    const w = service(BASE, () => new Response(null, { status: 302, headers: { location: "https://example.com/" } }));
    await w.refresh();
    expect(w.current()!.aqi).toBeNull();
  });
});

describe("a day's icon from its daytime hours (David, 2026-11-28)", () => {
  const day = "2026-11-28";
  const at = (h: number, kind: WeatherKind, date = day): WeatherHour => ({ time: `${date}T${String(h).padStart(2, "0")}:00`, kind, tempF: 50, rainPct: null, humidity: null });
  const hours = (kinds: WeatherKind[], from = 8) => kinds.map((k, i) => at(from + i, k));

  it("fog late in the evening does not make a cloudy day foggy", () => {
    const h = [...hours(Array(12).fill("cloudy")), at(21, "fog"), at(22, "fog")];
    expect(daytimeKind(h, day)).toBe("cloudy");
  });
  it("rain for three daytime hours makes it a rainy day; two do not", () => {
    expect(daytimeKind(hours(["cloudy", "rain", "rain", "rain", "cloudy", "cloudy"]), day)).toBe("rain");
    expect(daytimeKind(hours(["cloudy", "rain", "rain", "cloudy", "cloudy", "cloudy"]), day)).toBe("cloudy");
  });
  it("wet hours of different kinds add up, and the most severe one shows", () => {
    expect(daytimeKind(hours(["drizzle", "rain", "thunder", "clear", "clear"]), day)).toBe("thunder");
  });
  it("the commonest dry kind wins", () => {
    expect(daytimeKind(hours(["clear", "partly", "partly", "partly", "clear"]), day)).toBe("partly");
  });
  it("evening hours after sunset count as their daytime kinds", () => {
    expect(daytimeKind([at(17, "night"), at(18, "night"), at(19, "nightPartly")], day)).toBe("clear");
  });
  it("only 8 AM to 7 PM of that date count", () => {
    const h = [at(7, "snow"), at(20, "snow"), at(21, "snow"), at(9, "snow", "2026-11-29"), at(12, "clear")];
    expect(daytimeKind(h, day)).toBe("clear");
  });
  it("is null with no daytime hours, so the daily code stays", async () => {
    expect(daytimeKind([at(3, "rain")], day)).toBeNull();
    const w = service({ ...BASE, hourly: { time: [], temperature_2m: [], weather_code: [], is_day: [] } }, {});
    await w.refresh();
    expect(w.current()!.days.map((d) => d.kind)).toEqual(["cloudy", "rain"]);
  });
  it("the reading's days carry the daytime icon", async () => {
    const time = Array.from({ length: 12 }, (_v, i) => `2026-11-28T${String(8 + i).padStart(2, "0")}:00`);
    const w = service({ ...BASE, daily: { ...BASE.daily, weather_code: [45, 61] }, hourly: { time, temperature_2m: Array(12).fill(55), weather_code: Array(12).fill(3), is_day: Array(12).fill(1) } }, {});
    await w.refresh();
    expect(w.current()!.days[0]!.kind).toBe("cloudy");
    expect(w.current()!.days[1]!.kind).toBe("rain");
  });
});
