#!/usr/bin/env node
// Is the real screen-off wired right on the real page (David, 2026-11-27)? Bundles public/panel.mjs (with
// the real panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/* and the
// screen service (127.0.0.1:8788) answered by fakes. Checks:
//   1. a page loaded in sleep hours asks for the screen off, and never for on first (a reload at night
//      must not light the room);
//   2. by day, the Sleep button turns the screen off and carries the wake count the page has seen;
//   3. when the service reports a wake (a touch), the calendar comes back and no off follows;
//   4. with no screen service at all, Sleep still makes the page dark (the old black page);
//   6. Sleep asks for off once even when the screen already reads off (a Connect viewer, 2026-12-03),
//      and only once.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the dark screen or panel.mjs:
//   npm i --no-save jsdom && node scripts/screen-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("screen-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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
const around = { enabled: true, from: (minute + 1440 - 60) % 1440, to: (minute + 60) % 1440 };
const settings = (sleep) => ({
  screensaver: { weather: true, clock: true, events: true, meals: true },
  schedule: { enabled: false, weekdays: [], weekends: [] },
  sleep,
  idleSeconds: 300,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
  mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 },
  textSize: "medium",
});
const WEEK = {
  today: now.toISOString().slice(0, 10),
  timezone: "America/Los_Angeles",
  events: { status: "ok", items: [] },
  meals: { status: "ok", items: [] },
  profiles: { status: "ok", items: [] },
  labels: { status: "ok", items: [] },
  chores: { status: "ok", items: [] },
  sources: { skylight: "ok", google: "ok" },
};
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Loads the page. `screen` is the fake service's state, or null for "not installed". */
async function load(sleep, screen) {
  const calls = [];
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1:8788")) {
      calls.push(`${init && init.method === "POST" ? "POST" : "GET"} ${u.slice("http://127.0.0.1:8788".length)}`);
      if (!screen) throw new TypeError("Failed to fetch");
      if (screen.stuck && init && init.method === "POST") return reply({ ...screen }, 409);
      // A Connect viewer is sharing the screen: it reads "off" while lit, and an on does not take.
      if (screen.shared && /\/screen\/on$/.test(u)) return reply({ ...screen }, 409);
      const off = /\/screen\/off(\?seen=(\d+))?$/.exec(u);
      if (off) {
        if (off[2] !== undefined && Number(off[2]) < screen.wakes) return reply(screen, 409);
        screen.power = "off";
      }
      if (/\/screen\/on$/.test(u)) screen.power = "on";
      return reply({ ...screen });
    }
    if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data: WEEK });
    if (u.startsWith("/api/settings")) return reply({ settings: settings(sleep), persistent: true });
    if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
    return reply({}, 503);
  };
  const dom = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  window.fetch = fakeFetch;
  const errors = [];
  window.addEventListener("error", (e) => errors.push(e.message));
  window.eval(code);
  await wait(300);
  const tap = async (sel) => {
    const el = window.document.querySelector(sel);
    if (!el) throw new Error("nothing to tap: " + sel);
    el.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await wait(100);
  };
  const mode = () => (window.document.body.classList.contains("mode-sleep") ? "sleep" : window.document.body.classList.contains("mode-panel") ? "panel" : "other");
  return { window, calls, errors, tap, mode, screen, close: () => window.close() };
}

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

// 1. Loaded in sleep hours, screen on (as after the Pi starts): off, and never on first.
{
  const p = await load(around, { power: "on", wakes: 0 });
  await wait(1200);
  const posts = p.calls.filter((c) => c.startsWith("POST"));
  check(p.mode() === "sleep", "night load: the page is dark");
  check(posts[0] === "POST /screen/off?seen=0", `night load: the first screen request is off (got ${posts[0]})`);
  check(!posts.includes("POST /screen/on"), "night load: the screen is never asked on");
  check(p.screen.power === "off", "night load: the screen ends off");
  check(p.errors.length === 0, `night load: no page errors (${p.errors.join("; ")})`);
  p.close();
}

