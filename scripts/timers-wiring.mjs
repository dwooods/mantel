#!/usr/bin/env node
// Are the kitchen timers wired right on the real page (David, 2026-12-07)? Bundles public/panel.mjs (with the real
// panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/* and the screen service
// (127.0.0.1:8788) answered by fakes. Checks:
//   1. no timer: no Timer in the rail and no floating timer; Apps' Timer tile opens the sheet; Start saves the timer,
//      and the floating timer and the tile show its countdown; a tap on the floating timer opens the sheet (and it
//      hides while the sheet is up); +5 and Restart work; Cancel hides it;
//   2. a timer that ends at night lights the dark wall (asks the screen on) and shows "Timer done" over everything;
//   3. it beeps (fake Web Audio), goes quiet after two minutes while the alert stays; past the idle time the alert stays;
//      Stop clears it and the wall goes dark again; Timer sound Off plays nothing; Stop stops the beeps;
//   4. a running timer shows in the screensaver's corner;
//   5. a timer survives a reload, and one that ended while the page was away shows as done;
//   6. the meal sheet's Timer opens a timer named after the meal; Start, Close and the floating timer come back to the meal;
//   7. a timer that ends while an app is open over the wall sends it away (an app still playing stays behind the
//      wall, the rail's Apps reading Playing) and "Timer done" shows (David, 2026-12-08: it pops back up);
//   8. a recipe open when a timer ends waits behind the wall (Apps does not read Playing) and comes back after Stop,
//      and after a done timer clears itself (David, 2026-12-08: yes).
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the timers or panel.mjs:
//   npm i --no-save jsdom && node scripts/timers-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("timers-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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

const now = new Date();
const minute = now.getHours() * 60 + now.getMinutes();
const night = { enabled: true, from: (minute + 1440 - 60) % 1440, to: (minute + 60) % 1440 };
const settings = (extra) => ({
  screensaver: { weather: true, clock: true, events: true, meals: true },
  schedule: { times: [] },
  sleep: night,
  idleSeconds: 60,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
  mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 },
  textSize: "medium",
  ...extra,
});
const WEEK = {
  today: now.toISOString().slice(0, 10),
  timezone: "America/Los_Angeles",
  events: { status: "ok", items: [] },
  meals: { status: "ok", items: [{ id: "m1", title: "Roast chicken", dates: [now.toISOString().slice(0, 10)], category: "Dinner", people: [] }] },
  profiles: { status: "ok", items: [] },
  labels: { status: "ok", items: [] },
  chores: { status: "ok", items: [] },
  sources: { skylight: "ok", google: "ok" },
};
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Loads the page. `stored` is what localStorage holds before the page runs. */
async function load(extra = {}, stored = null, skew0 = 0, recipe = false) {
  // `recipe`: a recipe page is open in the viewer when the page loads (the screen service holds it for a timer).
  const page = { hidden: false };
  const calls = [];
  const screen = { power: "off", wakes: 0 };
  let skew = skew0;
  let playingBehind = false;
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1:8790")) throw new TypeError("Failed to fetch");
    if (u.startsWith("http://127.0.0.1:8788")) {
      calls.push(`${init && init.method === "POST" ? "POST" : "GET"} ${u.slice("http://127.0.0.1:8788".length)}`);
      if (/\/screen\/on$/.test(u)) screen.power = "on";
      if (/\/screen\/off/.test(u)) screen.power = "off";
      if (recipe) {
        if (/\/viewer\/away\?for=timer$/.test(u)) page.hidden = true;
        else if (/\/viewer\/show$/.test(u)) page.hidden = false;
        else if (/\/viewer\/away$/.test(u)) return reply({ open: false, host: null, hidden: false, app: null, music: false, held: false });
        if (/\/viewer(\/|$|\?)/.test(u)) return reply({ open: true, host: "example.org", hidden: page.hidden, app: null, music: false, held: page.hidden });
      }
      // As the real service: once sent away, a plain read says the same.
      if (/\/viewer\/away(\?|$)/.test(u)) playingBehind = true;
      if (playingBehind && /\/viewer(\/away)?(\?|$)/.test(u)) return reply({ open: true, hidden: true, app: 0, host: "Spotify", music: true, held: false });
      return reply({ ...screen });
    }
    if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data: WEEK });
    if (u.startsWith("/api/settings")) return reply({ settings: settings(extra), persistent: true });
    if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
    if (u.startsWith("/api/apps")) return reply({ youtube: [], web: [{ title: "Spotify", icon: "spotify" }] });
    return reply({}, 503);
  };
  const dom = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  window.fetch = fakeFetch;
  // A fake Web Audio: counts the notes the page plays (each note is two oscillators, a tone and an overtone).
  const sound = { notes: 0 };
  window.AudioContext = class {
    constructor() { this.state = "running"; this.currentTime = 0; this.destination = {}; }
    resume() { return Promise.resolve(); }
    createOscillator() { sound.notes += 0.5; return { type: "", frequency: {}, connect: (g) => g, start() {}, stop() {} }; }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (d) => d }; }
  };
  const realNow = window.Date.now.bind(window.Date);
  window.Date.now = () => realNow() + skew;
  if (stored) window.localStorage.setItem("mantel.timers", typeof stored === "function" ? stored(window.Date.now()) : stored);
  const errors = [];
  window.addEventListener("error", (e) => errors.push(e.message));
  window.eval(code);
  await wait(400);
  const $ = (sel) => window.document.querySelector(sel);
  const tap = async (sel) => {
    const el = $(sel);
    if (!el) throw new Error("nothing to tap: " + sel);
    el.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await wait(100);
  };
  const mode = () => (window.document.body.classList.contains("mode-sleep") ? "sleep" : window.document.body.classList.contains("mode-panel") ? "panel" : "show");
  const sheet = () => { const s = $("#sheet"); return s && !s.hidden ? s.textContent : ""; };
  const stored2 = () => JSON.parse(window.localStorage.getItem("mantel.timers") || "null");
  return { window, $, calls, errors, tap, mode, sheet, screen, sound, stored: stored2, skip: (ms) => { skew += ms; }, close: () => window.close() };
}

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};
const day = { sleep: { enabled: false, from: 1200, to: 420 } };

