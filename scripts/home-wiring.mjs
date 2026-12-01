#!/usr/bin/env node
// Is Home wired right on the real page (David, 2026-11-28)? Bundles public/panel.mjs (with the real
// panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/* answered by a fake.
// Checks: Settings, Display shows the Town line; it opens the Home sheet; typing (on-screen and real keys)
// fills the town; Search posts what was typed once; picking a town and Save sends exactly that town; the line
// then names it; Back keeps what was typed; Escape steps back; an answer after Close is dropped; a failed
// save says so and keeps the sheet. Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the Home sheet or panel.mjs:
//   npm i --no-save jsdom && node scripts/home-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("home-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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
const TOWNS = [{ name: "Springfield, Illinois, United States", lat: 39.81, lon: -89.66 }, { name: "Springfield, Ohio, United States", lat: 40.55, lon: -81.72 }];

async function load() {
  const settings = {
    screensaver: { weather: true, clock: true, events: true, meals: true }, schedule: { enabled: false, weekdays: [], weekends: [] }, sleep: { enabled: false, from: 1200, to: 420 }, idleSeconds: 300,
    slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 }, calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" },
    calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false }, mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
    mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 }, textSize: "medium", themes: true, home: null,
  };
  const data = { today, timezone: TZ, events: { status: "ok", items: [] }, meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [] }, labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" } };
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const box = { asked: [], puts: [], delay: 0, failPut: false };
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1:8788")) throw new TypeError("Failed to fetch");
    if (u === "/api/settings" && init && init.method === "PUT") {
      const patch = JSON.parse(init.body);
      box.puts.push(patch);
      if (box.failPut) return reply({ error: "not_saved" }, 500);
      Object.assign(settings, patch);
      return reply({ settings, persistent: true });
    }
    if (u.startsWith("/api/settings")) return reply({ settings, persistent: true });
    if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data });
    if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
    if (u === "/api/home/search") {
      box.asked.push(JSON.parse(init.body));
      if (box.delay) await wait(box.delay);
      return reply({ ok: true, results: TOWNS });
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
    await wait(120);
  };
  const key = async (k) => { window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true })); await wait(15); };
  const typed = () => $("#sheet .field-text")?.textContent ?? null;
  return { window, $, tap, key, typed, box, errors, close: () => window.close() };
}

const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

{
  const p = await load();
  await p.tap('#rail button[data-view="settings"]');
  await p.tap('[data-settings-tab="display"]');
  check(/Set by the display/.test(p.$("[data-home-open]")?.textContent || ""), "Display has the Town line, set by the display");
  await p.tap("[data-home-open]");
  check(!p.$("#sheet").hidden && /Home/.test(p.$("#sheet h2").textContent), "it opens the Home sheet");
  check(p.$('[data-home="search"]').disabled, "Search is off before 2 letters");
  await p.tap('[data-key="s"]');
  await p.tap('[data-key="p"]');
  for (const k of "ring") await p.key(k);
  check(p.typed() === "Spring", `on-screen keys and a real keyboard both type: ${p.typed()}`);
  await p.key("Enter");
  check(p.box.asked.length === 1 && p.box.asked[0].q === "Spring", `Enter searches once for what was typed: ${JSON.stringify(p.box.asked)}`);
  check(p.window.document.querySelectorAll("[data-home-pick]").length === 2, "the towns are listed");
  await p.tap('[data-home="back"]');
  check(p.typed() === "Spring", "Back keeps what was typed");
  await p.tap('[data-home="search"]');
  await p.tap('[data-home-pick="0"]');
  check(/Springfield, Illinois/.test(p.$("#sheet .check-name")?.textContent || ""), "picking a town asks to confirm it");
  check(p.box.puts.length === 0, "nothing is saved before Save");
  await p.key("Escape");
  check(p.window.document.querySelectorAll("[data-home-pick]").length === 2, "Escape on confirm goes back to the list");
  await p.tap('[data-home-pick="0"]');
  await p.tap('[data-home="save"]');
  await wait(100);
  check(JSON.stringify(p.box.puts) === JSON.stringify([{ home: TOWNS[0] }]), `Save sends exactly that town: ${JSON.stringify(p.box.puts)}`);
  check(p.$("#sheet").hidden, "the sheet closes");
  check(/Springfield, Illinois, United States/.test(p.$("[data-home-open]")?.textContent || ""), "the Town line names it");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

{
  const p = await load();
  await p.tap('#rail button[data-view="settings"]');
  await p.tap('[data-settings-tab="display"]');
  await p.tap("[data-home-open]");
  for (const k of "spring") await p.key(k);
  p.box.delay = 300;
  p.$('[data-home="search"]').dispatchEvent(new p.window.MouseEvent("click", { bubbles: true }));
  await wait(30);
  check(/Looking up towns/.test(p.$("#sheet").textContent), "the loading line shows while it asks");
  await p.tap('[data-home="close"]');
  await wait(400);
  check(p.$("#sheet").hidden, "an answer after Close is dropped (the sheet stays shut)");
  p.box.delay = 0;
  p.box.failPut = true;
  await p.tap("[data-home-open]");
  for (const k of "spring") await p.key(k);
  await p.tap('[data-home="search"]');
  await p.tap('[data-home-pick="1"]');
  await p.tap('[data-home="save"]');
  await wait(100);
  check(!p.$("#sheet").hidden && /could not be saved/.test(p.$("#sheet").textContent), "a failed save says so and keeps the sheet");
  check(/Set by the display/.test(p.$("[data-home-open]")?.textContent || ""), "and the Town line is unchanged");
  await p.key("Escape");
  await p.key("Escape");
  await p.key("Escape");
  check(p.$("#sheet").hidden, "Escape steps back, then closes");
  p.close();
}

if (failures.length) { console.error(`home-wiring: ${failures.length} failed`); process.exit(1); }
console.log("home-wiring: all checks passed");
process.exit(0);
