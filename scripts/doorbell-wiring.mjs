#!/usr/bin/env node
// Is the doorbell popup wired right on the real page (David, 2026-12-06)? Bundles public/panel.mjs (with the real
// panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/*, the screen service
// (127.0.0.1:8788) and the doorbell service (127.0.0.1:8790) answered by fakes. Checks:
//   1. a ring at night lights the dark wall (asks the screen on) and shows "Someone's at the door";
//   2. the picture comes in when the service has it, at that ring's address;
//   3. Close closes it, and the same ring never shows again;
//   4. left alone it closes by itself after two minutes, and the wall goes dark again at night;
//   5. with Settings > Sections > Doorbell Off, a ring shows nothing;
//   6. with no doorbell service at all, nothing shows, no error, and Settings has no Doorbell line.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the doorbell or panel.mjs:
//   npm i --no-save jsdom && node scripts/doorbell-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("doorbell-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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
  schedule: { enabled: false, weekdays: [], weekends: [] },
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
  meals: { status: "ok", items: [] },
  profiles: { status: "ok", items: [] },
  labels: { status: "ok", items: [] },
  chores: { status: "ok", items: [] },
  sources: { skylight: "ok", google: "ok" },
};
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ID = "0123456789abcdef";

/** Loads the page. `bell` is the fake doorbell service's answer (changed in place), or null for "not installed". */
async function load(bell, extra = {}, viewer = null) {
  const calls = [];
  const screen = { power: "off", wakes: 0 };
  let skew = 0;
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1:8790")) {
      calls.push(`ring ${u.slice("http://127.0.0.1:8790".length)}`);
      if (!bell) throw new TypeError("Failed to fetch");
      return reply(JSON.parse(JSON.stringify(bell)));
    }
    if (u.startsWith("http://127.0.0.1:8788")) {
      calls.push(`${init && init.method === "POST" ? "POST" : "GET"} ${u.slice("http://127.0.0.1:8788".length)}`);
      if (/\/screen\/on$/.test(u)) screen.power = "on";
      if (/\/screen\/off/.test(u)) screen.power = "off";
      // A music app open in the viewer (David, 2026-12-07: turn it down for a ring), when the load asks for one.
      if (viewer && /\/viewer(\/away|\/back)?$/.test(u)) { if (/away|back/.test(u)) viewer.hidden = true; return reply({ ...viewer }); }
      if (viewer && /\/viewer\/quiet/.test(u)) return reply({ quiet: /on=1/.test(u) });
      return reply({ ...screen });
    }
    if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data: WEEK });
    if (u.startsWith("/api/settings")) return reply({ settings: settings(extra), persistent: true });
    if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
    return reply({}, 503);
  };
  const dom = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  window.fetch = fakeFetch;
  const realNow = window.Date.now.bind(window.Date);
  window.Date.now = () => realNow() + skew;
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
  const mode = () => (window.document.body.classList.contains("mode-sleep") ? "sleep" : window.document.body.classList.contains("mode-panel") ? "panel" : "other");
  const sheet = () => { const s = $("#sheet"); return s && !s.hidden ? s.textContent : ""; };
  return { window, $, calls, errors, tap, mode, sheet, screen, skip: (ms) => { skew += ms; }, realNow, close: () => window.close() };
}

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

