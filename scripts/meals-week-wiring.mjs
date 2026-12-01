#!/usr/bin/env node
// Is the Meals screen's week bar wired right on the real page (David, 2026-11-24)? Bundles public/panel.mjs
// (with the real panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/*
// answered by a small fake. Then it taps the way a person does:
//   - the Meals screen shows the week bar; this week shows "This week" and "Next week";
//   - › reads that week from the Pi (/api/week/at?offset=1) and shows its meals;
//   - the month picker jumps to a picked week; Today comes back to this week;
//   - a meal on a week away opens its sheet with that week's meal;
//   - leaving for the calendar and coming back starts on this week again.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the Meals screen or panel.mjs:
//   npm i --no-save jsdom && node scripts/meals-week-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("meals-week-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const publicRoot = {
  name: "public-root",
  setup(build) {
    build.onResolve({ filter: /^\/[^/]+\.mjs$/ }, (a) => ({ path: path.join(root, a.path) }));
  },
};
const bundle = await esbuild.build({ entryPoints: [path.join(root, "panel.mjs")], bundle: true, format: "iife", write: false, plugins: [publicRoot] });
const code = bundle.outputFiles[0].text;
const html = fs.readFileSync(path.join(root, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<link[^>]*>/g, "");

const SETTINGS = {
  screensaver: { weather: true, clock: true, events: true, meals: true },
  schedule: { enabled: false, weekdays: [], weekends: [] },
  sleep: { enabled: false, from: 1200, to: 420 },
  idleSeconds: 300,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
  mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 },
  textSize: "medium",
};
// The page works out days from the reading's today, so the fake fixes it: Tue Nov 24, 2026.
const TODAY = "2026-11-24";
const addDays = (d, n) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
// One dinner on the Wednesday of each week: week N's is "Week N dinner".
const week = (offset) => ({
  today: TODAY,
  timezone: "America/Los_Angeles",
  events: { status: "ok", items: [] },
  meals: { status: "ok", items: [0, 1].map((k) => ({ dates: [addDays(TODAY, 1 + 7 * (offset + k))], title: `Week ${offset + k} dinner`, category: "Dinner", recurring: false })) },
  profiles: { status: "ok", items: [] },
  labels: { status: "ok", items: [] },
  chores: { status: "ok", items: [] },
  sources: { skylight: "ok", google: "ok" },
});
const reads = [];
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const fakeFetch = async (url) => {
  const u = String(url);
  if (u.startsWith("/api/week/at")) {
    const offset = Number(new URL(u, "http://x").searchParams.get("offset"));
    reads.push(offset);
    return reply({ state: "ok", fetchedAt: new Date().toISOString(), data: week(offset) });
  }
  if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data: week(0) });
  if (u.startsWith("/api/settings")) return reply({ settings: SETTINGS, persistent: true });
  if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
  return reply({}, 503);
};

const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true });
const { window } = dom;
window.fetch = fakeFetch;
const errors = [];
window.addEventListener("error", (e) => errors.push(e.message));
window.eval(code);

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
await tick(150);
const $ = (sel) => window.document.querySelector(sel);
const tap = async (sel) => {
  const el = typeof sel === "string" ? $(sel) : sel;
  if (!el) throw new Error("nothing to tap: " + sel);
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await tick();
};
const headings = () => [...window.document.querySelectorAll(".meals h2")].map((h) => h.textContent);
const mealsText = () => ($(".meals") || { textContent: "" }).textContent;
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : detail ? "  (" + detail + ")" : ""}`);
};

check("on the calendar the header's button adds an event", $("#addbtn") && !$("#addbtn").hidden && $("#addbtn").dataset.add === "open" && !("mealAddOpen" in $("#addbtn").dataset));
await tap('[data-view="meals"]');
check("the Meals screen shows the week bar", !!$("#pweek .week-bar"), ($("#pweek") || {}).innerHTML);
check("...and the same header button, now adding a meal, and no second one", !$("#addbtn").hidden && $("#addbtn").dataset.mealAddOpen === "1" && !("add" in $("#addbtn").dataset) && $("#addbtn").getAttribute("aria-label") === "Add meal" && $("#addbtn").textContent.trim() === "+ Add" && window.document.querySelectorAll("[data-meal-add-open]").length === 1);
await tap("#addbtn");
check("...which opens the add-meal form", (($("#sheet") || {}).textContent || "").includes("Add a meal"));
await tap('#sheet [data-meal-act="close"]');
check("...and opens on this week and next", headings().join("|") === "This week|Next week" && mealsText().includes("Week 0 dinner") && mealsText().includes("Week 1 dinner"), headings().join("|"));

await tap('[data-week="1"]');
await tick(80);
check("› reads next week from the Pi", reads.includes(1), reads.join());
check("...and shows next week and the week after, with their meals", headings().join("|") === "Next week|Dec 6 – 12" && mealsText().includes("Week 2 dinner") && !mealsText().includes("Week 0 dinner"), headings().join("|"));
check("...with a Today button", !!$('[data-week="today"]'));

await tap('[data-week="today"]');
check("Today comes back to this week", headings().join("|") === "This week|Next week", headings().join("|"));

await tap('[data-week-pick="open"]');
check("the range opens the month picker", !!$(".week-picker"));
// Today is late in its month, so the picked week is in the next month: › on the picker first.
await tap('[data-week-month="1"]');
const target = [...window.document.querySelectorAll("[data-week-to]")].find((b) => Number(b.dataset.weekTo) >= 3);
check("...the next month has a day three weeks on", !!target);
if (target) {
  const to = Number(target.dataset.weekTo);
  await tap(target);
  await tick(80);
  check("a picked day jumps to its week and reads it", reads.includes(to) && mealsText().includes(`Week ${to} dinner`), `${reads.join()} / ${headings().join("|")}`);
  const card = [...window.document.querySelectorAll("[data-meal-open]")].find((b) => b.textContent.includes(`Week ${to} dinner`));
  check("...its meal is a button", !!card);
  if (card) {
    await tap(card);
    await tick(60);
    check("...that opens the sheet on that week's meal", ($("#sheet") || { textContent: "" }).textContent.includes(`Week ${to} dinner`), ($("#sheet") || {}).textContent);
    const close = window.document.querySelector('#sheet [data-meal="close"], #sheet [data-meal-act="close"], #sheet button[data-meal]');
    if (close) await tap(close);
  }
}

await tap('[data-view="calendar"]');
check("back on the calendar the button adds an event again", $("#addbtn").dataset.add === "open" && !("mealAddOpen" in $("#addbtn").dataset) && $("#addbtn").getAttribute("aria-label") === "Add event");
await tap('[data-view="meals"]');
check("leaving and coming back starts on this week", headings().join("|") === "This week|Next week", headings().join("|"));

check("nothing threw", errors.length === 0, errors.join("; "));
console.log(failed === 0 ? "meals-week-wiring: all checks hold" : `meals-week-wiring: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
