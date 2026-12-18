import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import { DEFAULTS, SettingsStore, applyPatch, migrateSchedule } from "../src/settings.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "mantel-set-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe("settings defaults", () => {
  it("start from the family's Skylight: weekday and weekend calendar times, Sunday start", () => {
    // Weekdays 6:30 to 8:30 AM and 4:00 to 7:00 PM; weekends 7:30 to 10:00 AM and 5:00 to 7:00 PM.
    expect(DEFAULTS.schedule.times).toEqual([
      { from: 390, to: 510, days: [1, 2, 3, 4, 5] },
      { from: 960, to: 1140, days: [1, 2, 3, 4, 5] },
      { from: 450, to: 600, days: [0, 6] },
      { from: 1020, to: 1140, days: [0, 6] },
    ]);
    expect(DEFAULTS.calendar.weekStart).toBe("sunday");
    expect(DEFAULTS.screensaver).toEqual({ weather: true, clock: true, events: true, meals: true });
    expect(DEFAULTS.textSize).toBe("medium");
    // The calendar shows dinner only, as on the Skylight; the Meals view lists every kind.
    expect(DEFAULTS.calendarMeals).toEqual({ breakfast: false, lunch: false, dinner: true, snack: false });
    expect(DEFAULTS.mealsFilter).toEqual({ breakfast: true, lunch: true, dinner: true, snack: true });
    // Sleep 8:00 PM to 7:00 AM, ten seconds a photo, blur on: as on the Skylight, except blur (David's choice).
    expect(DEFAULTS.sleep).toEqual({ enabled: true, from: 1200, to: 390 });
    expect(DEFAULTS.slideshow).toEqual({ order: "shuffle", fit: "fit", blur: true, seconds: 10 });
  });
});

describe("orientation (David, 2026-12-18)", () => {
  it("starts landscape, and takes either portrait way", () => {
    expect(DEFAULTS.orientation).toBe("landscape");
    for (const o of ["left", "right", "landscape"] as const) {
      const r = applyPatch(DEFAULTS, { orientation: o });
      expect(r.ok && r.settings.orientation).toBe(o);
    }
  });
});

