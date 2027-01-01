#!/usr/bin/env node
// A countdown's day on Mantel (David, 2027-01-01: "show countdown screen starting in the morning until I close it").
// Runs the demo wall (made-up household) on a made-up Christmas and the real page in Chrome, and checks:
//   - morning: the screen is dark until sleep ends at 6 AM, then the Countdowns sheet is up by itself, and it is still up
//     well past the screensaver's start; a reload brings it back; Close ends it, also after a reload;
//   - photos: with the slideshow on at 6 AM it opens over it;
//   - night: sleep hours still turn the screen off over it, and a touch finds it there;
//   - busy: it waits while another page is open, and comes once the calendar is back.
// Exit 0 only if every check holds. Takes about ten minutes (real minutes pass).
//
// Not part of `npm test` (it needs Chrome and a build):
//   npm run build && npm i --no-save puppeteer-core && node scripts/countdown-day-wiring.mjs [shot-folder]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("countdown-day-wiring: needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome (CHROME=..., default /usr/bin/google-chrome)");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startDemoWall, clockOffset } = await import(path.join(repo, "dist/demo/wall.js"));
const SHOTS = process.argv[2] || null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };
const errors = [];
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox", "--no-proxy-server"] });
const base = 8740 + Math.floor(Math.random() * 9);

/** The demo at a time on Christmas, its sleep hours set, and a page on it. */
async function start(time, sleep) {
  const port = base;
  const demo = await startDemoWall({ port, offsetMs: clockOffset({ DEMO_DATE: "2026-12-25", DEMO_TIME: time }), photoSize: { w: 480, h: 270 } });
  const p = await (await browser.createBrowserContext()).newPage();
  await p.setViewport({ width: 1920, height: 1080 });
  p.on("pageerror", (e) => errors.push(e.message));
  // Saved by the page itself, as Settings does; then a fresh start with nothing remembered.
  await p.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  const status = await p.evaluate((v) => fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sleep: v }) }).then((r) => r.status), sleep);
  if (status !== 200) throw new Error(`settings: ${status}`);
  await p.evaluate(() => localStorage.clear());
  await p.reload({ waitUntil: "load" });
  await wait(1500);
  return { p, stop: async () => { await p.close(); await demo.close(); } };
}
const now = (p) => p.evaluate(() => {
  const el = document.querySelector("#sheet .countdowns-sheet");
  const r = el && el.getBoundingClientRect();
  return {
    mode: document.body.classList.contains("mode-sleep") ? "sleep" : document.body.classList.contains("mode-panel") ? "panel" : "show",
    sheet: !!el && !document.getElementById("sheet").hidden && r.width > 0, text: el ? el.textContent : "",
    fits: !!el && r.top >= 0 && r.bottom <= innerHeight && el.scrollHeight <= el.clientHeight + 1,
    close: !!el && el.querySelector(".cd-close").getBoundingClientRect().height >= 48,
  };
});
const until = async (p, ok, ms) => { const end = Date.now() + ms; let s = await now(p); while (!ok(s) && Date.now() < end) { await wait(500); s = await now(p); } return s; };
const reload = async (p) => { await p.reload({ waitUntil: "load" }); await wait(2500); };
const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const OFF = { enabled: false, from: 1260, to: 390 };

async function morning() {
  const { p, stop } = await start("05:58", { enabled: true, from: 1260, to: 360 });
  let s = await now(p);
  check(s.mode === "sleep" && !s.sheet, "morning: dark before 6 AM");
  s = await until(p, (x) => x.sheet, 150_000);
  check(s.sheet && s.mode === "panel" && s.text.includes("Merry Christmas!"), "morning: the countdown screen is up once sleep ends, with no touch");
  await wait(2000);
  await shot(p, "morning-first-seconds");
  await wait(88_000);
  s = await now(p);
  check(s.sheet && s.mode === "panel", "morning: still up 90 s later (the screensaver starts after 60)");
  check(s.fits && s.close, "morning: it fits, and Close is at least 48 px");
  check(await p.evaluate(() => !document.getElementById("reveal")), "morning: the falling snow went by itself");
  await shot(p, "morning-later");
  await reload(p);
  check((await now(p)).sheet, "morning: a reload brings it back");
  await p.click('[data-countdowns="close"]');
  await wait(1500);
  s = await now(p);
  check(!s.sheet && s.mode === "panel", "morning: Close shows the calendar");
  await shot(p, "morning-closed");
  await reload(p);
  await wait(1500);
  check(!(await now(p)).sheet, "morning: closed stays closed after a reload");
  await stop();
}
async function photos() {
  const { p, stop } = await start("05:58", OFF);
  let s = await until(p, (x) => x.mode === "show", 100_000);
  check(s.mode === "show" && !s.sheet, "photos: the slideshow is on before 6 AM");
  s = await until(p, (x) => x.sheet, 90_000);
  check(s.sheet && s.mode === "panel", "photos: the countdown screen opens over it");
  await stop();
}
async function night() {
  const { p, stop } = await start("20:58", { enabled: true, from: 1260, to: 360 });
  let s = await until(p, (x) => x.sheet, 10_000);
  check(s.sheet, "night: up before sleep hours");
  s = await until(p, (x) => x.mode === "sleep", 150_000);
  check(s.mode === "sleep", "night: sleep hours turn the screen off over it");
  await p.keyboard.press("Shift");
  await wait(1500);
  s = await now(p);
  check(s.mode === "panel" && s.sheet, "night: a touch finds it still there");
  await stop();
}
async function busy() {
  const { p, stop } = await start("05:59", OFF);
  await p.keyboard.press("Shift");
  await wait(600);
  await p.click('#rail button[data-view="meals"]');
  for (let i = 0; i < 7; i++) { await wait(10_000); await p.keyboard.press("Shift"); }
  if (await p.$("#reveal")) await p.click("#reveal");
  check(!(await now(p)).sheet, "busy: not over Meals while it is in use");
  await p.click('#rail button[data-view="calendar"]');
  const s = await until(p, (x) => x.sheet, 65_000);
  check(s.sheet, "busy: up once the calendar is back");
  await stop();
}
// One after the other: each demo needs the screen service's own port.
for (const part of [morning, photos, night, busy]) await part();
check(errors.length === 0, `no page errors${errors.length ? `: ${errors[0]}` : ""}`);
await browser.close();
console.log(failures.length ? `\n${failures.length} failed` : "\nAll held");
process.exit(failures.length ? 1 : 0);
