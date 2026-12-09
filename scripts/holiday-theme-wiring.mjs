#!/usr/bin/env node
// Holiday corner art on every themed screen (David, 2026-12-08: "I always want the tree ... on the right bottom",
// and House and Photos themed too). On the real server and page in Chrome at 1920x1080, with /api/* answered by
// fixtures (placeholder names only) and the clock fixed in the Christmas season. Checks, at Small, Medium and Large,
// on Calendar Week (a quiet week and a full one), Calendar Month, Meals, Photos, House and Apps:
//   - the theme is on (tint, border) and the bottom-right scene is shown (not hidden for the draw);
//   - the scene covers no event, meal, "+N more", day number, button, tile or card;
//   - outside any holiday season there is no scene, and with Settings > Holiday themes off there is none.
// Exit 0 only if every check holds. Pass a folder to also save screenshots.
//
// Not part of `npm test` (it needs Chrome and a build). Run after changing the theme or a screen's bottom-right:
//   npm run build && npm i --no-save puppeteer-core && node scripts/holiday-theme-wiring.mjs [shot-folder]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("holiday-theme-wiring: needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome at /usr/bin/google-chrome");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const PORT = 8800 + Math.floor(Math.random() * 9);
const TZ = "America/Los_Angeles";
const addDays = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const SHOTS = process.argv[2] || null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };

