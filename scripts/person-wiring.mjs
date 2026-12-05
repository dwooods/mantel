#!/usr/bin/env node
// Is one person's view wired right on the real page? (David, 2026-12-03: "tap a person, see only their day".)
// Bundles public/panel.mjs (with the real panel-render.mjs and measure.mjs) and runs it in jsdom against the real
// public/index.html, with /api/* answered by a small fake. Checks: the people row on Calendar only; a tap shows
// only that person's events, dinner stays; tapping again or Everyone goes back; Month keeps the choice; nothing is
// saved; left alone past the idle time the wall goes back to everyone. Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the calendar or panel.mjs:
//   npm i --no-save jsdom && node scripts/person-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("person-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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

const TODAY = new Date().toISOString().slice(0, 10);
const settings = {
  screensaver: { weather: true, clock: true, events: true, meals: true },
  schedule: { enabled: false, weekdays: [], weekends: [] },
  sleep: { enabled: false, from: 1200, to: 420 },
  idleSeconds: 300,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "today", dimPast: false, shadeWeekends: false, view: "week" },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  textSize: "medium",
};
const SAM = `Sam "S" <b>`;
const ev = (title, people) => ({
  title, start: `${TODAY}T23:00:00Z`, end: `${TODAY}T23:30:00Z`, allDay: false, location: null, profiles: people, labels: [],
  tags: people.map((p) => ({ label: p, color: "#3a6fc4", person: true })), recurring: false, seriesId: null, source: "skylight", editable: true,
});
const week = {
  state: "ok", fetchedAt: new Date().toISOString(),
  data: {
    generatedAt: "", timezone: "UTC", today: TODAY, range: { from: TODAY, to: TODAY }, sources: { skylight: "ok", google: "ok" },
    profiles: { status: "ok", items: [{ label: "Alex", color: "#3a6fc4" }, { label: SAM, color: "#e0405f" }] },
    events: { status: "ok", items: [ev("Swim practice", ["Alex"]), ev("Dentist", [SAM]), ev("Family walk", [])] },
    meals: { status: "ok", items: [{ dates: [TODAY], title: "Tofu baked ziti", category: "Dinner", recurring: false, profiles: [] }] },
  },
};
const puts = [];
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const fakeFetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith("/api/settings")) { if (opts.method === "PUT") { const patch = JSON.parse(opts.body); puts.push(patch); if (patch.calendar) Object.assign(settings.calendar, patch.calendar); } return reply({ settings, persistent: true }); }
  if (u === "/api/week") return reply(week);
  if (u.startsWith("/api/version")) return reply({ fingerprint: "x" });
  return reply({}, 503);
};

const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true });
const { window } = dom;
window.fetch = fakeFetch;
const errors = [];
window.addEventListener("error", (e) => errors.push(e.message));
// Keep hold of the page's 5-second tick, to run it with the clock moved on.
let tickFn = null;
const realInterval = window.setInterval.bind(window);
window.setInterval = (fn, ms, ...rest) => { if (ms === 5000) tickFn = fn; return realInterval(fn, ms, ...rest); };
let skew = 0;
const realNow = window.Date.now.bind(window.Date);
window.Date.now = () => realNow() + skew;
window.eval(code);

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
await wait(200);
const $ = (sel) => window.document.querySelector(sel);
const $$ = (sel) => [...window.document.querySelectorAll(sel)];
const tap = async (el) => {
  if (!el) throw new Error("nothing to tap");
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await wait();
};
const shown = () => $$(`#pview [data-day="${TODAY}"] .ev-title`).map((e) => e.textContent);
const pressed = () => $$("#pwho [aria-pressed=true]").map((e) => (e.querySelector(".chip-name") || e).textContent);
const dinner = () => ($(`#pview [data-day="${TODAY}"] .meals-line`) || { textContent: "" }).textContent.includes("Tofu baked ziti");

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : detail ? "  (" + detail + ")" : ""}`);
};

check("the people row is on Calendar: Everyone, Alex, and the second name as typed", $$("#pwho button").map((b) => (b.querySelector(".chip-name") || b).textContent).join("|") === `Everyone|Alex|${SAM}`, $("#pwho").innerHTML);
check("Everyone is chosen at start and every event shows", pressed().join() === "Everyone" && shown().length === 3, shown().join());
await tap($('#pwho [data-person="Alex"]'));
check("tap Alex: only Alex's event shows", shown().join() === "Swim practice" && pressed().join() === "Alex", shown().join());
check("and dinner still shows", dinner());
check("nothing is saved for it", puts.length === 0, JSON.stringify(puts));
await tap($$("#pwho [data-person]")[1]);
check("tap the second person (a name with quotes and markup): only theirs", shown().join() === "Dentist", shown().join());
await tap($$("#pwho [data-person]")[1]);
check("tap the chosen person again (a double tap): they stay chosen", shown().join() === "Dentist" && pressed().length === 1 && pressed()[0] !== "Everyone", shown().join());
await tap($("#pwho [data-person-all]"));
check("Everyone goes back to every event", shown().length === 3 && pressed().join() === "Everyone", shown().join());
await tap($('#pwho [data-person="Alex"]'));
await tap($('[data-cal-view="month"]'));
await wait(100);
check("Month keeps the person: the row is there with Alex chosen", pressed().join() === "Alex", pressed().join());
const monthText = ($("#pview") || {}).textContent || "";
check("it is the month view", Boolean($("#pview .month")));
check("and the month shows Alex's event, not the others", monthText.includes("Swim practice") && !monthText.includes("Dentist") && !monthText.includes("Family walk"), monthText.slice(0, 200));
await tap($('[data-cal-view="week"]'));
puts.length = 0; // Week / Month is a saved choice; the person is not.
await tap($('#rail [data-view="meals"]'));
check("no people row on Meals", $("#pwho").innerHTML === "");
await tap($('#rail [data-view="calendar"]'));
check("back on Calendar the person is still chosen", pressed().join() === "Alex" && shown().join() === "Swim practice", shown().join());
await tap($("#pwho [data-person-all]"));
check("Everyone brings every event back", shown().length === 3);
await tap($('#pwho [data-person="Alex"]'));
check("still nothing saved for the person", puts.length === 0, JSON.stringify(puts));
// Left alone past the idle time: the wall goes back to everyone, so the next person never sees one person's calendar unawares.
skew = (settings.idleSeconds + 5) * 1000;
check("the page has its 5-second tick", typeof tickFn === "function");
tickFn();
await wait();
check("left alone: back to everyone", pressed().join() === "Everyone" && shown().length === 3, `${pressed().join()} / ${shown().join()}`);

check("no script error on the way", errors.length === 0, errors.join("; "));
console.log(failed ? `person-wiring: ${failed} check(s) failed` : "person-wiring: every check holds");
process.exit(failed ? 1 : 0);
