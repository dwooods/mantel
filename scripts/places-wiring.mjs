#!/usr/bin/env node
// Is address search wired right on the wall's add sheet (David, 2026-11-28)? Bundles public/panel.mjs (with the
// real panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/* answered by a
// fake. Checks: Find is off until 3 letters are in Where; Find posts what was typed to /api/places once and
// shows the loading line, then the addresses; picking one fills Where and goes back to the form; Back and
// Escape leave Where as typed and keep the sheet open; an answer that arrives after Back is dropped; a
// problem is shown in words; once the Worker says search isn't set up, Find is gone.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the add sheet or panel.mjs:
//   npm i --no-save jsdom && node scripts/places-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("places-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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

async function load(answer, mine = []) {
  const settings = {
    screensaver: { weather: true, clock: true, events: true, meals: true }, schedule: { enabled: false, weekdays: [], weekends: [] }, sleep: { enabled: false, from: 1200, to: 420 }, idleSeconds: 300,
    slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 }, calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" },
    calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false }, mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
    mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 }, textSize: "medium",
  };
  const data = { today, timezone: TZ, events: { status: "ok", items: [] }, meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [] }, labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" } };
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const box = { answer, asked: [], delay: 0, mine };
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1:8788")) throw new TypeError("Failed to fetch");
    if (u.startsWith("/api/settings")) return reply({ settings, persistent: true });
    if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data });
    if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
    if (u.startsWith("/api/calendars")) return reply({ ok: true, choices: [], defaultKey: null });
    if (u === "/api/places/mine") return reply({ ok: true, places: box.mine });
    if (u === "/api/places") {
      box.asked.push({ method: init && init.method, body: init && init.body ? JSON.parse(init.body) : null });
      const answer = typeof box.answer === "function" ? box.answer(JSON.parse(init.body).input) : box.answer;
      if (box.delay) await wait(box.delay);
      return reply(answer);
    }
    return reply({}, 503);
  };
  const dom = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  window.fetch = fakeFetch;
  window.MantelShow = { weather: () => null, icon: () => null, items: () => [], configure() {}, claim() {}, release() {}, start() {}, stop() {} };
  const errors = [];
  window.addEventListener("error", (e) => errors.push(e.message));
  window.eval(code);
  await wait(300);
  const $ = (s) => window.document.querySelector(s);
  const tap = async (sel) => {
    const el = typeof sel === "string" ? $(sel) : sel;
    if (!el) throw new Error("nothing to tap: " + sel);
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await wait(150);
  };
  const key = async (k) => { window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true })); await wait(20); };
  const type = async (text) => { for (const ch of text) await key(ch); };
  const where = () => $('[data-add-field="location"] .field-text')?.textContent ?? null;
  return { window, $, tap, key, type, where, box, errors, close: () => window.close() };
}

const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const ANSWER = { ok: true, suggestions: ["Main Street Dental, Main St, Springfield, IL, USA", "<b>Main</b> St, Peoria, IL, USA"] };

async function openWhere(p, text) {
  await p.tap("#addbtn");
  await p.tap('[data-add-field="location"]');
  await p.type(text);
}

