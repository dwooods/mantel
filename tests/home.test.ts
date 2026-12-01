/**
 * Home (David, 2026-11-28, "if I move, I just change it"): one town, picked on the wall, that the weather, the
 * weather alerts and address search all follow. Settings (src/settings.ts), the town search (src/geocode.ts),
 * the weather (src/weather.ts) and the Pi's routes. Open-Meteo and the Worker are faked.
 *
 * Each test names the production change that would make it fail.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { searchTowns, toHome, type GeoResult } from "../src/geocode.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import { applyPatch, DEFAULTS, homeOk, SettingsStore } from "../src/settings.js";
import { WeatherService } from "../src/weather.js";

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const WC = { name: "Springfield, Illinois, United States", lat: 39.81, lon: -89.66 };

describe("the Home setting", () => {
  it("is null by default and takes a town with a name and 2-decimal coordinates (fails if a house-level point were kept)", () => {
    expect(DEFAULTS.home).toBeNull();
    expect(homeOk(null)).toBe(true);
    expect(homeOk(WC)).toBe(true);
    for (const bad of [
      { ...WC, lat: 39.8101 }, { ...WC, lon: -89.661 }, { ...WC, lat: 91 }, { ...WC, lon: 181 },
      { ...WC, name: "x" }, { ...WC, name: "a\nb" }, { ...WC, name: "y".repeat(121) }, { ...WC, extra: 1 }, { name: WC.name, lat: WC.lat },
      "Springfield", [], { ...WC, lat: "39.81" },
    ]) expect(homeOk(bad)).toBe(false);
  });

  it("is saved by a settings change and cleared with null (fails if home were not in the schema)", () => {
    const a = applyPatch(DEFAULTS, { home: WC });
    expect(a.ok && a.settings.home).toEqual(WC);
    const b = applyPatch(a.ok ? a.settings : DEFAULTS, { home: null });
    expect(b.ok && b.settings.home).toBeNull();
    expect(applyPatch(DEFAULTS, { home: { ...WC, lat: 39.812 } }).ok).toBe(false);
  });
});

describe("town search (Open-Meteo geocoding)", () => {
  it("asks the one fixed host for the trimmed name and keeps label and rounded point only (fails if the host or rounding changed)", async () => {
    const urls: URL[] = [];
    const r = await searchTowns("  spring   creek ", (async (u: string) => {
      urls.push(new URL(String(u)));
      return reply({ results: [{ name: "Springfield", admin1: "Illinois", country: "United States", latitude: 39.80631, longitude: -89.66496, population: 70000, id: 1 }] });
    }) as unknown as typeof fetch);
    expect(urls.length).toBe(1);
    expect(urls[0]!.origin + urls[0]!.pathname).toBe("https://geocoding-api.open-meteo.com/v1/search");
    expect(urls[0]!.searchParams.get("name")).toBe("spring creek");
    expect(r).toEqual({ ok: true, results: [{ name: "Springfield, Illinois, United States", lat: 39.81, lon: -89.66 }] });
  });

  it("refuses under 2 letters, over 60 or a control character without asking (fails if anything typed were sent)", async () => {
    let asked = 0;
    const f = (async () => { asked++; return reply({}); }) as unknown as typeof fetch;
    for (const q of ["w", "x".repeat(61), "a\u0007b", 5, null]) expect(await searchTowns(q, f)).toEqual({ ok: false, reason: "invalid_query" });
    expect(asked).toBe(0);
  });

  it("no match is an empty list; a broken reply is unavailable, never a partial list (fails if the reply were trusted)", async () => {
    const one = (body: unknown, status = 200) => (async () => reply(body, status)) as unknown as typeof fetch;
    expect(await searchTowns("zzqx", one({ generationtime_ms: 1 }))).toEqual({ ok: true, results: [] });
    expect(await searchTowns("zzqx", one({ results: "nope" }))).toEqual({ ok: false, reason: "unavailable" });
    expect(await searchTowns("zzqx", one({}, 500))).toEqual({ ok: false, reason: "unavailable" });
    expect(await searchTowns("zzqx", (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toEqual({ ok: false, reason: "unavailable" });
  });

  it("drops bad results, repeats and anything past 5 (fails if a bad point or a sixth town got through)", async () => {
    const town = (name: string, lat = 10, lon = 10, extra = {}) => ({ name, admin1: "Region", country: "Country", latitude: lat, longitude: lon, ...extra });
    const r = await searchTowns("town", (async () => reply({ results: [
      town("A"), town("A"), town("Bad lat", 95), town("B\u0007C"), { name: "No point" }, town("B"), town("C"), town("D"), town("E"), town("F"),
    ] })) as unknown as typeof fetch);
    expect(r.ok && r.results.map((h) => h.name)).toEqual(["A, Region, Country", "B, Region, Country", "C, Region, Country", "D, Region, Country", "E, Region, Country"]);
  });

  it("offers towns only when the answer has any, and everything when none carries a town code (fails if parks and dams were offered beside the town)", async () => {
    const place = (name: string, feature_code?: string) => ({ name, admin1: "Illinois", country: "United States", latitude: 39.8, longitude: -89.66, ...(feature_code ? { feature_code } : {}) });
    const ask = (results: unknown[]) => searchTowns("springfield", (async () => reply({ results })) as unknown as typeof fetch);
    const mixed = await ask([place("Springfield", "PPL"), place("Springfield Park", "PRK"), place("Springfield Dam", "DAM"), place("Old Springfield", "PPLH"), place("Downtown Springfield", "PPLX")]);
    expect(mixed.ok && mixed.results.map((h) => h.name)).toEqual(["Springfield, Illinois, United States", "Downtown Springfield, Illinois, United States"]);
    const noCodes = await ask([place("Springfield"), place("Springfield Park")]);
    expect(noCodes.ok && noCodes.results.length).toBe(2);
    const noTowns = await ask([place("Springfield Park", "PRK")]);
    expect(noTowns.ok && noTowns.results.length).toBe(1);
  });

  it("a label leaves out a repeated or missing part (fails if 'Singapore, Singapore' appeared)", () => {
    expect(toHome({ name: "Singapore", country: "Singapore", latitude: 1.29, longitude: 103.85 })?.name).toBe("Singapore");
    expect(toHome({ name: "Paris", admin1: "Île-de-France", country: "France", latitude: 48.8566, longitude: 2.3522 })).toEqual({ name: "Paris, Île-de-France, France", lat: 48.86, lon: 2.35 });
  });
});

describe("the weather follows Home", () => {
  const FORECAST = { timezone: "America/Los_Angeles", current: { temperature_2m: 60, weather_code: 3 }, daily: { temperature_2m_max: [62], temperature_2m_min: [45] } };
  function service(place: () => { lat: number; lon: number } | null, gate?: Promise<void>) {
    const urls: URL[] = [];
    const fetchFn = (async (u: string) => {
      const url = new URL(String(u));
      urls.push(url);
      if (gate && url.hostname === "api.open-meteo.com") await gate;
      return url.hostname === "api.open-meteo.com" ? reply(FORECAST) : reply({});
    }) as unknown as typeof fetch;
    return { w: new WeatherService({ place, fetchFn }), urls };
  }

  it("every read is for the current Home: forecast, air quality and alerts (fails if a read used the fixed point)", async () => {
    let home = { lat: 39.81, lon: -89.66 };
    const { w, urls } = service(() => home);
    await w.refresh();
    expect(urls.map((u) => [u.hostname, u.searchParams.get("latitude") ?? u.searchParams.get("point")])).toEqual([
      ["api.open-meteo.com", "39.81"], ["air-quality-api.open-meteo.com", "39.81"], ["api.weather.gov", "39.81,-89.66"],
    ]);
    home = { lat: 40.71, lon: -74.01 };
    urls.length = 0;
    await w.refresh();
    expect(urls.every((u) => (u.searchParams.get("latitude") ?? u.searchParams.get("point"))!.startsWith("40.71"))).toBe(true);
  });

  it("after a move nothing shows until the new place is read (fails if the old town's weather showed for the new one)", async () => {
    let home = { lat: 39.81, lon: -89.66 };
    const { w } = service(() => home);
    await w.refresh();
    expect(w.current()?.tempF).toBe(60);
    home = { lat: 40.71, lon: -74.01 };
    expect(w.current()).toBeNull();
    await w.refresh();
    expect(w.current()?.tempF).toBe(60);
  });

  it("a read still out when Home moves is dropped (fails if the old town's answer landed on the new one)", async () => {
    let home = { lat: 39.81, lon: -89.66 };
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    // The old town answers slowly with 10 degrees; the new town answers at once with 60.
    const fetchFn = (async (u: string) => {
      const url = new URL(String(u));
      if (url.hostname !== "api.open-meteo.com") return reply({});
      const old = url.searchParams.get("latitude") === "39.81";
      if (old) await gate;
      return reply({ ...FORECAST, current: { ...FORECAST.current, temperature_2m: old ? 10 : 60 } });
    }) as unknown as typeof fetch;
    const w = new WeatherService({ place: () => home, fetchFn });
    const slow = w.refresh();
    await new Promise((r) => setTimeout(r, 0));
    home = { lat: 40.71, lon: -74.01 };
    await w.refresh();
    expect(w.current()?.tempF).toBe(60);
    open();
    await slow;
    expect(w.current()?.tempF).toBe(60);
  });

  it("no place means no reads at all (fails if it asked for 0,0)", async () => {
    const { w, urls } = service(() => null);
    await w.refresh();
    expect(urls).toEqual([]);
    expect(w.current()).toBeNull();
  });
});

describe("the Pi's routes", () => {
  let server: http.Server | undefined;
  let dir: string | undefined;
  afterEach(async () => {
    server?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
    server = undefined;
    dir = undefined;
  });
  async function serve(opts: { geo?: (q: unknown) => Promise<GeoResult>; weatherRefresh?: () => void; places?: (input: string, near: unknown) => void; env?: Record<string, string> } = {}) {
    dir = await mkdtemp(path.join(tmpdir(), "mantel-home-"));
    const library = new MediaLibrary(dir);
    await library.refresh();
    const settings = new SettingsStore(null);
    const weather = { current: () => null, refresh: async () => opts.weatherRefresh?.() };
    const writer = {
      preview: async () => ({ ok: false as const, reason: "not_configured" as const }),
      commit: async () => ({ ok: false as const, reason: "not_configured" as const }),
      places: async (input: string, near: unknown) => { opts.places?.(input, near); return { ok: true as const, suggestions: [] }; },
    };
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir, ...(opts.env ?? {}) }), library, weather, undefined, settings, writer as never, undefined, undefined, undefined, undefined, opts.geo);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const call = (method: string, p: string, body?: unknown, headers: Record<string, string> = { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` }) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
          const c: Buffer[] = [];
          res.on("data", (x) => c.push(x));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(c).toString() }));
        });
        req.on("error", reject);
        req.end(body === undefined ? undefined : JSON.stringify(body));
      });
    return { call, port };
  }

  it("/api/home/search passes the text and answers name and point only (fails if extra fields leaked)", async () => {
    const seen: unknown[] = [];
    const { call } = await serve({ geo: async (q) => { seen.push(q); return { ok: true, results: [{ ...WC, secret: "x" } as never] }; } });
    const r = await call("POST", "/api/home/search", { q: "spring" });
    expect(JSON.parse(r.body)).toEqual({ ok: true, results: [WC] });
    expect(seen).toEqual(["spring"]);
  });

  it("/api/home/search refuses another origin, a form body and a GET without searching (fails if a guard went)", async () => {
    let asked = 0;
    const { call } = await serve({ geo: async () => { asked++; return { ok: true, results: [] }; } });
    expect((await call("POST", "/api/home/search", { q: "spring" }, { "Content-Type": "application/json", Origin: "https://evil.example.com" })).status).toBe(403);
    expect((await call("POST", "/api/home/search", { q: "spring" }, { "Content-Type": "text/plain", Origin: "http://127.0.0.1" })).status).toBe(403);
    expect((await call("GET", "/api/home/search")).status).toBe(405);
    expect(asked).toBe(0);
  });

  it("saving a new Home reads the weather again at once, and an unrelated change does not (fails if the weather waited 15 minutes)", async () => {
    let reads = 0;
    const { call } = await serve({ weatherRefresh: () => reads++ });
    expect((await call("PUT", "/api/settings", { home: WC })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 10));
    expect(reads).toBe(1);
    await call("PUT", "/api/settings", { textSize: "large" });
    await new Promise((r) => setTimeout(r, 10));
    expect(reads).toBe(1);
  });

  it("address search sends Home with the text, else the Pi's weather point, rounded (fails if near were dropped or not rounded)", async () => {
    const sent: unknown[] = [];
    const { call } = await serve({ places: (input, near) => sent.push([input, near]), env: { WEATHER_LAT: "39.8063", WEATHER_LON: "-89.6649" } });
    await call("POST", "/api/places", { input: "costco" });
    await call("PUT", "/api/settings", { home: { name: "Peoria, Illinois, United States", lat: 39.88, lon: -89.63 } });
    await call("POST", "/api/places", { input: "costco" });
    expect(sent).toEqual([["costco", { lat: 39.81, lon: -89.66 }], ["costco", { lat: 39.88, lon: -89.63 }]]);
  });
});
