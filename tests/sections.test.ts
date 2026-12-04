/**
 * Turning sections off (David, 2026-12-03): Meals, Weather, Photos, House and Apps each have an Off/On under
 * Settings > Sections, for a household without those connections. Calendar and Settings always show.
 * Off goes everywhere the section's data shows: Meals off sends no meal to the page; Weather off reads nothing
 * and keeps nothing. Each test names the production change that would make it fail.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer, weatherPoint } from "../src/server.js";
import { DEFAULTS, SettingsStore, applyPatch, type Settings } from "../src/settings.js";
import { WeatherService } from "../src/weather.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const KEYS = ["meals", "weather", "photos", "house", "apps"] as const;
const off = (key: (typeof KEYS)[number]): Settings => ({ ...DEFAULTS, sections: { ...DEFAULTS.sections, [key]: false } });
const STATUS = { week: { state: "ok", fetchedAt: null }, photos: 3, persistent: true };

describe("the setting", () => {
  it("has every section on by default (fails if a default were Off)", () => {
    expect(DEFAULTS.sections).toEqual({ meals: true, weather: true, photos: true, house: true, apps: true });
  });

  it("takes Off and On for each section and nothing else (fails if the schema let a value or a key through)", () => {
    for (const k of KEYS) {
      const r = applyPatch(DEFAULTS, { sections: { [k]: false } });
      expect(r.ok && r.settings.sections[k]).toBe(false);
    }
    for (const bad of [{ calendar: false }, { meals: "off" }, { meals: 0 }, { settings: false }]) {
      expect(applyPatch(DEFAULTS, { sections: bad }).ok).toBe(false);
    }
  });

  it("loads a file saved before sections existed with every section on (fails if old files broke or lost them)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "fd-sec-"));
    const file = path.join(dir, "settings.json");
    await writeFile(file, JSON.stringify({ textSize: "large" }));
    const store = new SettingsStore(file);
    await store.load();
    expect(store.current().textSize).toBe("large");
    expect(store.current().sections).toEqual(DEFAULTS.sections);
    await store.update({ sections: { apps: false } });
    expect(JSON.parse(await readFile(file, "utf8")).sections.apps).toBe(false);
    await rm(dir, { recursive: true, force: true });
  });
});

describe("sectionShown", () => {
  it("is false only for a section turned off; Calendar and Settings always show (fails if either could hide)", () => {
    for (const k of KEYS) {
      expect(R.sectionShown(DEFAULTS, k)).toBe(true);
      expect(R.sectionShown(off(k), k)).toBe(false);
      for (const other of KEYS.filter((x) => x !== k)) expect(R.sectionShown(off(k), other)).toBe(true);
    }
    const allOff = { ...DEFAULTS, sections: { meals: false, weather: false, photos: false, house: false, apps: false, calendar: false, settings: false } };
    expect(R.sectionShown(allOff, "calendar")).toBe(true);
    expect(R.sectionShown(allOff, "settings")).toBe(true);
    // Settings from an older Pi with no sections at all: everything shows.
    expect(R.sectionShown({ textSize: "medium" }, "meals")).toBe(true);
  });
});

describe("Settings > Sections", () => {
  const display = (s: Settings) => R.renderSettings(s, STATUS, "sections") as string;

  it("has one Off/On per section, in the rail's order, showing what is saved (fails if a row were missing or wrong)", () => {
    const html = display(off("photos"));
    const order = KEYS.map((k) => html.indexOf(`data-set="sections.${k}"`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toMatch(/class="seg-btn on" data-set="sections\.photos" data-value="false"/);
    expect(html).toMatch(/class="seg-btn on" data-set="sections\.meals" data-value="true"/);
    expect(html).not.toContain('data-set="sections.calendar"');
  });

  it("drops the Meals tab with Meals off and opens Screensaver instead (fails if the tab stayed)", () => {
    const html = R.renderSettings(off("meals"), STATUS, "meals") as string;
    expect(html).not.toContain('data-settings-tab="meals"');
    expect(html).toContain('data-set="screensaver.clock"');
    expect(R.renderSettings(DEFAULTS, STATUS, "meals")).toContain('data-settings-tab="meals"');
  });

  it("drops the screensaver's Weather or Meals row when that section is off (fails if they stayed)", () => {
    const ss = (s: Settings) => R.renderSettings(s, STATUS, "screensaver") as string;
    expect(ss(DEFAULTS)).toContain('data-set="screensaver.weather"');
    expect(ss(DEFAULTS)).toContain('data-set="screensaver.meals"');
    expect(ss(off("weather"))).not.toContain('data-set="screensaver.weather"');
    expect(ss(off("weather"))).toContain('data-set="screensaver.meals"');
    expect(ss(off("meals"))).not.toContain('data-set="screensaver.meals"');
  });
});

describe("Weather off reads nothing", () => {
  const config = loadConfig({ SCREENSAVER_MEDIA_DIR: "/x", WEATHER_LAT: "39.78", WEATHER_LON: "-89.65" });

  it("gives no place with Weather off, and the place with it on (fails if the gate were dropped)", async () => {
    const s = new SettingsStore(null);
    expect(weatherPoint(s, config)).toEqual({ lat: 39.78, lon: -89.65 });
    await s.update({ sections: { weather: false } });
    expect(weatherPoint(s, config)).toBeNull();
  });

  it("sends no request and shows nothing while off, then reads again when on (fails if a read went out)", async () => {
    const s = new SettingsStore(null);
    let calls = 0;
    const fetchFn = (async () => { calls++; return new Response("{}", { status: 500 }); }) as typeof fetch;
    const w = new WeatherService({ place: () => weatherPoint(s, config), fetchFn });
    await s.update({ sections: { weather: false } });
    await w.refresh();
    expect(calls).toBe(0);
    expect(w.current()).toBeNull();
    await s.update({ sections: { weather: true } });
    await w.refresh();
    expect(calls).toBeGreaterThan(0);
  });
});

describe("the server", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "fd-sec-srv-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const WEEK = {
    today: "2026-12-03",
    events: { status: "ok", items: [{ title: "Practice" }] },
    meals: { status: "ok", items: [{ title: "Tacos", date: "2026-12-03" }] },
  };

  async function serve(settings: SettingsStore, refreshes: { n: number }) {
    const config = loadConfig({
      SCREENSAVER_MEDIA_DIR: dir,
      SCREENSAVER_PORT: "0",
      MANTEL_WORKER_URL: "https://mantel.example.com",
      MANTEL_ACCESS_CLIENT_ID: "your_client_id.access",
      MANTEL_ACCESS_CLIENT_SECRET: "your_client_secret",
    });
    const library = new MediaLibrary(dir);
    await library.refresh();
    const week = {
      current: () => ({ state: "ok", fetchedAt: "2026-12-03T10:00:00Z", data: JSON.parse(JSON.stringify(WEEK)) }),
      weekAt: async () => ({ state: "ok", fetchedAt: "2026-12-03T10:00:00Z", data: JSON.parse(JSON.stringify(WEEK)) }),
    };
    const weather = { current: () => null, refresh: async () => { refreshes.n++; } };
    const s = createServer(config, library, weather as never, week as never, settings);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    return { s, port: (s.address() as AddressInfo).port };
  }

  function call(port: number, p: string, method = "GET", body?: unknown): Promise<{ status: number; json: any }> {
    return new Promise((resolve, reject) => {
      const host = `127.0.0.1:${port}`;
      const headers: Record<string, string> = body ? { "Content-Type": "application/json", Origin: `http://${host}`, Host: host } : {};
      const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (r) => {
        const chunks: Buffer[] = [];
        r.on("data", (c) => chunks.push(c));
        r.on("end", () => resolve({ status: r.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString()) }));
      });
      req.on("error", reject);
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  }

  it("sends no meal with Meals off, on this week and any other; events stay (fails if a meal leaked)", async () => {
    const settings = new SettingsStore(null);
    const { s, port } = await serve(settings, { n: 0 });
    expect((await call(port, "/api/week")).json.data.meals.items).toHaveLength(1);
    await settings.update({ sections: { meals: false } });
    for (const p of ["/api/week", "/api/week/at?offset=1"]) {
      const d = (await call(port, p)).json.data;
      expect(d.meals).toEqual({ status: "ok", items: [] });
      expect(d.events.items).toHaveLength(1);
    }
    s.close();
  });

  it("reads the weather again at once when Weather is turned off or on, not on other changes (fails if it waited)", async () => {
    const settings = new SettingsStore(null);
    const refreshes = { n: 0 };
    const { s, port } = await serve(settings, refreshes);
    expect((await call(port, "/api/settings", "PUT", { textSize: "large" })).status).toBe(200);
    expect(refreshes.n).toBe(0);
    expect((await call(port, "/api/settings", "PUT", { sections: { weather: false } })).status).toBe(200);
    expect(refreshes.n).toBe(1);
    expect((await call(port, "/api/settings", "PUT", { sections: { weather: true } })).status).toBe(200);
    expect(refreshes.n).toBe(2);
    s.close();
  });
});
