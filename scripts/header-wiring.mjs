#!/usr/bin/env node
// Does the header's bar stay in one place, and does a busy today show what is still to come? Runs the real
// server (dist/server.js) and the real page in Chrome at 1920x1080, with /api/* answered by fixtures and the
// clock fixed, and measures (rubric tracker rows 3 and 4, 2026-12-01):
//   - the bar's arrows and label (the "step") have the same left edge and width on Calendar (Week and Month),
//     Meals and Photos, and, at Small and Medium, also while away from now with Today showing;
//     at Large, Today may push the bar left (there is no room to keep its place), but the screens still agree;
//   - + Add is in the same place everywhere; the header never overflows; the bar's label is never cut
//     (at Large with Today showing, a month's name shortens to "Jan 2027" instead; row 20);
//   - every day's list fits its tile, the Next week tile's too, which shows or counts all of the week after (row 24);
//   - today's list fits its cell, and when anything still to come is hidden, nothing already over is shown;
//     every timed event of today is either shown or counted in the note; on a busy morning later events are
//     one-line rows after the full cards (never the next one) before any is hidden (UI review F1, 2026-12-02);
//   - Month's today hides what is over first and lists dinner after the events (UI review F2); dinner is never
//     hidden on any day, busy ones included (David, 2026-12-02).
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
const BUSY_FRIDAY = [["07:30", "08:30"], ["09:00", "09:50"], ["11:00", "11:30"], ["13:00", "14:00"], ["15:30", "16:30"], ["17:00", "18:00"], ["19:00", "20:00"]]
  .map(([a, b], k) => ev("f" + k, ["Test event one", "Budget review", "Test event two", "Lunch with a friend", "Test event three", "Swim meet", "Movie night"][k], addDays(TODAY, 3), a, b, k % 4));
