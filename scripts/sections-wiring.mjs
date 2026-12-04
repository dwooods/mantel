#!/usr/bin/env node
// Is turning sections off wired right on the real page? (David, 2026-12-03) Bundles public/panel.mjs (with the real
// panel-render.mjs and measure.mjs) and runs it in jsdom against the real public/index.html, with
// /api/* answered by a small fake. Then it checks, the way a person would see it:
//   - a section saved Off has no rail button at start, and House Off never reads /api/control;
//   - Settings > Sections: tapping Off saves sections.<key> and the button goes at once;
//   - On brings it back, and House On reads /api/control again;
//   - the screen being shown goes back to Calendar when its section is turned off (a change from the
//     phone or another tab arrives through the 5-minute settings read);
//   - Calendar and Settings never hide.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the settings page or panel.mjs:
//   npm i --no-save jsdom && node scripts/sections-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("sections-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

// "/panel-render.mjs" and "/measure.mjs" are served from public/ in the browser; do the same here.
const publicRoot = {
  name: "public-root",
  setup(build) {
    build.onResolve({ filter: /^\/[^/]+\.mjs$/ }, (a) => ({ path: path.join(root, a.path) }));
  },
};
const bundle = await esbuild.build({ entryPoints: [path.join(root, "panel.mjs")], bundle: true, format: "iife", write: false, plugins: [publicRoot] });
const code = bundle.outputFiles[0].text;
const html = fs.readFileSync(path.join(root, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<link[^>]*>/g, "");

let settings = {
  screensaver: { weather: true, clock: true, events: true, meals: true },
  schedule: { enabled: true, weekdays: [{ from: 390, to: 510 }], weekends: [] },
  sleep: { enabled: true, from: 1200, to: 420 },
  idleSeconds: 300,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 },
  textSize: "medium",
  sections: { meals: true, weather: true, photos: true, house: false, apps: false },
};
const puts = [];
let controlReads = 0;
const merge = (into, patch) => {
  for (const [k, v] of Object.entries(patch)) into[k] = v && typeof v === "object" && !Array.isArray(v) && into[k] && typeof into[k] === "object" ? merge({ ...into[k] }, v) : v;
  return into;
};
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const fakeFetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith("/api/settings")) {
    if (opts.method === "PUT") {
      const patch = JSON.parse(opts.body);
      puts.push(patch);
      settings = merge({ ...settings }, patch);
    }
    return reply({ settings, persistent: true });
  }
  if (u.startsWith("/api/version")) return reply({ fingerprint: "x" });
  if (u.startsWith("/api/control")) { controlReads++; return reply({ ok: true, data: { nest: { status: "ok", thermostats: [{ key: "t1", name: "Hall" }] }, lights: { status: "ok", devices: [] } } }); }
  if (u.startsWith("/api/apps")) return reply({ youtube: [], web: [] });
  return reply({}, 503); // the week and everything else: not needed here
};

const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true });
const { window } = dom;
window.fetch = fakeFetch;
const errors = [];
window.addEventListener("error", (e) => errors.push(e.message));
// Keep hold of the page's 5-minute settings read, to run it now rather than wait.
let readSettings = null;
const realInterval = window.setInterval.bind(window);
window.setInterval = (fn, ms, ...rest) => { if (ms === 300000) readSettings = fn; return realInterval(fn, ms, ...rest); };
window.eval(code);

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
await tick(150);
const $ = (sel) => window.document.querySelector(sel);
const tap = async (sel) => {
  const el = $(sel);
  if (!el) throw new Error("nothing to tap: " + sel);
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await tick();
};
const hidden = (v) => $(`#rail [data-view="${v}"]`).hidden;
const current = () => ($("#rail button.on") || { dataset: {} }).dataset.view || null;

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : detail ? "  (" + detail + ")" : ""}`);
};

check("Apps saved Off: no Apps button at start", hidden("apps") === true);
check("House saved Off: no House button, and /api/control was never read", hidden("house") === true && controlReads === 0, `reads ${controlReads}`);
check("Meals, Weather and Photos saved On: their buttons show", !hidden("meals") && !hidden("weather") && !hidden("photos"));
check("Calendar and Settings show", !hidden("calendar") && !hidden("settings"));

await tap('#rail [data-view="settings"]');
await tap('[data-settings-tab="sections"]');
check("Sections has its five rows", ["meals", "weather", "photos", "house", "apps"].every((k) => $(`[data-set="sections.${k}"]`)));
await tap('[data-set="sections.photos"][data-value="false"]');
check("Photos Off saves sections.photos false", puts.length === 1 && puts[0].sections && puts[0].sections.photos === false, JSON.stringify(puts));
check("and the Photos button goes at once", hidden("photos") === true);
check("Settings stays on Sections", ($("#pview .set-tab.on") || { dataset: {} }).dataset.settingsTab === "sections");
await tap('[data-set="sections.photos"][data-value="true"]');
check("Photos On brings the button back", hidden("photos") === false);

await tap('[data-set="sections.house"][data-value="true"]');
await tick(100);
check("House On reads /api/control and shows the button once a thermostat is there", controlReads === 1 && hidden("house") === false, `reads ${controlReads}`);

await tap('[data-set="sections.meals"][data-value="false"]');
check("Meals Off hides Meals and drops the Meals settings tab", hidden("meals") === true && !$('[data-settings-tab="meals"]'));

// On Weather when Weather is turned off from elsewhere: the 5-minute settings read brings it in.
await tap('#rail [data-view="weather"]');
check("Weather opens", current() === "weather", String(current()));
settings = merge({ ...settings }, { sections: { weather: false } });
await tap('#rail [data-view="settings"]');
await tap('[data-settings-tab="sections"]');
await tap('[data-set="sections.apps"][data-value="true"]');
check("after any settings read with Weather off, its button is gone", hidden("weather") === true);
check("a stray tap on a hidden section's button does nothing", await (async () => { $('#rail [data-view="weather"]').dispatchEvent(new window.MouseEvent("click", { bubbles: true })); await tick(); return current() === "settings"; })(), String(current()));

// Being on a section when it goes off: Apps open, then Apps off arrives.
await tap('#rail [data-view="apps"]');
check("Apps opens once turned on", current() === "apps", String(current()));
// Back on Apps, then its Off arrives from another device through the settings read.
await tap('#rail [data-view="apps"]');
settings = merge({ ...settings }, { sections: { apps: false } });
check("the page has its 5-minute settings read", typeof readSettings === "function");
await readSettings();
await tick();
check("the screen shown goes back to Calendar when its section goes off", current() === "calendar" && hidden("apps") === true, String(current()));

check("no script error on the way", errors.length === 0, errors.join("; "));
console.log(failed ? `sections-wiring: ${failed} check(s) failed` : "sections-wiring: every check holds");
process.exit(failed ? 1 : 0);
