/**
 * National Weather Service alerts on the Weather screen (David, 2026-11-28). Only the alert's name, severity
 * and end leave the Pi; the NWS reply is untrusted.
 */
import { describe, expect, it } from "vitest";
import { WeatherService, parseAlerts } from "../src/weather.js";

const NOW = Date.parse("2026-11-28T10:00:00-08:00");
const alert = (p: Record<string, unknown>) => ({ type: "Feature", properties: { status: "Actual", severity: "Moderate", event: "Wind Advisory", ends: "2026-11-28T22:00:00-08:00", ...p } });
const FORECAST = { timezone: "America/Los_Angeles", current: { temperature_2m: 60, weather_code: 3 }, daily: { temperature_2m_max: [62], temperature_2m_min: [45] } };

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/geo+json" } });
}

describe("reading the alerts", () => {
  it("keeps only the name, severity and end", () => {
    const out = parseAlerts({ features: [alert({ headline: "<b>x</b>", description: "long text", instruction: "do this", areaDesc: "somewhere" })] }, NOW);
    expect(out).toEqual([{ event: "Wind Advisory", severity: "Moderate", until: "2026-11-28T22:00:00-08:00" }]);
  });
  it("uses expires when there is no end, and null when neither is good", () => {
    expect(parseAlerts({ features: [alert({ ends: null, expires: "2026-11-28T18:00:00-08:00" })] }, NOW)![0]!.until).toBe("2026-11-28T18:00:00-08:00");
    expect(parseAlerts({ features: [alert({ ends: "soon", expires: undefined })] }, NOW)![0]!.until).toBeNull();
  });
  it("leaves out tests, exercises and drafts", () => {
    expect(parseAlerts({ features: [alert({ status: "Test" }), alert({ status: "Exercise" }), alert({ status: "Draft" })] }, NOW)).toEqual([]);
  });
  it("leaves out an alert that has already ended", () => {
    expect(parseAlerts({ features: [alert({ ends: "2026-11-28T09:59:00-08:00" })] }, NOW)).toEqual([]);
  });
  it.each([["markup", "<img src=x onerror=1>"], ["too long", "A".repeat(90)], ["not text", 42], ["empty", ""]])("drops a %s name", (_n, event) => {
    expect(parseAlerts({ features: [alert({ event })] }, NOW)).toEqual([]);
  });
  it("an unknown severity reads as Unknown", () => {
    expect(parseAlerts({ features: [alert({ severity: "Apocalyptic" })] }, NOW)![0]!.severity).toBe("Unknown");
  });
  it("one per name, the most severe first, at most three", () => {
    const out = parseAlerts({ features: [
      alert({ event: "Frost Advisory", severity: "Minor" }),
      alert({ event: "Wind Advisory", severity: "Moderate", ends: "2026-11-28T20:00:00-08:00" }),
      alert({ event: "Wind Advisory", severity: "Moderate", ends: "2026-11-28T23:00:00-08:00" }),
      alert({ event: "High Wind Warning", severity: "Severe" }),
      alert({ event: "Flood Watch", severity: "Moderate" }),
    ] }, NOW)!;
    expect(out.map((a) => a.event)).toEqual(["High Wind Warning", "Wind Advisory", "Flood Watch"]);
    expect(out[1]!.until).toBe("2026-11-28T23:00:00-08:00");
  });
  it("null for a reply that is not an alerts list; [] for a list with none", () => {
    expect(parseAlerts("x", NOW)).toBeNull();
    expect(parseAlerts({ features: "x" }, NOW)).toBeNull();
    expect(parseAlerts({ features: [] }, NOW)).toEqual([]);
  });
});

describe("the alerts read", () => {
  function service(alerts: () => Response, now: () => number = () => NOW) {
    const urls: { url: URL; init?: RequestInit }[] = [];
    const w = new WeatherService({
      lat: 39.812345, lon: -89.66, now,
      fetchFn: async (input, init) => {
        const url = new URL(String(input));
        urls.push({ url, init });
        if (url.hostname === "api.weather.gov") return alerts();
        if (url.hostname === "api.open-meteo.com") return reply(FORECAST);
        return reply({});
      },
    });
    return { w, urls };
  }

  it("asks the NWS for the point, rounded to 4 decimals, naming itself, without following redirects", async () => {
    const { w, urls } = service(() => reply({ features: [] }));
    await w.refresh();
    const nws = urls.find((u) => u.url.hostname === "api.weather.gov")!;
    expect(nws.url.pathname).toBe("/alerts/active");
    expect(nws.url.searchParams.get("point")).toBe("39.8123,-89.66");
    expect((nws.init!.headers as Record<string, string>)["User-Agent"]).toMatch(/Mantel/);
    expect(nws.init!.redirect).toBe("manual");
  });

  it("an empty list clears the alerts; a failed read keeps the last list", async () => {
    let body: unknown = { features: [alert({})] };
    let status = 200;
    const { w } = service(() => reply(body, status));
    await w.refresh();
    expect(w.current()!.alerts).toHaveLength(1);
    status = 500;
    await w.refresh();
    expect(w.current()!.alerts).toHaveLength(1);
    status = 200;
    body = { features: [] };
    await w.refresh();
    expect(w.current()!.alerts).toEqual([]);
  });

  it("an alert disappears at its end, and an old list stops showing", async () => {
    let t = NOW;
    let ok = true;
    const { w } = service(() => (ok ? reply({ features: [alert({ ends: "2026-11-28T12:00:00-08:00" }), alert({ event: "Flood Watch", ends: null, expires: null })] }) : reply({}, 500)), () => t);
    await w.refresh();
    t = Date.parse("2026-11-28T12:30:00-08:00");
    expect(w.current()!.alerts.map((a) => a.event)).toEqual(["Flood Watch"]);
    ok = false;
    t = NOW + 3 * 3600_000 + 1;
    await w.refresh();
    expect(w.current()!.alerts).toEqual([]);
  });

  it("a thrown alerts read keeps the forecast", async () => {
    const { w } = service(() => { throw new Error("offline"); });
    await w.refresh();
    expect(w.current()).toMatchObject({ tempF: 60, alerts: [] });
  });
});