const DAY_SHEET_EVENTS = 27;
const week = {
  today: TODAY, timezone: "America/Los_Angeles",
  events: { status: "ok", items: [...TODAY_EVENTS, ev("h", "Gym", addDays(TODAY, 1), "07:00", "08:00", 1), ev("i", "Science fair", addDays(TODAY, 2), "16:00", "17:00", 3),
    // A busy Friday that is not today (UI review F1 on the Pi, 2026-12-02: three cards, "+4 more" and room to spare).
    ...BUSY_FRIDAY,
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
let serverSettings = null;
async function startServer(textSize) {
  if (server) { server.kill(); await new Promise((r) => server.once("exit", r)); }
  fs.writeFileSync(settingsFile, JSON.stringify({ textSize, calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" }, sleep: { enabled: false, from: 1260, to: 390 }, calendarMeals: { dinner: true } }));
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
    // With the server's own slideshow settings (read when it starts): without them the slideshow says it cannot reach the server and reloads the page
    // 15 s later, which closed a sheet mid-check.
    if (u.pathname === "/api/media") return json({ ...media, settings: serverSettings });
    // The day sheet's own read: twenty events on the busy Friday (long titles, some that can't be changed, some
    // that repeat), three on any other day.
    if (u.pathname === "/api/events/day") {
      const date = u.searchParams.get("date");
      const friday = date === addDays(TODAY, 3);
      const n = friday ? DAY_SHEET_EVENTS - BUSY_FRIDAY.length : 3;
      // Friday's own seven come last, so a tap on one of its cards opens an event on the last page.
      const own = friday ? BUSY_FRIDAY.map((e) => ({ title: e.title, start: e.start, end: e.end, allDay: false, recurring: false, editable: true, location: "", profiles: [] })) : [];
      return json({ ok: true, items: [...Array.from({ length: n }, (_v, k) => ({ title: k % 5 === 2 ? `Springfield Aquatics Center swim meet with the whole team, the coaches and every parent who can drive ${k}` : `Event ${k + 1}`,
        start: `${date}T${String(7 + Math.floor(k / 2)).padStart(2, "0")}:${k % 2 ? "30" : "00"}:00-08:00`, end: `${date}T${String(8 + Math.floor(k / 2)).padStart(2, "0")}:00:00-08:00`,
        allDay: k === 0, recurring: k % 3 === 1, editable: k % 4 !== 3, location: "", profiles: [] })), ...own] });
    }
    if (u.pathname.startsWith("/media/") || u.pathname.startsWith("/thumb/")) return r.respond({ status: 200, contentType: "image/png", body: PNG });
    r.continue();
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle0" });
  await p.keyboard.press("Shift"); // a key wakes the panel (the rail's middle now holds Timer)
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
    // Every day's list fits its tile, the Next week tile's too (rubric tracker row 24), and that tile shows or
    // counts every event of the week after.
    clipped: [...document.querySelectorAll("#pview .evs")].filter((l) => l.scrollHeight > l.clientHeight + 1).map((l) => l.closest(".day")?.querySelector(".day-name")?.textContent || "?"),
    nextWeek: (() => { const l = document.querySelector("#pview .day-other .evs"); if (!l) return null; const m = /\+(\d+) more/.exec(l.querySelector(".ev-more")?.textContent || ""); return l.querySelectorAll(".ev").length + (m ? Number(m[1]) : 0); })(),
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
  // Photos has no bar since its list scrolls (David, 2026-12-18); it is still checked for + Add and overflow below.
  const now = ["week", "meals", "month"];
  const away = ["monthAway", "weekAway", "weekAway2"];
  check(away.every((k) => seen[k].today), `${size}: Today shows while away (${away.filter((k) => !seen[k].today).join(", ") || "all"})`);
  check(Object.entries(seen).every(([k, s]) => (k === "photos" ? !s.step : s.step)), `${size}: every screen has the bar, but Photos`);
  const same = (keys) => keys.every((k) => JSON.stringify(seen[k].step) === JSON.stringify(seen[keys[0]].step));
  check(same(now), `${size}: the bar is in one place on Week, Meals and Month (${now.map((k) => `${k} ${seen[k].step}`).join("; ")})`);
  if (size !== "large") check(same([...now, ...away]), `${size}: and stays there with Today showing (${away.map((k) => `${k} ${seen[k].step}`).join("; ")})`);
  check(Object.values(seen).every((s) => JSON.stringify(s.add) === JSON.stringify(seen.week.add)), `${size}: + Add in one place`);
  check(Object.values(seen).every((s) => !s.over), `${size}: the header never overflows or overlaps (${Object.keys(seen).filter((k) => seen[k].over).join(", ") || "none"})`);
  // No label is ever cut (rubric tracker row 20): at Large with Today showing a month's name may shorten to
  // "Jan 2027", never "Januar…"; elsewhere it stays in full.
  const labelled = [...now, ...away];
  check(labelled.every((k) => !seen[k].cut), `${size}: no cut label (${labelled.filter((k) => seen[k].cut).map((k) => seen[k].label).join(", ") || "none"})`);
  check(seen.monthAway.label === "January 2027" || (size === "large" && seen.monthAway.label === "Jan 2027"), `${size}: the month away reads in full, or short only at Large ("${seen.monthAway.label}")`);
  check(Object.values(seen).every((s) => s.themeOver.length === 0), `${size}: no holiday scene covers a card (${Object.values(seen).flatMap((s) => s.themeOver).join("; ") || "none"})`);
  check(["week", "weekAway", "weekAway2"].every((k) => seen[k].clipped.length === 0), `${size}: every day's list fits its tile, Next week's too (${["week", "weekAway", "weekAway2"].flatMap((k) => seen[k].clipped).join(", ") || "none"})`);
  check(seen.week.nextWeek === 10, `${size}: the Next week tile shows or counts all ten of the week after (${seen.week.nextWeek})`);
  check(seen.month.themeShown === 2, `${size}: Month still shows both scenes (${seen.month.themeShown})`);
  check(seen.month.label === "December 2026", `${size}: this month reads in full ("${seen.month.label}")`);
}

for (const size of ["medium", "large"]) {
  await startServer(size);
  for (const hhmm of ["07:00", "08:00", "12:00", "16:00", "18:45", "20:00"]) {
    const p = await open(hhmm);
    await tap(p, '#rail button[data-view="calendar"]'); await tap(p, '[data-cal-view="week"]'); // Month below is remembered
    await shot(p, `today-${size}-${hhmm.replace(":", "")}`);
    const t = await p.evaluate(() => {
      const list = document.querySelector(".day-today .evs");
      const cards = [...list.querySelectorAll(".ev")];
      const note = list.querySelector(".ev-more");
      const n = (re) => { const m = note && re.exec(note.textContent); return m ? Number(m[1]) : 0; };
      const toCome = cards.filter((c) => c.dataset.over !== "1");
      const rows = toCome.map((c) => c.classList.contains("ev-later"));
      return {
        fits: list.scrollHeight <= list.clientHeight + 1, shown: cards.length, over: cards.filter((c) => c.dataset.over === "1").length,
        earlier: n(/\+(\d+) earlier/), more: n(/\+(\d+) more/), note: note ? note.textContent : "", top: !!note && list.firstElementChild === note,
        titles: cards.map((c) => (c.classList.contains("ev-later") ? "~" : "") + c.querySelector(".ev-title").textContent),
        // One-line rows only after every full card still to come, and never the next one (UI review F1).
        rowsLast: rows.every((r, i) => !r || rows.slice(i).every(Boolean)), nextFull: !rows[0],
        // A row keeps its people's initials and stays one line high.
        rowsOk: cards.filter((c) => c.classList.contains("ev-later")).every((c) => c.querySelectorAll(".who i").length > 0 && c.querySelector(".ev-title").getBoundingClientRect().height < c.querySelector(".ev-title").scrollHeight + 2 && c.getBoundingClientRect().height < 2.2 * parseFloat(getComputedStyle(c).fontSize)),
      };
    });
    await p.close();
    const at = `${size} ${hhmm}`;
    console.log(`     ${at}: ${t.top ? `[${t.note}] ` : ""}${t.titles.join(", ")}${t.note && !t.top ? ` [${t.note}]` : ""}`);
    check(t.fits, `${at}: today's list fits its cell`);
    check(t.shown + t.earlier + t.more === TODAY_EVENTS.length, `${at}: every event is shown or counted (${t.shown} + ${t.earlier} + ${t.more})`);
    check(!(t.more > 0 && t.over > 0), `${at}: nothing over is shown while something to come is hidden`);
    check(!t.note || t.top === (t.more === 0), `${at}: the note is at the top only when it counts only earlier events`);
    check(t.rowsLast && t.nextFull && t.rowsOk, `${at}: one-line rows come after the full cards, never the next event, and keep their initials`);
    // A busy morning shows the whole rest of the day (UI review F1: it was "+1 earlier · +4 more" at 7:45 AM).
    if (size === "medium") check(t.more === 0, `${at}: nothing still to come is hidden (${t.more})`);
  }
  // Another busy day (Friday) fits the same way: one-line rows after the first card before any "+N more".
  {
    const p = await open("08:00");
    await tap(p, '#rail button[data-view="calendar"]'); await tap(p, '[data-cal-view="week"]');
    const f = await p.evaluate((d) => {
      const list = document.querySelector(`button.day[data-day="${d}"] .evs`);
      const cards = [...list.querySelectorAll(".ev")];
      const rows = cards.map((c) => c.classList.contains("ev-later"));
      const m = /\+(\d+) more/.exec(list.querySelector(".ev-more")?.textContent || "");
      return { fits: list.scrollHeight <= list.clientHeight + 1, shown: cards.length, more: m ? Number(m[1]) : 0, rowsLast: rows.every((r, i) => !r || rows.slice(i).every(Boolean)), firstFull: !rows[0], titles: cards.map((c, i) => (rows[i] ? "~" : "") + c.querySelector(".ev-title").textContent) };
    }, addDays(TODAY, 3));
    await p.close();
    console.log(`     ${size} Friday: ${f.titles.join(", ")}${f.more ? ` [+${f.more} more]` : ""}`);
    check(f.fits && f.shown + f.more === BUSY_FRIDAY.length, `${size} Friday: fits, every event shown or counted (${f.shown} + ${f.more})`);
    check(f.rowsLast && f.firstFull, `${size} Friday: one-line rows only after the full cards, the first a full card`);
    if (size === "medium") check(f.more === 0, `${size} Friday: nothing hidden (${f.more})`);
  }
  // Month: today hides what is over first, and dinner comes after the events (UI review F2).
  const p = await open("12:00");
  await tap(p, '#rail button[data-view="calendar"]'); await tap(p, '[data-cal-view="month"]'); await wait(600);
  await shot(p, `month-${size}-1200`);
  const m = await p.evaluate(() => {
    const list = document.querySelector(".mday-today .mlist");
    const li = [...list.children];
    const note = list.querySelector(".ev-more");
    const more = note ? Number((/\+(\d+) more/.exec(note.textContent) || [0, 0])[1]) : 0;
    const mealAt = li.findIndex((e) => e.classList.contains("mmeal"));
    const lastEv = li.map((e) => e.classList.contains("mev")).lastIndexOf(true);
    // Every read day of the fixture has a dinner: it shows in every cell, busy ones too, and is the last line.
    const cells = [...document.querySelectorAll(".mday:not(.mday-unread)")].filter((c) => c.dataset.day >= "2026-11-29" && c.dataset.day <= "2026-12-12");
    const dinner = cells.filter((c) => { const l = c.querySelector(".mlist"); const last = l && l.lastElementChild; return !!last && last.classList.contains("mmeal") && last.textContent === "Pasta"; }).length;
    return { fits: list.scrollHeight <= list.clientHeight + 1, over: li.filter((e) => e.dataset.over === "1").length, more,
      mealAfter: mealAt === -1 || mealAt > lastEv, text: li.map((e) => e.textContent).join(" | "), dinner, cells: cells.length,
      allFit: cells.every((c) => { const l = c.querySelector(".mlist"); return !l || l.scrollHeight <= l.clientHeight + 1; }) };
  });
  await p.close();
  console.log(`     month ${size} 12:00: ${m.text}`);
  check(m.fits, `month ${size}: today's cell fits`);
  check(!(m.more > 0 && m.over > 0), `month ${size}: nothing over is shown while something to come is hidden`);
  check(m.mealAfter, `month ${size}: dinner comes after the events`);
  check(m.cells === 14 && m.dinner === m.cells, `month ${size}: dinner shows, last, on every day, busy ones too (${m.dinner} of ${m.cells})`);
  check(m.allFit, `month ${size}: every day's list fits its cell`);
}
// The day sheet on a busy day pages, never scrolls (David, 2026-12-02): every page fits, every event is on exactly
// one page, the arrows dim at the ends, the arrow keys turn pages, and Back from an event returns to its page.
for (const size of ["small", "medium", "large"]) {
  await startServer(size);
  const p = await open("08:00");
  await tap(p, '#rail button[data-view="calendar"]'); await tap(p, '[data-cal-view="week"]');
  await tap(p, `[data-day="${addDays(TODAY, 3)}"] .day-head`);
  const look = () => p.evaluate(() => {
    const s = document.querySelector("#sheet .sheet");
    const prev = document.querySelector('[data-day-page="-1"]');
    const next = document.querySelector('[data-day-page="1"]');
    const add = document.querySelector('[data-day-act="add"]');
    return { fits: !!s && s.scrollHeight <= s.clientHeight && s.getBoundingClientRect().bottom <= innerHeight && (!add || add.getBoundingClientRect().bottom <= s.getBoundingClientRect().bottom),
      rows: [...document.querySelectorAll("[data-day-item]")].map((b) => Number(b.dataset.dayItem)), label: document.querySelector(".day-pages .usb-page")?.textContent || "",
      prevOff: !prev || prev.disabled, nextOff: !next || next.disabled, measuring: !!document.querySelector("[data-measure]"),
      room: s ? s.clientHeight - [...s.children].reduce((h, c) => h + c.getBoundingClientRect().height, 0) : 0 };
  });
  const pages = [await look()];
  if (SHOTS) await shot(p, `day-sheet-${size}-p1`);
  for (let k = 0; k < 10 && !pages[pages.length - 1].nextOff; k++) { await tap(p, '[data-day-page="1"]'); pages.push(await look()); }
  const all = pages.flatMap((x) => x.rows);
  console.log(`     ${size} day sheet: ${pages.map((x) => x.rows.length).join(" + ")} rows, "${pages[0].label}"`);
  check(pages.every((x) => x.fits && !x.measuring), `${size} day sheet: every page fits, none scrolls (${pages.map((x) => x.fits).join(", ")})`);
  check(all.length === DAY_SHEET_EVENTS && new Set(all).size === DAY_SHEET_EVENTS, `${size} day sheet: every event on exactly one page (${all.length})`);
  check(pages.length > 1 && pages[0].prevOff && pages[pages.length - 1].nextOff && pages[0].label === `Page 1 of ${pages.length}`, `${size} day sheet: ${pages.length} pages, ‹ dim on the first, › dim on the last`);
  // A page is full: the next page's first row would not have fitted (no half-empty pages from a rounding guard).
  check(pages.slice(0, -1).every((x) => x.room < 140), `${size} day sheet: each page but the last is full (room left ${pages.slice(0, -1).map((x) => Math.round(x.room)).join(", ")} px)`);
  // Back from an event on page 2 returns to page 2; the arrow key goes back to page 1.
  await p.keyboard.press("ArrowLeft"); await wait(300);
  const back1 = await look();
  while (!(await look()).prevOff) { await p.keyboard.press("ArrowLeft"); await wait(200); }
  await p.keyboard.press("ArrowRight"); await wait(300);
  const second = await look();
  const pick = second.rows.find((i) => i % 4 !== 3);
  await tap(p, `[data-day-item="${pick}"]`);
  const opened = await p.evaluate(() => !!document.querySelector('[data-day-act="back"]'));
  await tap(p, '[data-day-act="back"]');
  const after = await look();
  check(back1.rows.join() === pages[pages.length - 2].rows.join(), `${size} day sheet: ← turns back a page`);
  check(opened && after.rows.join() === second.rows.join() && after.fits, `${size} day sheet: Back from an event on page 2 returns to page 2 (${after.label})`);
  // A tap on Friday's last card opens that event straight away; Back goes to the page that holds it (the last).
  await tap(p, '[data-day-act="close"]');
  const last = await p.evaluate((d) => { const c = [...document.querySelectorAll(`[data-day="${d}"] [data-ev]`)].pop(); const b = c.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }, addDays(TODAY, 3));
  await p.mouse.click(last[0], last[1]); await wait(900);
  const direct = await p.evaluate(() => document.querySelector('[data-day-act="back"]') ? document.querySelector("#sheet .check dd")?.textContent || "" : "");
  await tap(p, '[data-day-act="back"]');
  const home = await look();
  const titles = await p.evaluate(() => [...document.querySelectorAll("[data-day-item] .ev-title")].map((t) => t.textContent));
  // Friday's own events are the last seven rows, so this is never page 1 (where a Back that forgot the event would land).
  check(!!direct && titles.includes(direct) && home.label !== `Page 1 of ${pages.length}` && home.fits, `${size} day sheet: Back from "${direct}", opened from its card, lands on its page (${home.label})`);
  // A short day has one page and no bar.
  await tap(p, '[data-day-act="close"]');
  await tap(p, `[data-day="${addDays(TODAY, 1)}"] .day-head`);
  const short = await look();
  if (short.rows.length !== 3) console.log("     short day:", JSON.stringify(short));
  check(short.rows.length === 3 && short.label === "" && short.fits, `${size} day sheet: a short day is one page with no bar`);
  await p.close();
}
await browser.close();
server.kill();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures.length ? `\nheader-wiring: ${failures.length} failed` : "\nheader-wiring: all checks hold");
process.exit(failures.length ? 1 : 0);
