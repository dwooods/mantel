#!/usr/bin/env node
// The floating timer (David, 2026-12-08: "make the timer movable like you did notes", "like a floating movable timer")
// on the real page in Chrome at 1920x1080, with the real server and /api/week faked. A timer is running from the
// page's own storage. Checks:
//   - it floats at the bottom right of the panel, right of the rail, at least 48 px tall;
//   - a touch drag (real touch events through Chrome's input) moves it with the finger, opens nothing and does
//     not swipe the week; a mouse drag (Pi Connect) moves it too;
//   - it can't be dragged under the rail or off the screen;
//   - it stays where it was put on another screen and after a reload;
//   - a tap opens the Timers sheet (the floater hides under it) and Close brings it back in the same place;
//   - over another sheet (Add event) it is on top, not covered (David, 2026-12-08: "timer should be on top of
//     everything"), and a tap on it there neither opens Timers nor closes the sheet;
//   - while a page is open in the viewer window (faked: the screen service says one is open) the Close bar shows the
//     countdown and name, ticking, clear of Close; a tap on it asks the service to hold the page behind the wall
//     (for=timer), opens the Timers sheet and keeps it open; closing the sheet asks for the page back.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs Chrome and a build):  npm run build && node scripts/timer-float-wiring.mjs [shot-folder]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("timer-float-wiring: needs Playwright and its Chromium");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8790 + Math.floor(Math.random() * 9);
const TODAY = new Date().toISOString().slice(0, 10);
const week = {
  today: TODAY, timezone: "America/Los_Angeles",
  events: { status: "ok", items: [] }, meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [] },
  labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" },
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-tfloat-"));
fs.mkdirSync(path.join(tmp, "media"));
const settingsFile = path.join(tmp, "settings.json");
fs.writeFileSync(settingsFile, JSON.stringify({ textSize: "medium", sleep: { enabled: false, from: 1260, to: 390 }, idleSeconds: 600 }));
const env = { ...process.env, SCREENSAVER_PORT: String(PORT), SCREENSAVER_MEDIA_DIR: path.join(tmp, "media"), MANTEL_SETTINGS_FILE: settingsFile };
const server = spawn(process.execPath, ["dist/server.js"], { cwd: repo, env, stdio: "ignore" });

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.argv[2] || null;
let viewerOpen = false;
let viewerHidden = false;
const viewerCalls = [];
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

