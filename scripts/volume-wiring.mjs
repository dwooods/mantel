#!/usr/bin/env node
// Is the wall's volume wired right on the real page (David, 2026-12-20)? Bundles public/panel.mjs (with the real
// panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/* and the screen service
// (127.0.0.1:8788) answered by a small fake. Then it taps the way a person does:
//   - on load the page asks the screen service for the saved level (a reboot keeps it);
//   - a music app's Close bar has − level +; a tap asks the service at once and saves once, a moment later, however
//     many quick taps; + stops at 100 (disabled), − at 10;
//   - with the music behind the wall, the rail's Playing opens the Playing sheet: Pause while it plays, then Play and
//     the note once paused; its − and + act the same; Open brings the player back and the sheet goes;
//   - a level set on the bar over a full-screen video reaches the page, which keeps and saves it;
//   - a video app's bar has the volume too, but no Back to Mantel; a recipe's has neither.
// Exit 0 only if every check holds. Touch is proven only in Chrome on the Pi; this checks the wiring.
//
// Not part of `npm test` (it needs jsdom):  npm i --no-save jsdom && node scripts/volume-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("volume-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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
  schedule: { times: [] },
  sleep: { enabled: false, from: 1200, to: 420 },
  idleSeconds: 300,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
  mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 },
  textSize: "medium",
  volume: 70,
};
const TODAY = "2026-11-24";
const week = {
  today: TODAY, timezone: "America/Los_Angeles",
  events: { status: "ok", items: [] }, meals: { status: "ok", items: [] },
  profiles: { status: "ok", items: [] }, labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] },
  sources: { skylight: "ok", google: "ok" },
};
let settings = { ...SETTINGS };
const volAsks = [];
const saves = [];
const plays = [];
let hidden = false;
let music = true;
let sound = true;
let barVolume = null; // Set from the bar over a full-screen video, until the page asks for that level itself.
let playing = true;
let shows = 0;
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const status = () => ({ open: true, host: music ? "Spotify" : "Plex", hidden, app: music ? 0 : 1, music, held: false, sound, ...(barVolume === null ? {} : { barVolume }) });
const fakeFetch = async (url, init = {}) => {
  const u = String(url);
  const method = init.method || "GET";
  if (u.startsWith("http://127.0.0.1:8788/volume")) {
    const level = Number(new URL(u).searchParams.get("level"));
    volAsks.push(level);
    if (level === barVolume) barVolume = null;
    return reply({ want: level, actual: level, scope: "wall" });
  }
  if (u.startsWith("http://127.0.0.1:8788/viewer/play")) {
    if (method === "POST") { const to = new URL(u).searchParams.get("to"); plays.push(to); playing = to === "play"; }
    return reply({ playing });
  }
  if (u === "http://127.0.0.1:8788/viewer/show") { shows++; hidden = false; return reply(status()); }
  if (u === "http://127.0.0.1:8788/viewer/back") { hidden = true; return reply(status()); }
  if (u === "http://127.0.0.1:8788/viewer") return reply(status());
  if (u.startsWith("http://127.0.0.1:8788/screen")) return reply({ power: "on", wakes: 0 });
  if (u.startsWith("/api/apps")) return reply({ youtube: [], web: [{ title: "Spotify", icon: "spotify" }, { title: "Plex", icon: "plex" }] });
  if (u.startsWith("/api/links")) return reply({ sites: [] });
  if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data: week });
  if (u.startsWith("/api/settings")) {
    if (method === "PUT") { const patch = JSON.parse(init.body); saves.push(patch); settings = { ...settings, ...patch }; }
    return reply({ settings, persistent: true });
  }
  if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
  return reply({}, 503);
};

