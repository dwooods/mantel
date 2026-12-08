#!/usr/bin/env node
// Is "+ Add" wired right on the real Photos screen (David, 2026-11-29)? (The header's button; "From a phone" and "From a USB stick".) Bundles public/panel.mjs
// (with the real panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/*
// answered by a fake. Checks: the header button shows on Photos only when the Pi has a way to add; with one way it opens the sheet,
// with both ways it opens the "Add photos" step first (Back and Escape go one level back); the phone sheet reads the address afresh and shows the Pi's QR code and the address; the sheet takes every tap
// (a photo behind it does not start the slideshow); Close and Escape close it and re-read the photo list;
// an answer after Close is dropped; a failed read, uploads turned off, no network and a malformed code each
// say so with no code shown. Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the Photos screen or panel.mjs:
//   npm i --no-save jsdom puppeteer-core && node scripts/photos-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("photos-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const publicRoot = { name: "public-root", setup(build) { build.onResolve({ filter: /^\/[^/]+\.mjs$/ }, (a) => ({ path: path.join(root, a.path) })); } };
const bundle = await esbuild.build({ entryPoints: [path.join(root, "panel.mjs")], bundle: true, format: "iife", write: false, plugins: [publicRoot] });
const code = bundle.outputFiles[0].text;
const html = fs.readFileSync(path.join(root, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<link[^>]*>/g, "");


const TZ = "America/Los_Angeles";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A real code from src/qr.ts's shape (built), so the page's shape check sees what the Pi sends.
const { qrSvg } = await import(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "qr.js"));
const URL_ = "http://192.168.1.50:8789";
const QR = qrSvg(URL_);

async function load(firstInfo, idleSeconds = 300, itemsIn = null) {
  const settings = {
    screensaver: { weather: true, clock: true, events: true, meals: true }, schedule: { enabled: false, weekdays: [], weekends: [] }, sleep: { enabled: false, from: 1200, to: 420 }, idleSeconds,
    slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 }, calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" },
    calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false }, mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
    mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 }, textSize: "medium", themes: true, home: null,
  };
  const data = { today, timezone: TZ, events: { status: "ok", items: [] }, meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [] }, labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" } };
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const box = { deletes: [], deleteStatus: 200, deleteBody: { ok: true }, paused: false, resumes: [], discards: [], infoAsks: 0, info: firstInfo, delay: 0, fail: false, refreshes: 0, starts: 0, startArgs: [], steps: [] };
  const fakeFetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1:8788")) throw new TypeError("Failed to fetch");
    if (u.startsWith("/api/settings")) return reply({ settings, persistent: true });
    if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data });
    if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
    if (u === "/api/photos/delete") {
      box.deletes.push({ method: opts && opts.method, type: opts && opts.headers && opts.headers["Content-Type"], body: opts && opts.body });
      if (box.deleteDelay) await wait(box.deleteDelay);
      return reply(box.deleteBody, box.deleteStatus);
    }
    if (u === "/api/upload/info") {
      box.infoAsks++;
      // The answer is fixed when asked, not when it lands (lesson 124), so a slow old answer stays old.
      const info = box.info;
      const fail = box.fail;
      const delay = box.delay;
      if (delay) await wait(delay);
      if (fail) return reply({}, 503);
      return reply(info);
    }
    return reply({}, 503);
  };
  const dom = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  window.fetch = fakeFetch;
  // jsdom has no ResizeObserver; keep the callback so a check can say "the layout changed".
  window.ResizeObserver = class { constructor(cb) { box.resize = cb; } observe() {} disconnect() {} };
  const NOON = Date.now() - 3600e3;
  const items = itemsIn || [{ id: "fedcba9876543210", type: "image", source: "upload", at: NOON }, { id: "0123456789abcdef", type: "image", source: "nas", at: NOON - 5 * 86400e3 }];
  window.MantelShow = {
    weather: () => null, icon: () => null, items: () => items.slice(), configure() {}, claim() {}, release() {}, stop() {},
    start(...args) { box.starts++; box.startArgs.push(args); },
    pause() { box.paused = true; },
    resume(ms) { box.paused = false; box.resumes.push(ms); },
    discard(id, ms) { box.discards.push([id, ms]); const at = items.findIndex((i) => i.id === id); if (at >= 0) items.splice(at, 1); return box.leftOverride !== undefined ? box.leftOverride : items.length; },
    step(by, hold) { box.steps.push([by, hold]); },
    refresh: async () => { box.refreshes++; return items.length; },
  };
  const errors = [];
  window.addEventListener("error", (e) => errors.push(e.message));
  window.eval(code);
  await wait(300);
  const $ = (s) => window.document.querySelector(s);
  const tap = async (sel) => {
    const el = typeof sel === "string" ? $(sel) : sel;
    if (!el) throw new Error("nothing to tap: " + sel);
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await wait(120);
  };
  const key = async (k) => { window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true })); await wait(30); };
  return { window, $, tap, key, box, errors, close: () => window.close() };
}