let browser = null;
try {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/settings`)).ok) break; } catch { /* not yet */ }
    await wait(100);
  }
  browser = await chromium.launch({ args: ["--no-proxy-server"], ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, timezoneId: "America/Los_Angeles", hasTouch: true });
  // One timer running for the whole run (the page keeps timers in its own storage), named as a meal's would be.
  await ctx.addInitScript(() => {
    if (!localStorage.getItem("mantel.timers")) localStorage.setItem("mantel.timers", JSON.stringify({ running: [{ id: "t1", minutes: 30, endsAt: Date.now() + 29 * 60_000, name: "Roast chicken" }], done: [] }));
  });
  const p = await ctx.newPage();
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    const json = (body, status = 200) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (u.port === "8788") {
      const vs = () => (viewerOpen ? { open: true, host: "recipetineats.com", hidden: viewerHidden, held: viewerHidden, music: false, app: null } : { open: false });
      if (u.pathname === "/viewer") return json(vs());
      if (u.pathname === "/viewer/away" || u.pathname === "/viewer/show") {
        viewerCalls.push(u.pathname + u.search);
        viewerHidden = u.pathname === "/viewer/away";
        return json(vs());
      }
      return r.fulfill({ status: 404, body: "" });
    }
    if (u.pathname === "/api/week" || u.pathname === "/api/week/at") return json({ state: "ok", fetchedAt: new Date().toISOString(), data: week });
    return r.continue();
  });
  const cdp = await ctx.newCDPSession(p);
  const wake = async () => { await p.keyboard.press("Shift"); await wait(1200); };
  const look = () => p.evaluate(() => {
    const f = document.getElementById("timerfloat");
    const r = f.getBoundingClientRect();
    const rail = document.getElementById("rail").getBoundingClientRect();
    const s = document.getElementById("sheet");
    return { shown: !f.hidden, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), railRight: Math.round(rail.right),
      text: f.textContent, sheet: s && !s.hidden ? s.textContent.slice(0, 40) : "", week: (document.getElementById("pweek")?.textContent || "") + (document.getElementById("pviews")?.textContent || "") };
  });
  const touchDrag = async (from, to, steps = 12) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y }] });
    for (let i = 1; i <= steps; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }] });
      await wait(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await wait(600);
  };
  const centre = (a) => ({ x: a.x + a.w / 2, y: a.y + a.h / 2 });

  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await wake();
  const a = await look();
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, "timer-float-default.png") });
  check(a.shown && /\d+:\d\d/.test(a.text) && a.text.includes("Roast chicken"), `a running timer floats on the wall with its countdown and name (${a.text})`);
  check(a.x + a.w >= 1920 - 60 && a.y + a.h >= 1080 - 60 && a.x > a.railRight && a.h >= 48, `it starts at the bottom right, right of the rail, ${a.h} px tall (${a.x},${a.y} ${a.w}x${a.h})`);

  // A touch drag moves it with the finger; nothing opens and the week does not turn.
  const from = centre(a);
  await touchDrag(from, { x: from.x - 900, y: from.y - 600 });
  const b = await look();
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, "timer-float-dragged.png") });
  check(Math.abs(b.x - (a.x - 900)) <= 3 && Math.abs(b.y - (a.y - 600)) <= 3, `a touch drag moves it with the finger (${a.x},${a.y} to ${b.x},${b.y})`);
  check(b.sheet === "" && b.week === a.week, `the drag opens nothing and does not turn the week (sheet "${b.sheet}")`);

  // A mouse drag (Pi Connect) too.
  const c0 = centre(b);
  await p.mouse.move(c0.x, c0.y);
  await p.mouse.down();
  for (let i = 1; i <= 10; i++) await p.mouse.move(c0.x + 30 * i, c0.y + 20 * i);
  await p.mouse.up();
  await wait(600);
  const c = await look();
  check(Math.abs(c.x - (b.x + 300)) <= 3 && Math.abs(c.y - (b.y + 200)) <= 3 && c.sheet === "", `a mouse drag moves it too and opens nothing (${b.x},${b.y} to ${c.x},${c.y})`);

  // It cannot go under the rail or off the screen.
  await touchDrag(centre(c), { x: 5, y: 5 });
  const d = await look();
  check(d.x > d.railRight && d.y >= 0, `dragged to the top left corner it stops right of the rail and on screen (${d.x},${d.y}, rail ends ${d.railRight})`);
  await touchDrag(centre(d), { x: 1919, y: 1079 });
  const e = await look();
  check(e.x + e.w <= 1920 && e.y + e.h <= 1080, `dragged to the bottom right corner it stays on screen (${e.x + e.w},${e.y + e.h})`);
  await touchDrag(centre(e), { x: 1100, y: 300 });
  const put = await look();

  // Another screen, then a reload: it stays where it was put.
  await p.click('#rail button[data-view="weather"]');
  await wait(800);
  const w = await look();
  check(w.shown && Math.abs(w.x - put.x) <= 2 && Math.abs(w.y - put.y) <= 2, `on Weather it floats in the same place (${w.x},${w.y})`);
  await p.reload({ waitUntil: "networkidle" });
  await wake();
  const r = await look();
  check(r.shown && Math.abs(r.x - put.x) <= 3 && Math.abs(r.y - put.y) <= 3, `after a reload it is where it was put (${put.x},${put.y} then ${r.x},${r.y})`);

  // A tap (no drag) opens the Timers sheet; the floater hides under it; Close brings it back in its place.
  const rc = centre(r);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: rc.x, y: rc.y }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await wait(700);
  const t = await look();
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, "timer-float-tapped.png") });
  check(t.sheet.includes("Timers") && !t.shown, `a tap opens the Timers sheet and the floater hides (${t.sheet})`);
  await p.click('[data-timer="close"]');
  await wait(800);
  const back = await look();
  check(back.shown && Math.abs(back.x - put.x) <= 3 && Math.abs(back.y - put.y) <= 3, `Close: it is back where it was (${back.x},${back.y})`);

  // Over another sheet it stays on top: the card itself is what a finger at its middle touches.
  await p.click('#rail button[data-view="calendar"]');
  await wait(600);
  await p.click("#addbtn");
  await wait(700);
  const over = await look();
  const onTop = await p.evaluate(() => {
    const f = document.getElementById("timerfloat");
    const r = f.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return Boolean(hit && f.contains(hit));
  });
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, "timer-float-over-sheet.png") });
  check(over.sheet.includes("Add event") && over.shown && onTop, `over the Add event sheet the timer is on top, not covered (sheet "${over.sheet.slice(0, 12)}", on top ${onTop})`);
  const oc = centre(over);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: oc.x, y: oc.y }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await wait(700);
  const tapped = await look();
  check(tapped.sheet.includes("Add event") && !tapped.sheet.includes("Timers") && tapped.shown, `a tap on it there keeps the sheet open and opens nothing (sheet "${tapped.sheet.slice(0, 12)}")`);
  await p.click('[data-add="cancel"]');
  await wait(600);

  // A recipe open in the viewer window: the Close bar carries the countdown, clear of Close, and it ticks.
  viewerOpen = true;
  await p.reload({ waitUntil: "networkidle" });
  await wake();
  const bar = () => p.evaluate(() => {
    const b = document.getElementById("viewerbar");
    const s = b.querySelector(".viewer-timer");
    const c = b.querySelector("[data-viewer=close]");
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
    return { up: !b.hidden, text: s && !s.hidden ? s.textContent : "", slot: box(s), close: box(c), bar: box(b) };
  });
  const v1 = await bar();
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, "timer-viewer-bar.png") });
  const clear = v1.slot && v1.close && v1.slot.r <= v1.close.l && v1.slot.t >= v1.bar.t && v1.slot.b <= v1.bar.b && v1.close.r <= 1920;
  check(v1.up && /\d+:\d\d/.test(v1.text) && v1.text.includes("Roast chicken"), `with a recipe open the Close bar shows the countdown and name (${v1.text})`);
  check(Boolean(clear), `it sits inside the bar, left of Close, and Close stays on screen (${JSON.stringify(v1.slot)} / ${JSON.stringify(v1.close)})`);
  await wait(2100);
  const v2 = await bar();
  check(v2.text !== v1.text && v2.text.includes("Roast chicken"), `it ticks (${v1.text} then ${v2.text})`);

  // A tap on it: the page is held behind the wall, the Timers sheet opens and stays; Close asks for the page back.
  await p.click("#viewerbar .viewer-timer");
  await wait(1500);
  const opened = await look();
  const barUp = await p.evaluate(() => !document.getElementById("viewerbar").hidden);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, "timer-viewer-tapped.png") });
  check(viewerCalls.join(" ") === "/viewer/away?for=timer", `a tap on the bar's countdown asks the service to hold the page (${viewerCalls.join(" ")})`);
  check(opened.sheet.includes("Timers") && !barUp, `the Timers sheet opens on the wall and stays open; the bar is gone (sheet "${opened.sheet.slice(0, 12)}", bar ${barUp})`);
  await p.click('[data-timer="close"]');
  await wait(1000);
  const v3 = await bar();
  check(viewerCalls.join(" ") === "/viewer/away?for=timer /viewer/show" && v3.up && v3.text.includes("Roast chicken"), `Close brings the page back, bar and countdown with it (${viewerCalls.join(" ")})`);
  await ctx.close();
} finally {
  if (browser) await browser.close();
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failures.length ? `timer-float-wiring: ${failures.length} failed` : "timer-float-wiring: all checks hold");
process.exit(failures.length ? 1 : 0);
