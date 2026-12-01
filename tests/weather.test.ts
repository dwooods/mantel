import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { WeatherService, kindFor } from "../src/weather.js";

const GOOD = {
  timezone: "America/Los_Angeles",
  current: { temperature_2m: 64.6, weather_code: 3 },
  daily: { temperature_2m_max: [65.2], temperature_2m_min: [48.8] },
};

const NOW_GOOD = {
  tempF: 65, highF: 65, lowF: 49, kind: "cloudy", feelsF: null, humidity: null, windMph: null, windDeg: null, aqi: null,
  days: [], hours: [], tz: "America/Los_Angeles", alerts: [],
};

function reply(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
}

function service(over: {
  fetchFn: typeof fetch;
  now?: () => number;
  maxAgeMs?: number;
}): WeatherService {
  return new WeatherService({ lat: 12.34, lon: -56.78, ...over });
}

describe("weather reading", () => {
  it("returns whole degrees and a closed set of kinds", async () => {
    const w = service({ fetchFn: async () => reply(GOOD) });
    await w.refresh();
    expect(w.current()).toEqual(NOW_GOOD);
  });

  it("returns nothing before the first successful read", () => {
    const w = service({ fetchFn: async () => reply(GOOD) });
    expect(w.current()).toBeNull();
  });

  it("asks one fixed host over https, never follows a redirect, and sends the coordinates", async () => {
    const seen: { url: URL; init: RequestInit | undefined }[] = [];
    const w = service({
      fetchFn: async (input, init) => {
        seen.push({ url: new URL(String(input)), init });
        return reply(GOOD);
      },
    });
    await w.refresh();
    expect(seen.map((s) => s.url.hostname)).toEqual(["api.open-meteo.com", "air-quality-api.open-meteo.com", "api.weather.gov"]);
    for (const { url, init } of seen) {
      expect(url.protocol).toBe("https:");
      if (url.hostname === "api.weather.gov") expect(url.searchParams.get("point")).toBe("12.34,-56.78");
      else {
        expect(url.searchParams.get("latitude")).toBe("12.34");
        expect(url.searchParams.get("longitude")).toBe("-56.78");
      }
      expect(init?.redirect).toBe("manual");
      expect(init?.signal).toBeDefined();
    }
    const { url, init } = seen[0]!;
    expect(url.protocol).toBe("https:");
    expect(url.hostname).toBe("api.open-meteo.com");
    expect(url.pathname).toBe("/v1/forecast");
    expect(url.searchParams.get("latitude")).toBe("12.34");
    expect(url.searchParams.get("longitude")).toBe("-56.78");
    expect(url.searchParams.get("temperature_unit")).toBe("fahrenheit");
    expect(init?.redirect).toBe("manual");
    expect(init?.signal).toBeDefined();
  });

  it("treats a redirect as a failure", async () => {
    const w = service({
      fetchFn: async () => new Response(null, { status: 302, headers: { location: "https://example.com/x" } }),
    });
    await w.refresh();
    expect(w.current()).toBeNull();
  });

  it.each([
    ["a string temperature", { ...GOOD, current: { temperature_2m: "warm", weather_code: 3 } }],
    ["an impossible temperature", { ...GOOD, current: { temperature_2m: 900, weather_code: 3 } }],
    ["a missing daily block", { current: GOOD.current }],
    ["an empty daily list", { ...GOOD, daily: { temperature_2m_max: [], temperature_2m_min: [] } }],
    ["a non-integer code", { ...GOOD, current: { temperature_2m: 60, weather_code: 3.5 } }],
    ["not an object", "hello"],
  ])("rejects %s and keeps the last good reading", async (_name, bad) => {
    let first = true;
    const w = service({
      fetchFn: async () => {
        if (first) {
          first = false;
          return reply(GOOD);
        }
        return reply(bad);
      },
    });
    await w.refresh();
    await w.refresh();
    expect(w.current()).toEqual(NOW_GOOD);
  });

  it("keeps the last good reading when the request throws or the status is an error", async () => {
    // The error reply carries a well-formed body on purpose: only the status can reject it.
    const colder = { ...GOOD, current: { temperature_2m: 10, weather_code: 0 } };
    const calls = [() => reply(GOOD), () => { throw new Error("offline"); }, () => reply(colder, { status: 500 })];
    let i = 0;
    const w = service({ fetchFn: async () => calls[i++]!() });
    await w.refresh();
    await w.refresh();
    await w.refresh();
    expect(w.current()?.tempF).toBe(65);
  });

  it("refresh never throws", async () => {
    const w = service({ fetchFn: async () => { throw new Error("boom"); } });
    await expect(w.refresh()).resolves.toBeUndefined();
  });

  it("stops showing a reading older than the limit", async () => {
    let t = 1_000_000;
    const w = service({ fetchFn: async () => reply(GOOD), now: () => t, maxAgeMs: 3 * 3600_000 });
    await w.refresh();
    t += 3 * 3600_000 - 1;
    expect(w.current()).not.toBeNull();
    t += 2;
    expect(w.current()).toBeNull();
  });

  it("does not pass anything else from the upstream reply through", async () => {
    const w = service({
      fetchFn: async () => reply({ ...GOOD, latitude: 12.34, longitude: -56.78, elevation: 5, note: "<script>x</script>" }),
    });
    await w.refresh();
    expect(Object.keys(w.current()!).sort()).toEqual(["alerts", "aqi", "days", "feelsF", "highF", "hours", "humidity", "kind", "lowF", "tempF", "tz", "windDeg", "windMph"]);
  });

  it("passes on the place's time zone name when it is a real one", async () => {
    const w = service({ fetchFn: async () => reply({ ...GOOD, timezone: "Asia/Tokyo" }) });
    await w.refresh();
    expect(w.current()?.tz).toBe("Asia/Tokyo");
  });

  it.each([
    ["missing", undefined],
    ["not a zone", "Mars/Olympus"],
    ["not text", 42],
    ["markup", "<img src=x onerror=alert(1)>"],
    ["too long", "A".repeat(80) + "/B"],
    ["an offset, not a zone name", "+05:00"],
  ])("a %s time zone leaves the zone empty but keeps the weather", async (_name, tz) => {
    const w = service({ fetchFn: async () => reply({ ...GOOD, timezone: tz }) });
    await w.refresh();
    expect(w.current()?.tz).toBeNull();
    expect(w.current()?.tempF).toBe(65);
  });

  it("asks for the zone to be picked from the coordinates", async () => {
    let url = new URL("https://x.invalid/");
    const w = service({ fetchFn: async (input) => { const u = new URL(String(input)); if (u.hostname === "api.open-meteo.com") url = u; return reply(GOOD); } });
    await w.refresh();
    expect(url.searchParams.get("timezone")).toBe("auto");
  });

  it("an unknown weather code still shows the temperature, with no icon", async () => {
    const w = service({ fetchFn: async () => reply({ ...GOOD, current: { temperature_2m: 60, weather_code: 42 } }) });
    await w.refresh();
    expect(w.current()?.kind).toBe("unknown");
    expect(w.current()?.tempF).toBe(60);
  });
});

