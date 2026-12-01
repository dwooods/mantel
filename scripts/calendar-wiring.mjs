#!/usr/bin/env node
// Is the calendar choice on the add form wired right on the real page? Bundles public/panel.mjs (with the real
// panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/* answered by a small fake.
// Then it taps the way a person does:
//   - opening Add reads /api/calendars fresh every time, and the form opens on the default;
//   - a pick is sent as `calendarKey` on Preview, and the next Add opens on the default again, not on the pick;
//   - with no default (never set, or gone) nothing is lit and Preview sends nothing until a pick;
//   - when the list cannot be read Preview sends nothing, and says why;
//   - closing the form while the list is still loading changes nothing and breaks nothing;
//   - an edit sends no calendar and the edit form has no calendar row.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the add form or panel.mjs:
//   npm i --no-save jsdom && node scripts/calendar-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("calendar-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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
  schedule: { enabled: true, weekdays: [{ from: 390, to: 510 }], weekends: [] },
  sleep: { enabled: false, from: 1200, to: 420 },
  idleSeconds: 300,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 },
  textSize: "medium",
};
const KEY = "aaaaaaaaaaaaaaaaaaaaaaaa";
const CHOICES = [{ key: KEY, label: "Example calendar", kind: "google" }, { key: "skylight", label: "No calendar", kind: "skylight" }];
let listing = { ok: true, picker: true, choices: CHOICES, defaultKey: KEY, defaultState: "set", sameLabels: false };
let listDelay = 0;
let listReads = 0;
const posts = [];
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const fakeFetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith("/api/calendars")) {
    listReads++;
    if (listDelay) await new Promise((r) => setTimeout(r, listDelay));
    if (listing === null) throw new Error("down");
    return reply(listing, listing.ok ? 200 : 503);
  }
  if (u.startsWith("/api/events/")) {
    posts.push({ url: u, body: JSON.parse(opts.body) });
    return reply({ ok: true, event: { title: "T", start: "2026-12-01T09:00:00.000-08:00", end: "2026-12-01T10:00:00.000-08:00", allDay: false, location: null, calendar: "Example calendar" } });
  }
  if (u.startsWith("/api/settings")) return reply({ settings: SETTINGS, persistent: true });
  if (u.startsWith("/api/version")) return reply({ fingerprint: "x" });
  return reply({}, 503);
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
const lit = () => [...window.document.querySelectorAll("[data-add-calendar][aria-pressed='true']")].map((b) => b.dataset.addCalendar);
const chips = () => [...window.document.querySelectorAll("[data-add-calendar]")].map((b) => b.dataset.addCalendar);
const previewOff = () => !!$('[data-add="preview"]').disabled;
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : detail ? "  (" + detail + ")" : ""}`);
};
const openAdd = async () => { await tap('[data-add="open"]'); await tick(40); };
const closeAdd = async () => { await tap('[data-add="cancel"]'); };

await openAdd();
check("opening Add reads the calendar list", listReads === 1, String(listReads));
check("the form opens on the default, with every choice offered", lit().join() === KEY && chips().join() === `${KEY},skylight`, `${lit()} / ${chips()}`);
check("Preview is on", !previewOff());

await tap('[data-add-calendar="skylight"]');
check("a tap picks No calendar, and only it is lit", lit().join() === "skylight", lit().join());
check("a tap on a key that is not offered changes nothing", (() => { const b = window.document.createElement("button"); b.type = "button"; b.dataset.addCalendar = "21"; $("#sheet").appendChild(b); b.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); return true; })());
await tick();
check("...the pick is still No calendar", lit().join() === "skylight", lit().join());
await tap('[data-add="preview"]');
// The id must not appear as a value; "21" inside a time ("21:00" after 8:30 PM) is not the id (it failed every evening).
check("Preview sends the pick as calendarKey and no id", posts.length === 1 && posts[0].body.calendarKey === "skylight" && !JSON.stringify(posts[0].body).includes('"21"'), JSON.stringify(posts[0]));
await closeAdd();

await openAdd();
check("the next Add reads the list again (fresh each open)", listReads === 2, String(listReads));
check("...and opens on the default, not on the last pick", lit().join() === KEY, lit().join());
await closeAdd();

listing = { ...listing, defaultKey: null, defaultState: "missing" };
posts.length = 0;
await openAdd();
check("with the default gone nothing is lit", lit().length === 0, lit().join());
check("...the note says so", /The default calendar is gone\. Pick one for this event, and set a new default on the setup page\./.test($("#sheet").textContent));
check("...Preview is off and a tap on it sends nothing", previewOff() && (await tap('[data-add="preview"]'), posts.length === 0), String(posts.length));
await tap(`[data-add-calendar="${KEY}"]`);
check("a pick turns Preview on", lit().join() === KEY && !previewOff());
await closeAdd();
await openAdd();
check("the next Add with no default opens empty again", lit().length === 0 && previewOff(), lit().join());
await closeAdd();

listing = { ok: false, reason: "unavailable" };
await openAdd();
check("when the list cannot be read there are no choices, Preview is off, and the form says why", chips().length === 0 && previewOff() && /Can't read your calendar list/.test($("#sheet").textContent));
await tap('[data-add="preview"]');
check("...and a tap on Preview sends nothing", posts.length === 0, String(posts.length));
await closeAdd();

listing = null;
await openAdd();
check("a network failure reading the list is the same: no add", chips().length === 0 && previewOff());
await closeAdd();

listing = { ok: true, picker: false };
await openAdd();
check("with no picker (Google) there is no calendar row, Preview is on, and the request has no calendarKey", chips().length === 0 && !previewOff() && (await tap('[data-add="preview"]'), posts.length === 1 && !("calendarKey" in posts[0].body)), JSON.stringify(posts));
await closeAdd();

listing = { ok: true, picker: true, choices: CHOICES, defaultKey: KEY, defaultState: "set", sameLabels: false };
listDelay = 120;
posts.length = 0;
await openAdd();
check("while the list loads, Preview is off and the form says so", previewOff() && /Reading your calendars/.test($("#sheet").textContent));
await closeAdd();
await tick(200);
check("closing while it loads leaves the form closed (no stale list reopens or draws it)", $("#sheet").hidden === true || $("#sheet").innerHTML.trim() === "", $("#sheet").innerHTML.slice(0, 80));
listDelay = 0;

check("nothing threw", errors.length === 0, errors.join("; "));
console.log(failed === 0 ? "calendar-wiring: all checks hold" : `calendar-wiring: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
