#!/usr/bin/env node
// Is the Settings tabs wiring right on the real page? Bundles public/panel.mjs (with the real
// panel-render.mjs and measure.mjs) and runs it in jsdom against the real public/index.html, with
// /api/* answered by a small fake. Then it taps through Settings the way a person does:
//   - Settings opens on Display; a tab tap shows that tab and no other;
//   - a calendar time's sheet (Sleep, 2026-12-09) changes nothing until Save, and Add and Remove save the whole list;
//   - an Off/On, a stepper and a segment still save (the PUT carries the right path), and the tab
//     stays where it was after the save;
//   - leaving Settings and coming back opens Display again, even from another tab;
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
  schedule: { times: [{ from: 390, to: 510, days: [1, 2, 3, 4, 5] }] },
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
check("Settings opens on Display", shown() === "display", String(shown()));
check("the four tabs are on the page, in order", tabsOnPage().join() === "display,calendar,meals,general", tabsOnPage().join());
check("Display shows Sleep first, and no other tab's controls", $("#pview section h2").textContent === "Sleep" && !!$('[data-set="sleep.enabled"]') && !$('[data-set="calendar.weekStart"]') && !$('[data-step^="mealTimes."]') && !$("[data-home-open]"));

await tap('[data-settings-tab="meals"]');
check("a tap on Meals shows Meals", shown() === "meals" && !!$('[data-step="mealTimes.breakfast"]') && !$('[data-set="sleep.enabled"]'), String(shown()));

await tap('[data-step="mealTimes.breakfast"][data-by="15"]');
check("a meal-time stepper saves its path and value", puts.length === 1 && puts[0].mealTimes && puts[0].mealTimes.breakfast === 615, JSON.stringify(puts));
check("the tab stays on Meals after the save", shown() === "meals", String(shown()));
check("the stepper shows the saved time", $('[data-step="mealTimes.breakfast"][data-by="15"]').parentElement.textContent.includes("10:15 AM"));

await tap('[data-set="calendarMeals.lunch"][data-value="true"]');
check("a meal's On saves", puts.length === 2 && puts[1].calendarMeals && puts[1].calendarMeals.lunch === true, JSON.stringify(puts[1]));
check("and On is the one shown chosen", $('[data-set="calendarMeals.lunch"][data-value="true"]').getAttribute("aria-pressed") === "true" && $('[data-set="calendarMeals.lunch"][data-value="false"]').getAttribute("aria-pressed") === "false");

await tap('[data-settings-tab="general"]');
check("General shows Home and Status", shown() === "general" && !!$("[data-home-open]") && /Kept when the wall restarts/.test($("#pview").textContent));

await tap('[data-settings-tab="display"]');
await tap('[data-set="sleep.enabled"][data-value="false"]');
check("the sleep Off saves and the tab stays on Display", puts.length === 3 && puts[2].sleep && puts[2].sleep.enabled === false && shown() === "display", `${JSON.stringify(puts[2])} ${shown()}`);
await tap('[data-clock="sleep.from"][data-by="30"]');
check("a clock stepper saves", puts.length === 4 && puts[3].sleep && puts[3].sleep.from === 1230, JSON.stringify(puts[3]));
await tap('[data-set="textSize"][data-value="large"]');
check("Text size saves and applies", puts.length === 5 && puts[4].textSize === "large" && window.document.getElementById("panel").style.getPropertyValue("--ts") === "2.3", JSON.stringify(puts[4]));
await tap('[data-set="slideshow.order"][data-value="chronological"]');
check("the Slideshow's Order saves on Display", puts.length === 6 && puts[5].slideshow && puts[5].slideshow.order === "chronological" && shown() === "display", JSON.stringify(puts[5]));
await tap('[data-set="idleSeconds"][data-value="600"]');
check("the screensaver's 10 min saves as a number", puts.length === 7 && puts[6].idleSeconds === 600, JSON.stringify(puts[6]));

// Sleep's calendar times (David, 2026-12-09): a line opens its sheet; changes there save only on Save.
await tap('[data-win-open="0"]');
check("a calendar time's line opens its sheet with its days", !$("#sheet").hidden && !!$('[data-ct-day="1"][aria-pressed="true"]') && !!$('[data-ct-day="0"][aria-pressed="false"]'));
await tap('[data-ct-day="6"]');
await tap('[data-ct-edge="to"][data-by="30"]');
check("a day chip and a stepper change the sheet, not the wall", puts.length === 7 && !!$('[data-ct-day="6"][aria-pressed="true"]') && /9:00 AM/.test($("#sheet").textContent), String(puts.length));
await tap('[data-ct="save"]');
check("Save writes the whole list with the changed time", puts.length === 8 && JSON.stringify(puts[7].schedule) === JSON.stringify({ times: [{ from: 390, to: 540, days: [1, 2, 3, 4, 5, 6] }] }) && $("#sheet").hidden, JSON.stringify(puts[7]));
check("and the line says so", /6:30 to 9:00 AM, Mon, Tue, Wed, Thu, Fri, Sat/.test($('[data-win-open="0"]').textContent), $('[data-win-open="0"]').textContent);
await tap('[data-win-open="new"]');
await tap('[data-ct="close"]');
check("Close on a new time saves nothing", puts.length === 8 && $("#sheet").hidden, String(puts.length));
await tap('[data-win-open="new"]');
for (const d of [1, 2, 3, 4, 5, 6, 0]) await tap(`[data-ct-day="${d}"]`);
check("with every day unpicked, Add is off", $('[data-ct="save"]').disabled === true);
await tap('[data-ct-day="3"]');
await tap('[data-ct="save"]');
check("Add puts a new time after the others, on its day", puts.length === 9 && puts[8].schedule.times.length === 2 && JSON.stringify(puts[8].schedule.times[1]) === JSON.stringify({ from: 600, to: 660, days: [3] }), JSON.stringify(puts[8]));
await tap('[data-win-open="0"]');
await tap('[data-ct="remove"]');
check("Remove takes that time away and keeps the other", puts.length === 10 && JSON.stringify(puts[9].schedule) === JSON.stringify({ times: [{ from: 600, to: 660, days: [3] }] }) && $("#sheet").hidden, JSON.stringify(puts[9]));

await tap('[data-settings-tab="general"]');
await tap('[data-set="timerSound"][data-value="false"]');
check("Timer sound saves on General", puts.length === 11 && puts[10].timerSound === false && shown() === "general", JSON.stringify(puts[10]));
await tap('[data-settings-tab="calendar"]');

await tap('#rail [data-view="settings"]');
check("tapping Settings while in Settings keeps the tab", shown() === "calendar", String(shown()));

// An unknown tab name (a stale or hand-made button) changes nothing that matters: it shows Display.
const stray = window.document.createElement("button");
stray.type = "button";
stray.dataset.settingsTab = "screensaver";
$("#pview").appendChild(stray);
stray.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await tick();
check("a gone tab name (Screensaver) shows Display, never a blank page", shown() === "display" && $("#pview .set-body").children.length > 0, String(shown()));

await tap('[data-settings-tab="general"]');
await tap('#rail [data-view="calendar"]');
await tap('#rail [data-view="settings"]');
check("coming back to Settings from another tab opens Display", shown() === "display", String(shown()));

check("no script error on the way", errors.length === 0, errors.join("; "));
console.log(failed === 0 ? "settings-wiring: every check holds" : `settings-wiring: ${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