// 2 and 3. By day: Sleep turns it off; a reported wake brings the calendar back with no off after it.
{
  const p = await load({ enabled: false, from: 1200, to: 420 }, { power: "on", wakes: 0 });
  await wait(200);
  check(p.mode() === "panel", "day load: the calendar shows");
  check(!p.calls.some((c) => c.startsWith("POST")), "day load: the screen is left on (nothing asked)");
  await p.tap("[data-sleep-now]");
  await wait(300);
  check(p.mode() === "sleep", "Sleep: the page is dark");
  check(p.calls.includes("POST /screen/off?seen=0"), "Sleep: the screen is asked off, with the wakes seen");
  check(p.screen.power === "off", "Sleep: the screen ends off");
  await wait(2500);
  check(p.mode() === "sleep", "Sleep: still dark after a few seconds, with nobody touching");
  // A touch on the screen: the service turns it on and counts a wake.
  p.screen.power = "on";
  p.screen.wakes = 1;
  const before = p.calls.length;
  await wait(1500);
  check(p.mode() === "panel", "touch: the calendar comes back");
  check(!p.calls.slice(before).some((c) => c.startsWith("POST /screen/off")), "touch: no off follows the wake");
  check(p.screen.power === "on", "touch: the screen stays on");
  // The screen service starts again by itself (a hand restart; the page is not reloaded): its count
  // begins again at 0, below the 1 the page holds. A touch after that must still bring the calendar back.
  // The wake swallows touches for a moment; wait it out before pressing Sleep.
  await wait(1500);
  await p.tap("[data-sleep-now]");
  await wait(300);
  check(p.mode() === "sleep" && p.screen.power === "off", "service restart: dark again first");
  p.screen.wakes = 0;
  await wait(1500);
  p.screen.power = "on";
  p.screen.wakes = 1;
  const before2 = p.calls.length;
  await wait(1500);
  check(p.mode() === "panel", "service restart: a touch still brings the calendar back");
  check(!p.calls.slice(before2).some((c) => c.startsWith("POST /screen/off")), "service restart: no off follows the touch");
  check(p.screen.power === "on", "service restart: the screen stays on");
  check(p.errors.length === 0, `day: no page errors (${p.errors.join("; ")})`);
  p.close();
}

// 5. By day, a screen that will not come on (reads off, every switch refused): the page asks once, not
// every 5 seconds (2026-12-01: ~1,000 asks in 83 minutes, then the white screen).
{
  const p = await load({ enabled: false, from: 1200, to: 420 }, { power: "off", wakes: 0, stuck: true });
  await wait(12_500);
  const posts = p.calls.filter((c) => c.startsWith("POST"));
  check(posts.length === 1 && posts[0] === "POST /screen/on", `stuck: one ask in 12 seconds (got ${posts.length})`);
  check(p.errors.length === 0, `stuck: no page errors (${p.errors.join("; ")})`);
  p.close();
}

// 4. No screen service: Sleep still darkens the page.
{
  const p = await load({ enabled: false, from: 1200, to: 420 }, null);
  await wait(200);
  await p.tap("[data-sleep-now]");
  await wait(300);
  check(p.mode() === "sleep", "no service: Sleep still makes the page dark");
  check(p.errors.length === 0, `no service: no page errors (${p.errors.join("; ")})`);
  p.close();
}

// 6. A Connect viewer shares the screen: it reads "off" while lit (2026-12-03). Sleep must still ask for off
// once (the screen service then ends the session), and only once.
{
  const p = await load({ enabled: false, from: 1200, to: 420 }, { power: "off", wakes: 0, shared: true });
  await wait(300);
  await p.tap("[data-sleep-now]");
  await wait(6_500);
  const offs = p.calls.filter((c) => c.startsWith("POST /screen/off"));
  check(p.mode() === "sleep", "Connect: Sleep makes the page dark");
  check(offs.length === 1 && offs[0] === "POST /screen/off?seen=0", `Connect: one off asked although it read off (got ${offs.length})`);
  check(p.errors.length === 0, `Connect: no page errors (${p.errors.join("; ")})`);
  p.close();
}

if (failures.length) {
  console.error(`screen-wiring: ${failures.length} failed`);
  process.exit(1);
}
console.log("screen-wiring: all checks passed");
process.exit(0);
