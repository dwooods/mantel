#!/usr/bin/env node
// Is the Settings tabs wiring right on the real page? Bundles public/panel.mjs (with the real
// panel-render.mjs and measure.mjs) and runs it in jsdom against the real public/index.html, with
// /api/* answered by a small fake. Then it taps through Settings the way a person does:
//   - Settings opens on Schedule; a tab tap shows that tab and no other;
//   - an Off/On, a stepper and a segment still save (the PUT carries the right path), and the tab
//     stays where it was after the save;
//   - leaving Settings and coming back opens Schedule again, even from another tab;
//   - Schedule's Now line follows a sleep change at once (David, 2026-12-09);
//   - tapping Settings while in Settings keeps the tab; an unknown tab name changes nothing.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the settings page or panel.mjs:
//   npm i --no-save jsdom && node scripts/settings-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("settings-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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
};
const puts = [];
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
  return reply({}, 503); // the week and everything else: not needed here
};

const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true });
const { window } = dom;
window.fetch = fakeFetch;
const errors = [];
window.addEventListener("error", (e) => errors.push(e.message));
window.eval(code);

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
await tick(100);
const $ = (sel) => window.document.querySelector(sel);
const tap = async (sel) => {
  const el = $(sel);
  if (!el) throw new Error("nothing to tap: " + sel);
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await tick();
};
const shown = () => ($("#pview .set-tab.on") || { dataset: {} }).dataset.settingsTab || null;
const tabsOnPage = () => [...window.document.querySelectorAll("#pview .set-tab")].map((b) => b.dataset.settingsTab);

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : detail ? "  (" + detail + ")" : ""}`);
};

await tap('#rail [data-view="settings"]');
check("Settings opens on Schedule", shown() === "schedule", String(shown()));
check("the six tabs are on the page, in order", tabsOnPage().join() === "schedule,calendar,meals,slideshow,display,sections", tabsOnPage().join());
check("the Schedule tab shows Sleep, the screensaver's start and the calendar's times, and no other tab's", !!$('[data-set="sleep.enabled"]') && !!$('[data-step="idleSeconds"]') && !!$('[data-set="schedule.enabled"]') && !$('[data-set="screensaver.weather"]') && !$('[data-set="calendar.weekStart"]') && !$('[data-step^="mealTimes."]'));
check("and says what the screen does now", !!$(".set-plan-now") && $(".set-plan-now").textContent.length > 0, String($(".set-plan-now") && $(".set-plan-now").textContent));

await tap('[data-settings-tab="meals"]');
check("a tap on Meals shows Meals", shown() === "meals" && !!$('[data-step="mealTimes.breakfast"]') && !$('[data-set="sleep.enabled"]'), String(shown()));

await tap('[data-step="mealTimes.breakfast"][data-by="15"]');
check("a meal-time stepper saves its path and value", puts.length === 1 && puts[0].mealTimes && puts[0].mealTimes.breakfast === 615, JSON.stringify(puts));
check("the tab stays on Meals after the save", shown() === "meals", String(shown()));
check("the stepper shows the saved time", $('[data-step="mealTimes.breakfast"][data-by="15"]').parentElement.textContent.includes("10:15 AM"));

await tap('[data-set="calendarMeals.lunch"][data-value="true"]');
check("a meal's On saves", puts.length === 2 && puts[1].calendarMeals && puts[1].calendarMeals.lunch === true, JSON.stringify(puts[1]));
check("and On is the one shown chosen", $('[data-set="calendarMeals.lunch"][data-value="true"]').getAttribute("aria-pressed") === "true" && $('[data-set="calendarMeals.lunch"][data-value="false"]').getAttribute("aria-pressed") === "false");

await tap('[data-settings-tab="schedule"]');
const planBefore = $(".set-plan-now").textContent;
await tap('[data-set="sleep.enabled"][data-value="false"]');
check("the sleep Off saves and the tab stays on Schedule", puts.length === 3 && puts[2].sleep && puts[2].sleep.enabled === false && shown() === "schedule", `${JSON.stringify(puts[2])} ${shown()}`);
check("Now follows it at once (no sleep: never Dark)", !/^Dark/.test($(".set-plan-now").textContent), `${planBefore} -> ${$(".set-plan-now").textContent}`);
await tap('[data-clock="sleep.from"][data-by="30"]');
check("a clock stepper saves (sleep is off, so its rows still work)", puts.length === 4 && puts[3].sleep && puts[3].sleep.from === 1230, JSON.stringify(puts[3]));
await tap('[data-settings-tab="display"]');
check("Display shows Text and Status, and no Sleep", shown() === "display" && !$('[data-set="sleep.enabled"]') && !!$('[data-set="textSize"]') && /Kept when the wall restarts/.test($("#pview").textContent));
await tap('[data-set="textSize"][data-value="large"]');
check("Text size saves and applies", puts.length === 5 && puts[4].textSize === "large" && window.document.getElementById("panel").style.getPropertyValue("--ts") === "2.3", JSON.stringify(puts[4]));

await tap('[data-settings-tab="slideshow"]');
await tap('[data-set="slideshow.order"][data-value="chronological"]');
check("a segment on Slideshow saves", puts.length === 6 && puts[5].slideshow && puts[5].slideshow.order === "chronological" && shown() === "slideshow", JSON.stringify(puts[5]));
check("Slideshow shows what goes over the photos", !!$('[data-set="screensaver.weather"]') && !!$('[data-set="screensaver.meals"]'));

await tap('[data-settings-tab="schedule"]');
await tap('[data-win-add="weekends"]');
check("the schedule's Add a time saves on Schedule", puts.length === 7 && puts[6].schedule && Array.isArray(puts[6].schedule.weekends) && puts[6].schedule.weekends.length === 1 && shown() === "schedule", JSON.stringify(puts[6]));
await tap('[data-settings-tab="calendar"]');

await tap('#rail [data-view="settings"]');
check("tapping Settings while in Settings keeps the tab", shown() === "calendar", String(shown()));

// An unknown tab name (a stale or hand-made button) changes nothing that matters: it shows Schedule.
const stray = window.document.createElement("button");
stray.type = "button";
stray.dataset.settingsTab = "nonsense";
$("#pview").appendChild(stray);
stray.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await tick();
check("an unknown tab name shows Schedule, never a blank page", shown() === "schedule" && $("#pview .set-body").children.length > 0, String(shown()));

await tap('[data-settings-tab="display"]');
await tap('#rail [data-view="calendar"]');
await tap('#rail [data-view="settings"]');
check("coming back to Settings from another tab opens Schedule", shown() === "schedule", String(shown()));

await tap('[data-settings-tab="slideshow"]');
await tap('#rail [data-view="meals"]');
await tap('#rail [data-view="settings"]');
check("again, from Meals and from Slideshow", shown() === "schedule", String(shown()));

check("no script error on the way", errors.length === 0, errors.join("; "));
console.log(failed === 0 ? "settings-wiring: every check holds" : `settings-wiring: ${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
