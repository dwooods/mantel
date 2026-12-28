#!/usr/bin/env node
// Do the add-meal and add-event forms (and the Home, Wi-Fi, phone-upload, USB and doorbell sheets, and Settings > Display) fit the wall's screen? Renders the real form (public/panel-render.mjs with the
// real CSS) in Chrome at 1920x1080 for every text size, with and without a repeat, with the keyboard up
// and put away, and with 4 and 12 people. A case fails if the sheet is taller than the screen, if its
// content needs scrolling, if Preview is below the screen, or if the Repeats box cuts its rule off.
// Also: the typing form fits with an error banner, and at Large with 4 people its keys are no
// smaller than Medium's. The event form is checked the same way at each size. Exit 0 only if every case fits.
//
// Not part of `npm test` (it needs Chrome). Run it after changing the form or its CSS:
//   npm i --no-save puppeteer-core && CHROME=/path/to/chrome node scripts/sheet-fit.mjs [shot-folder]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("sheet-fit: needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome (CHROME=...)");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const shots = process.argv[2];
const types = { ".mjs": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const page = `<!doctype html><html><head><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/panel.css"></head>` +
  `<body class="mode-panel"><div id="panel"><main id="pmain"></main><div id="sheet"></div></div><div id="showui" hidden></div></body></html>`;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end(page); }
  const f = path.join(root, u.pathname);
  if (!f.startsWith(root + path.sep) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
// The Pi's own QR code for a long address (src/qr.ts, built into dist/ by npm run build).
const { qrSvg } = await import(path.join(root, "..", "dist", "qr.js"));
const phoneQr = qrSvg("http://192.168.250.250:65535");
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const tab = await browser.newPage();
// SHEET_FIT_PORTRAIT=1 checks the same cases on a screen turned to portrait (David, 2026-12-18).
const PORTRAIT = process.env.SHEET_FIT_PORTRAIT === "1";
await tab.setViewport(PORTRAIT ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 });
await tab.goto(`http://127.0.0.1:${srv.address().port}/`, { waitUntil: "networkidle0" });
const few = ["Alex", "Sam", "Jordan", "Riley"];
const many = ["Alexandra", "Sam", "Jordan", "Riley", "Morgan", "Casey", "Taylor", "Jamie", "Avery", "Quinn", "Parker", "Rowan"];
let bad = 0;
const keys = {};
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) {
  for (const repeat of [false, true, "long"]) for (const typing of [true, false]) for (const people of [few, many]) for (const error of [null, "not_confirmed"]) {
    if (error && (!typing || people === many)) continue;
    const r = await tab.evaluate(async ({ ts, repeat, typing, people, error }) => {
      const R = await import("/panel-render.mjs");
      document.getElementById("panel").style.setProperty("--ts", String(ts));
      const day = "2027-03-01";
      const add = R.mealAddStart(day, day);
      add.typing = typing;
      add.values.title = "Chicken tikka masala";
      if (repeat) add.values = R.setRepeatUnit(add.values, "week");
      // The longest rule the one-line Repeats box shows: every 2 weeks on three days.
      if (repeat === "long") {
        add.values = R.toggleRepeatDay(R.toggleRepeatDay(add.values, "WE"), "FR");
        add.values.repeat.interval = 2;
      }
      const host = document.getElementById("sheet");
      host.innerHTML = R.renderMealSheet({ date: day, items: [], step: "add", add, error, busy: false }, people);
      await document.fonts.ready;
      const s = host.querySelector(".sheet");
      const box = s.getBoundingClientRect();
      const key = s.querySelector(".key");
      // The one-line Repeats box must show its whole rule, not cut it off.
      const rule = s.querySelector("[data-meal-repeat-open] .field-text");
      const clipped = rule ? rule.scrollWidth > rule.clientWidth + 1 || rule.scrollHeight > rule.clientHeight + 1 : false;
      return { clipped,
        top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight,
        preview: Math.round(s.querySelector('[data-meal-act="add-preview"]').getBoundingClientRect().bottom),
        key: key ? Math.round(key.getBoundingClientRect().height) : null, vh: innerHeight,
      };
    }, { ts, repeat, typing, people, error });
    // Large text must not leave a typical family (4 people) with smaller keys than Medium gives.
    if (typing && people === few && !error) keys[size] = Math.min(keys[size] ?? Infinity, r.key);
    const fits = !r.clipped && r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.preview <= r.bottom;
    if (!fits) bad++;
    console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} ${repeat === "long" ? "long   " : repeat ? "repeat " : "once   "} ${typing ? "typing " : "no keys"} ${String(people.length).padStart(2)} people${error ? " + error" : ""}` +
      `  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, Preview ends ${r.preview}${r.key ? `, keys ${r.key} px` : ""}${r.clipped ? ", Repeats text cut off" : ""}`);
    if (shots && people === few && !error) await tab.screenshot({ path: path.join(shots, `${size}-${repeat === "long" ? "long" : repeat ? "repeat" : "once"}-${typing ? "typing" : "nokeys"}.png`) });
  }
}
if (keys.large < keys.medium) {
  bad++;
  console.log(`FAIL  large text gives 4 people ${keys.large} px keys while typing, smaller than Medium's ${keys.medium} px`);
}
// The Repeats step (2026-11-24): every unit, the longest weekly rule and a monthly one with No end, at
// each size. A case fails if the step is taller than the screen or needs scrolling.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const unit of ["week", "month", "year", "day", "off"]) {
  const r = await tab.evaluate(async ({ ts, unit }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const day = "2027-03-01";
    const add = R.mealAddStart(day, day);
    add.typing = true;
    add.repeatOpen = true;
    add.values.title = "Chicken tikka masala";
    if (unit !== "off") add.values = R.setRepeatUnit(add.values, unit);
    if (unit === "week") { add.values = R.toggleRepeatDay(R.toggleRepeatDay(add.values, "WE"), "FR"); add.values.repeat.interval = 2; }
    if (unit === "month") add.values = R.setRepeatNoEnd(add.values, true);
    const host = document.getElementById("sheet");
    host.innerHTML = R.renderMealSheet({ date: day, items: [], step: "add", add, error: null, busy: false }, []);
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, vh: innerHeight };
  }, { ts, unit });
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0;
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} Repeats step ${unit.padEnd(5)}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}`);
  if (shots) await tab.screenshot({ path: path.join(shots, `${size}-repeats-step-${unit}.png`) });
}
// The event add form shares the keyboard, and was 18-93 px over at Large before 2026-11-22.
// With the calendar choice (2026-11-23): four calendars and every note at once (default gone, same names, No calendar picked).
// With Repeats beside For (2026-11-28): no repeat, and the longest one-line rule an event can have
// (every 2 weeks, ending on a long date), whose box must show its whole rule.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const people of [few, many]) for (const calendars of [false, true]) for (const repeat of [false, true, "three", "seven", "apart"]) {
  const r = await tab.evaluate(async ({ ts, people, calendars, repeat }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    const add = R.newAdd("2027-03-01", 600);
    if (calendars) {
      const key = (n) => String(n).repeat(24);
      add.calendars = R.calendarsState({
        ok: true, picker: true, defaultKey: null, defaultState: "missing", sameLabels: true,
        choices: [{ key: key(1), label: "Family", kind: "google" }, { key: key(2), label: "Google calendar", kind: "google" }, { key: key(3), label: "Google calendar", kind: "google" }, { key: "skylight", label: "No calendar", kind: "skylight" }],
      });
      add.values = R.chooseCalendar(add.values, add.calendars, "skylight");
    }
    // Wednesday, Mar 3 2027: "Every 2 weeks on Wednesday, until September 29, 2027" is about as long as a rule reads.
    if (repeat) {
      add.values = R.setEventDay(add.values, "2027-03-03");
      add.values = R.setRepeatEnd(R.stepRepeatInterval(R.setRepeatUnit(add.values, "week"), 1), "2027-09-29");
      // Several days (library 1.32.0), every 2 weeks: three apart (full names), all seven (a range), and four
      // apart, the longest the days can read ("Sun, Tue, Wed and Fri").
      const more = repeat === "three" ? ["MO", "FR"] : repeat === "seven" ? ["SU", "MO", "TU", "TH", "FR", "SA"] : repeat === "apart" ? ["SU", "TU", "FR"] : [];
      for (const d of more) add.values = R.toggleRepeatDay(add.values, d);
    }
    host.innerHTML = R.renderAdd(add, "America/Los_Angeles", people);
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    const last = [...s.querySelectorAll("button")].pop().getBoundingClientRect();
    const rule = s.querySelector("[data-add-repeat-open] .field-text");
    const clipped = !rule || rule.scrollWidth > rule.clientWidth + 1 || rule.scrollHeight > rule.clientHeight + 1;
    return { clipped, top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, end: Math.round(last.bottom), key: Math.round(s.querySelector(".key").getBoundingClientRect().height), vh: innerHeight };
  }, { ts, people, calendars, repeat });
  // The keys may shrink to make room, but never under the 48 px touch target (2026-11-25).
  const fits = !r.clipped && r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.end <= r.bottom && r.key >= 48;
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} event add ${calendars ? "+ calendars" : "           "} ${String(people.length).padStart(2)} people ${repeat === "three" ? "+ 3 days" : repeat === "seven" ? "+ 7 days" : repeat === "apart" ? "+ 4 apart" : repeat ? "+ repeat" : "        "}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, last button ends ${r.end}, keys ${r.key} px${r.clipped ? ", rule cut off" : ""}`);
  if (shots && size === "large" && people === many && calendars && repeat) await tab.screenshot({ path: path.join(shots, `large-event-add-repeat${repeat === true ? "" : `-${repeat}`}.png`) });
}
// An event's Repeats step (2026-11-28): every unit, at each size.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const unit of ["week", "month", "year", "day", "off", "until"]) {
  const r = await tab.evaluate(async ({ ts, unit }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const add = R.newAdd("2027-03-03", 600);
    add.values.title = "Soccer practice";
    add.repeatOpen = true;
    if (unit === "until") { add.values = R.setRepeatUnit(add.values, "day"); add.untilMonth = "2027-03"; }
    else if (unit !== "off") add.values = R.setRepeatUnit(add.values, unit);
    // The weekly step with several days on and every 2 weeks (library 1.32.0).
    if (unit === "week") { add.values = R.toggleRepeatDay(R.toggleRepeatDay(add.values, "MO"), "FR"); add.values = R.stepRepeatInterval(add.values, 1); }
    if (unit === "month") add.values = R.setRepeatNoEnd(add.values, true);
    const host = document.getElementById("sheet");
    host.innerHTML = R.renderAdd(add, "America/Los_Angeles", []);
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, vh: innerHeight };
  }, { ts, unit });
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0;
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} event Repeats step ${unit.padEnd(5)}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}`);
  if (shots) await tab.screenshot({ path: path.join(shots, `${size}-event-repeats-${unit}.png`) });
}
// Speak (2026-12-28): its button beside Close with the keys up; the listening step; and the form it filled in, with the
// longest sentence kept (300 letters), four calendars, a repeat and every person.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const what of ["button", "problem", "listening", "filled"]) {
  const r = await tab.evaluate(async ({ ts, what, people }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    let add = R.newAdd("2027-03-01", 600);
    const key = (n) => String(n).repeat(24);
    add.canSpeak = true;
    add.calendars = R.calendarsState({ ok: true, picker: true, defaultKey: key(1), defaultState: "set", sameLabels: false, choices: [{ key: key(1), label: "Family", kind: "google" }, { key: key(2), label: "Google calendar", kind: "google" }] });
    add.values.calendar = key(1);
    if (what === "problem") add.error = R.speakProblem("no_event");
    if (what === "listening") { add.step = "speak"; add.speak = "listening"; }
    if (what === "filled") add = R.fillSpoken(add, "Soccer practice for everyone ".repeat(11).slice(0, 300), { title: "Soccer practice at the aquatics center", date: "2027-03-03", startTime: "", endTime: "", allDay: false, location: "Springfield Aquatics Center at Lincoln Park", people: people.slice(0, 10), repeat: { every: "week", interval: 2, weekdays: ["SU", "TU", "WE", "FR"], until: "2027-09-29" } });
    host.innerHTML = R.renderAdd(add, "America/Los_Angeles", people);
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    const buttons = [...s.querySelectorAll(".sheet-head .btn")].map((b) => b.getBoundingClientRect());
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, vh: innerHeight, small: Math.round(Math.min(...buttons.map((b) => b.height))), gap: buttons.length > 1 ? Math.round(buttons[1].left - buttons[0].right) : null, level: buttons.every((b) => b.top === buttons[0].top) };
    // A problem over the keys is checked with 4 people, as for a meal.
  }, { ts, what, people: what === "problem" ? few : many });
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.small >= 48 && r.level && (r.gap === null || r.gap >= 12);
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} Speak ${what.padEnd(11)}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, head buttons ${r.small} px${r.gap === null ? "" : `, ${r.gap} px apart`}`);
  if (shots) await tab.screenshot({ path: path.join(shots, `${size}-speak-${what.replace(" ", "-")}.png`) });
}
// Address search (2026-11-28): the "Pick the address" step with five long addresses, and the form with Find.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) {
  const r = await tab.evaluate(async ({ ts }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    const add = R.newAdd("2027-03-01", 600);
    add.values.location = "Springfield Library";
    add.step = "find";
    add.find = R.findState(add.values.location, { ok: true, suggestions: Array.from({ length: 5 }, (_v, i) => `Springfield Library ${i + 1}, 100 Main Street, Springfield, IL 62701, United States of America, a long line of text`) });
    host.innerHTML = R.renderAdd(add, "America/Los_Angeles", []);
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    const last = [...s.querySelectorAll("button")].pop().getBoundingClientRect();
    const small = Math.min(...[...s.querySelectorAll("[data-add-place]")].map((b) => b.getBoundingClientRect().height));
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, end: Math.round(last.bottom), small: Math.round(small), vh: innerHeight };
  }, { ts });
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.end <= r.bottom && r.small >= 48;
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} pick the address, 5 long  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, last button ends ${r.end}, smallest pick ${r.small} px`);
}
// Where's type-ahead (2026-11-28): the list drops down over the form; it must end above the keyboard (the
// number row is needed for addresses) and inside the sheet, at every size, with the calendar row and 12 people.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const people of [few, many]) for (const calendars of [false, true]) {
  const r = await tab.evaluate(async ({ ts, people, calendars }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    const add = R.newAdd("2027-03-01", 600);
    if (calendars) {
      const key = (n) => String(n).repeat(24);
      add.calendars = R.calendarsState({ ok: true, picker: true, defaultKey: null, defaultState: "missing", sameLabels: true,
        choices: [{ key: key(1), label: "Family", kind: "google" }, { key: key(2), label: "Google calendar", kind: "google" }, { key: "skylight", label: "No calendar", kind: "skylight" }] });
    }
    add.field = "location";
    add.values.location = "springfie";
    add.mine = ["Springfield Library", "Springfield Aquatics Center at Lincoln Park"];
    add.gplaces = { query: "springfie", list: ["Springfield, IL, USA", "Springfield Station, Main St, Springfield, IL, USA"] };
    host.innerHTML = R.renderAdd(add, "America/Los_Angeles", people);
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const list = s.querySelector(".place-suggest");
    if (!list) return { missing: true };
    const d = list.getBoundingClientRect();
    const keyTop = Math.min(...[...s.querySelectorAll(".key, [data-key]")].map((k) => k.getBoundingClientRect().top));
    const rows = [...list.querySelectorAll("[data-add-suggest]")].map((b) => b.getBoundingClientRect().height);
    return { bottom: Math.round(d.bottom), keyTop: Math.round(keyTop), sheetBottom: Math.round(s.getBoundingClientRect().bottom), over: s.scrollHeight - s.clientHeight, rows: rows.length, small: Math.round(Math.min(...rows)) };
  }, { ts, people, calendars });
  const fits = !r.missing && r.bottom <= r.keyTop && r.bottom <= r.sheetBottom && r.over <= 0 && r.rows === 3 && r.small >= 48;
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} where type-ahead ${calendars ? "+ calendars" : "           "} ${String(people.length).padStart(2)} people  list ends ${r.bottom}, keys start ${r.keyTop}, ${r.rows} rows, smallest ${r.small} px`);
}
// Home (2026-11-28): the town step with the keyboard, the list of 5 long towns, and the confirm step.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const step of ["type", "pick", "confirm"]) {
  const r = await tab.evaluate(async ({ ts, step }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    const h = R.newHome({ name: "Springfield, Illinois, United States", lat: 39.81, lon: -89.66 });
    h.text = "Llanfairpwllgwyngyll";
    const long = Array.from({ length: 5 }, (_v, i) => ({ name: `Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch ${i + 1}, Isle of Anglesey, United Kingdom`.slice(0, 120), lat: 53.22, lon: -4.2 }));
    if (step !== "type") { h.step = "pick"; Object.assign(h, R.homeResults({ ok: true, results: long })); }
    if (step === "confirm") { h.step = "confirm"; h.pick = h.results[0]; h.reason = "not_saved"; }
    host.innerHTML = R.renderHome(h);
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    const btns = [...s.querySelectorAll("button")];
    const last = btns.pop().getBoundingClientRect();
    const small = Math.min(...[...s.querySelectorAll("[data-home-pick], .key")].map((b) => b.getBoundingClientRect().height).concat([999]));
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, end: Math.round(last.bottom), small: Math.round(small), vh: innerHeight };
  }, { ts, step });
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.end <= r.bottom && r.small >= 48;
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} home ${step.padEnd(7)}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, last button ends ${r.end}, smallest target ${r.small} px`);
}
// Wi-Fi (2026-12-02): a full page of six networks with 32-character names (the SSID maximum), the password step
// with the keyboard (letters and symbols pages) and a 63-character password shown, joining, and a failure naming two long networks.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const step of ["list", "password", "symbols", "joining", "failed"]) {
  const r = await tab.evaluate(async ({ ts, step }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    const name = (i) => `WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW${i}`;
    const nets = Array.from({ length: 9 }, (_v, i) => ({ ssid: name(i), signal: 90 - i * 9, secure: i !== 3, enterprise: i === 4, current: i === 1 }));
    const w = { ...R.newWifi(name(1)), ...R.wifiResults({ ok: true, networks: nets }) };
    if (step !== "list") { w.pick = w.networks[0]; w.step = step === "failed" ? "done" : step === "symbols" ? "password" : step; w.text = "M".repeat(63); w.show = true; w.sym = step === "symbols"; }
    if (step === "failed") w.result = { ok: false, reason: "wrong_password", back: null, tried: true, previous: name(1) };
    host.innerHTML = R.renderWifi(w);
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    const btns = [...s.querySelectorAll("button")];
    const last = btns.length ? btns.pop().getBoundingClientRect() : box;
    const small = Math.min(...[...s.querySelectorAll("[data-wifi-pick], .key, [data-wifi-show], [data-wifi]")].map((b) => b.getBoundingClientRect().height).concat([999]));
    const wide = Math.max(...[...s.querySelectorAll("*")].map((e) => e.getBoundingClientRect().right));
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, end: Math.round(last.bottom), small: Math.round(small), vh: innerHeight, right: Math.round(wide), boxRight: Math.round(box.right) };
  }, { ts, step });
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.end <= r.bottom && r.small >= 48 && r.right <= r.boxRight;
  if (!fits) bad++;
  if (shots) await tab.screenshot({ path: path.join(shots, `wifi-${size}-${step}.png`) });
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} wifi ${step.padEnd(8)} sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, last button ends ${r.end}, smallest target ${r.small} px, right edge ${r.right} of ${r.boxRight}`);
}
// Add photos from a phone (2026-11-29): the ready sheet with the QR code (a long address, the largest code
// the Pi would draw), and the failure note. The code must stay a square at least 8 em wide, fully on screen.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const status of ["ready", "named", "failed"]) {
  const r = await tab.evaluate(async ({ ts, status, qr }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    // "named": the longest Wi-Fi name there can be (32 characters), which must not push the sheet off screen.
    host.innerHTML = R.renderPhoneUpload(status === "failed" ? { status } : { status: "ready", url: "http://192.168.250.250:65535", qr, wifi: status === "named" ? "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW" : null });
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    const code = s.querySelector(".phone-qr svg");
    const c = code ? code.getBoundingClientRect() : null;
    const em = parseFloat(getComputedStyle(s).fontSize);
    const clipped = [...s.querySelectorAll(".phone-url, .phone-wifi")].some((e) => e.getBoundingClientRect().right > box.right - 1 || e.getBoundingClientRect().left < box.left + 1);
    const close = s.querySelector('[data-phone="close"]').getBoundingClientRect();
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, vh: innerHeight,
      code: c ? { w: Math.round(c.width), h: Math.round(c.height), bottom: Math.round(c.bottom), em: c.width / em } : null, clipped, closeH: Math.round(close.height) };
  }, { ts, status, qr: phoneQr });
  const codeOk = status === "failed" || (r.code && r.code.w === r.code.h && r.code.em >= 8 && r.code.bottom <= r.bottom);
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && codeOk && !r.clipped && r.closeH >= 48;
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} phone ${status.padEnd(6)}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, code ${r.code ? `${r.code.w}x${r.code.h} px` : "none"}, address ${r.clipped ? "clipped" : "whole"}, Close ${r.closeH} px`);
}
// The "Add photos" step (2026-11-29): two ways, Close; and the phone sheet reached from it (Back and Close in
// one head, with the longest Wi-Fi name). Every button at least 48 px tall, everything on screen.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const which of ["step", "phone-back"]) {
  const r = await tab.evaluate(async ({ ts, which, qr }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    host.innerHTML = which === "step" ? R.renderPhotosAdd({ phone: true, usb: true })
      : R.renderPhoneUpload({ status: "ready", url: "http://192.168.250.250:65535", qr, wifi: "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW", back: true });
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    const small = Math.min(...[...s.querySelectorAll("button")].map((b) => b.getBoundingClientRect().height));
    const head = s.querySelector(".sheet-head");
    const headOver = head.scrollWidth - head.clientWidth;
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, vh: innerHeight, small: Math.round(small), headOver, buttons: s.querySelectorAll("button").length };
  }, { ts, which, qr: phoneQr });
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.small >= 48 && r.headOver <= 0;
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} photos-add ${which.padEnd(10)}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, smallest button ${r.small} px, head overflow ${r.headOver}`);
}
// "Delete this photo?" over a held photo (a long press opens it; 2026-11-30): the longest date, the NAS wording, the error
// line and the busy button; every button at least 48 px and the sheet on screen.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const source of ["usb", "nas"]) for (const which of ["ask", "error"]) {
  const r = await tab.evaluate(async ({ ts, which, source }) => {
    const R = await import("/panel-render.mjs");
    const host = document.getElementById("showui");
    host.style.setProperty("--ts", String(ts));
    host.hidden = false;
    const at = Date.UTC(2026, 8, 30, 20, 0);
    host.innerHTML = `<div class="sheet-wrap">${R.renderPhotoDelete({ item: { source, at }, now: Date.UTC(2026, 10, 30, 20, 0), tz: "America/Los_Angeles", error: which === "error" })}</div>`;
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    const small = Math.min(...[...host.querySelectorAll("button")].map((b) => b.getBoundingClientRect().height));
    const head = s.querySelector(".sheet-head");
    host.hidden = true; host.innerHTML = "";
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, vh: innerHeight, small: Math.round(small), headOver: head.scrollWidth - head.clientWidth };
  }, { ts, which, source });
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.small >= 48 && r.headOver <= 0;
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} photo-delete ${source} ${which.padEnd(5)}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, smallest button ${r.small} px, head overflow ${r.headOver}`);
}
// The USB picker (step 4, 2026-12-01): a full page of twelve tiles with three sticks (the longest label a FAT stick can
// have, 11 characters, and a long exFAT one), the page bar, the error banner and the busy button; and its short states
// (none, from the step with Back). Tiles stay square, every button at least 48 px, nothing off screen or scrolled.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const which of ["ready", "banner", "busy", "none-back"]) {
  const r = await tab.evaluate(async ({ ts, which }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    const u = R.newUsbImport(which === "none-back");
    if (which === "none-back") u.status = "none";
    else {
      const key = (i) => i.toString(16).padStart(16, "0");
      u.status = "ready";
      u.sticks = [{ key: key(1), label: "WWWWWWWWWWW" }, { key: key(2), label: "Family photos 2024 backup" }, { key: key(3), label: "NO NAME" }];
      u.stick = key(1);
      // Every other photo already on the wall: the longest hint, and the Added tag on half the tiles.
      u.photos = Array.from({ length: 1234 }, (_v, i) => ({ id: key(100 + i), at: Date.UTC(2024, 5, 1), added: i % 2 === 0 }));
      u.page = 101;
      u.picked = u.photos.slice(0, 999).map((p) => p.id);
      if (which === "banner") { u.note = { bad: true, text: "Added 998 photos. 1 photo could not be read. Tap them to try again, or Close." }; u.marks[u.photos[1212].id] = "bad"; }
      if (which === "busy") u.busy = { done: 998, total: 999 };
    }
    host.innerHTML = R.renderUsbImport(u);
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    const small = Math.min(...[...s.querySelectorAll("button:not(.usb-tile)")].map((b) => b.getBoundingClientRect().height));
    const tiles = [...s.querySelectorAll(".usb-tile")].map((t) => t.getBoundingClientRect());
    const square = tiles.every((t) => Math.abs(t.width - t.height) <= 1);
    const tile = tiles.length ? Math.round(Math.min(...tiles.map((t) => t.width))) : null;
    const head = s.querySelector(".sheet-head");
    const foot = s.querySelector(".usb-foot");
    // The title stays on one line beside Back and Close (seen wrapped on the Pi, 2026-12-01, in the no-stick state).
    const range = document.createRange();
    range.selectNodeContents(head.querySelector("h2"));
    const titleLines = new Set([...range.getClientRects()].map((c) => Math.round(c.top))).size;
    return { titleLines, top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, vh: innerHeight, small: Math.round(small), square, tile, tiles: tiles.length,
      headOver: head.scrollWidth - head.clientWidth, footOver: foot ? foot.scrollWidth - foot.clientWidth : 0 };
  }, { ts, which });
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.small >= 48 && r.square && r.headOver <= 0 && r.footOver <= 0 && r.titleLines === 1 && (r.tiles === 0 || r.tile >= 120);
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} usb ${which.padEnd(9)}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, ${r.tiles} tiles of ${r.tile} px${r.square ? "" : " NOT SQUARE"}, smallest button ${r.small} px, head ${r.headOver}, foot ${r.footOver}, title lines ${r.titleLines}`);
}
// Room in the head (David, 2026-12-01: the phone sheet's title ran into Back, and Back into Close): on every small
// sheet with Back and Close, the title is one line, at least 0.6em (in the sheet's own font) clear of the first
// button, and the buttons at least 0.6em apart.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const which of ["phone-back", "phone", "phone-off", "usb-none-back", "photos-add"]) {
  const r = await tab.evaluate(async ({ ts, which, qr }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    const u = R.newUsbImport(true); u.status = "none";
    host.innerHTML = which === "phone-back" ? R.renderPhoneUpload({ status: "ready", url: "http://192.168.250.250:65535", qr, wifi: "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW", back: true })
      : which === "phone" ? R.renderPhoneUpload({ status: "ready", url: "http://192.168.250.250:65535", qr, wifi: null })
      : which === "phone-off" ? R.renderPhoneUpload({ status: "failed", back: true })
      : which === "usb-none-back" ? R.renderUsbImport(u) : R.renderPhotosAdd({ phone: true, usb: true });
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const h2 = s.querySelector(".sheet-head h2");
    const btns = [...s.querySelectorAll(".sheet-head button")].map((b) => b.getBoundingClientRect());
    const em = parseFloat(getComputedStyle(s).fontSize);
    const t = h2.getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(h2);
    const lines = new Set([...range.getClientRects()].map((x) => Math.round(x.top))).size;
    // The title's text, not its box (the box stretches to the buttons by design).
    const textRight = Math.max(...[...range.getClientRects()].map((x) => x.right));
    const titleGap = Math.round(btns[0].left - textRight);
    const btnGap = btns.length > 1 ? Math.round(Math.min(...btns.slice(1).map((b, i) => b.left - btns[i].right))) : null;
    return { lines, titleGap, btnGap, need: Math.round(0.6 * em), n: btns.length, t: Math.round(t.width) };
  }, { ts, which, qr: phoneQr });
  const fits = r.lines === 1 && r.titleGap >= r.need && (r.btnGap === null || r.btnGap >= r.need);
  if (!fits) bad++;
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} head ${which.padEnd(13)}  title lines ${r.lines}, title to button ${r.titleGap} px, between buttons ${r.btnGap ?? "-"} px (need ${r.need})`);
}

// A family poll's sheet (2026-12-12; voting on the wall 2026-12-13): the longest question (80), six choices of 40, every
// name on a choice (40 characters each, eight people), a Vote by each choice; the name step with eight names; and a
// closed poll with a tie. On screen, never scrolling, Close and every Vote and name at least 48 px, nothing past the
// sheet's right edge, no Vote once closed.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const which of ["open", "names", "closed"]) {
  const r = await tab.evaluate(async ({ ts, which }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    const names = Array.from({ length: 8 }, (_v, i) => `${"W".repeat(38)} ${i}`);
    const choices = Array.from({ length: 6 }, (_v, i) => ({ text: `${"W".repeat(38)} ${i}`, votes: i === 0 ? 8 : 0, who: i === 0 ? names : [] }));
    const now = Date.UTC(2026, 11, 12, 20, 0);
    const open = which !== "closed";
    const poll = { id: "00000000-0000-4000-8000-000000000001", question: "W".repeat(79) + "?", by: "W".repeat(40), at: now, open,
      closesAt: now + 3600e3, closedAt: open ? null : now, choices, voted: 8, of: 8, names, winners: open ? [] : [0, 1, 2, 3, 4, 5] };
    host.innerHTML = R.renderPollSheet(poll, which === "names" ? { pick: 5 } : null, now);
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    const close = s.querySelector('[data-poll="close"]').getBoundingClientRect();
    const taps = [...s.querySelectorAll("[data-poll-vote], [data-poll-name]")].map((e) => e.getBoundingClientRect());
    // Text inside an element can run past it: measure the words themselves too.
    const range = document.createRange(); range.selectNodeContents(s);
    const wide = Math.max(...[...s.querySelectorAll("*")].map((e) => e.getBoundingClientRect().right), ...[...range.getClientRects()].map((x) => x.right));
    // The title's words must not run under Close.
    const titleWords = document.createRange(); titleWords.selectNodeContents(s.querySelector(".sheet-head h2"));
    if ([...titleWords.getClientRects()].some((x) => x.right > close.left && x.top < close.bottom && x.bottom > close.top)) return { overlap: true };
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, vh: innerHeight, closeH: Math.round(close.height),
      taps: taps.length, minTap: taps.length ? Math.round(Math.min(...taps.map((t) => Math.min(t.height, t.width)))) : null, right: Math.round(wide), boxRight: Math.round(box.right) };
  }, { ts, which });
  const want = which === "open" ? 6 : which === "names" ? 8 : 0;
  const tapsOk = r.taps === want && (want === 0 || r.minTap >= 48);
  const fits = !r.overlap && r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.closeH >= 48 && tapsOk && r.right <= r.boxRight;
  if (!fits) bad++;
  if (shots) await tab.screenshot({ path: path.join(shots, `poll-${size}-${which}.png`) });
  if (r.overlap) { console.log(`FAIL  ${size.padEnd(6)} poll ${which.padEnd(6)}  the title runs under Close`); continue; }
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} poll ${which.padEnd(6)}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, ${r.taps} taps (smallest ${r.minTap ?? "-"} px, want ${want}), right edge ${r.right} of ${r.boxRight}, Close ${r.closeH} px`);
}

