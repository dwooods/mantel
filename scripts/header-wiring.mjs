#!/usr/bin/env node
// Does the header's bar stay in one place, and does a busy today show what is still to come? Runs the real
// server (dist/server.js) and the real page in Chrome at 1920x1080, with /api/* answered by fixtures and the
// clock fixed, and measures (rubric tracker rows 3 and 4, 2026-12-01):
//   - the bar's arrows and label (the "step") have the same left edge and width on Calendar (Week and Month),
//     Meals and Photos, and, at Small and Medium, also while away from now with Today showing;
//     at Large, Today may push the bar left (there is no room to keep its place), but the screens still agree;
//   - + Add is in the same place everywhere; the header never overflows; the bar's label is never cut
//     (at Large with Today showing, a month's name shortens to "Jan 2027" instead; row 20);
//   - today's list fits its cell, and when anything still to come is hidden, nothing already over is shown;
//     every timed event of today is either shown or counted in the note.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs Chrome and a build). Run after changing the header or the week grid:
//   npm run build && npm i --no-save puppeteer-core && node scripts/header-wiring.mjs [shot-folder]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("header-wiring: needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome at /usr/bin/google-chrome");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const PORT = 8790 + Math.floor(Math.random() * 9);
const TODAY = "2026-12-01";
const addDays = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);