describe("weather kinds", () => {
  it.each([
    [0, "clear"], [1, "clear"], [2, "partly"], [3, "cloudy"], [45, "fog"], [48, "fog"],
    [51, "drizzle"], [53, "drizzle"], [55, "drizzle"], [56, "sleet"], [57, "sleet"],
    [61, "rain"], [63, "rain"], [65, "heavy"], [66, "sleet"], [67, "sleet"],
    [71, "snow"], [73, "snow"], [75, "snow"], [77, "snow"],
    [80, "rain"], [81, "rain"], [82, "heavy"], [85, "snow"], [86, "snow"],
    [95, "thunder"], [96, "hail"], [99, "hail"],
    [4, "unknown"], [50, "unknown"], [60, "unknown"], [90, "unknown"],
  ])("code %i is %s", (code, kind) => {
    expect(kindFor(code)).toBe(kind);
  });
});

describe("now, after dark", () => {
  it("asks whether it is day, with the current weather", async () => {
    let url: URL | null = null;
    const w = service({ fetchFn: async (input) => { const u = new URL(String(input)); if (u.hostname === "api.open-meteo.com") url = u; return reply(GOOD); } });
    await w.refresh();
    expect(url!.searchParams.get("current")!.split(",").slice(0, 3)).toEqual(["temperature_2m", "weather_code", "is_day"]);
  });
  it.each([
    [0, 0, "night"], [2, 0, "nightPartly"], [3, 0, "cloudy"], [61, 0, "rain"],
    [0, 1, "clear"], [2, 1, "partly"],
    [0, undefined, "clear"], [0, "0", "clear"], [0, null, "clear"],
  ])("code %i with is_day %s is %s", async (code, isDay, kind) => {
    const w = service({ fetchFn: async () => reply({ ...GOOD, current: { temperature_2m: 50, weather_code: code, is_day: isDay } }) });
    await w.refresh();
    expect(w.current()!.kind).toBe(kind);
  });
  it("leaves the days as daytime icons", async () => {
    const week = { ...GOOD, current: { temperature_2m: 50, weather_code: 0, is_day: 0 }, daily: { time: ["2026-11-27"], weather_code: [0], temperature_2m_max: [60], temperature_2m_min: [40] } };
    const w = service({ fetchFn: async () => reply(week) });
    await w.refresh();
    expect(w.current()!.kind).toBe("night");
    expect(w.current()!.days[0]!.kind).toBe("clear");
  });
});