const dom = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
const { window } = dom;
window.fetch = fakeFetch;
const errors = [];
window.addEventListener("error", (e) => errors.push(e.message));
window.eval(code);
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
await tick(400);
const $ = (sel) => window.document.querySelector(sel);
const tap = async (sel, ms = 40) => {
  const el = typeof sel === "string" ? $(sel) : sel;
  if (!el) throw new Error("nothing to tap: " + sel);
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await tick(ms);
};
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : detail ? "  (" + detail + ")" : ""}`);
};

check("on load the page asks the screen service for the saved level", volAsks[0] === 70, JSON.stringify(volAsks));
const bar = $("#viewerbar");
check("a music app's Close bar shows − 70% +", !bar.hidden && bar.textContent.includes("70%") && !!bar.querySelector('[data-viewer="vol-up"]') && !!bar.querySelector('[data-viewer="vol-down"]'), bar.innerHTML.slice(0, 300));
volAsks.length = 0;
await tap('#viewerbar [data-viewer="vol-up"]');
check("+ asks for 80 at once and shows it", volAsks.join() === "80" && bar.textContent.includes("80%"), JSON.stringify(volAsks));
check("...not saved yet (one save for quick taps)", saves.length === 0);
await tap('#viewerbar [data-viewer="vol-up"]');
await tap('#viewerbar [data-viewer="vol-up"]');
await tap('#viewerbar [data-viewer="vol-up"]');
check("three more quick taps: 90, 100, then + is disabled at 100 and asks nothing more", volAsks.join() === "80,90,100" && bar.querySelector('[data-viewer="vol-up"]').disabled, JSON.stringify(volAsks));
await tick(900);
check("...and one save, of 100", saves.length === 1 && saves[0].volume === 100, JSON.stringify(saves));
for (let i = 0; i < 10; i++) await tap('#viewerbar [data-viewer="vol-down"]', 10);
await tick(900);
check("− stops at 10, never 0", bar.textContent.includes("10%") && !bar.textContent.includes(" 0%") && bar.querySelector('[data-viewer="vol-down"]').disabled && Math.min(...volAsks) === 10 && saves.at(-1).volume === 10, `${JSON.stringify(volAsks)} ${JSON.stringify(saves)}`);

// Behind the wall: the rail's Playing opens the Playing sheet.
await tap('#viewerbar [data-viewer="back"]', 100);
const railApps = () => $('#rail button[data-view="apps"]');
check("Back to Mantel: the rail reads Playing", railApps().textContent.trim() === "Playing");
// A tap within half a second of the bar going is swallowed (nothing under the finger is pressed).
await tick(600);
await tap(railApps(), 150);
const sheet = () => $("#sheet");
check("the rail's Playing opens the Playing sheet, named for the app, with Pause", !sheet().hidden && sheet().textContent.includes("Spotify") && !!$('#sheet [data-playing="pause"]'), sheet().innerHTML.slice(0, 300));
check("...and the same volume, 10%", sheet().textContent.includes("10%"));
await tap('#sheet [data-playing="vol-up"]');
check("the sheet's + asks for 20", volAsks.at(-1) === 20 && sheet().textContent.includes("20%"), JSON.stringify(volAsks.slice(-3)));
await tap('#sheet [data-playing="pause"]', 150);
check("Pause asks the service to pause, then shows Play and the note", plays.join() === "pause" && !!$('#sheet [data-playing="play"]') && sheet().textContent.includes("closes after 10 minutes"), sheet().innerHTML.slice(0, 300));
await tap('#sheet [data-playing="play"]', 150);
check("Play asks to play, and Pause is back", plays.join() === "pause,play" && !!$('#sheet [data-playing="pause"]'));
await tap('#sheet [data-playing="show"]', 150);
check("Open brings the player back over the wall; the sheet goes, the bar is back", shows === 1 && sheet().hidden && !bar.hidden, `shows ${shows}, sheet hidden ${sheet().hidden}`);
await tick(900);
check("the sheet's tap was saved too (20)", saves.at(-1).volume === 20, JSON.stringify(saves.at(-1)));

// A video app (a fresh page, as after Plex is opened and the wall reloads): the volume, but no Back to Mantel.
music = false;
hidden = false;
const fresh = async () => {
  const d = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
  d.window.fetch = fakeFetch;
  d.window.addEventListener("error", (e) => errors.push(e.message));
  d.window.eval(code);
  await tick(400);
  return d;
};
const dom2 = await fresh();
const bar2 = dom2.window.document.querySelector("#viewerbar");
check("a video app's bar has the volume, and no Back to Mantel", !bar2.hidden && bar2.textContent.includes("Plex") && !!bar2.querySelector('[data-viewer="vol-up"]') && !bar2.querySelector('[data-viewer="back"]'), bar2.innerHTML.slice(0, 200));
volAsks.length = 0;
barVolume = 50;
await tick(2200);
check("a level set in full screen: the wall takes it, asks for it back and saves it", barVolume === null && volAsks.includes(50) && !volAsks.some((v) => v !== 50) && saves.at(-1).volume === 50 && bar2.textContent.includes("50%"), `${JSON.stringify(volAsks)} ${JSON.stringify(saves.at(-1))}`);
dom2.window.close();
sound = false;
const dom3 = await fresh();
const bar3 = dom3.window.document.querySelector("#viewerbar");
check("a recipe's bar has no volume", !bar3.hidden && !bar3.querySelector('[data-viewer="vol-up"]') && !!bar3.querySelector('[data-viewer="close"]'), bar3.innerHTML.slice(0, 200));
dom3.window.close();

check("nothing threw", errors.length === 0, errors.join("; "));
console.log(failed === 0 ? "volume-wiring: all checks hold" : `volume-wiring: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