// The doorbell (2026-12-06): the longest name the service passes (40 characters), the picture wide (16:9) and square
// (some doorbells), waiting and none. On screen, never scrolling, Close at least 48 px, the title on one line, the
// picture whole inside the sheet and at least half the screen tall (in portrait: at least 90% of the sheet wide), and
// the sheet the same size before and after.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) {
  const sizes = [];
  for (const which of ["waiting", "wide", "square", "none"]) {
    const r = await tab.evaluate(async ({ ts, which }) => {
      const R = await import("/panel-render.mjs");
      document.getElementById("panel").style.setProperty("--ts", String(ts));
      const host = document.getElementById("sheet");
      const [w, h] = which === "square" ? [1440, 1440] : [1920, 1080];
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#6b7a8f"/><circle cx="50%" cy="45%" r="18%" fill="#c9b18f"/></svg>`;
      const url = "data:image/svg+xml," + encodeURIComponent(svg);
      const picture = which === "wide" || which === "square" ? "ready" : which;
      host.innerHTML = R.renderDoorbell({ id: "0123456789abcdef", at: Date.UTC(2026, 11, 6, 23, 59), name: "W".repeat(40), picture }, "America/Los_Angeles", url);
      const img = host.querySelector("img");
      if (img && !img.complete) await new Promise((r) => { img.onload = r; img.onerror = r; });
      await document.fonts.ready;
      const s = host.querySelector(".sheet");
      const box = s.getBoundingClientRect();
      const when = s.querySelector(".ding-when").getBoundingClientRect();
      const pic = (img || s.querySelector(".ding-pic")).getBoundingClientRect();
      const close = s.querySelector('[data-ding="close"]').getBoundingClientRect();
      const h2 = s.querySelector(".sheet-head h2");
      const range = document.createRange(); range.selectNodeContents(h2);
      const lines = new Set([...range.getClientRects()].map((x) => Math.round(x.top))).size;
      return { top: Math.round(box.top), bottom: Math.round(box.bottom), w: Math.round(box.width), h: Math.round(box.height), over: s.scrollHeight - s.clientHeight, vh: innerHeight,
        whenRight: Math.round(when.right), boxRight: Math.round(box.right),
        pic: { top: Math.round(pic.top), bottom: Math.round(pic.bottom), left: Math.round(pic.left), right: Math.round(pic.right), h: Math.round(pic.height), w: Math.round(pic.width) },
        closeH: Math.round(close.height), lines };
    }, { ts, which });
    sizes.push(`${r.w}x${r.h}`);
    const picOk = r.pic.top >= r.top && r.pic.bottom <= r.bottom && r.pic.left >= 0 && r.pic.right <= r.boxRight && (which === "waiting" || which === "none" || (PORTRAIT ? r.pic.w >= r.w * 0.9 : r.pic.h >= r.vh / 2));
    const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.closeH >= 48 && r.lines === 1 && r.whenRight <= r.boxRight && picOk;
    if (!fits) bad++;
    if (shots) await tab.screenshot({ path: path.join(shots, `doorbell-${size}-${which}.png`) });
    console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} doorbell ${which.padEnd(7)}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}, picture ${r.pic.top}-${r.pic.bottom} (${r.pic.h} px), Close ${r.closeH} px, title lines ${r.lines}`);
  }
  const same = new Set(sizes).size === 1;
  if (!same) bad++;
  console.log(`${same ? "fits" : "FAIL"}  ${size.padEnd(6)} doorbell keeps its size when the picture comes (${[...new Set(sizes)].join(", ")})`);
}

// Settings > Display (David, 2026-12-09): three columns: Sleep with the calendar's times inside it; Screensaver and
// Slideshow; Sections and Text. It must fit without scrolling at every size with none, two and four times (four is the
// family's schedule carried over: two on weekdays, two on weekends), with a clash line, rendered with the real rail and
// header around it. Eight (the most) may scroll at Medium and Large.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const times of [0, 2, 4]) {
  const r = await tab.evaluate(async ({ ts, size, times, portrait }) => {
    const R = await import("/panel-render.mjs");
    const panel = document.getElementById("panel");
    panel.style.setProperty("--ts", String(ts)); panel.dataset.text = size;
    const main = document.getElementById("pmain");
    const rail = document.createElement("nav"); rail.id = "rail"; if (!portrait) rail.style.height = "100%"; panel.insertBefore(rail, main);
    const all = [{ from: 360, to: 510, days: [1, 2, 3, 4, 5] }, { from: 960, to: 1140, days: [1, 2, 3, 4, 5] }, { from: 450, to: 600, days: [0, 6] }, { from: 1020, to: 1140, days: [0, 6] }];
    const s = { screensaver: { weather: true, clock: true, events: true, meals: true }, schedule: { times: all.slice(0, times) },
      sleep: { enabled: true, from: 1260, to: 390 }, idleSeconds: 300, slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
      calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" }, calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
      mealTimes: {}, textSize: size, themes: true, home: { name: "Springfield, Illinois", lat: 39.78, lon: -89.65 }, sections: { meals: true, weather: true, photos: true, house: true, apps: true } };
    document.getElementById("sheet").innerHTML = "";
    main.innerHTML = `<header id="phead"><div id="pdate">Wed, Dec 30</div><div id="ptime">10:33 AM</div></header><div id="pview">` +
      R.renderSettings(s, { week: { state: "ok", fetchedAt: null }, photos: 3, persistent: true, readingNow: false, wifi: { current: "Home network 5G" }, doorbell: { state: "ok", alerts: "on", ding: null } }, "display") + `</div>`;
    await document.fonts.ready;
    const v = document.getElementById("pview");
    const secs = [...v.querySelectorAll("section")].map((e) => e.getBoundingClientRect());
    const out = { over: v.scrollHeight - v.clientHeight, bottom: Math.round(Math.max(...secs.map((r) => r.bottom))), right: Math.round(Math.max(...secs.map((r) => r.right))), vw: innerWidth, vh: innerHeight,
      sleepFirst: v.querySelector("section h2").textContent === "Sleep" };
    return out;
  }, { ts, size, times, portrait: PORTRAIT });
  const fits = r.over <= 0 && r.bottom <= r.vh && r.right <= r.vw && r.sleepFirst;
  if (!fits) bad++;
  if (shots) await tab.screenshot({ path: path.join(shots, `settings-display-${size}-${times}.png`) });
  await tab.evaluate(() => { document.getElementById("pmain").innerHTML = ""; document.getElementById("rail").remove(); });
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} settings display, ${times} calendar time(s)  bottom ${r.bottom} of ${r.vh}, right ${r.right} of ${r.vw}, over ${r.over}`);
}

