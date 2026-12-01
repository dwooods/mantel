#!/usr/bin/env node
// Is the Weather screen wired right on the real page (David, 2026-11-28)? Bundles public/panel.mjs (with the
// real panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/* answered by a
// fake and the slideshow's weather replaced by a fixed reading. Checks: Weather sits after Meals in the rail;
// tapping it shows today; a day's card shows that day's hours and is marked; leaving and coming back opens
// on today; no reading shows the loading line; a new reading redraws the screen.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the Weather screen or panel.mjs:
//   npm i --no-save jsdom && node scripts/weather-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("weather-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const publicRoot = { name: "public-root", setup(build) { build.onResolve({ filter: /^\/[^/]+\.mjs$/ }, (a) => ({ path: path.join(root, a.path) })); } };
const bundle = await esbuild.build({ entryPoints: [path.join(root, "panel.mjs")], bundle: true, format: "iife", write: false, plugins: [publicRoot] });
const code = bundle.outputFiles[0].text;
const html = fs.readFileSync(path.join(root, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<link[^>]*>/g, "");


const TZ = "America/Los_Angeles";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const addDays = (d, n) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const days = Array.from({ length: 7 }, (_v, i) => ({ date: addDays(today, i), kind: i === 2 ? "rain" : "clear", highF: 60 + i, lowF: 40 + i, rainPct: i === 2 ? 80 : 0, sunrise: "06:58", sunset: "16:51", uvMax: 2, windMaxMph: 10 + i, feelsHighF: 58, feelsLowF: 39 }));
const hours = days.flatMap((d) => Array.from({ length: 24 }, (_v, h) => ({ time: `${d.date}T${String(h).padStart(2, "0")}:00`, kind: d.kind, tempF: d.lowF + (h % 12), rainPct: d.rainPct, humidity: 60 })));
const READING = { tempF: 55, highF: 60, lowF: 40, kind: "clear", feelsF: 53, humidity: 64, windMph: 7, windDeg: 270, aqi: 20, tz: TZ, days, hours, alerts: [{ event: "Wind Advisory", severity: "Moderate", until: null }] };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function load(reading) {
  const settings = {
    screensaver: { weather: true, clock: true, events: true, meals: true }, schedule: { enabled: false, weekdays: [], weekends: [] }, sleep: { enabled: false, from: 1200, to: 420 }, idleSeconds: 300,
    slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 }, calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" },
    calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false }, mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
    mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 }, textSize: "medium",
  };
  const tomorrow = addDays(today, 1);
  const data = { today, timezone: TZ, events: { status: "ok", items: [
    { id: "g", title: "Game day", start: `${tomorrow}T17:00:00-08:00`, end: `${tomorrow}T18:00:00-08:00`, allDay: false, tags: [] },
    { id: "n", title: "No school", start: `${tomorrow}T00:00:00-08:00`, end: `${addDays(today, 2)}T00:00:00-08:00`, allDay: true, tags: [] },
  ] }, meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [] }, labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" } };
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1:8788")) throw new TypeError("Failed to fetch");
    if (u.startsWith("/api/settings")) return reply({ settings, persistent: true });
    if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data });
    if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
    return reply({}, 503);
  };
  const dom = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  window.fetch = fakeFetch;
  const box = { reading };
  window.MantelShow = { weather: () => box.reading, icon: () => null, items: () => [], configure() {}, claim() {}, release() {}, start() {}, stop() {} };
  const errors = [];
  window.addEventListener("error", (e) => errors.push(e.message));
  window.eval(code);
  await wait(300);
  const $ = (s) => window.document.querySelector(s);
  const tap = async (sel) => {
    const el = typeof sel === "string" ? $(sel) : sel;
    if (!el) throw new Error("nothing to tap: " + sel);
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await wait(150);
  };
  return { window, $, tap, box, errors, close: () => window.close() };
}

const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

{
  const p = await load(READING);
  const rail = [...p.window.document.querySelectorAll("#rail button[data-view]")].map((b) => b.dataset.view);
  check(JSON.stringify(rail.slice(0, 4)) === '["calendar","meals","weather","photos"]', `Weather sits after Meals: ${rail.join(",")}`);
  await p.tap('#rail button[data-view="weather"]');
  check(!!p.$(".weather"), "the Weather screen shows");
  check(p.$('#rail button[data-view="weather"]').classList.contains("on"), "its rail button is lit");
  check(p.$("#addbtn").hidden, "no + Add on the Weather screen");
  check(/Today, by the hour/.test(p.$(".wx-hours h2").textContent), "it opens on today's hours");
  check(p.$(".wx-hlabel").textContent === "Now", "today's hours start with Now");
  check(p.$(`.wx-day.on`)?.dataset.wxDay === today, "today's card is marked");
  check([...p.window.document.querySelectorAll(".wx-ev")].map((e) => e.querySelector(".wx-evtitle").textContent).join() === "Game day", "the week's timed event shows, the all-day one does not");
  check(/Wind Advisory/.test(p.$(".wx-alerts")?.textContent || ""), "the alert shows");
  check(!!p.$(".wx-now[data-sky]") && p.window.document.querySelectorAll(".wx-tile").length === 4, "today's card is tinted and four details show");
  await p.tap(`[data-wx-day="${addDays(today, 2)}"]`);
  check(p.$(`.wx-day.on`)?.dataset.wxDay === addDays(today, 2), "the tapped day is marked");
  check(/by the hour/.test(p.$(".wx-hours h2").textContent) && !/Today/.test(p.$(".wx-hours h2").textContent), "the hours name the tapped day");
  check(p.$(".wx-hlabel").textContent === "7 AM", `its hours start at 7 AM: ${p.$(".wx-hlabel").textContent}`);
  check(p.window.document.querySelectorAll(".wx-day.on").length === 1, "only one day is marked");
  await p.tap('#rail button[data-view="calendar"]');
  check(!p.$(".weather"), "Calendar leaves the Weather screen");
  await p.tap('#rail button[data-view="weather"]');
  check(p.$(`.wx-day.on`)?.dataset.wxDay === today, "coming back opens on today again");
  p.box.reading = { ...READING, tempF: 71 };
  p.window.document.dispatchEvent(new p.window.Event("mantel-weather"));
  await wait(50);
  check(/71°/.test(p.$(".wx-now-temp").textContent), "a new reading redraws the screen");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

{
  const p = await load(null);
  await p.tap('#rail button[data-view="weather"]');
  check(/Reading the weather/.test(p.$("#pview").textContent), "no reading yet shows the loading line");
  p.close();
}

if (failures.length) { console.error(`weather-wiring: ${failures.length} failed`); process.exit(1); }
console.log("weather-wiring: all checks passed");
process.exit(0);