{
  const p = await load(ANSWER);
  await p.tap("#addbtn");
  check(!!p.$('[data-add="find"]'), "the add sheet has Find");
  await p.tap('[data-add-field="location"]');
  await p.type("ma");
  check(p.$('[data-add="find"]').disabled, "Find is off with 2 letters in Where");
  await p.tap('[data-add="find"]');
  check(p.box.asked.length === 0, "a tap on the off Find asks nothing");
  await p.type("in st");
  check(!p.$('[data-add="find"]').disabled, "Find is on with 3 or more");
  p.box.delay = 200;
  p.$('[data-add="find"]').dispatchEvent(new p.window.MouseEvent("click", { bubbles: true }));
  await wait(30);
  check(/Looking up addresses/.test(p.$("#sheet").textContent), "the loading line shows while it asks");
  await wait(300);
  check(p.box.asked.length === 1 && p.box.asked[0].method === "POST" && p.box.asked[0].body.input === "main st", `it posts what was typed once: ${JSON.stringify(p.box.asked)}`);
  const picks = [...p.window.document.querySelectorAll("[data-add-place]")];
  check(picks.length === 2, "both addresses are listed");
  check(!p.$("#sheet b") && /<b>Main<\/b>/.test(picks[1].textContent), "an address is text, not markup");
  await p.tap(picks[0]);
  check(p.where() === "Main Street Dental, Main St, Springfield, IL, USA", `picking fills Where: ${p.where()}`);
  check(!!p.$('[data-add="preview"]'), "and goes back to the form");
  await p.key("Escape");
  check(p.$("#sheet").hidden, "Escape on the form still closes the sheet");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

{
  const p = await load(ANSWER);
  await openWhere(p, "main st");
  await p.tap('[data-add="find"]');
  await p.tap('[data-add="find-back"]');
  check(p.where() === "main st" && !!p.$('[data-add="preview"]'), "Back leaves Where as typed, on the form");
  await p.tap('[data-add="find"]');
  await p.key("Escape");
  check(!p.$("#sheet").hidden && p.where() === "main st", "Escape in the list goes back, the sheet stays open");
  p.box.delay = 400;
  p.$('[data-add="find"]').dispatchEvent(new p.window.MouseEvent("click", { bubbles: true }));
  await wait(30);
  await p.tap('[data-add="find-back"]');
  p.box.delay = 0;
  p.box.answer = { ok: true, suggestions: ["Second answer St"] };
  await p.tap('[data-add="find"]');
  await wait(500);
  const shown = [...p.window.document.querySelectorAll("[data-add-place]")].map((b) => b.textContent).join("|");
  check(shown === "Second answer St", `an answer that arrives after Back is dropped: ${shown}`);
  p.close();
}

{
  const p = await load({ ok: false, reason: "over_limit" });
  await openWhere(p, "main st");
  await p.tap('[data-add="find"]');
  check(/used a lot today/.test(p.$("#sheet").textContent), "a problem is said in words");
  p.box.answer = { ok: false, reason: "not_configured" };
  await p.tap('[data-add="find-back"]');
  await p.tap('[data-add="find"]');
  check(/isn.t set up/.test(p.$("#sheet").textContent), "not set up is said once");
  await p.tap('[data-add="find-back"]');
  check(!p.$('[data-add="find"]'), "then Find is gone from the form");
  await p.tap('[data-add="cancel"]');
  await p.tap("#addbtn");
  check(!p.$('[data-add="find"]'), "and from the next add");
  p.close();
}

// Type-ahead (2026-11-28): own places at once, Google's after a pause, one request per pause.
{
  const p = await load((q) => ({ ok: true, suggestions: [`${q} Rd, Peoria, IL, USA`] }), ["Main Street Dental", "Mainline Gym", "Main Pool", "School"]);
  const items = () => [...p.window.document.querySelectorAll("[data-add-suggest]")].map((b) => b.querySelector(".place-suggest-text").textContent);
  await p.tap("#addbtn");
  await p.tap('[data-add-field="location"]');
  await p.type("ma");
  check(items().join("|") === "Main Street Dental|Mainline Gym", `own places show at once, before any request: ${items().join("|")}`);
  check(p.box.asked.length === 0, "two letters ask Google nothing");
  await p.type("in");
  check(p.box.asked.length === 0, "no request while typing");
  await wait(700);
  check(p.box.asked.length === 1 && p.box.asked[0].body.input === "main", `one request after the pause, for what is typed: ${JSON.stringify(p.box.asked.map((a) => a.body.input))}`);
  check(items().join("|") === "Main Street Dental|Mainline Gym|main Rd, Peoria, IL, USA", `Google's fill in behind own places: ${items().join("|")}`);
  await p.type(" s");
  check(!items().includes("main Rd, Peoria, IL, USA"), "Google's answer for older letters is not shown for new ones");
  await wait(700);
  check(p.box.asked.length === 2 && items().includes("main s Rd, Peoria, IL, USA"), "the new letters get their own answer");
  await p.tap(p.window.document.querySelector('[data-add-suggest="0"]'));
  check(p.where() === "Main Street Dental" && !p.$("[data-add-suggest]"), `a pick fills Where and closes the list: ${p.where()}`);
  await p.type("x");
  check(!!p.$("[data-add-suggest]") || items().length === 0, "typing again opens it again");
  await p.key("Backspace");
  for (let i = 0; i < 12; i++) await p.key("Backspace");
  await wait(700);
  check(items().length > 0, `the list is open before the tap away: ${items().join("|")}`);
  p.$(".sheet").dispatchEvent(new p.window.MouseEvent("click", { bubbles: true }));
  await wait(50);
  check(!p.$("[data-add-suggest]"), "a tap on the sheet away from the list closes it");
  // A slow answer for older letters must not land on newer ones.
  p.box.answer = (q) => ({ ok: true, suggestions: [`${q} Slow St`] });
  await p.tap('[data-add-field="title"]');
  await p.tap('[data-add-field="location"]');
  for (let i = 0; i < 20; i++) await p.key("Backspace");
  await p.type("sch");
  p.box.delay = 800;
  await wait(650);
  p.box.delay = 0;
  await p.type("o");
  await wait(1700);
  const shown = items().join("|");
  check(!shown.includes("sch Slow St") && shown.includes("scho Slow St"), `a slow answer for older letters is dropped: ${shown}`);
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

{
  const p = await load({ ok: false, reason: "not_configured" }, []);
  await p.tap("#addbtn");
  await p.tap('[data-add-field="location"]');
  await p.type("main");
  await wait(700);
  await p.type("s");
  await wait(700);
  check(p.box.asked.length === 1, `not set up: Google is asked once, then never while typing (${p.box.asked.length})`);
  p.close();
}

if (failures.length) { console.error(`places-wiring: ${failures.length} failed`); process.exit(1); }
console.log("places-wiring: all checks passed");
process.exit(0);