const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const ON = { on: true, url: URL_, name: "raspberrypi.local:8789", qr: QR, wifi: "Home Net" };

{
  const p = await load({ on: false });
  await p.tap('#rail button[data-view="photos"]');
  check(p.window.document.querySelectorAll("[data-photo]").length === 2, "the Photos grid shows the photos");
  check(p.$("#addbtn").hidden, "no + Add on Photos when the Pi has no way to add");
  check(!p.$("[data-phone-open]") && !/Add from phone/.test(p.$("#pview").textContent), "and no Add from phone button in the row under the header");
  check(!p.$(".photos-note"), "no note line above the grid when there are photos");
  check(/Today/.test(p.$(".photos-day")?.textContent ?? ""), "the newest photos sit under a Today heading");
  check(p.window.document.querySelectorAll(".photos-day").length === 2, "an older day gets its own heading");
  check(!p.$("#pweek .week-bar"), "no page bar when everything fits (unmeasured or one page)");
  check(p.$('[data-photo="fedcba9876543210"]')?.getAttribute("aria-label") === "Photo added from a phone", "each tile says where its photo came from");

  // Uploads switched on while the page is open (the server restarts; the page does not reload):
  // opening Photos again asks again, and the button appears with no reload (David, 2026-11-29).
  p.box.info = ON;
  await p.tap('#rail button[data-view="calendar"]');
  const asks = p.box.infoAsks;
  await p.tap('#rail button[data-view="photos"]');
  await wait(100);
  check(p.box.infoAsks === asks + 1, "opening Photos asks the Pi again");
  check(!p.$("#addbtn").hidden && p.$("#addbtn").getAttribute("aria-label") === "Add photos", "uploads switched on while the page was open: + Add appears without a reload");
  p.box.info = { on: false };
  await p.tap('#rail button[data-view="calendar"]');
  await p.tap('#rail button[data-view="photos"]');
  await wait(100);
  check(p.$("#addbtn").hidden, "and switched off again: it goes");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

{
  const p = await load(ON);
  await p.tap('#rail button[data-view="photos"]');
  const btn = p.$("#addbtn");
  check(!btn.hidden && btn.textContent.replace(/\s+/g, " ").trim() === "+ Add", "+ Add shows in the header when uploads are on, with the same text as the calendar's");
  check(btn.closest("header") !== null && !btn.closest("#pview"), "it is in the header, not under it");
  check(btn.getAttribute("aria-label") === "Add photos", "its spoken label says what it adds");
  const asksBefore = p.box.infoAsks;
  p.box.delay = 200;
  btn.focus(); // a real tap focuses the button; jsdom's synthetic click does not
  check(p.window.document.activeElement === btn, "(control) the button holds focus before the tap");
  btn.dispatchEvent(new p.window.MouseEvent("click", { bubbles: true }));
  await wait(40);
  check(!p.$("#sheet").hidden && /Getting the code ready/.test(p.$("#sheet").textContent), "the sheet opens with the loading line");
  await wait(300);
  p.box.delay = 0;
  check(p.box.infoAsks === asksBefore + 1, "opening reads the address afresh");
  check(p.$("#sheet h2")?.textContent === "Add photos from a phone", "its title names the job");
  // jsdom writes <rect/> back as <rect></rect>, so compare what was drawn: the path of dark modules.
  const sentPath = QR.match(/<path d="([^"]*)"/)[1];
  check(p.$("#sheet .phone-qr svg path")?.getAttribute("d") === sentPath, "it shows the Pi's QR code as sent");
  check(p.$("#sheet .phone-url")?.textContent === URL_, "and the address it holds");
  check(p.$("#sheet .phone-wifi")?.textContent === "Home Net", "and names the Wi-Fi to join");
  check(p.window.document.activeElement !== btn, "the button let go of focus (no ring left after Close)");
  check(!p.$("#sheet [data-phone=back]"), "one way only: the phone sheet opened straight, with no Back");
  check(!p.$("#sheet .btn-primary"), "no main action (nothing to commit)");
  await p.tap('[data-photo="0123456789abcdef"]');
  check(!p.$("#sheet").hidden && p.box.starts === 0, "the sheet takes every tap: a photo behind it does not start the slideshow");
  await p.tap('[data-phone="close"]');
  check(p.$("#sheet").hidden, "Close closes it");
  await wait(50);
  check(p.box.refreshes === 1, `closing re-reads the photo list (${p.box.refreshes})`);
  await p.tap("#addbtn");
  check(!p.$("#sheet").hidden, "it opens again");
  await p.key("Escape");
  check(p.$("#sheet").hidden, "Escape closes it");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

{
  const p = await load(ON);
  await p.tap('#rail button[data-view="photos"]');
  p.box.delay = 300;
  p.$("#addbtn").dispatchEvent(new p.window.MouseEvent("click", { bubbles: true }));
  await wait(40);
  await p.tap('[data-phone="close"]');
  await wait(400);
  check(p.$("#sheet").hidden, "an answer after Close is dropped (the sheet stays shut)");
  p.box.delay = 0;

  // A slow "off" answer for a sheet that was closed lands after the sheet was opened again and read "on":
  // it must not hide the button.
  p.box.info = { on: false };
  p.box.delay = 400;
  p.$("#addbtn").dispatchEvent(new p.window.MouseEvent("click", { bubbles: true }));
  await wait(40);
  await p.tap('[data-phone="close"]');
  p.box.info = ON;
  p.box.delay = 0;
  await p.tap("#addbtn");
  await wait(500);
  check(p.$("#sheet .phone-qr svg"), "a stale answer does not replace the new sheet's code");
  await p.tap('[data-phone="close"]');
  await wait(60);
  check(!p.$("#addbtn").hidden, "and does not hide the button while uploads are on");

  p.box.fail = true;
  await p.tap("#addbtn");
  check(/try again in a minute/.test(p.$("#sheet").textContent) && !p.$("#sheet svg"), "a failed read says so, with no code");
  await p.tap('[data-phone="close"]');
  p.box.fail = false;

  p.box.info = { on: true, url: null, name: "raspberrypi.local:8789", qr: null };
  await p.tap("#addbtn");
  check(/not on the Wi-Fi/.test(p.$("#sheet").textContent) && !p.$("#sheet svg"), "no network: says so, with no code");
  await p.tap('[data-phone="close"]');

  p.box.info = { ...ON, qr: '<svg onload="alert(1)"></svg>' };
  await p.tap("#addbtn");
  check(!p.$("#sheet svg") && !/onload/.test(p.$("#sheet").innerHTML), "a malformed code is never put on the wall");
  await p.tap('[data-phone="close"]');

  p.box.info = { on: false };
  await p.tap("#addbtn");
  check(/not turned on for this wall/.test(p.$("#sheet").textContent), "uploads turned off since load: says so");
  await p.tap('[data-phone="close"]');
  await wait(60);
  check(p.$("#addbtn").hidden, "and the button is gone after Close");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

// Both ways on: + Add opens the "Add photos" step; the phone sheet has Back; Escape is Back, then Close.
{
  const p = await load({ ...ON, usb: true });
  await p.tap('#rail button[data-view="photos"]');
  await wait(100);
  check(!p.$("#addbtn").hidden, "with both ways on, + Add shows");
  await p.tap("#addbtn");
  check(!p.$("#sheet").hidden && p.$("#sheet h2")?.textContent === "Add photos", "it opens the Add photos step");
  const ways = [...p.window.document.querySelectorAll("#sheet [data-photos-add]")].map((b) => `${b.dataset.photosAdd}:${b.textContent}`);
  check(JSON.stringify(ways) === JSON.stringify(["close:Close", "phone:From a phone", "usb:From a USB stick"]), `Close, From a phone, From a USB stick (${ways.join(" | ")})`);
  check(!p.$("#sheet .btn-primary") && p.box.infoAsks >= 1, "no main action (nothing is written from it)");
  await p.tap('[data-photo="0123456789abcdef"]');
  check(!p.$("#sheet").hidden && p.box.starts === 0, "the step takes every tap: a photo behind it does not start the slideshow");
  await p.tap('[data-photos-add="close"]');
  check(p.$("#sheet").hidden, "Close closes the step");
  await p.tap("#addbtn");
  await p.key("Escape");
  check(p.$("#sheet").hidden, "Escape closes the step");
  await p.tap("#addbtn");
  const asks = p.box.infoAsks;
  await p.tap('[data-photos-add="phone"]');
  await wait(200);
  check(p.box.infoAsks === asks + 1 && p.$("#sheet h2")?.textContent === "Add photos from a phone" && !!p.$("#sheet .phone-qr svg"), "From a phone opens the QR sheet, reading the address afresh");
  check(!!p.$("#sheet [data-phone=back]") && !!p.$("#sheet [data-phone=close]"), "which has Back and Close");
  await p.tap("[data-phone=back]");
  check(p.$("#sheet h2")?.textContent === "Add photos", "Back returns to the step");
  await p.tap('[data-photos-add="phone"]');
  await wait(200);
  await p.key("Escape");
  check(p.$("#sheet h2")?.textContent === "Add photos", "Escape on the phone sheet is Back, one level");
  await p.tap('[data-photos-add="phone"]');
  await wait(200);
  await p.tap("[data-phone=close]");
  check(p.$("#sheet").hidden, "Close on the phone sheet leaves everything");
  await wait(50);
  check(p.box.refreshes >= 1, "and re-reads the photo list");
  // The same button on the other screens still adds what it did (and its label follows the screen).
  await p.tap('#rail button[data-view="calendar"]');
  check(!p.$("#addbtn").hidden && p.$("#addbtn").getAttribute("aria-label") === "Add event" && p.$("#addbtn").dataset.add === "open" && p.$("#addbtn").dataset.photosAddOpen === undefined, "back on the calendar it adds an event");
  await p.tap('#rail button[data-view="meals"]');
  check(p.$("#addbtn").getAttribute("aria-label") === "Add meal" && p.$("#addbtn").dataset.photosAddOpen === undefined, "on Meals it adds a meal");
  await p.tap('#rail button[data-view="photos"]');
  check(p.$("#addbtn").getAttribute("aria-label") === "Add photos" && p.$("#addbtn").dataset.add === undefined && p.$("#addbtn").dataset.mealAddOpen === undefined, "and on Photos it adds photos again");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

// A USB-only answer would open nothing yet (step 4 builds it): no step with one way, and nothing happens
// rather than a wrong sheet. A bad answer's usb that is not a real true is off.
{
  const p = await load({ ...ON, usb: "true" });
  await p.tap('#rail button[data-view="photos"]');
  await p.tap("#addbtn");
  check(p.$("#sheet h2")?.textContent === "Add photos from a phone", "usb that is not a real true is off: the phone sheet opens straight");
  p.close();
}

// The slideshow from a touched photo (David, 2026-11-29): held 20 s; a swipe moves through the photos and
// stays in the slideshow; a tap goes back to Photos. Left alone, the slideshow's tap goes to the calendar.
{
  const p = await load({ on: false });
  const press = async (type, x, y) => {
    p.window.document.dispatchEvent(new p.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
    await wait(20);
  };
  const swipe = async (dx, dy = 0) => { await press("pointerdown", 900, 500); await press("pointerup", 900 + dx, 500 + dy); await wait(80); };
  const inShow = () => p.window.document.body.classList.contains("mode-panel") === false && p.$("#panel").hidden;
  const onPhotos = () => !p.$("#panel").hidden && p.$('#rail button[data-view="photos"]')?.classList.contains("on");
  await p.tap('#rail button[data-view="photos"]');
  await p.tap('[data-photo="fedcba9876543210"]');
  check(inShow(), "touching a photo starts the slideshow");
  const last = p.box.startArgs.at(-1) ?? [];
  check(last[0] === "fedcba9876543210" && last[1] === 20000, `from that photo, held 20 seconds (${JSON.stringify(last)})`);
  await wait(800);
  await swipe(-220);
  check(inShow() && JSON.stringify(p.box.steps.at(-1)) === "[1,20000]", "a right-to-left swipe shows the next photo and stays in the slideshow");
  await swipe(220);
  check(inShow() && JSON.stringify(p.box.steps.at(-1)) === "[-1,20000]", "a left-to-right swipe shows the one before");
  const before = p.box.steps.length;
  p.window.document.dispatchEvent(new p.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  await wait(30);
  check(inShow() && p.box.steps.length === before + 1 && p.box.steps.at(-1)[0] === 1, "the right arrow key swipes too");
  await swipe(20, 300);
  check(!inShow() && onPhotos(), "an up-and-down drag is a tap: back to Photos, where it started");
  check(p.box.steps.length === before + 1, "and it moved no photo");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

// Left alone (idle 1 s here), the wall's own slideshow: a swipe moves through it; a tap goes to the calendar.
{
  const p = await load({ on: false }, 1);
  const press = async (type, x, y) => {
    p.window.document.dispatchEvent(new p.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
    await wait(20);
  };
  const inShow = () => p.$("#panel").hidden;
  await p.tap('#rail button[data-view="photos"]');
  const startsBefore = p.box.startArgs.length;
  // The page checks the idle time every 5 seconds.
  for (let i = 0; i < 120 && !inShow(); i++) await wait(100);
  check(inShow(), "left alone, the wall goes to its slideshow");
  const startedWith = p.box.startArgs[startsBefore];
  check(Array.isArray(startedWith) && startedWith[0] === undefined && startedWith[1] === undefined, `the idle slideshow starts anywhere at the usual time, no hold (${JSON.stringify(startedWith)})`);
  await press("pointerdown", 900, 500);
  await press("pointerup", 650, 510);
  check(inShow() && JSON.stringify(p.box.steps.at(-1)) === "[1,20000]", "a swipe in the idle slideshow shows the next photo and stays");
  await press("pointerdown", 900, 500);
  await press("pointerup", 902, 501);
  await wait(60);
  check(!inShow() && p.$('#rail button[data-view="calendar"]')?.classList.contains("on"), "a tap goes to the calendar (not Photos, where it was left)");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}


{
  // Paging (David, 2026-11-30): many photos over several days, a measured view (jsdom has no layout, so the
  // numbers are given), a bar in the header, swipe and arrow keys turn pages, and the bar is Photos-only.
  const DAY = 86400e3;
  const many = [];
  for (let d = 0; d < 6; d++) for (let k = 0; k < 14; k++) many.push({ id: `a${d}${String(k).padStart(2, "0")}`.padEnd(16, "0"), type: "image", source: "nas", at: Date.now() - (d * 3 + 1) * DAY - k * 1000 });
  many.reverse(); // the server lists oldest first
  const p = await load({ on: false }, 300, many);
  const v = p.$("#pview");
  v.style.fontSize = "16px";
  Object.defineProperty(v, "clientWidth", { get: () => 1000, configurable: true });
  Object.defineProperty(v, "clientHeight", { get: () => 420, configurable: true });
  await p.tap('#rail button[data-view="photos"]');
  const shown = () => [...p.window.document.querySelectorAll("[data-photo]")].map((e) => e.getAttribute("data-photo"));
  check(!!p.$("#pweek .week-bar") && /Page 1 of \d+/.test(p.$("#pweek").textContent), "a page bar shows in the header when the photos need several pages");
  const first = shown();
  check(first.length > 0 && first.length < many.length, "one page shows only what fits");
  check(p.$('[data-photos-page="-1"]').disabled && !p.$('[data-photos-page="1"]').disabled, "on page 1 the newer arrow is off and the older one is on");
  await p.tap('[data-photos-page="1"]');
  check(/Page 2 of/.test(p.$("#pweek").textContent) && shown()[0] !== first[0], "the older arrow turns to the next page");
  await p.key("ArrowLeft");
  check(/Page 1 of/.test(p.$("#pweek").textContent), "ArrowLeft goes back a page");
  await p.key("ArrowRight");
  check(/Page 2 of/.test(p.$("#pweek").textContent), "ArrowRight goes on a page");
  // The grid is measured again when the layout settles (the first draw can come before the font): a shorter view means more pages.
  const before = Number(/of (\d+)/.exec(p.$("#pweek").textContent)[1]);
  Object.defineProperty(v, "clientHeight", { get: () => 300, configurable: true });
  p.box.resize();
  await wait(60);
  check(Number(/of (\d+)/.exec(p.$("#pweek").textContent)[1]) > before, "a layout change re-measures the grid and the page count follows");
  Object.defineProperty(v, "clientHeight", { get: () => 420, configurable: true });
  p.box.resize();
  await wait(60);
  check(Number(/of (\d+)/.exec(p.$("#pweek").textContent)[1]) === before, "and back again");
  const swipe = (dx) => {
    const mk = (type, x) => { const e = new p.window.Event(type, { bubbles: true }); e.isPrimary = true; e.clientX = x; e.clientY = 200; return e; };
    v.dispatchEvent(mk("pointerdown", 500));
    v.dispatchEvent(mk("pointerup", 500 + dx));
  };
  swipe(-300); await wait(60);
  check(/Page 3 of/.test(p.$("#pweek").textContent), "a swipe left turns to older photos");
  swipe(300); await wait(60);
  check(/Page 2 of/.test(p.$("#pweek").textContent), "a swipe right turns back");
  const lastPage = Number(/of (\d+)/.exec(p.$("#pweek").textContent)[1]);
  for (let i = 0; i < lastPage + 2; i++) await p.key("ArrowRight");
  check(new RegExp(`Page ${lastPage} of`).test(p.$("#pweek").textContent) && p.$('[data-photos-page="1"]').disabled, "the last page stops at the end, the older arrow off");
  await p.tap('#rail button[data-view="calendar"]');
  check(!/Page \d+ of/.test(p.$("#pweek").textContent), "the page bar is gone on other screens");
  await p.tap('#rail button[data-view="photos"]');
  check(/Page 1 of/.test(p.$("#pweek").textContent), "coming back to Photos starts on page 1");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}


{
  // Delete from the held photo (David, 2026-11-30): no bar on the photo; a tap leaves as ever, and a finger held still on it
  // asks "Delete this photo?" (Delete, Cancel). The question names the photo, holds the slideshow, and a touch on it never leaves.
  const NOW = Date.now();
  const mine = () => [
    { id: "aaaaaaaaaaaaaaaa", type: "image", source: "upload", at: NOW - 3600e3 },
    { id: "bbbbbbbbbbbbbbbb", type: "image", source: "nas", at: NOW - 86400e3 * 3 },
    { id: "cccccccccccccccc", type: "image", source: "usb", at: NOW - 86400e3 * 4 },
  ];
  const p = await load({ on: false }, 300, mine());
  const doc = p.window.document;
  const shown = (id) => doc.dispatchEvent(new p.window.CustomEvent("mantel-photo", { detail: { id } }));
  const ptr = (type, target, x = 100, y = 100) => { const e = new p.window.Event(type, { bubbles: true }); e.isPrimary = true; e.clientX = x; e.clientY = y; target.dispatchEvent(e); };
  const press = async (target = doc.body, ms = 680) => { ptr("pointerdown", target); await wait(ms); ptr("pointerup", target); await wait(30); };
  await p.tap('#rail button[data-view="photos"]');
  check(p.$("#showui").hidden, "nothing over the grid");
  await p.tap('[data-photo="aaaaaaaaaaaaaaaa"]');
  check(p.$("#showui").hidden && !/Back to Photos|Delete/.test(p.$("#showui").textContent), "a held photo has no bar and no button on it");
  check(p.$("#panel").hidden, "(control) the slideshow is up");

  // Before the photo is up there is nothing to name: a long press does nothing, and is not a tap either.
  await press();
  check(!p.$(".sheet-wrap") && p.$("#panel").hidden, "a long press before the photo is up asks nothing and does not leave");
  shown("aaaaaaaaaaaaaaaa");

  // A finger that moves is a swipe, not a long press.
  ptr("pointerdown", doc.body, 100, 100);
  ptr("pointermove", doc.body, 300, 100);
  await wait(680);
  ptr("pointerup", doc.body, 300, 100);
  await wait(30);
  check(!p.$(".sheet-wrap") && p.box.steps.length === 1, "a finger that moves 200 px swipes to the next photo and asks nothing");
  p.box.steps.length = 0;
  // A short press is a tap: it leaves, and a long press that ended before the time did not open anything.
  ptr("pointerdown", doc.body); await wait(100); ptr("pointerup", doc.body); await wait(50);
  check(!p.$(".sheet-wrap") && !p.$("#panel").hidden, "a tap leaves the slideshow for Photos, as before");
  await wait(800);
  await p.tap('[data-photo="aaaaaaaaaaaaaaaa"]');
  shown("aaaaaaaaaaaaaaaa");

  // A long press asks.
  await press();
  check(!!p.$(".sheet-wrap") && /Delete this photo\?/.test(p.$("#showui").textContent), "a long press opens the question");
  check(p.$("#panel").hidden, "and lifting the finger after it is not a tap: the slideshow stays");
  check(/^From today\. It is removed from the wall\.$/.test(p.$(".sheet-wrap .sheet-note").textContent), "it names the photo by its day and says it is removed from the wall");
  check(/Cancel/.test(p.$(".sheet-wrap header").textContent) && !!p.$('[data-show="delete-commit"]'), "it offers Cancel and Delete");
  check(p.box.paused, "the slideshow is held while the question is open");
  check(p.box.deletes.length === 0, "nothing is deleted yet");
  ptr("pointerdown", p.$(".sheet-wrap")); ptr("pointerup", p.$(".sheet-wrap"));
  await wait(50);
  check(!!p.$(".sheet-wrap") && p.$("#panel").hidden, "a touch on the question does not leave the slideshow");
  await p.key("ArrowRight");
  check(p.box.steps.length === 0, "arrow keys do not move the photo under the question");
  await p.tap('[data-show="close"]');
  check(!p.$(".sheet-wrap") && !p.box.paused && p.box.resumes.at(-1) === 20000, "Cancel leaves it as it was and holds the photo another 20 seconds");
  check(p.box.deletes.length === 0, "and deleted nothing");
  await press();
  await p.key("Escape");
  check(!p.$(".sheet-wrap") && p.$("#panel").hidden, "Escape closes the question and stays in the slideshow");

  // A failed delete says so and can be tried again; the photo stays.
  p.box.deleteStatus = 500; p.box.deleteBody = { ok: false, error: "failed" };
  await press();
  await p.tap('[data-show="delete-commit"]');
  await wait(60);
  check(/Couldn't delete the photo/.test(p.$(".sheet-wrap").textContent) && p.box.discards.length === 0, "a failed delete says so in one plain sentence and removes nothing");
  check(p.box.deletes.length === 1 && p.box.deletes[0].method === "POST" && p.box.deletes[0].type === "application/json" && JSON.parse(p.box.deletes[0].body).id === "aaaaaaaaaaaaaaaa" && Object.keys(JSON.parse(p.box.deletes[0].body)).length === 1, "the request is a JSON POST with the photo's id and nothing else");
  check(!p.$('[data-show="delete-commit"]').disabled, "Delete can be tried again");

  // A request still out when Cancel is tapped is dropped.
  p.box.deleteStatus = 200; p.box.deleteBody = { ok: true }; p.box.deleteDelay = 150;
  await p.tap('[data-show="delete-commit"]');
  check(p.$('[data-show="delete-commit"]').disabled && /Deleting/.test(p.$(".sheet-wrap").textContent), "while the request is out the button reads Deleting and is off");
  await p.tap('[data-show="close"]');
  await wait(250);
  check(p.box.discards.length === 0 && !p.$(".sheet-wrap"), "an answer after Cancel is dropped");

  // A good delete: the slideshow moves on to the next photo, held 20 seconds, with nothing else on screen.
  p.box.deleteDelay = 0;
  await press();
  await p.tap('[data-show="delete-commit"]');
  await wait(60);
  check(p.box.discards.length === 1 && p.box.discards[0][0] === "aaaaaaaaaaaaaaaa" && p.box.discards[0][1] === 20000, "a delete takes the photo out of the slideshow and holds the next one 20 seconds");
  check(!p.$(".sheet-wrap") && p.$("#showui").hidden && p.$("#panel").hidden, "the question closes and the slideshow carries on (not back at Photos)");

  // A NAS photo is deleted the same way, with the same question (David, 2026-11-30): the back end deals with it differently.
  shown("bbbbbbbbbbbbbbbb");
  await press();
  check(!!p.$(".sheet-wrap") && /^From \w{3}, \w{3} \d+\. It is removed from the wall\.$/.test(p.$(".sheet-wrap .sheet-note").textContent) && !/NAS/.test(p.$("#showui").textContent), "a NAS photo asks the same question, and does not mention the NAS");
  await p.tap('[data-show="close"]');

  // A tap leaves, and Photos shows the photos that are left.
  ptr("pointerdown", doc.body); await wait(100); ptr("pointerup", doc.body); await wait(50);
  check(!p.$("#panel").hidden && p.$("#showui").hidden, "a tap returns to Photos");
  check(p.window.document.querySelectorAll("[data-photo]").length === 2, "Photos shows the photos that are left");

  // The last photo: nothing left to show, so it goes back to Photos.
  await wait(800); // the touch that left the slideshow is swallowed for a moment
  await p.tap('[data-photo="cccccccccccccccc"]');
  shown("cccccccccccccccc");
  p.box.leftOverride = 0;
  await press();
  await p.tap('[data-show="delete-commit"]');
  await wait(60);
  check(!p.$("#panel").hidden && p.$("#showui").hidden && /Deleted\./.test(p.$("#toast").textContent), "the last photo gone: back at Photos with a toast, nothing left to show");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

// The X on a Photos tile (David's card, 2026-12-07): the same question, asked over the grid; nothing is deleted until Delete.
{
  const NOW = Date.now();
  const p = await load({ on: false }, 300, [
    { id: "aaaaaaaaaaaaaaaa", type: "image", source: "upload", at: NOW - 3600e3 },
    { id: "bbbbbbbbbbbbbbbb", type: "image", source: "nas", at: NOW - 86400e3 * 3 },
  ]);
  await p.tap('#rail button[data-view="photos"]');
  check(p.window.document.querySelectorAll("[data-photo]").length === 2 && p.window.document.querySelectorAll("[data-photo-del]").length === p.window.document.querySelectorAll("[data-photo]").length, "every photo on Photos has an X");
  await p.tap('[data-photo-del="aaaaaaaaaaaaaaaa"]');
  check(/Delete this photo\?/.test(p.$("#sheet").textContent) && !p.$("#sheet").hidden, "the X asks first");
  check(!p.$("#panel").hidden && p.box.starts === 0, "and does not open the slideshow");
  check(p.box.deletes.length === 0, "nothing is deleted yet");
  await p.tap('[data-photo="bbbbbbbbbbbbbbbb"]');
  check(p.box.starts === 0 && /Delete this photo\?/.test(p.$("#sheet").textContent), "a photo behind the question does not start the slideshow");
  await p.tap('[data-photo-del="close"]');
  check(p.$("#sheet").hidden && p.box.deletes.length === 0, "Cancel closes it and deletes nothing");
  p.box.deleteStatus = 500; p.box.deleteBody = { ok: false, error: "failed" };
  await p.tap('[data-photo-del="aaaaaaaaaaaaaaaa"]');
  await p.tap('[data-photo-del="commit"]');
  await wait(60);
  check(/Couldn't delete the photo/.test(p.$("#sheet").textContent) && p.box.deletes.length === 1 && JSON.parse(p.box.deletes[0].body).id === "aaaaaaaaaaaaaaaa", "a failed delete says so; the request names the photo");
  p.box.deleteStatus = 200; p.box.deleteBody = { ok: true };
  const before = p.box.refreshes;
  await p.tap('[data-photo-del="commit"]');
  await wait(60);
  check(p.$("#sheet").hidden && /Deleted\./.test(p.$("#toast").textContent) && p.box.refreshes > before, "Delete closes the question, says Deleted. and re-reads the photo list");
  check(p.box.discards.length === 0 && p.box.starts === 0, "the slideshow is not started or touched");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

if (failures.length) { console.error(`photos-wiring: ${failures.length} failed`); process.exit(1); }
console.log("photos-wiring: all checks passed");
process.exit(0);
