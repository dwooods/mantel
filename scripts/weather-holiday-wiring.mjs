#!/usr/bin/env node
// Holiday touches on the Weather screen (David, 2026-12-03): on the real server and page in Chrome at 1920x1080,
// with /api/* answered by fixtures and the clock fixed. Checks, at Small, Medium and Large:
//   - in a holiday's season every sun and moon icon on the screen carries that holiday's touch and no cloud,
//     rain or snow icon does, and outside any
//     season none does; with Settings > Holiday themes off, none does;
//   - on the holiday itself (all eight) the wide scene shows, names that holiday, has room to be seen at Small and
//     Medium (at Large there is none, so it is not seen), and covers no card; on any other day there is no scene;
//   - the detail tiles still fit (nothing cut) with the scene there;
//   - the header leaves its weather out on Weather (the now card says it) and shows it again on Calendar.
// Exit 0 only if every check holds. Pass a folder to also save screenshots.
//
// Not part of `npm test` (it needs Chrome and a build). Run after changing the Weather screen or the holiday art:
//   npm run build && npm i --no-save puppeteer-core && node scripts/weather-holiday-wiring.mjs [shot-folder]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("weather-holiday-wiring: needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome at /usr/bin/google-chrome");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const PORT = 8800 + Math.floor(Math.random() * 9);
const TZ = "America/Los_Angeles";
const addDays = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const KINDS = ["drizzle", "clear", "cloudy", "cloudy", "clear", "partly", "clear"];
const HOUR_KINDS = ["cloudy", "rain", "drizzle", "cloudy", "clear", "clear", "night", "nightPartly"];

// Placeholder events only (no family names).
function fixtures(today, extra = 0) {
  const days = KINDS.map((kind, i) => ({ date: addDays(today, i), kind, highF: 57 + (i % 4), lowF: 43 + (i % 3), rainPct: i === 0 ? 98 : 0, sunrise: "07:07", sunset: "16:49", uvMax: 3, windMaxMph: 3, feelsHighF: 53, feelsLowF: 42 }));
  const hours = days.flatMap((d, di) => Array.from({ length: 24 }, (_v, h) => ({ time: `${d.date}T${String(h).padStart(2, "0")}:00`, kind: di === 0 ? HOUR_KINDS[Math.min(7, Math.max(0, Math.floor((h - 9) / 1.5)))] : d.kind, tempF: 45 + (h > 6 && h < 16 ? h - 6 : 4), rainPct: di === 0 && h < 13 ? 85 - h : di === 0 && (h === 13 || h === 15) ? 20 : 0, humidity: 70 })));
  const weather = { tempF: 53, highF: 57, lowF: 45, kind: "drizzle", feelsF: 52, humidity: 80, windMph: 3, windDeg: 135, aqi: 62, tz: TZ, days, hours, alerts: [] };
  const ev = (id, title, date, h1, h2) => ({ id, title, start: `${date}T${h1}:00-08:00`, end: `${date}T${h2}:00-08:00`, allDay: false, tags: [] });
  const week = {
    today, timezone: TZ,
    events: { status: "ok", items: [ev("a", "Test event one", today, "14:30", "15:30"), ev("b", "Practice", today, "18:30", "20:00"), ev("c", "Budget review", addDays(today, 1), "09:00", "10:00"),
      ev("d", "Lunch with a friend", addDays(today, 1), "14:00", "15:00"), ev("e", "Home game", addDays(today, 1), "17:30", "19:00"), ev("f", "Swim meet", addDays(today, 2), "10:00", "12:00"), ev("g", "Movie night", addDays(today, 3), "19:00", "21:00"),
      ...Array.from({ length: extra }, (_v, k) => ev("x" + k, "Extra event " + k, addDays(today, 1 + (k % 3)), "18:00", "19:00"))] },
    meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [] }, labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" },
  };
  return { weather, week };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-wxhol-"));