// 1. Start one from Apps (David, 2026-12-08: Timer is an Apps tile; the rail shows only a running countdown).
{
  const p = await load(day);
  await p.tap('#rail [data-view="calendar"]');
  const railTimer = () => p.$("#timerfloat");
  check(!p.$('#rail [data-timers="open"]'), "the rail has no Timer at all");
  check(railTimer() && railTimer().hidden, "no timer running: no floating timer");
  await p.tap('#rail [data-view="apps"]');
  await wait(300);
  const tile = () => p.$("#pview .app-timer");
  check(Boolean(tile()) && !tile().querySelector(".timer-tag"), "Apps has a Timer tile, with no countdown yet");
  await p.tap("#pview .app-timer");
  check(p.sheet().includes("New timer"), `the Timer tile opens the sheet (${p.sheet().slice(0, 40)})`);
  await p.tap('[data-timer="pick"][data-minutes="5"]');
  await p.tap('[data-timer="start"]');
  const s = p.stored();
  check(s && s.running.length === 1 && s.running[0].minutes === 5, `Start saves a 5 minute timer (${JSON.stringify(s)})`);
  await wait(1200);
  check(!railTimer().hidden, "a timer runs: the floating timer shows");
  const label = railTimer().querySelector(".tf-left").textContent;
  check(/^[45]:\d\d$/.test(label) && railTimer().textContent.includes("5 min timer"), `it shows the countdown and the timer's name (${railTimer().textContent})`);
  const tag = tile() && tile().querySelector(".timer-tag");
  check(Boolean(tag) && tag.textContent === label, `the tile shows the same countdown (${tag && tag.textContent})`);
  await p.tap("#timerfloat");
  check(p.sheet().includes("New timer"), "a tap on the floating timer opens the sheet");
  check(railTimer().hidden, "the floating timer hides while the sheet is up");
  const end0 = p.stored().running[0].endsAt;
  await p.tap('[data-timer="more"][data-extra="5"]');
  check(p.stored().running[0].endsAt === end0 + 5 * 60_000, "+5 adds five minutes");
  await p.tap('[data-timer="restart"]');
  const left = p.stored().running[0].endsAt - p.window.Date.now();
  check(left > 4.9 * 60_000 && left <= 5 * 60_000, `Restart starts it over at 5 minutes (${Math.round(left / 1000)} s left)`);
  await p.tap('[data-timer="cancel"]');
  await p.tap('[data-timer="close"]');
  await wait(1200);
  check(railTimer().hidden, "Cancel: the floating timer goes");
  check(Boolean(tile()) && !tile().querySelector(".timer-tag"), "and the tile's countdown goes");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

// 2 and 3. A timer ends at night.
{
  const p = await load({}, (t) => JSON.stringify({ running: [{ id: "t1", minutes: 5, endsAt: t + 2500 }], done: [] }));
  await wait(1200);
  check(p.mode() === "sleep", "night: the wall starts dark");
  await wait(3000);
  check(p.mode() === "panel", `the timer ends: the wall comes up from dark (${p.mode()})`);
  check(p.calls.includes("POST /screen/on"), "the timer ends: the screen is asked on");
  check(p.sheet().includes("Timer done") && p.sheet().includes("5 min timer"), `the sheet says Timer done (${p.sheet().slice(0, 60)})`);
  await wait(4500);
  check(p.sound.notes >= 3, `the alarm beeps (${p.sound.notes} notes)`);
  p.skip(61_000);
  await wait(2600);
  check(p.sheet().includes("Timer done") && p.mode() === "panel", "past the wall's idle time (60 s) the alert stays up");
  p.skip(60_000);
  await wait(1500);
  const quiet = p.sound.notes;
  await wait(5000);
  check(p.sound.notes === quiet && p.sheet().includes("Timer done"), `after two minutes the alarm goes quiet and the alert stays (${quiet} then ${p.sound.notes})`);
  await p.tap('[data-timer="stop"]');
  check(p.sheet() === "", "Stop closes it");
  const s = p.stored();
  check(s && s.running.length === 0 && s.done.length === 0, `Stop clears the timer (${JSON.stringify(s)})`);
  p.skip(61_000);
  await wait(3600);
  check(p.mode() === "sleep", `and the wall goes dark again at night (${p.mode()})`);
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

// 3b. Timer sound Off: the alert shows, nothing plays; Stop mid-alarm stops the beeps.
{
  const p = await load({ ...day, timerSound: false }, (t) => JSON.stringify({ running: [{ id: "t5", minutes: 5, endsAt: t + 1500 }], done: [] }));
  await wait(7000);
  check(p.sheet().includes("Timer done") && p.sound.notes === 0, `Timer sound Off: the alert shows and nothing plays (${p.sound.notes} notes)`);
  p.close();
  // With another timer still running, so the page keeps ticking after Stop.
  const q = await load(day, (t) => JSON.stringify({ running: [{ id: "t6", minutes: 5, endsAt: t + 1500 }, { id: "t7", minutes: 30, endsAt: t + 30 * 60_000 }], done: [] }));
  await wait(4000);
  await q.tap('[data-timer="stop"]');
  const at = q.sound.notes;
  await wait(5000);
  check(at > 0 && q.sound.notes === at, `Stop stops the alarm (${at} then ${q.sound.notes})`);
  q.close();
}

// 4. The screensaver's corner.
{
  const p = await load({ ...day, idleSeconds: 30 }, (t) => JSON.stringify({ running: [{ id: "t2", minutes: 15, endsAt: t + 9 * 60_000 }], done: [] }));
  p.skip(31_000);
  await wait(6000);
  check(p.mode() === "show", `left alone, the screensaver comes on (${p.mode()})`);
  const corner = p.$("#upnext .up-timer");
  check(Boolean(corner) && /15 min timer/.test(corner.textContent) && /\d:\d\d/.test(corner.textContent), `the screensaver's corner shows the timer (${corner && corner.textContent})`);
  p.close();
}

// 5. A reload: running stays running; one that ended while away shows as done.
{
  const p = await load(day, (t) => JSON.stringify({ running: [{ id: "t3", minutes: 10, endsAt: t + 5 * 60_000 }, { id: "t4", minutes: 1, endsAt: t - 30_000 }], done: [] }));
  await wait(1200);
  check(p.sheet().includes("Timer done") && p.sheet().includes("1 min timer"), `the timer that ended while away shows as done (${p.sheet().slice(0, 60)})`);
  await p.tap('[data-timer="stop"]');
  const s = p.stored();
  check(s && s.running.length === 1 && s.running[0].id === "t3" && s.done.length === 0, `Stop clears only the done one (${JSON.stringify(s)})`);
  p.close();
}

// 6. From a meal.
{
  const p = await load(day);
  await p.tap("#rail [data-view=\"calendar\"]");
  const meal = p.$("[data-meals]");
  if (meal) { meal.dispatchEvent(new p.window.MouseEvent("pointerdown", { bubbles: true })); meal.dispatchEvent(new p.window.MouseEvent("click", { bubbles: true })); await wait(300); }
  if (p.$("[data-meal-pick]") && !p.$('[data-meal-act="timer"]')) await p.tap("[data-meal-pick]");
  check(Boolean(p.$('[data-meal-act="timer"]')), "the meal sheet has a Timer button");
  if (p.$('[data-meal-act="timer"]')) {
    await p.tap('[data-meal-act="timer"]');
    check(p.sheet().includes("New timer for Roast chicken"), `Timer opens a timer named after the meal (${p.sheet().slice(0, 60)})`);
    await p.tap('[data-timer="start"]');
    const s = p.stored();
    check(s && s.running.length === 1 && s.running[0].name === "Roast chicken", `the saved timer keeps the meal's name (${JSON.stringify(s)})`);
    // Start, Close and the floating timer all come back to the meal (David, 2026-12-08: "I would have thought it
    // brought me to the recipe").
    check(Boolean(p.$('[data-meal-act="timer"]')), `Start comes back to the meal (${p.sheet().slice(0, 40)})`);
    await p.tap('[data-meal-act="timer"]');
    await p.tap('[data-timer="close"]');
    check(Boolean(p.$('[data-meal-act="timer"]')), `the meal's Timer, then Close, comes back to the meal (${p.sheet().slice(0, 40)})`);
    await p.tap("#timerfloat");
    check(p.sheet().includes("Timers") && p.sheet().includes("New timer"), `a tap on the floating timer over the meal opens Timers (${p.sheet().slice(0, 40)})`);
    await p.tap('[data-timer="close"]');
    check(Boolean(p.$('[data-meal-act="timer"]')), `and Close comes back to the meal (${p.sheet().slice(0, 40)})`);
  }
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

// 7. A timer ends while an app is open over the wall: the app goes (a playing one stays behind the wall), the alert shows.
{
  const p = await load(day, (t) => JSON.stringify({ running: [{ id: "t9", minutes: 5, endsAt: t + 3000 }], done: [] }));
  await p.tap('#rail [data-view="apps"]');
  await wait(300);
  await p.tap('#pview [data-app="0"]');
  await wait(300);
  check(!p.$("#viewerbar").hidden, "Spotify is open over the wall");
  await wait(3500);
  check(p.calls.includes("POST /viewer/away?for=timer"), "the timer ends: the wall sends the app away, saying it is for a timer");
  check(p.sheet().includes("Timer done"), `and "Timer done" shows (${p.sheet().slice(0, 40)})`);
  check(p.$("#viewerbar").hidden && p.$('#rail [data-view="apps"] span').textContent === "Playing", "the playing app stays behind the wall: the rail's Apps reads Playing");
  await p.tap('[data-timer="stop"]');
  check(p.sheet() === "", "Stop closes it");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

// 8. A recipe open when a timer ends: held behind the wall, back over it after Stop (David, 2026-12-08: yes).
{
  const p = await load(day, (t) => JSON.stringify({ running: [{ id: "r1", minutes: 5, endsAt: t + 3000 }], done: [] }), 0, true);
  await wait(400);
  const bar = () => !p.$("#viewerbar").hidden;
  check(bar(), "a recipe is open over the wall (its Close bar shows)");
  await wait(3500);
  check(p.calls.includes("POST /viewer/away?for=timer"), "the timer ends: the wall asks for the recipe to wait, for a timer");
  check(p.sheet().includes("Timer done") && !bar(), "Timer done shows; the recipe's bar is gone");
  check(p.$('#rail [data-view="apps"] span').textContent === "Apps", `a held recipe is not "Playing" (${p.$('#rail [data-view="apps"] span').textContent})`);
  await p.tap('[data-timer="stop"]');
  await wait(300);
  check(p.calls.includes("POST /viewer/show") && bar(), "Stop brings the recipe back over the wall, its Close bar with it");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
  // Nobody stops it: the done timer clears itself after 15 minutes and the recipe comes back then.
  const q = await load(day, (t) => JSON.stringify({ running: [{ id: "r2", minutes: 5, endsAt: t + 2000 }], done: [] }), 0, true);
  await wait(3000);
  check(q.sheet().includes("Timer done") && q.$("#viewerbar").hidden, "second run: Timer done shows, recipe held");
  q.skip(16 * 60_000);
  await wait(2500);
  check(q.sheet() === "" && q.calls.includes("POST /viewer/show") && !q.$("#viewerbar").hidden, "the alert clears itself after 15 minutes and the recipe comes back");
  q.close();
}

console.log(failures.length ? `timers-wiring: ${failures.length} check(s) failed` : "timers-wiring: every check holds");
process.exit(failures.length ? 1 : 0);
