#!/usr/bin/env node
// Does the wall lay out for a screen turned to portrait (David, 2026-12-18)? Runs the demo wall (dist/demo/wall.js,
// made-up household) and the real page in Chrome at 1080x1920, at Small, Medium and Large, and checks:
//   - the side rail is a tab bar along the bottom, the whole width, every tab at least 48 px each way;
//   - the header is two rows (date, time and weather; then the chips, the bar and + Add), nothing past the screen's
//     edge, and the bar and + Add in the same place on Calendar (Week and Month) and Meals;
//   - Week is one tall list: the seven days then Next week, one under another, the whole width, in date order, each
//     day's list fitting its row and every day showing its dinner;
//   - Calendar, Meals, Weather, House and Photos have nothing wider than the screen;
//   - Apps, each game's first screen, Polls and Timers: nothing wider than the screen, every button above the tab bar,
//     and Daily word's whole keyboard on screen;
//   - at 1920x1080 the rail is still on the left (the portrait rules stay out of landscape).
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs Chrome and a build). Run after changing the wall's layout:
//   npm run build && npm i --no-save puppeteer-core && node scripts/portrait-wiring.mjs [shot-folder]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("portrait-wiring: needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome (CHROME=..., default /usr/bin/google-chrome)");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startDemoWall, clockOffset } = await import(path.join(repo, "dist/demo/wall.js"));
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const PORT = 8760 + Math.floor(Math.random() * 9);
const SHOTS = process.argv[2] || null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };

const demo = await startDemoWall({ port: PORT, offsetMs: clockOffset({ DEMO_TIME: "17:30" }), photoSize: { w: 960, h: 540 } });
const browser = await puppeteer.launch({ executablePath: CHROME, args: ["--no-sandbox", "--no-proxy-server"] });
const errors = [];
const tap = async (p, sel, ms = 900) => { await p.click(sel); await wait(ms); };

async function open(width, height) {
  const p = await browser.newPage();
  await p.setViewport({ width, height });
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "load" });
  await wait(2000);
  await p.keyboard.press("Shift"); // a key wakes the panel
  await wait(1200);
  return p;
}