describe("weather settings", () => {
  const base = { SCREENSAVER_MEDIA_DIR: "/x" };
  it("is off unless both coordinates are given", () => {
    expect(loadConfig(base).weather).toBeNull();
    expect(() => loadConfig({ ...base, WEATHER_LAT: "39.8" })).toThrow(/together/);
    expect(() => loadConfig({ ...base, WEATHER_LON: "-122" })).toThrow(/together/);
  });
  it("reads coordinates and rejects impossible ones", () => {
    expect(loadConfig({ ...base, WEATHER_LAT: "39.81", WEATHER_LON: "-89.66" }).weather).toEqual({ lat: 39.81, lon: -89.66 });
    expect(() => loadConfig({ ...base, WEATHER_LAT: "91", WEATHER_LON: "0" })).toThrow();
    expect(() => loadConfig({ ...base, WEATHER_LAT: "0", WEATHER_LON: "181" })).toThrow();
    expect(() => loadConfig({ ...base, WEATHER_LAT: "abc", WEATHER_LON: "0" })).toThrow();
  });
});

describe("weather start-up retry", () => {
  afterEach(() => vi.useRealTimers());

  it("retries soon while there is no reading, then settles to the normal interval", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const w = service({
      fetchFn: async (input) => {
        if (new URL(String(input)).hostname !== "api.open-meteo.com") return reply({});
        calls++;
        if (calls === 1) throw new Error("offline");
        return reply(GOOD);
      },
    });
    w.start(15 * 60_000, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    expect(w.current()).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(2);
    expect(w.current()?.tempF).toBe(65);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(calls).toBe(3);
  });
});

describe("the 7-day forecast (David, 2026-11-27: an icon on each day)", () => {
  const WEEK = {
    ...GOOD,
    daily: {
      time: ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"],
      weather_code: [0, 2, 61, 3, 95, 71, 45],
      temperature_2m_max: [62.4, 60, 55.5, 58, 57, 50, 52],
      temperature_2m_min: [44.6, 45, 47, 46, 44, 38, 40],
    },
  };

  it("asks for seven days, with each day's weather code", async () => {
    let url: URL | null = null;
    const w = service({ fetchFn: async (input) => { const u = new URL(String(input)); if (u.hostname === "api.open-meteo.com") url = u; return reply(WEEK); } });
    await w.refresh();
    expect(url!.searchParams.get("forecast_days")).toBe("7");
    expect(url!.searchParams.get("daily")!.split(",")).toContain("weather_code");
  });

  it("returns each day's date, kind, high and low, in order", async () => {
    const w = service({ fetchFn: async () => reply(WEEK) });
    await w.refresh();
    const days = w.current()!.days;
    expect(days.map((d) => d.kind)).toEqual(["clear", "partly", "rain", "cloudy", "thunder", "snow", "fog"]);
    expect(days[0]).toMatchObject({ date: "2026-11-27", kind: "clear", highF: 62, lowF: 45 });
  });

  it("leaves out a day with anything missing or out of range, and keeps the rest", async () => {
    const bad = { ...WEEK, daily: { ...WEEK.daily, time: ["2026-11-27", "not a date", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"], weather_code: [0, 2, 61, 300, 95, 71, 45], temperature_2m_max: [62, 60, 999, 58, 57, 50, 52] } };
    const w = service({ fetchFn: async () => reply(bad) });
    await w.refresh();
    expect(w.current()!.days.map((d) => d.date)).toEqual(["2026-11-27", "2026-12-01", "2026-12-02", "2026-12-03"]);
  });

  it("never more than seven days, and a copy each time", async () => {
    const long = { ...WEEK, daily: { time: [...WEEK.daily.time, "2026-12-04"], weather_code: [...WEEK.daily.weather_code, 1], temperature_2m_max: [...WEEK.daily.temperature_2m_max, 1], temperature_2m_min: [...WEEK.daily.temperature_2m_min, 1] } };
    const w = service({ fetchFn: async () => reply(long) });
    await w.refresh();
    expect(w.current()!.days).toHaveLength(7);
    w.current()!.days[0]!.highF = -50;
    expect(w.current()!.days[0]!.highF).toBe(62);
  });
});
