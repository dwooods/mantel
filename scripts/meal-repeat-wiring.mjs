#!/usr/bin/env node
// Is the add-meal Repeats step wired right on the real page (David, 2026-11-24)? Bundles public/panel.mjs
// (with the real panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/*
// answered by a small fake. Then it taps the way a person does: types a name, opens Repeats from its
// one line, turns it on, picks Month and No end, goes Back to the form with the keyboard still up, and
// previews; it checks the body the Pi gets. Nothing is written: the fake only records the preview.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the Meals screen or panel.mjs:
//   npm i --no-save jsdom && node scripts/meal-repeat-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("meal-repeat-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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
// The add form opens on the wall's real today (its clock, in the household's zone), not the reading's:
// the monthly rule reads that day's date. The checks used to say "24th" and failed on any other day.
const realDay = Number(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", day: "2-digit" }).format(new Date()));
const ORD = `${realDay}${realDay % 100 >= 11 && realDay % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][realDay % 10] || "th"}`;
const MONTHLY = new RegExp(`Every month on the ${ORD}`);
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
const posts = [];
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const fakeFetch = async (url, init) => {
  const u = String(url);
  if (init && init.method === "POST") {
    posts.push({ url: u, body: JSON.parse(init.body) });
    return reply({ ok: false, reason: "unavailable" });
  }
  if (u.startsWith("/api/week/at")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data: week(0) });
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
const sheet = () => ($("#sheet") || { textContent: "", innerHTML: "" });
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : detail ? "  (" + detail + ")" : ""}`);
};

await tap('[data-view="meals"]');
await tap("[data-meal-add-open]");
for (const k of ["S", "o", "u", "p"]) {
  const key = [...window.document.querySelectorAll("#sheet [data-key]")].find((b) => b.dataset.key.toLowerCase() === k.toLowerCase());
  if (key) await tap(key);
}
check("the add form opens with the keyboard and one Repeats line", !!$("#sheet [data-key]") && !!$("#sheet [data-meal-repeat-open]") && !$('#sheet [data-meal-repeat="week"]'));
await tap("#sheet [data-meal-repeat-open]");
check("the Repeats line opens the Repeats step, with Back and no keyboard", sheet().textContent.includes("Repeats") && !!$("#sheet [data-meal-repeat-close]") && !$("#sheet [data-key]"), sheet().textContent.slice(0, 120));
await tap('#sheet [data-meal-repeat="on"]');
check("On starts weekly, as Skylight does", $('#sheet [data-meal-repeat="week"]')?.getAttribute("aria-pressed") === "true");
await tap('#sheet [data-meal-repeat="month"]');
await tap("#sheet [data-meal-no-end]");
check("Month, then No end", $("#sheet [data-meal-no-end]")?.getAttribute("aria-pressed") === "true" && MONTHLY.test(sheet().textContent) && !/until/.test($("#sheet .repeat-summary")?.textContent || "x"));
await tap("#sheet [data-meal-until-open]");
check("an end date brings the month back, on its own step", sheet().textContent.includes("Repeats until") && !!$("#sheet [data-meal-until-close]"));
await tap("#sheet [data-meal-until-close]");
check("its Back returns to Repeats", !!$("#sheet [data-meal-repeat-close]"));
await tap("#sheet [data-meal-no-end]");
await tap("#sheet [data-meal-repeat-close]");
check("Back returns to the form as left: keyboard up, name kept, the rule on the line", !!$("#sheet [data-key]") && sheet().textContent.includes("Soup") && MONTHLY.test($("#sheet [data-meal-repeat-open]")?.textContent || ""), sheet().textContent.slice(0, 160));
await tap('#sheet [data-meal-act="add-preview"]');
await tick(60);
const sent = posts.find((p) => p.url === "/api/meals/add/preview");
check("Preview sends the monthly rule with no end", !!sent && JSON.stringify(sent.body.repeat) === JSON.stringify({ every: "month", interval: 1, monthlyOn: "date" }) && sent.body.title === "Soup", JSON.stringify(sent && sent.body));
check("nothing threw", errors.length === 0, errors.join("; "));
console.log(failed === 0 ? "meal-repeat-wiring: all checks hold" : `meal-repeat-wiring: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