const rect = (p, sel) => p.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }).catch(() => null);
// Anything in the panel reaching past the screen's right edge, or a view scrolling sideways.
const wide = (p) => p.evaluate(() => {
  const W = innerWidth;
  const out = [...document.querySelectorAll("#panel *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > W + 1 && getComputedStyle(e).position !== "fixed"; }).map((e) => e.id || e.className || e.tagName);
  const v = document.getElementById("pview");
  if (v.scrollWidth > v.clientWidth + 1) out.push("#pview scrolls sideways");
  return out.slice(0, 5);
});

try {
  const p = await open(1080, 1920);
  for (const size of ["small", "medium", "large"]) {
    await tap(p, '#rail button[data-view="settings"]');
    await tap(p, `[data-set="textSize"][data-value="${size}"]`);
    // Settings: every tab's controls can be tapped where they are drawn (on the wall, Sections covered Shuffle).
    for (const tab of ["display", "calendar", "meals", "general"]) {
      await tap(p, `[data-settings-tab="${tab}"]`, 600);
      const hidden = await p.evaluate(() => [...document.querySelectorAll("#pview button, #pview [data-set]")].filter((b) => {
        const r = b.getBoundingClientRect();
        if (r.width === 0 || r.bottom < 0 || r.top > innerHeight - 1) return false;
        const x = Math.min(r.left + r.width / 2, innerWidth - 1), y = r.top + r.height / 2;
        if (y > document.getElementById("pview").getBoundingClientRect().bottom - 1) return false; // below the fold: scrolled to
        if (b.disabled || getComputedStyle(b).pointerEvents === "none") return false; // off on purpose (Sleep's times when Sleep is off)
        const hit = document.elementFromPoint(x, y);
        return !(hit && (hit === b || b.contains(hit)));
      }).map((b) => (b.dataset.set || "") + ":" + (b.textContent || "").trim().slice(0, 20)).slice(0, 6));
      check(hidden.length === 0, `${size}: Settings ${tab}: every control can be tapped where it is drawn (${JSON.stringify(hidden)})`);
      const w = await wide(p);
      check(w.length === 0, `${size}: Settings ${tab}: nothing wider than the screen (${JSON.stringify(w)})`);
      if (SHOTS && tab === "display") await p.screenshot({ path: path.join(SHOTS, `settings-${size}.png`) });
    }
    await tap(p, '[data-settings-tab="display"]', 600);
    // The tab bar.
    const rail = await rect(p, "#rail");
    check(rail && rail.b >= 1919 && rail.l <= 1 && rail.r >= 1079, `${size}: the tab bar runs along the bottom, the whole width (${JSON.stringify(rail)})`);
    const tabs = await p.$$eval("#rail button", (bs) => bs.filter((b) => b.offsetParent).map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }));
    check(tabs.length >= 7 && tabs.every(([w, h]) => w >= 48 && h >= 48), `${size}: every tab is at least 48 px each way (${JSON.stringify(tabs)})`);

    // The header and its controls, screen by screen.
    const places = {};
    for (const [name, view, chip] of [["week", "calendar", "week"], ["month", "calendar", "month"], ["meals", "meals", null]]) {
      await tap(p, `#rail button[data-view="${view}"]`);
      if (chip) await tap(p, `[data-cal-view="${chip}"]`);
      const date = await rect(p, "#pdate");
      const bar = await rect(p, "#pweek");
      const add = await rect(p, "#addbtn");
      check(date && bar && add && bar.t >= date.b - 2 && add.t >= date.b - 2, `${size} ${name}: the bar and + Add sit on the header's second row`);
      places[name] = { bar: bar && Math.round(bar.l), add: add && Math.round(add.l) };
      const over = await wide(p);
      check(over.length === 0, `${size} ${name}: nothing wider than the screen (${over.join(", ")})`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${size}-${name}.png`) });
    }
    const ps = Object.values(places);
    check(ps.every((x) => x.bar === ps[0].bar && x.add === ps[0].add), `${size}: the bar and + Add in the same place on Week, Month and Meals (${JSON.stringify(places)})`);

    // Week: one tall list.
    await tap(p, '#rail button[data-view="calendar"]');
    await tap(p, '[data-cal-view="week"]');
    const rows = await p.$$eval("#pview .week > .day", (ds) => ds.map((d) => {
      const r = d.getBoundingClientRect();
      const l = d.querySelector(".evs");
      return { t: r.top, b: r.bottom, l: r.left, w: r.width, other: d.classList.contains("day-other"), fits: !l || l.scrollHeight <= l.clientHeight + 1, dinner: d.classList.contains("day-other") || Boolean(d.querySelector(".meals-line, .dinner")) };
    }));
    check(rows.length === 8 && rows[7].other, `${size} week: seven days then Next week (${rows.length})`);
    check(rows.every((r, i) => i === 0 || r.t >= rows[i - 1].b - 1), `${size} week: one under another, in order`);
    check(rows.every((r) => Math.abs(r.l - rows[0].l) < 1 && Math.abs(r.w - rows[0].w) < 1 && r.w > 900), `${size} week: every row the whole width`);
    check(rows.every((r) => r.fits), `${size} week: every day's list fits its row (${rows.map((r) => (r.fits ? "y" : "n")).join("")})`);
    check(rows.every((r) => r.dinner), `${size} week: every day shows its dinner (${rows.map((r) => (r.dinner ? "y" : "n")).join("")})`);

    for (const view of ["weather", "house", "photos"]) {
      await tap(p, `#rail button[data-view="${view}"]`, 1200);
      const over = await wide(p);
      check(over.length === 0, `${size} ${view}: nothing wider than the screen (${over.join(", ")})`);
      if (view === "weather") {
        // Not stretched (David, 2026-12-18): the hours' chart keeps a landscape-like height, the week's seven days are
        // one under another, each the whole width, and everything ends above the tab bar.
        const chart = await rect(p, ".wx-chart");
        check(chart && chart.h <= 400, `${size} weather: the hours' chart is not stretched (${chart && Math.round(chart.h)} px tall)`);
        const days = await p.$$eval(".wx-day", (ds) => ds.map((d) => { const r = d.getBoundingClientRect(); return { t: r.top, b: r.bottom, w: r.width, h: r.height }; }));
        const railTop = (await rect(p, "#rail")).t;
        check(days.length === 7 && days.every((d, i) => d.w > 900 && d.h >= 48 && (i === 0 || d.t >= days[i - 1].b - 1)), `${size} weather: the week is seven full-width rows, one under another (${days.map((d) => Math.round(d.h)).join(",")})`);
        const tiles = await rect(p, ".wx-tiles");
        check(tiles && tiles.b <= railTop + 1, `${size} weather: the details end above the tab bar`);
      }
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${size}-${view}.png`) });
    }

    // Apps and what opens from it (2026-12-18, "do the rest"): the tiles, then each game's first screen and the Polls
    // and Timers sheets: nothing wider than the screen, and every control above the tab bar. Daily word: the whole
    // keyboard on screen (side by side with the board, it was cut off at the right).
    await tap(p, '#rail button[data-view="apps"]', 1200);
    const tiles = await p.$$eval(".app-launch", (bs) => bs.map((b) => b.textContent.trim()));
    let over = await wide(p);
    check(tiles.length >= 5 && over.length === 0, `${size} apps: ${tiles.length} tiles, nothing wider than the screen (${over.join(", ")})`);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${size}-apps.png`) });
    for (const name of tiles.filter((t) => ["Daily word", "Trivia", "Lightkeeper", "Duck Dash", "Chess", "Polls", "Timer"].includes(t))) {
      await tap(p, '#rail button[data-view="apps"]', 900);
      await p.evaluate((n) => [...document.querySelectorAll(".app-launch")].find((b) => b.textContent.trim() === n).click(), name);
      await wait(1800);
      over = await wide(p);
      const railTop = (await rect(p, "#rail")).t;
      const below = await p.evaluate((top) => [...document.querySelectorAll("#panel button, #sheet button")].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && b.closest("#rail") === null && (r.bottom > top + 1 || r.right > innerWidth + 1 || r.left < -1); }).map((b) => b.textContent.trim().slice(0, 12)).slice(0, 5), railTop);
      check(over.length === 0 && below.length === 0, `${size} ${name}: nothing wider than the screen, every button above the tab bar (${[...over, ...below].join(", ")})`);
      if (name === "Daily word") {
        const keys = await p.$$eval(".word-key", (ks) => ks.map((k) => { const r = k.getBoundingClientRect(); return { r: r.right, w: r.width, h: r.height }; }));
        check(keys.length >= 28 && keys.every((k) => k.r <= 1080 + 1 && k.w >= 48 && k.h >= 48), `${size} Daily word: the whole keyboard on screen, every key at least 48 px (${keys.length} keys)`);
      }
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${size}-app-${name.replace(/ /g, "-")}.png`) });
      await p.keyboard.press("Escape");
      await p.evaluate(() => { const c = [...document.querySelectorAll("#sheet button, #panel button")].find((b) => /^(Close|Back)$/.test(b.textContent.trim()) && b.getBoundingClientRect().width > 0); if (c) c.click(); });
      await wait(700);
    }
  }
  await tap(p, '#rail button[data-view="settings"]');
  await tap(p, '[data-set="textSize"][data-value="medium"]');
  await p.close();

  const l = await open(1920, 1080);
  const rail = await rect(l, "#rail");
  check(rail && rail.l <= 1 && rail.t <= 1 && rail.h >= 1079 && rail.w < 300, `landscape: the rail is still on the left (${JSON.stringify(rail)})`);
  await l.close();
  check(errors.length === 0, `no script error (${errors.slice(0, 3).join(" | ")})`);
} finally {
  await browser.close();
  await demo.close();
}
if (failures.length) { console.log(`\nportrait-wiring: ${failures.length} check(s) failed`); process.exit(1); }
console.log("\nportrait-wiring: every check holds");
process.exit(0);
