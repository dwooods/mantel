#!/usr/bin/env node
// Is the USB picker wired right on the real Photos screen (step 4, 2026-12-01)? Bundles public/panel.mjs (with the real
// panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/* answered by a fake. Checks:
// + Add goes straight to the picker when USB is the only way, and through the "Add photos" step (Back and Escape one
// level) when phone uploads are on too; no stick says so and the sheet watches for one (every 2 s, only while open); twelve tiles a page with a page bar
// (arrows and arrow keys); a tap picks and unpicks; Pick all and Clear; Add sends one JSON request per photo with the
// stick's and photo's keys only, the button counts "Adding n of N", a busy wall is waited for, success closes with a toast
// and re-reads the photos, a failed photo is marked and stays picked, a stick taken out stops the run, Close mid-way stops
// it; the sheet takes every tap; a stick's name is escaped. Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the USB picker or panel.mjs:
//   npm i --no-save jsdom && node scripts/usb-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("usb-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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
  const box = { stickAsks: 0, sticksFail: false, sticks: [], photos: [], photoAsks: [], imports: [], importScript: [], importDelay: 0, deletes: [], deleteStatus: 200, deleteBody: { ok: true }, paused: false, resumes: [], discards: [], infoAsks: 0, info: firstInfo, delay: 0, fail: false, refreshes: 0, starts: 0, startArgs: [], steps: [] };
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
    if (u === "/api/usb/sticks") {
      box.stickAsks++;
      return box.sticksFail ? reply({}, 500) : reply({ sticks: box.sticks });
    }
    if (u.startsWith("/api/usb/photos?")) {
      box.photoAsks.push(u);
      return reply({ photos: box.photos });
    }
    if (u === "/api/usb/import") {
      const body = JSON.parse(opts.body);
      box.imports.push({ method: opts.method, type: opts.headers && opts.headers["Content-Type"], body });
      if (box.importDelay) await wait(box.importDelay);
      const scripted = box.importScript.shift();
      const status = scripted ?? 200;
      return reply(status === 200 ? { ok: true } : { ok: false }, status);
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
const K = (i) => i.toString(16).padStart(16, "0");
const STICK = { key: K(1), label: "NO NAME" };
const PHOTOS = Array.from({ length: 14 }, (_v, i) => ({ id: K(100 + i), at: Date.UTC(2024, 5, 1) - i * 86400e3 }));
const ONLY_USB = { on: false, usb: true };
const BOTH = { on: true, usb: true, url: URL_, name: "raspberrypi.local:8789", qr: QR, wifi: "Home Net" };
const tiles = (p) => [...p.window.document.querySelectorAll(".usb-tile")];
const mainBtn = (p) => p.$(".usb-acts .btn:last-child");

{
  const p = await load(ONLY_USB);
  p.box.sticks = [];
  await p.tap('#rail button[data-view="photos"]');
  check(!p.$("#addbtn").hidden, "+ Add shows on Photos when USB is the only way to add");
  await p.tap("#addbtn");
  check(!!p.$(".usb-sheet") && !p.$(".photos-add"), "with one way, + Add opens the picker at once, no step");
  check(!p.$('[data-usb="back"]'), "and it has no Back (nothing to go back to)");
  check(/No USB stick found/.test(p.$(".usb-sheet").textContent) && /Waiting for a stick/.test(p.$(".usb-sheet").textContent), "no stick in: it says so, and that it is waiting for one");
  check(!p.$('[data-usb="again"]'), "with no stick there is no Look again: the sheet watches by itself");
  await wait(2300);
  check(p.box.stickAsks === 2 && !tiles(p).length, `it asks again about every 2 s while waiting (asked ${p.box.stickAsks} times)`);
  p.box.sticks = [STICK];
  p.box.photos = PHOTOS;
  await wait(2300);
  check(tiles(p).length === 12, "a stick put in shows its first twelve photos with no tap");
  const asked = p.box.stickAsks;
  await wait(2300);
  check(p.box.stickAsks === asked, "once the photos show, it stops asking for sticks");
  check(p.box.photoAsks[0] === `/api/usb/photos?stick=${STICK.key}`, "the photos are read by the stick's key only");
  check(tiles(p).every((t) => /^\/api\/usb\/thumb\?stick=[0-9a-f]{16}&id=[0-9a-f]{16}$/.test(t.querySelector("img").getAttribute("src"))), "each tile's small copy is asked for by keys only");
  // Rubric tracker row 21: a tile says Loading until its small copy arrives, and No preview if it fails.
  check(tiles(p).every((t) => t.classList.contains("usb-loading")), "each tile starts with the loading look");
  tiles(p)[0].querySelector("img").dispatchEvent(new p.window.Event("load"));
  tiles(p)[1].querySelector("img").dispatchEvent(new p.window.Event("error"));
  check(!tiles(p)[0].classList.contains("usb-loading") && !tiles(p)[0].classList.contains("usb-nopreview"), "a loaded tile drops the loading look");
  check(!tiles(p)[1].classList.contains("usb-loading") && tiles(p)[1].classList.contains("usb-nopreview"), "a tile whose copy fails says No preview");
  check(tiles(p)[2].classList.contains("usb-loading"), "the others keep the loading look until theirs arrive");
  check(/Page 1 of 2/.test(p.$(".usb-pages").textContent), "a page bar when there are more than twelve");
  check(mainBtn(p).disabled && /Pick photos/.test(mainBtn(p).textContent), "nothing picked: the main button is not ready and says what to do");
  await p.tap('[data-usb="next"]');
  check(tiles(p).length === 2 && /Page 2 of 2/.test(p.$(".usb-pages").textContent), "the next arrow turns the page");
  await p.key("ArrowLeft");
  check(/Page 1 of 2/.test(p.$(".usb-pages").textContent), "so do the arrow keys");
  const starts = p.box.starts;
  await p.tap(tiles(p)[0]);
  check(tiles(p)[0].getAttribute("aria-pressed") === "true" && /Add 1 photo$/.test(mainBtn(p).textContent.trim()), "a tap picks a photo and the button counts it");
  check(p.box.starts === starts, "the sheet takes the tap: no slideshow starts behind it");
  await p.tap(tiles(p)[0]);
  check(tiles(p)[0].getAttribute("aria-pressed") === "false", "a second tap unpicks it");
  await p.tap('[data-usb="all"]');
  check(/Add 14 photos/.test(mainBtn(p).textContent), "Pick all picks every photo on the stick, not only this page");
  await p.tap('[data-usb="none"]');
  check(/Pick photos/.test(mainBtn(p).textContent), "Clear unpicks them all");

  // Add two: one request per photo, JSON, keys only; the button counts; a busy wall is waited for.
  await p.tap(tiles(p)[1]);
  await p.tap(tiles(p)[2]);
  p.box.importScript = [503];
  p.box.importDelay = 150;
  const refreshes = p.box.refreshes;
  await p.tap('[data-usb="add"]');
  check(/Adding 1 of 2/.test(mainBtn(p).textContent) && mainBtn(p).disabled, "while it runs the button says Adding 1 of 2...");
  await wait(2600);
  check(p.box.imports.length === 3, `a busy answer is asked again (3 requests for 2 photos, saw ${p.box.imports.length})`);
  check(p.box.imports.every((r) => r.method === "POST" && r.type === "application/json" && Object.keys(r.body).sort().join() === "id,stick" && r.body.stick === STICK.key), "each request is a JSON POST with the stick's and photo's keys only");
  check(!p.$(".usb-sheet") && /Added 2 photos/.test(p.$("#toast").textContent) && !p.$("#toast").hidden, "all added: the sheet closes with a toast");
  check(p.box.refreshes > refreshes, "and the photo list is read again so they show at once");
  p.close();
}

{
  const p = await load(BOTH);
  p.box.sticks = [STICK, { key: K(2), label: "<b>Trip</b>" }];
  p.box.photos = PHOTOS.slice(0, 3);
  await p.tap('#rail button[data-view="photos"]');
  await p.tap("#addbtn");
  check(!!p.$(".photos-add") && !!p.$('[data-photos-add="usb"]'), "with phone uploads on too, + Add opens the Add photos step with From a USB stick");
  await p.tap('[data-photos-add="usb"]');
  check(!!p.$(".usb-sheet") && !!p.$('[data-usb="back"]'), "from the step, the picker has Back");
  check(p.$(".usb-sticks").innerHTML.includes("&lt;b&gt;Trip&lt;/b&gt;") && !p.$(".usb-sticks b"), "two sticks: chips by name, and a stick's name is text, not markup");
  await p.tap('[data-usb="back"]');
  check(!!p.$(".photos-add") && !p.$(".usb-sheet"), "Back returns to the step");
  await p.tap('[data-photos-add="usb"]');
  await p.key("Escape");
  check(!!p.$(".photos-add"), "Escape is Back there too");
  await p.tap('[data-photos-add="usb"]');

  // A photo that cannot be read: marked, kept picked, the rest added; the sheet stays with one sentence.
  await p.tap('[data-usb="all"]');
  p.box.imports = [];
  p.box.importScript = [200, 422, 200];
  await p.tap('[data-usb="add"]');
  await wait(400);
  check(!!p.$(".usb-sheet") && /Added 2 photos\. 1 photo could not be read/.test(p.$(".usb-sheet .banner").textContent), "a failed photo: the sheet stays and says what happened in one sentence");
  check(tiles(p)[1].querySelector(".usb-bad") && tiles(p)[0].querySelector(".usb-done") && /Add 1 photo/.test(mainBtn(p).textContent), "it is marked and stays picked to try again; the others are marked added");

  // The stick taken out mid-way: stop, say so.
  await p.tap(tiles(p)[2]);
  p.box.imports = [];
  p.box.importScript = [404, 200];
  await p.tap('[data-usb="add"]');
  await wait(400);
  check(p.box.imports.length === 1 && /taken out/.test(p.$(".usb-sheet .banner").textContent), "a stick taken out stops the run and says so");

  // Close mid-way: nothing more is sent.
  p.box.imports = [];
  p.box.importScript = [];
  p.box.importDelay = 200;
  await p.tap('[data-usb="all"]').catch(() => undefined);
  if (!p.$('[data-usb="all"]')) await p.tap('[data-usb="none"]'), await p.tap('[data-usb="all"]');
  await p.tap('[data-usb="add"]');
  await p.tap('[data-usb="close"]');
  await wait(800);
  check(!p.$(".usb-sheet") && p.box.imports.length === 1, `Close mid-way stops after the photo in hand (sent ${p.box.imports.length})`);
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

{
  // Photos already on the wall (David, 2026-12-01): dimmed with "Added", a tap refused with a sentence, Pick all
  // leaves them out, and an import the Pi refuses as already there (409) is marked, not counted as a failure.
  const p = await load(ONLY_USB);
  p.box.sticks = [STICK];
  p.box.photos = PHOTOS.slice(0, 5).map((x, i) => ({ ...x, added: i < 2 }));
  await p.tap('#rail button[data-view="photos"]');
  await p.tap("#addbtn");
  const t = tiles(p);
  check(t[0].classList.contains("usb-added") && /Added/.test(t[0].textContent) && t[0].getAttribute("aria-disabled") === "true" && !t[2].classList.contains("usb-added"), "a photo already on the wall is dimmed and says Added");
  check(/5 photos on the stick, 2 already on the wall/.test(p.$(".usb-sheet").textContent), "the hint counts what is already on the wall");
  await p.tap(`[data-usb-photo="${PHOTOS[0].id}"]`);
  check(!tiles(p)[0].classList.contains("on") && /That photo is already on the wall/.test(p.$(".usb-sheet").textContent) && /Pick photos/.test(mainBtn(p).textContent), "a tap on it is refused and the sheet says why");
  await p.tap(`[data-usb-photo="${PHOTOS[2].id}"]`);
  check(tiles(p)[2].classList.contains("on") && !/already on the wall\./.test(p.$(".banner") ? p.$(".banner").textContent : ""), "a tap on another photo picks it and clears that sentence");
  await p.tap('[data-usb="none"]');
  check(/Pick all 3/.test(p.$('[data-usb="all"]').textContent), "Pick all counts only the photos not on the wall");
  await p.tap('[data-usb="all"]');
  check(/Add 3 photos/.test(mainBtn(p).textContent), "and picks only those");
  p.box.importScript = [409, 200, 200];
  await p.tap('[data-usb="add"]');
  await wait(600);
  check(!p.$(".usb-sheet") && /Added 2 photos\. 1 was already on the wall\./.test(p.$("#toast").textContent), "a photo the Pi says is already there is not a failure: the toast says so");
  p.box.photos = PHOTOS.slice(0, 2).map((x) => ({ ...x, added: true }));
  await p.tap("#addbtn");
  check(/All 2 photos on this stick are already on the wall/.test(p.$(".usb-sheet").textContent) && !p.$('[data-usb="all"]'), "a stick that is all on the wall says so, with no Pick all");
  check(p.errors.length === 0, `no page errors here (${p.errors.join("; ")})`);
  p.close();
}

{
  // Closing the sheet stops the watch: nothing is asked for once it is gone.
  const p = await load(ONLY_USB);
  p.box.sticks = [];
  await p.tap('#rail button[data-view="photos"]');
  await p.tap("#addbtn");
  await p.tap('[data-usb="close"]');
  const asked = p.box.stickAsks;
  p.box.sticks = [STICK];
  p.box.photos = PHOTOS;
  await wait(4500);
  check(!p.$(".usb-sheet") && p.box.stickAsks === asked, `closed, it stops watching and nothing pops up when a stick goes in (asked ${p.box.stickAsks - asked} more)`);
  p.close();
}

{
  // A stick the server cannot read.
  const p = await load(ONLY_USB);
  p.box.sticksFail = true;
  await p.tap('#rail button[data-view="photos"]');
  await p.tap("#addbtn");
  check(/Can't read the USB stick/.test(p.$(".usb-sheet").textContent) && !!p.$('[data-usb="again"]'), "a failed read says what to do, with Look again");
  p.close();
}

console.log(failures.length ? `usb-wiring: ${failures.length} check(s) failed` : "usb-wiring: every check holds");
process.exit(failures.length ? 1 : 0);