// Settings > General with the doorbell service installed and Wi-Fi (David, 2026-12-09: Alerts and sounds moved here, with
// Home, Wi-Fi and Status): every row, Doorbell and Doorbell sound included, fits without scrolling at every size.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) {
  const r = await tab.evaluate(async ({ ts, size, portrait }) => {
    const R = await import("/panel-render.mjs");
    const panel = document.getElementById("panel");
    panel.style.setProperty("--ts", String(ts)); panel.dataset.text = size;
    const main = document.getElementById("pmain");
    const rail = document.createElement("nav"); rail.id = "rail"; if (!portrait) rail.style.height = "100%"; panel.insertBefore(rail, main);
    const s = { screensaver: { weather: true, clock: true, events: true, meals: true }, schedule: { times: [] },
      sleep: { enabled: true, from: 1200, to: 420 }, idleSeconds: 180, slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
      calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" }, calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
      mealTimes: {}, textSize: size, themes: true, texts: true, doorbell: true, doorbellSound: true, sections: { meals: true, weather: true, photos: true, house: true, apps: true } };
    main.innerHTML = `<header id="phead"><div id="pdate">Wed, Dec 30</div><div id="ptime">10:33 AM</div></header><div id="pview">` +
      R.renderSettings(s, { week: {}, photos: 3, persistent: true, readingNow: false, wifi: { current: "Home network 5G" }, doorbell: { state: "ok", alerts: "on", ding: null } }, "general") + `</div>`;
    await document.fonts.ready;
    const v = document.getElementById("pview");
    const rows = v.querySelectorAll("[data-set]").length;
    const last = { bottom: Math.max(...[...v.querySelectorAll("section")].map((e) => e.getBoundingClientRect().bottom)) };
    const out = { over: v.scrollHeight - v.clientHeight, bottom: Math.round(last.bottom), vh: innerHeight, rows, sound: Boolean(v.querySelector('[data-set="doorbellSound"]')) };
    return out;
  }, { ts, size, portrait: PORTRAIT });
  const fits = r.over <= 0 && r.bottom <= r.vh && r.sound;
  if (!fits) bad++;
  if (shots) await tab.screenshot({ path: path.join(shots, `settings-general-${size}.png`) });
  await tab.evaluate(() => { document.getElementById("pmain").innerHTML = ""; document.getElementById("rail").remove(); });
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} settings general with the doorbell  bottom ${r.bottom} of ${r.vh}, over ${r.over}, ${r.rows} switches`);
}

// A meal with three links to sites that aren't listed yet (David, 2026-12-24), and Add site's question, with the longest
// host name a person would meet and the error line: with both lines of ratings: on screen, never scrolling, Add site whole and at least 48 px.
// "photo" and "photo-only" (2026-12-24): the dish beside those facts, and on a meal with nothing to read.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const which of ["meal", "ask", "photo", "photo-only"]) {
  const r = await tab.evaluate(async (size, ts, which) => {
    document.getElementById("panel").style.setProperty("--ts", ts);
    const R = await import("/panel-render.mjs");
    const host = "the-slow-roasted-italian-kitchen.example.com";
    const item = { title: "Grandma's slow roasted chicken with potatoes and gravy", category: "Dinner", recurring: false, repeat: null, profiles: ["Alexandra", "Jordan"], description: `Start by noon.\nhttps://www.${host}/a\nhttps://example.net/potatoes\nPlan: https://docs.example.com/d`, note: "Recipe serves 6 with 12 rolls." };
    if (which === "photo-only") item.description = item.note = null;
    const meal = { date: "2026-12-24", items: [item], index: null, live: [{ ...item, id: "1", date: "2026-12-24", version: "0123abcd", rating: { up: ["Alexandra", "Jordan", "Morgan"], down: ["Casey", "Riley"] }, ...(which.startsWith("photo") ? { photo: `${"ab".repeat(16)}.jpg` } : {}) }], step: which === "ask" ? "site" : "view", site: host, siteFailed: true, error: null, busy: false };
    document.getElementById("sheet").innerHTML = R.renderMealSheet(meal, [], [{ host: "docs.example.com", kind: "doc" }], size, true);
    // A made-up dish: the page has no Pi behind it here.
    const pic = document.querySelector(".meal-photo");
    if (pic) pic.src = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#b98d5f"/><circle cx="600" cy="450" r="380" fill="#fdfaf3"/><circle cx="600" cy="450" r="240" fill="#c4622d"/><circle cx="520" cy="400" r="70" fill="#5f8f3a"/></svg>')}`;
    await document.fonts.ready;
    const s = document.querySelector(".sheet"), b = s.getBoundingClientRect();
    if (pic && pic.getBoundingClientRect().right > b.right) return { ok: false, h: 0, btn: 0 };
    const btns = [...s.querySelectorAll("button")].map((x) => x.getBoundingClientRect());
    return { ok: b.top >= 0 && b.bottom <= innerHeight && s.scrollHeight <= s.clientHeight + 1 && s.scrollWidth <= s.clientWidth + 1 && btns.every((x) => x.height >= 48 && x.right <= b.right && x.bottom <= b.bottom), h: Math.round(b.height), btn: Math.round(Math.min(...btns.map((x) => x.height))) };
  }, size, ts, which);
  if (!r.ok) bad++;
  console.log(`${r.ok ? "ok  " : "FAIL"} add a site, ${which}, ${size}: sheet ${r.h} px, smallest button ${r.btn} px`);
  if (shots) await tab.screenshot({ path: path.join(shots, `site-${which}-${size}.png`) });
}