// The week containing `today` (Sunday start) plus the next; `busy` fills every day and next week.
function week(today, busy) {
  const dow = new Date(Date.parse(today + "T12:00:00Z")).getUTCDay();
  const sun = addDays(today, -dow);
  const ev = (id, title, date, h1, h2, who = []) => ({ id, title, start: `${date}T${h1}:00-08:00`, end: `${date}T${h2}:00-08:00`, allDay: false, tags: [], profiles: who });
  const items = [];
  const n = busy ? 4 : 1;
  for (let d = 0; d < 7; d++) for (let k = 0; k < n; k++) items.push(ev(`w${d}-${k}`, ["Practice", "Team meeting at the library", "Dentist", "Piano lesson"][k], addDays(sun, d), `${10 + k * 2}:00`, `${11 + k * 2}:00`));
  // Month's last cell (2027-01-02 for December 2026), where the corner scene sits: full on a busy day.
  if (busy) for (let k = 0; k < 4; k++) items.push(ev(`c${k}`, "Corner day event " + k, "2027-01-02", `${9 + k}:00`, `${10 + k}:00`));
  const nw = busy ? 12 : 3;
  for (let k = 0; k < nw; k++) items.push(ev(`n${k}`, ["Half day", "Out early", "Game vs the other school", "Reminder"][k % 4], addDays(sun, 7 + (k % 7)), "09:00", "10:00"));
  const meals = Array.from({ length: 42 }, (_v, d) => ({ id: "m" + d, title: ["Chicken soup", "Tacos", "Pasta bake", "Stir fry", "Pizza night", "Curry", "Turkey meatballs and gingerbread"][d % 7], dates: [addDays(sun, d - 14)], category: "Dinner", people: [] }));
  return { today, timezone: TZ, events: { status: "ok", items }, meals: { status: "ok", items: meals }, profiles: { status: "ok", items: [] }, labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" } };
}
const K = (n) => String(n).repeat(16).slice(0, 16);
const thermo = (key, label, over = {}) => ({ key, label, online: true, scale: "F", ambient: 69, humidity: 41, mode: "heat", modes: ["heat", "cool", "heatcool", "off"], eco: false, canEco: true, ecoHeat: 62, ecoCool: 81, fan: true, fanUntil: null, hvac: "heating", heat: 68, cool: null, min: 50, max: 90, step: 1, ...over });
const light = (key, label, over = {}) => ({ key, label, online: true, on: false, canSwitch: true, kind: "light", ...over });
const control = { ok: true, data: {
  nest: { state: "ok", thermostats: [thermo(K(1), "Upstairs"), thermo(K(2), "Downstairs family room", { mode: "heatcool", heat: 66, cool: 76, hvac: "off" })] },
  lights: { state: "ok", renewBy: null, renewSoon: false, devices: [light(K(3), "Outdoor lights"), light(K(4), "Side light", { on: true }), light(K(5), "Porch plug", { kind: "plug" }), light(K(6), "Garden plug", { kind: "plug" })] },
} };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-holtheme-"));
const media = path.join(tmp, "media");
fs.mkdirSync(media);
// A plain 1x1 PNG, copied enough times to fill Photos' pages.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(media, `p${String(i).padStart(2, "0")}.png`), PNG);
const settingsFile = path.join(tmp, "settings.json");
let server = null;
async function startServer(textSize, themes = true, view = "week") {
  if (server) { server.kill(); await new Promise((r) => server.once("exit", r)); }
  fs.writeFileSync(settingsFile, JSON.stringify({ textSize, themes, calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view }, sleep: { enabled: false, from: 1260, to: 390 } }));
  server = spawn(process.execPath, ["dist/server.js"], { cwd: repo, env: { ...process.env, SCREENSAVER_PORT: String(PORT), SCREENSAVER_MEDIA_DIR: media, MANTEL_SETTINGS_FILE: settingsFile }, stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/media`); if (r.ok) return; } catch { /* not yet */ }
    await wait(100);
  }
  throw new Error("server did not start");
}

const browser = await puppeteer.launch({ executablePath: CHROME, args: ["--no-sandbox", "--no-proxy-server"] });
async function open(today, busy, screen, hhmm = "19:36") {
  const data = week(today, busy);
  const p = await browser.newPage();
  await p.setViewport({ width: 1920, height: 1080 });
  await p.emulateTimezone(TZ);
  await p.evaluateOnNewDocument((now) => {
    const Real = Date; const delta = now - Real.now();
    globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.now() + delta); } static now() { return Real.now() + delta; } };
  }, Date.parse(`${today}T${hhmm}:00-08:00`));
  await p.setRequestInterception(true);
  p.on("request", (r) => {
    const u = new URL(r.url());
    const json = (body) => r.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (u.pathname === "/api/week" || u.pathname === "/api/week/at") return json({ state: "ok", fetchedAt: new Date().toISOString(), data });
    if (u.pathname === "/api/calendars") return json({ ok: true, picker: false, choices: [] });
    if (u.pathname === "/api/control") return json(control);
    r.continue();
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle0" });
  await p.keyboard.press("Shift");
  await wait(1000);
  const target = screen === "month" || screen === "week" ? "calendar" : screen;
  await p.click(`#rail button[data-view="${target}"]`);
  await wait(800);
  if (screen === "month" || screen === "week") {
    const chip = await p.$(`#pviews [data-cal-view="${screen}"], #pviews button[data-view-mode="${screen}"]`);
    if (chip) { await chip.click(); await wait(800); }
    else await p.evaluate((want) => { for (const b of document.querySelectorAll("#pviews button")) if (b.textContent.trim().toLowerCase() === want) b.click(); }, screen);
    await wait(800);
  }
  return p;
}

// What the bottom-right scene sits on: every visible element inside the screen that is content (text, a control,
// a card's own background), not the screen's own containers.
const look = (p) => p.evaluate(() => {
  const panel = document.getElementById("panel");
  const s = document.getElementById("ptheme-right");
  const box = (e) => e.getBoundingClientRect();
  const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
  const shown = !!s && getComputedStyle(s).display !== "none" && getComputedStyle(s).visibility !== "hidden" && box(s).width > 0;
  const a = shown ? box(s) : null;
  const hits = [];
  if (a) {
    // Content: leaves with text, images, buttons and anything with its own background or border.
    for (const e of document.querySelectorAll("#pview *, #pbanner *, #phead *")) {
      const r = box(e);
      if (!r.width || !r.height || !over(a, r)) continue;
      const cs = getComputedStyle(e);
      if (cs.visibility === "hidden") continue;
      const textLeaf = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      const solid = (cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent") || parseFloat(cs.borderTopWidth) > 0 || cs.backgroundImage !== "none";
      // A calendar day's own cell (Week's day card, Month's grid and cells) may hold the scene in its empty space, as
      // Month always has (rubric tracker row 10); what is in the cell may not be covered.
      if (e.matches(".week, .day, .month, .mweek, .mday, .evs, .mlist")) continue;
      const media = /^(IMG|SVG|BUTTON|INPUT|VIDEO|CANVAS)$/i.test(e.tagName);
      if (!textLeaf && !solid && !media) continue;
      // A text leaf counts by its text's own box, not its block's full width.
      let rr = r;
      if (textLeaf && !solid && !media) { const range = document.createRange(); range.selectNodeContents(e); rr = range.getBoundingClientRect(); if (!over(a, rr)) continue; }
      hits.push(`${e.tagName.toLowerCase()}.${[...e.classList].join(".")}${textLeaf ? ` "${e.textContent.trim().slice(0, 24)}"` : ""}`);
    }
  }
  return { theme: panel.dataset.theme || null, shown, size: a ? [Math.round(a.width), Math.round(a.height), Math.round(a.left), Math.round(a.top)] : null, hits: hits.slice(0, 6), nHits: hits.length };
});

const XMAS = "2026-12-08";
const SCREENS = ["week", "month", "meals", "photos", "house", "apps"];
for (const size of ["small", "medium", "large"]) {
  await startServer(size);
  for (const screen of SCREENS) {
    for (const busy of screen === "week" || screen === "month" ? [false, true] : [true]) {
      const p = await open(XMAS, busy, screen);
      const s = await look(p);
      const tag = `${size} ${screen}${busy ? " busy" : " quiet"}`;
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${size}-${screen}-${busy ? "busy" : "quiet"}.png`) });
      await p.close();
      check(s.theme === "christmas", `${tag}: the Christmas theme is on (${s.theme})`);
      check(s.shown, `${tag}: the bottom-right scene shows (${s.size})`);
      check(s.nHits === 0, `${tag}: the scene covers nothing (${s.hits.join(", ") || "none"})`);
    }
  }
}
// Off season and switched off: no scene anywhere.
await startServer("medium");
for (const screen of ["week", "house", "photos"]) {
  const p = await open("2027-01-20", true, screen);
  const s = await look(p);
  await p.close();
  check(!s.theme && !s.shown, `medium ${screen} 2027-01-20 (no holiday): no theme, no scene (${s.theme}, ${s.shown})`);
}
await startServer("medium", false);
for (const screen of ["week", "house", "photos"]) {
  const p = await open(XMAS, true, screen);
  const s = await look(p);
  await p.close();
  check(!s.theme && !s.shown, `medium ${screen} themes off: no theme, no scene (${s.theme}, ${s.shown})`);
}

await browser.close();
server.kill();
console.log(failures.length ? `\n${failures.length} failed` : "\nall ok");
process.exit(failures.length ? 1 : 0);