describe("settings changes", () => {
  it("merges a partial change and leaves the rest alone", () => {
    const r = applyPatch(DEFAULTS, { slideshow: { seconds: 20 }, textSize: "large" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.settings.slideshow).toEqual({ ...DEFAULTS.slideshow, seconds: 20 });
    expect(r.settings.textSize).toBe("large");
    expect(r.settings.calendar).toEqual(DEFAULTS.calendar);
    expect(DEFAULTS.slideshow.seconds).not.toBe(20);
  });

  it.each([
    ["an unknown top-level key", { theme: "dark" }],
    ["an unknown nested key", { slideshow: { speed: 2 } }],
    ["a prototype key", JSON.parse('{"__proto__": {"x": 1}}')],
    ["a wrong type", { screensaver: { weather: "yes" } }],
    ["a value outside the choices", { textSize: "huge" }],
    ["an orientation that is not one of the three", { orientation: "upside" }],
    ["seconds too low", { slideshow: { seconds: 1 } }],
    ["seconds not whole", { slideshow: { seconds: 10.5 } }],
    ["idle too long", { idleSeconds: 999999 }],
    ["a section that is not an object", { calendar: "sunday" }],
    ["a meal kind that does not exist", { mealsFilter: { brunch: true } }],
    ["a meal switch that is not yes or no", { calendarMeals: { lunch: "on" } }],
    ["a sleep time past midnight's last minute", { sleep: { to: 1440 } }],
    ["a sleep time that starts and ends together", { sleep: { from: 390 } }],
    ["a sleep switch that is not yes or no", { sleep: { enabled: 1 } }],
    ["not an object", ["x"]],
    ["null", null],
    ["a time that ends before it starts", { schedule: { times: [{ from: 600, to: 500, days: [1] }] } }],
    ["a time past midnight", { schedule: { times: [{ from: 0, to: 1500, days: [1] }] } }],
    ["a time with an extra key", { schedule: { times: [{ from: 0, to: 60, days: [1], x: 1 }] } }],
    ["a time with no days list", { schedule: { times: [{ from: 0, to: 60 }] } }],
    ["a day past Saturday", { schedule: { times: [{ from: 0, to: 60, days: [7] }] } }],
    ["a day twice", { schedule: { times: [{ from: 0, to: 60, days: [1, 1] }] } }],
    ["days out of order", { schedule: { times: [{ from: 0, to: 60, days: [3, 1] }] } }],
    ["too many times", { schedule: { times: Array.from({ length: 9 }, (_v, i) => ({ from: i * 60, to: i * 60 + 30, days: [1] })) } }],
    ["the old shape in a change", { schedule: { weekdays: [{ from: 0, to: 60 }] } }],
  ])("refuses %s and changes nothing", (_name, patch) => {
    const r = applyPatch(DEFAULTS, patch);
    expect(r.ok).toBe(false);
  });

  it("accepts a sleep time that crosses midnight and one that does not", () => {
    expect(applyPatch(DEFAULTS, { sleep: { from: 1320, to: 360 } }).ok).toBe(true);
    expect(applyPatch(DEFAULTS, { sleep: { from: 60, to: 300 } }).ok).toBe(true);
  });

  it("replaces the list of calendar times whole, and takes none (2026-12-09)", () => {
    const r = applyPatch(DEFAULTS, { schedule: { times: [{ from: 480, to: 600, days: [0, 6] }] } });
    expect(r.ok && r.settings.schedule.times).toEqual([{ from: 480, to: 600, days: [0, 6] }]);
    const none = applyPatch(DEFAULTS, { schedule: { times: [] } });
    expect(none.ok && none.settings.schedule.times).toEqual([]);
    const noDays = applyPatch(DEFAULTS, { schedule: { times: [{ from: 480, to: 600, days: [] }] } });
    expect(noDays.ok).toBe(true);
  });
});

describe("settings file", () => {
  it("keeps a change across a restart, in a file only the owner can read", async () => {
    const file = path.join(dir, "settings.json");
    const a = new SettingsStore(file);
    await a.load();
    expect(a.current()).toEqual(DEFAULTS);
    const r = await a.update({ calendar: { weekStart: "monday" } });
    expect(r.ok).toBe(true);
    const b = new SettingsStore(file);
    await b.load();
    expect(b.current().calendar.weekStart).toBe("monday");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await readdir(dir)).filter((n) => n !== "settings.json")).toEqual([]);
  });

  it("falls back to defaults on a broken or hostile file and does not crash", async () => {
    const file = path.join(dir, "settings.json");
    for (const bad of ["{not json", '{"textSize":"huge"}', '{"extra":1}', "[]", ""]) {
      await writeFile(file, bad);
      const s = new SettingsStore(file);
      await s.load();
      expect(s.current()).toEqual(DEFAULTS);
    }
  });

  it("fills in settings added since the file was written", async () => {
    const file = path.join(dir, "settings.json");
    await writeFile(file, JSON.stringify({ textSize: "small" }));
    const s = new SettingsStore(file);
    await s.load();
    expect(s.current()).toEqual({ ...DEFAULTS, textSize: "small" });
  });

  it("does not change what is in force when the file cannot be written", async () => {
    const s = new SettingsStore(path.join(dir, "missing-folder", "settings.json"));
    await s.load();
    const r = await s.update({ textSize: "large" });
    expect(r).toEqual({ ok: false, error: "not_saved" });
    expect(s.current().textSize).toBe("medium");
  });

  it("works in memory when no file is set, and says so", async () => {
    const s = new SettingsStore(null);
    await s.load();
    expect(s.persistent).toBe(false);
    expect((await s.update({ textSize: "large" })).ok).toBe(true);
    expect(s.current().textSize).toBe("large");
  });

  it("applies two changes sent together one after the other, losing neither", async () => {
    const file = path.join(dir, "settings.json");
    const s = new SettingsStore(file);
    await s.load();
    await Promise.all([s.update({ textSize: "large" }), s.update({ calendar: { dimPast: false } })]);
    const saved = JSON.parse(await readFile(file, "utf8"));
    expect(saved.textSize).toBe("large");
    expect(saved.calendar.dimPast).toBe(false);
  });
});