// Kitchen timers (2026-12-07): the Timers sheet with three running (all named after the longest meal name kept, 60
// characters) and the new-timer sheet opened from a meal; the "done" alert with three, and with one (+1, +5, Restart, Stop). On screen, never scrolling, every
// button at least 48 px tall.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const which of ["empty", "meal", "full", "done", "done1"]) {
  const r = await tab.evaluate(async ({ ts, which }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    const now = Date.UTC(2026, 11, 7, 17, 0);
    const name = "Slow-roasted lemon garlic chicken with rosemary potatoes and gr".slice(0, 60);
    const t = (i, endsIn) => ({ id: "t" + i, minutes: 75, endsAt: now + endsIn, name });
    const run3 = { running: [t(1, 3_725_000), t(2, 4_000_000), t(3, 4_100_000)], done: [] };
    host.innerHTML = which === "empty" ? R.renderTimersSheet({ running: [], done: [] }, 75, now)
      : which === "meal" ? R.renderTimersSheet({ running: [t(1, 3_725_000), t(2, 4_000_000)], done: [] }, 75, now, name)
      : which === "full" ? R.renderTimersSheet(run3, 75, now)
      : which === "done1" ? R.renderTimerDone({ running: [], done: [t(1, -1000)] })
      : R.renderTimerDone({ running: [], done: [t(1, -1000), t(2, -2000), t(3, -3000)] });
    await document.fonts.ready;
    const s = host.querySelector(".sheet");
    const box = s.getBoundingClientRect();
    const btns = [...s.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
    const minH = Math.round(Math.min(...btns.map((b) => b.height)));
    const outside = btns.some((b) => b.right > box.right + 0.5 || b.left < box.left - 0.5);
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, overX: s.scrollWidth - s.clientWidth, vh: innerHeight, minH, outside };
  }, { ts, which });
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.overX <= 0 && r.minH >= 48 && !r.outside;
  if (!fits) bad++;
  if (shots) await tab.screenshot({ path: path.join(shots, `timers-${size}-${which}.png`) });
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} timers ${which.padEnd(5)}  sheet ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}/${r.overX}, smallest button ${r.minH} px`);
}

// The volume (2026-12-20): the Playing sheet (playing, paused with its note, not yet known), with the longest app
// name an apps file is likely to hold; and the music player's Close bar with the volume, Back, a running
// timer's countdown and Close all on one row. On screen, never scrolling, every button at least 48 px tall, and
// nothing in the bar pushed past the screen's right edge.
for (const [size, ts] of [["small", 1.75], ["medium", 2], ["large", 2.3]]) for (const which of ["playing", "paused", "unknown", "bar"]) {
  const r = await tab.evaluate(async ({ ts, which }) => {
    const R = await import("/panel-render.mjs");
    document.getElementById("panel").style.setProperty("--ts", String(ts));
    const host = document.getElementById("sheet");
    const viewer = { status: "open", host: "Pandora Radio Thumbprint", music: true, hidden: true, app: 1 };
    let s, box;
    if (which === "bar") {
      host.innerHTML = "";
      let bar = document.getElementById("viewerbar");
      if (!bar) { bar = document.createElement("div"); bar.id = "viewerbar"; document.getElementById("panel").append(bar); }
      bar.hidden = false;
      bar.innerHTML = R.renderViewerBar({ ...viewer, hidden: false }, 60);
      const slot = bar.querySelector(".viewer-timer");
      slot.hidden = false;
      slot.innerHTML = R.renderViewerTimer({ running: [{ id: "a", minutes: 75, endsAt: Date.now() + 3_725_000, name: "Slow-roasted lemon garlic chicken" }] }, Date.now());
      await document.fonts.ready;
      s = bar;
      box = { top: 0, bottom: bar.getBoundingClientRect().bottom, left: 0, right: innerWidth };
    } else {
      const bar = document.getElementById("viewerbar");
      if (bar) bar.remove();
      host.innerHTML = R.renderPlayingSheet(viewer, which === "paused" ? 10 : 100, { playing: which === "playing" ? true : which === "paused" ? false : null, busy: false });
      await document.fonts.ready;
      s = host.querySelector(".sheet");
      box = s.getBoundingClientRect();
    }
    const btns = [...s.querySelectorAll("button")].filter((b) => !b.hidden).map((b) => b.getBoundingClientRect());
    const minH = Math.round(Math.min(...btns.map((b) => b.height)));
    const outside = btns.some((b) => b.right > box.right + 0.5 || b.left < box.left - 0.5);
    const out = { top: Math.round(box.top), bottom: Math.round(box.bottom), over: s.scrollHeight - s.clientHeight, overX: s.scrollWidth - s.clientWidth, vh: innerHeight, minH, outside };
    return out;
  }, { ts, which });
  const fits = r.top >= 0 && r.bottom <= r.vh && r.over <= 0 && r.overX <= 0 && r.minH >= 48 && !r.outside;
  if (!fits) bad++;
  if (shots) await tab.screenshot({ path: path.join(shots, `volume-${size}-${which}.png`) });
  if (which === "bar") await tab.evaluate(() => document.getElementById("viewerbar").remove());
  console.log(`${fits ? "fits" : "FAIL"}  ${size.padEnd(6)} volume ${which.padEnd(7)}  ${r.top}-${r.bottom} of ${r.vh}, over ${r.over}/${r.overX}, smallest button ${r.minH} px${r.outside ? ", a button off the edge" : ""}`);
}

await browser.close();
srv.close();
console.log(bad ? `sheet-fit: ${bad} case(s) do not fit` : "sheet-fit: every case fits");
process.exit(bad ? 1 : 0);