fs.mkdirSync(path.join(tmp, "media"));
const settingsFile = path.join(tmp, "settings.json");
let server = null;
let serverSettings = null;
async function startServer(textSize, themes = true) {
  if (server) { server.kill(); await new Promise((r) => server.once("exit", r)); }
  fs.writeFileSync(settingsFile, JSON.stringify({ textSize, themes, calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" }, sleep: { enabled: false, from: 1260, to: 390 } }));
  server = spawn(process.execPath, ["dist/server.js"], { cwd: repo, env: { ...process.env, SCREENSAVER_PORT: String(PORT), SCREENSAVER_MEDIA_DIR: path.join(tmp, "media"), MANTEL_SETTINGS_FILE: settingsFile }, stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/media`); if (r.ok) { serverSettings = (await r.json()).settings; return; } } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
}

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.argv[2] || null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const browser = await puppeteer.launch({ executablePath: CHROME, args: ["--no-sandbox", "--no-proxy-server"] });
async function weatherOn(today, hhmm = "09:29", extra = 0) {
  const { weather, week } = fixtures(today, extra);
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
    if (u.pathname === "/api/week" || u.pathname === "/api/week/at") return json({ state: "ok", fetchedAt: new Date().toISOString(), data: week });
    if (u.pathname === "/api/weather") return json({ weather });
    if (u.pathname === "/api/calendars") return json({ ok: true, picker: false, choices: [] });
    if (u.pathname === "/api/media") return json({ items: [], settings: serverSettings });
    r.continue();
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle0" });
  await p.keyboard.press("Shift"); // a key wakes the panel (the rail's middle now holds Timer)
  await wait(1200);
  await p.click('#rail button[data-view="weather"]');
  await wait(1200);
  return p;
}
const look = (p) => p.evaluate(() => {
  const icons = [...document.querySelectorAll("#pview .weather svg.wx")];
  const box = (e) => e.getBoundingClientRect();
  const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
  const scene = document.querySelector("#pview .wx-scene");
  const sb = scene ? box(scene) : null;
  const cards = [...document.querySelectorAll("#pview .weather section")];
  const tiles = document.querySelector("#pview .wx-tiles");
  return {
    icons: icons.length,
    touched: icons.filter((s) => s.querySelector(".wx-holiday")).length,
    // Only a sun or a moon is dressed (David, 2026-12-03); these are their screen-reader words.
    sky: icons.filter((s) => /^(Sunny|Clear|Partly cloudy)/.test(s.getAttribute("aria-label") || "")).length,
    wrong: icons.filter((s) => !!s.querySelector(".wx-holiday") !== /^(Sunny|Clear|Partly cloudy)/.test(s.getAttribute("aria-label") || "")).length,
    scene: scene ? scene.dataset.scene : null,
    sceneSize: sb ? [Math.round(sb.width), Math.round(sb.height)] : null,
    sceneOver: sb ? cards.filter((c) => over(sb, box(c))).map((c) => c.className) : [],
    tilesCut: tiles ? tiles.scrollHeight > tiles.clientHeight + 1 || box(tiles).bottom > box(document.getElementById("pview")).bottom + 1 : true,
    // The week's events left Weather (David, 2026-12-03): the calendar already shows the weather on each event.
    weekList: !!document.querySelector("#pview .wx-events, #pview .wx-ev") || /Your week in the weather/.test(document.getElementById("pview").textContent),
    pageOverflow: document.getElementById("pview").scrollHeight > document.getElementById("pview").clientHeight + 1,
    // Nothing in the hourly card (hours, temperatures, rain bars) runs out of the card onto the day cards (David's
    // wall, 2026-12-03 1:26 PM: an afternoon with "Tomorrow" over the last hour and a full events list).
    hoursOut: (() => { const c = document.querySelector("#pview .wx-hours"); if (!c) return true; const b = box(c).bottom; return [...c.querySelectorAll("*")].some((e) => { const r = box(e); return r.height > 0 && r.bottom > b + 1; }); })(),
  };
});

const HOLIDAYS = { christmas: "2026-12-25", newyear: "2027-01-01", valentines: "2027-02-14", stpatricks: "2027-03-17", easter: "2027-03-28", july4: "2027-07-04", thanksgiving: "2027-11-25", halloween: "2027-10-31" };
for (const size of ["small", "medium", "large"]) {
  await startServer(size);
  for (const [key, day] of Object.entries(HOLIDAYS)) {
    const p = await weatherOn(day);
    const s = await look(p);
    if (SHOTS && (size === "medium" || key === "christmas")) await p.screenshot({ path: path.join(SHOTS, `${size}-${key}-day.png`) });
    await p.close();
    check(s.sky > 3 && s.touched === s.sky && s.wrong === 0, `${size} ${day}: every sun and moon has the ${key} touch and no cloud does (${s.touched} of ${s.sky}, ${s.wrong} wrong)`);
    check(s.scene === key, `${size} ${day}: the ${key} scene shows (${s.scene})`);
    check(!!s.sceneSize && s.sceneSize[0] > 250 && s.sceneSize[1] > 50, `${size} ${day}: the scene has room to be seen beside the tiles (${s.sceneSize})`);
    check(s.sceneOver.length === 0, `${size} ${day}: the scene covers no card (${s.sceneOver.join(", ") || "none"})`);
    check(!s.tilesCut && !s.pageOverflow && !s.hoursOut, `${size} ${day}: tiles and hours fit (tiles cut ${s.tilesCut}, page overflow ${s.pageOverflow}, hours out ${s.hoursOut})`);
  }
  for (const [day, key] of [["2026-12-03", "christmas"], ["2026-12-29", "newyear"], ["2027-10-20", "halloween"]]) {
    const p = await weatherOn(day);
    const s = await look(p);
    if (SHOTS && size === "medium") await p.screenshot({ path: path.join(SHOTS, `${size}-${key}-season-${day}.png`) });
    await p.close();
    check(s.sky > 3 && s.touched === s.sky && s.wrong === 0, `${size} ${day}: in the ${key} season every sun and moon has its touch and no cloud does (${s.touched} of ${s.sky}, ${s.wrong} wrong)`);
    check(s.scene === null, `${size} ${day}: no scene on an ordinary day (${s.scene})`);
  }
  {
    const p = await weatherOn("2027-05-10");
    const s = await look(p);
    // The header's weather is left out on Weather, where the "now" card says the same (David, 2026-12-03),
    // and comes back on Calendar; the date and time show on both.
    const head = () => p.evaluate(() => { const seen = (id) => { const e = document.getElementById(id); return !!e && e.getBoundingClientRect().width > 0 && e.textContent.trim() !== ""; }; return { wx: seen("pweather"), date: seen("pdate"), time: seen("ptime") }; });
    const onWeather = await head();
    await p.click('#rail button[data-view="calendar"]'); await wait(900);
    const onCalendar = await head();
    check(!onWeather.wx && onWeather.date && onWeather.time, `${size}: on Weather the header shows the date and time, not the weather (${JSON.stringify(onWeather)})`);
    check(onCalendar.wx && onCalendar.date && onCalendar.time, `${size}: on Calendar the header's weather is back (${JSON.stringify(onCalendar)})`);
    if (SHOTS && size === "medium") await p.screenshot({ path: path.join(SHOTS, `${size}-no-holiday.png`) });
    await p.close();
    check(s.icons > 10 && s.touched === 0 && s.scene === null, `${size} 2027-05-10: outside every season, plain icons and no scene (${s.touched}, ${s.scene})`);
    check(!s.weekList, `${size}: Weather has no list of the week's events (${s.weekList})`);
  }
}
// An afternoon (the hours run into tomorrow, so "Tomorrow" adds a line) with rain bars and a busy week.
for (const size of ["small", "medium", "large"]) {
  await startServer(size);
  const p = await weatherOn("2027-05-10", "13:26", 10);
  const s = await look(p);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${size}-afternoon-busy.png`) });
  await p.close();
  check(!s.hoursOut, `${size} afternoon, busy week: nothing runs out of the hourly card (${s.hoursOut})`);
  check(!s.tilesCut && !s.pageOverflow && !s.weekList, `${size} afternoon, busy week: tiles fit, no events list (tiles cut ${s.tilesCut}, page overflow ${s.pageOverflow}, list ${s.weekList})`);
}
await startServer("medium", false);
{
  const p = await weatherOn("2026-12-25");
  const s = await look(p);
  await p.close();
  check(s.icons > 10 && s.touched === 0 && s.scene === null, `themes off, 2026-12-25: plain icons and no scene (${s.touched}, ${s.scene})`);
}

await browser.close();
server.kill();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