// 1 to 3. A ring at night.
{
  const bell = { state: "ok", ding: null };
  const p = await load(bell);
  await wait(1200);
  check(p.mode() === "sleep", "night: the wall starts dark");
  check(p.calls.some((c) => c === "ring /ding"), "the page asks the doorbell service");
  bell.ding = { id: ID, at: p.window.Date.now(), name: "Front Door", picture: "waiting" };
  await wait(2600);
  check(p.mode() === "panel", "a ring: the wall comes up from dark");
  check(p.calls.includes("POST /screen/on"), "a ring: the screen is asked on");
  check(p.sheet().includes("Someone's at the door") && p.sheet().includes("Front Door"), `a ring: the sheet shows (${p.sheet().slice(0, 60)})`);
  check(p.sheet().includes("Getting the picture"), "a ring: it says the picture is on its way");
  bell.ding.picture = "ready";
  await wait(2600);
  const img = p.$("#sheet img");
  check(Boolean(img) && img.getAttribute("src") === `http://127.0.0.1:8790/ding/${ID}.jpg`, `the picture comes in at that ring's address (${img && img.getAttribute("src")})`);
  await p.tap('[data-ding="close"]');
  check(p.sheet() === "", "Close closes it");
  await wait(2600);
  check(p.sheet() === "", "the same ring does not show again");
  check(!p.calls.some((c) => c.includes("/viewer/quiet")), "no viewer open: the music is never asked to go quiet");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

// Music playing in the viewer (David, 2026-12-08: "only lower the music for a brief second for the Ring chime"):
// it dips while the chime sounds, then comes back up while the ring is still on the wall.
{
  const bell = { state: "ok", ding: null };
  const p = await load(bell, { sleep: { enabled: false, from: 0, to: 0 } }, { open: true, host: "Spotify", hidden: false, app: 4, music: true });
  await wait(1200);
  bell.ding = { id: ID, at: p.window.Date.now(), name: "Front Door", picture: "none" };
  await wait(2200);
  check(p.sheet().includes("Someone's at the door"), "music on: the ring shows");
  const at = (c) => p.calls.indexOf(c);
  check(at("POST /viewer/away") >= 0 && at("POST /viewer/quiet?on=1") >= 0, `music on: the player goes behind the wall and dips for the chime (${p.calls.filter((c) => c.includes("/viewer/")).join(", ")})`);
  await wait(3000);
  check(at("POST /viewer/quiet?on=0") > at("POST /viewer/quiet?on=1") && p.sheet().includes("Someone's at the door"), "music on: back up once the chime has sounded, with the ring still up");
  await p.tap('[data-ding="close"]');
  await wait(200);
  check(p.calls.filter((c) => c.includes("/viewer/quiet")).length === 2, "music on: Close asks nothing more");
  check(p.errors.length === 0, `music on: no page errors (${p.errors.join("; ")})`);
  p.close();
}
{
  // Doorbell sound off: no chime, so the music never dips.
  const bell = { state: "ok", ding: null };
  const p = await load(bell, { sleep: { enabled: false, from: 0, to: 0 }, doorbellSound: false }, { open: true, host: "Spotify", hidden: false, app: 4, music: true });
  await wait(1200);
  bell.ding = { id: ID, at: p.window.Date.now(), name: "Front Door", picture: "none" };
  await wait(4500);
  check(p.sheet().includes("Someone's at the door") && !p.calls.some((c) => c.includes("/viewer/quiet")), "Doorbell sound off: the ring shows and the music never dips");
  p.close();
}

// 4. Left alone: gone after two minutes, and dark again at night.
{
  const bell = { state: "ok", ding: null };
  const p = await load(bell);
  await wait(1200);
  bell.ding = { id: ID, at: p.window.Date.now(), name: "Front Door", picture: "none" };
  await wait(2600);
  check(p.sheet().includes("No picture from the doorbell."), "no picture: it says so");
  p.skip(61_000);
  await wait(2600);
  check(p.sheet().includes("Someone's at the door") && p.mode() === "panel", "past the wall's idle time (60 s) the ring stays up");
  p.skip(60_000);
  await wait(3600);
  check(p.sheet() === "", "after two minutes it closes by itself");
  await wait(6500);
  check(p.mode() === "sleep", `and the wall goes dark again at night (${p.mode()})`);
  p.close();
}

// 5. Doorbell Off.
{
  const bell = { state: "ok", ding: null };
  const p = await load(bell, { doorbell: false });
  await wait(800);
  bell.ding = { id: ID, at: p.window.Date.now(), name: "Front Door", picture: "waiting" };
  await wait(2600);
  check(p.sheet() === "" && p.mode() === "sleep", "Doorbell Off: a ring shows nothing and the wall stays dark");
  p.close();
}

// 6. No doorbell service.
{
  const p = await load(null, { sleep: { enabled: false, from: 1200, to: 420 } });
  await wait(2600);
  check(p.sheet() === "", "no service: nothing shows");
  await p.tap('#rail [data-view="settings"]');
  await p.tap('[data-settings-tab="sections"]');
  check(!p.$('[data-set="doorbell"]'), "no service: Settings > Sections has no Doorbell");
  check(p.errors.length === 0, `no service: no page errors (${p.errors.join("; ")})`);
  p.close();
}

console.log(failures.length ? `doorbell-wiring: ${failures.length} check(s) failed` : "doorbell-wiring: every check holds");
process.exit(failures.length ? 1 : 0);