describe("/api/settings", () => {
  let server: http.Server;
  let port: number;
  let store: SettingsStore;

  beforeEach(async () => {
    const config = loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" });
    const library = new MediaLibrary(dir);
    await library.refresh();
    store = new SettingsStore(path.join(dir, "settings.json"));
    await store.load();
    server = createServer(config, library, undefined, undefined, store);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(() => { server.close(); });

  function call(method: string, p: string, body?: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  const good = () => ({ "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` });

  it("reads the settings", async () => {
    const r = await call("GET", "/api/settings");
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ settings: DEFAULTS, persistent: true });
  });

  it("saves a change sent by its own page", async () => {
    const r = await call("PUT", "/api/settings", JSON.stringify({ textSize: "small" }), good());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).settings.textSize).toBe("small");
    expect(store.current().textSize).toBe("small");
  });

  it.each([
    ["no Origin", (p: number) => ({ "Content-Type": "application/json" })],
    ["another site's Origin", (_p: number) => ({ "Content-Type": "application/json", Origin: "https://evil.example.com" })],
    ["the right host on another port", (p: number) => ({ "Content-Type": "application/json", Origin: `http://127.0.0.1:${p + 1}` })],
    ["an opaque Origin", (_p: number) => ({ "Content-Type": "application/json", Origin: "null" })],
    ["a form content type", (p: number) => ({ "Content-Type": "text/plain", Origin: `http://127.0.0.1:${p}` })],
  ])("refuses a change with %s", async (_name, headers) => {
    const r = await call("PUT", "/api/settings", JSON.stringify({ textSize: "small" }), headers(port));
    expect(r.status).toBe(403);
    expect(store.current().textSize).toBe("medium");
  });

  it("refuses a bad change with 400 and a body that is too large with 413", async () => {
    expect((await call("PUT", "/api/settings", JSON.stringify({ textSize: "huge" }), good())).status).toBe(400);
    expect((await call("PUT", "/api/settings", "{not json", good())).status).toBe(400);
    const big = JSON.stringify({ textSize: "small", pad: "x".repeat(10_000) });
    expect((await call("PUT", "/api/settings", big, good())).status).toBe(413);
    expect(store.current()).toEqual(DEFAULTS);
  });

  it("still refuses writes everywhere else", async () => {
    expect((await call("PUT", "/api/media", "{}", good())).status).toBe(405);
    expect((await call("POST", "/api/settings", "{}", good())).status).toBe(405);
    expect((await call("DELETE", "/api/settings", undefined, good())).status).toBe(405);
  });
});

describe("meals on the screensaver (2026-11-22)", () => {
  it("default to on, leaving at 10 AM, 2 PM, 5 PM and 8 PM", () => {
    expect(DEFAULTS.mealTimes).toEqual({ breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 });
  });
  it("change one meal time and leave the others", () => {
    const r = applyPatch(DEFAULTS, { mealTimes: { dinner: 1215 } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.settings.mealTimes).toEqual({ ...DEFAULTS.mealTimes, dinner: 1215 });
  });
  it.each([
    ["not on a quarter hour", { mealTimes: { dinner: 1210 } }],
    ["midnight at the start", { mealTimes: { dinner: 0 } }],
    ["past the end of the day", { mealTimes: { dinner: 1455 } }],
    ["a kind that does not exist", { mealTimes: { brunch: 600 } }],
    ["a meals switch that is not yes or no", { screensaver: { meals: "yes" } }],
  ])("refuse %s", (_name, patch) => {
    expect(applyPatch(DEFAULTS, patch)).toEqual({ ok: false, error: "invalid" });
  });
  it("an older settings file without them reads the defaults and keeps its own values", async () => {
    const file = path.join(dir, "settings.json");
    await writeFile(file, JSON.stringify({ screensaver: { weather: false } }));
    const store = new SettingsStore(file);
    await store.load();
    const s = store.current();
    expect(s.screensaver).toEqual({ weather: false, clock: true, events: true, meals: true });
    expect(s.mealTimes).toEqual({ breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 });
  });
});

describe("a settings file from before 2026-12-09 (schedule as weekdays and weekends)", () => {
  const old = (schedule: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ textSize: "large", schedule, ...extra });
  const load = async (text: string) => {
    const file = path.join(dir, "settings.json");
    await writeFile(file, text);
    const store = new SettingsStore(file);
    await store.load();
    return store.current();
  };

  it("keeps the times that were in force, weekday ones on Monday to Friday, weekend ones on Saturday and Sunday, and the rest of the file (fails if the old shape reset the wall to defaults)", async () => {
    const s = await load(old({ enabled: true, weekdays: [{ from: 360, to: 510 }], weekends: [{ from: 450, to: 600 }, { from: 1020, to: 1140 }] }));
    expect(s.textSize).toBe("large");
    expect(s.schedule.times).toEqual([
      { from: 360, to: 510, days: [1, 2, 3, 4, 5] },
      { from: 450, to: 600, days: [0, 6] },
      { from: 1020, to: 1140, days: [0, 6] },
    ]);
  });

  it("turns a schedule that was off into no times (fails if an off schedule came back on)", async () => {
    const s = await load(old({ enabled: false, weekdays: [{ from: 360, to: 510 }], weekends: [] }));
    expect(s.schedule.times).toEqual([]);
    expect(s.textSize).toBe("large");
  });

  it("keeps the default times for a day-group the file never changed (fails if an unsaved group were dropped)", async () => {
    const s = await load(old({ weekends: [] }));
    expect(s.schedule.times).toEqual(DEFAULTS.schedule.times.slice(0, 2));
  });

  it("leaves a new-shaped file and a file with no schedule alone", () => {
    const fresh = { schedule: { times: [{ from: 1, to: 2, days: [3] }] } };
    expect(migrateSchedule(fresh)).toBe(fresh);
    const none = { textSize: "small" };
    expect(migrateSchedule(none)).toBe(none);
    expect(migrateSchedule(null)).toBe(null);
  });

  it("still refuses a broken old schedule as a whole (fails if a bad window got through the move)", async () => {
    const s = await load(old({ enabled: true, weekdays: [{ from: 600, to: 500 }], weekends: [] }));
    expect(s).toEqual(DEFAULTS);
  });
});