// Placeholder people and events: a busy today (seven timed events), a light rest of the week.
const P = [["Avery", "#3b82f6"], ["Blake", "#ef4444"], ["Casey", "#10b981"], ["Drew", "#f59e0b"]];
const ev = (id, title, date, h1, h2, who) => ({ id, title, start: `${date}T${h1}:00-08:00`, end: `${date}T${h2}:00-08:00`, allDay: false, tags: [{ label: P[who][0], color: P[who][1] }] });
const TODAY_EVENTS = [
  ev("a", "Swim practice", TODAY, "06:30", "07:30", 0), ev("b", "Dentist", TODAY, "09:00", "10:00", 1),
  ev("c", "Team standup call", TODAY, "11:00", "11:30", 2), ev("d", "Piano lesson", TODAY, "15:30", "16:15", 3),
  ev("e", "Soccer practice", TODAY, "17:00", "18:30", 0), ev("f", "Parent teacher night", TODAY, "18:30", "19:30", 1),
  ev("g", "Book club", TODAY, "19:30", "21:00", 2),
];
const week = {
  today: TODAY, timezone: "America/Los_Angeles",
  events: { status: "ok", items: [...TODAY_EVENTS, ev("h", "Gym", addDays(TODAY, 1), "07:00", "08:00", 1), ev("i", "Science fair", addDays(TODAY, 2), "16:00", "17:00", 3),
    // A full Next week box, so the holiday scene in its corner has cards under it (rubric tracker row 10).
    ...Array.from({ length: 10 }, (_v, k) => ev("n" + k, "Next thing " + k, addDays(TODAY, 5 + (k % 7)), "09:00", "10:00", k % 4))] },
  meals: { status: "ok", items: Array.from({ length: 14 }, (_v, i) => ({ id: "m" + i, title: "Pasta", dates: [addDays("2026-11-29", i)], category: "Dinner", people: [] })) },
  profiles: { status: "ok", items: P.map(([name, color], i) => ({ id: "p" + i, name, color })) },
  labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" },
};
const weather = { tempF: 58, highF: 62, lowF: 45, kind: "partly", tz: "America/Los_Angeles", days: Array.from({ length: 7 }, (_v, i) => ({ date: addDays(TODAY, i), kind: "clear", highF: 100 + i, lowF: 44 })) };
const media = { items: Array.from({ length: 45 }, (_v, i) => ({ id: `f${String(i).padStart(15, "0")}`, type: "image", url: `/media/f${i}`, thumb: `/thumb/f${i}`, source: "upload", at: Date.parse(`${addDays(TODAY, -Math.floor(i / 3))}T10:00:00-08:00`) })) };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-header-"));
fs.mkdirSync(path.join(tmp, "media"));
const settingsFile = path.join(tmp, "settings.json");
let server = null;
async function startServer(textSize) {
  if (server) { server.kill(); await new Promise((r) => server.once("exit", r)); }
  fs.writeFileSync(settingsFile, JSON.stringify({ textSize, calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" }, sleep: { enabled: false, from: 1260, to: 390 }, calendarMeals: { dinner: true } }));
  server = spawn(process.execPath, ["dist/server.js"], { cwd: repo, env: { ...process.env, SCREENSAVER_PORT: String(PORT), SCREENSAVER_MEDIA_DIR: path.join(tmp, "media"), MANTEL_SETTINGS_FILE: settingsFile }, stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/settings`)).ok) return; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
}

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.argv[2] || null;
const shot = (p, name) => (SHOTS ? p.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : null);

const browser = await puppeteer.launch({ executablePath: CHROME, args: ["--no-sandbox", "--no-proxy-server"] });
async function open(hhmm) {
  const p = await browser.newPage();
  await p.setViewport({ width: 1920, height: 1080 });
  await p.emulateTimezone("America/Los_Angeles");
  await p.evaluateOnNewDocument((now) => {
    const Real = Date; const delta = now - Real.now();
    globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.now() + delta); } static now() { return Real.now() + delta; } };
  }, Date.parse(`${TODAY}T${hhmm}:00-08:00`));
  await p.setRequestInterception(true);
  p.on("request", (r) => {
    const u = new URL(r.url());
    const json = (body) => r.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (u.pathname === "/api/week" || u.pathname === "/api/week/at") return json({ state: "ok", fetchedAt: new Date().toISOString(), data: week });
    if (u.pathname === "/api/weather") return json({ weather });
    if (u.pathname === "/api/calendars") return json({ ok: true, picker: false, choices: [] });
    if (u.pathname === "/api/upload/info") return json({ on: true, url: "http://example.local:8789/", name: "example.local", qr: "", wifi: null });
    if (u.pathname === "/api/media") return json(media);
    if (u.pathname.startsWith("/media/") || u.pathname.startsWith("/thumb/")) return r.respond({ status: 200, contentType: "image/png", body: PNG });
    r.continue();
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle0" });
  await p.mouse.click(78, 470); // the empty rail wakes the panel
  await wait(1200);
  return p;
}
const header = (p) => p.evaluate(() => {
  const r = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.width)]; };
  const step = document.querySelector("#pweek .week-step");
  const label = document.querySelector("#pweek .week-range");
  const head = document.getElementById("phead");
  return {
    step: step ? r(step) : null, add: r(document.getElementById("addbtn")),
    cut: label ? label.scrollWidth > label.clientWidth + 1 : false, label: label ? label.textContent : "",
    // Nothing in the header overlaps the next thing (Today must not run under + Add).
    over: head.scrollWidth > head.clientWidth + 1 || [...head.querySelectorAll("#pviews .seg, #pweek .week-step, #pweek .btn, #addbtn")].filter((e) => !e.hidden)
      .map((e) => e.getBoundingClientRect()).some((b, i, all) => i > 0 && b.left < all[i - 1].right - 1),
    today: !!document.querySelector('#pweek [data-week="today"], #pweek [data-month="today"]'),
    // A holiday scene that shows never covers a card, a bar or a day's number (rubric tracker row 10).
    themeOver: ["ptheme-left", "ptheme-right"].map((id) => document.getElementById(id))
      .filter((s) => getComputedStyle(s).display !== "none" && getComputedStyle(s).visibility !== "hidden")
      .flatMap((s) => { const a = s.getBoundingClientRect(); return [...document.querySelectorAll("#pview .evs li, #pview .mlist li, #pview .mbar, #pview .mnum-n, #pview .meals-line, #pview .meal-list li")]
        .filter((e) => { const b = e.getBoundingClientRect(); return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2; })
        .map((e) => `${s.id} over "${e.textContent.trim().slice(0, 20)}"`); }),
    themeShown: ["ptheme-left", "ptheme-right"].filter((id) => { const s = document.getElementById(id); return getComputedStyle(s).display !== "none" && getComputedStyle(s).visibility !== "hidden"; }).length,
  };
});
const tap = async (p, sel) => { await p.click(sel); await wait(900); };

for (const size of ["small", "medium", "large"]) {
  await startServer(size);
  const p = await open("08:00");
  const seen = {};
  await tap(p, '#rail button[data-view="calendar"]'); seen.week = await header(p); await shot(p, `${size}-week`);
  await tap(p, '#rail button[data-view="meals"]'); seen.meals = await header(p);
  await tap(p, '#rail button[data-view="photos"]'); seen.photos = await header(p);
  await tap(p, '#rail button[data-view="calendar"]'); await tap(p, '[data-cal-view="month"]'); await wait(600); seen.month = await header(p);
  await tap(p, '[data-month="1"]'); await wait(600); seen.monthAway = await header(p);
  await tap(p, '[data-cal-view="week"]'); await tap(p, '[data-week="1"]'); seen.weekAway = await header(p); await shot(p, `${size}-week-away`);
  await tap(p, '[data-week="1"]'); seen.weekAway2 = await header(p); // "Dec 13 – 19"
  await p.close();
  const now = ["week", "meals", "photos", "month"];
  const away = ["monthAway", "weekAway", "weekAway2"];
  check(away.every((k) => seen[k].today), `${size}: Today shows while away (${away.filter((k) => !seen[k].today).join(", ") || "all"})`);
  check(Object.values(seen).every((s) => s.step), `${size}: every screen has the bar`);
  const same = (keys) => keys.every((k) => JSON.stringify(seen[k].step) === JSON.stringify(seen[keys[0]].step));
  check(same(now), `${size}: the bar is in one place on Week, Meals, Photos and Month (${now.map((k) => `${k} ${seen[k].step}`).join("; ")})`);
  if (size !== "large") check(same([...now, ...away]), `${size}: and stays there with Today showing (${away.map((k) => `${k} ${seen[k].step}`).join("; ")})`);
  check(Object.values(seen).every((s) => JSON.stringify(s.add) === JSON.stringify(seen.week.add)), `${size}: + Add in one place`);
  check(Object.values(seen).every((s) => !s.over), `${size}: the header never overflows or overlaps (${Object.keys(seen).filter((k) => seen[k].over).join(", ") || "none"})`);
  // No label is ever cut (rubric tracker row 20): at Large with Today showing a month's name may shorten to
  // "Jan 2027", never "Januar…"; elsewhere it stays in full.
  const labelled = [...now, ...away];
  check(labelled.every((k) => !seen[k].cut), `${size}: no cut label (${labelled.filter((k) => seen[k].cut).map((k) => seen[k].label).join(", ") || "none"})`);
  check(seen.monthAway.label === "January 2027" || (size === "large" && seen.monthAway.label === "Jan 2027"), `${size}: the month away reads in full, or short only at Large ("${seen.monthAway.label}")`);
  check(Object.values(seen).every((s) => s.themeOver.length === 0), `${size}: no holiday scene covers a card (${Object.values(seen).flatMap((s) => s.themeOver).join("; ") || "none"})`);
  check(seen.month.themeShown === 2, `${size}: Month still shows both scenes (${seen.month.themeShown})`);
  check(seen.month.label === "December 2026", `${size}: this month reads in full ("${seen.month.label}")`);
}

await startServer("medium");
for (const hhmm of ["07:00", "08:00", "12:00", "16:00", "18:45", "20:00"]) {
  const p = await open(hhmm);
  await shot(p, `today-${hhmm.replace(":", "")}`);
  const t = await p.evaluate(() => {
    const list = document.querySelector(".day-today .evs");
    const cards = [...list.querySelectorAll(".ev")];
    const note = list.querySelector(".ev-more");
    const n = (re) => { const m = note && re.exec(note.textContent); return m ? Number(m[1]) : 0; };
    return {
      fits: list.scrollHeight <= list.clientHeight + 1, shown: cards.length, over: cards.filter((c) => c.dataset.over === "1").length,
      earlier: n(/\+(\d+) earlier/), more: n(/\+(\d+) more/), note: note ? note.textContent : "", top: !!note && list.firstElementChild === note,
      titles: cards.map((c) => c.querySelector(".ev-title").textContent),
    };
  });
  await p.close();
  console.log(`     ${hhmm}: ${t.top ? `[${t.note}] ` : ""}${t.titles.join(", ")}${t.note && !t.top ? ` [${t.note}]` : ""}`);
  check(t.fits, `${hhmm}: today's list fits its cell`);
  check(t.shown + t.earlier + t.more === TODAY_EVENTS.length, `${hhmm}: every event is shown or counted (${t.shown} + ${t.earlier} + ${t.more})`);
  check(!(t.more > 0 && t.over > 0), `${hhmm}: nothing over is shown while something to come is hidden`);
  check(!t.note || t.top === (t.more === 0), `${hhmm}: the note is at the top only when it counts only earlier events`);
}
await browser.close();
server.kill();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures.length ? `\nheader-wiring: ${failures.length} failed` : "\nheader-wiring: all checks hold");
process.exit(failures.length ? 1 : 0);
