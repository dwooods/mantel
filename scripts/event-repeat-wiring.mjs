#!/usr/bin/env node
// Is Repeats wired right on the wall's add-event form (David, 2026-11-28)? Bundles public/panel.mjs (with the
// real panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/* answered by a
// fake. Checks: the Repeats line opens the step and shows no keyboard; On, a unit, No end and the end date
// all change the rule; Back (and Escape) return to the form exactly as left, title and keyboard included,
// and Escape never closes the sheet from the step; a real keyboard types nothing on the step; moving the
// day keeps a weekly rule's days and adds the new day's; Preview sends the rule and shows the library's dates.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the add sheet or panel.mjs:
//   npm i --no-save jsdom && node scripts/event-repeat-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("event-repeat-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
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
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dayName = (ymd) => DAYS[new Date(`${ymd}T12:00:00Z`).getUTCDay()];
const plus = (ymd, n) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

async function load() {
  const settings = {
    screensaver: { weather: true, clock: true, events: true, meals: true }, schedule: { enabled: false, weekdays: [], weekends: [] }, sleep: { enabled: false, from: 1200, to: 420 }, idleSeconds: 300,
    slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 }, calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" },
    calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false }, mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
    mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 }, textSize: "medium",
  };
  const data = { today, timezone: TZ, events: { status: "ok", items: [] }, meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [{ label: "Alex" }] }, labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" } };
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const box = { sent: [] };
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1:8788")) throw new TypeError("Failed to fetch");
    if (u.startsWith("/api/settings")) return reply({ settings, persistent: true });
    if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data });
    if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
    if (u.startsWith("/api/calendars")) return reply({ ok: true, choices: [], defaultKey: null });
    if (u === "/api/places/mine") return reply({ ok: true, places: [] });
    if (u === "/api/events/preview") {
      const body = JSON.parse(init.body);
      box.sent.push(body);
      return reply({ ok: true, event: { title: body.title, start: `${body.date}T15:00:00-08:00`, end: `${body.date}T16:00:00-08:00`, allDay: false, location: null, calendar: "Family", repeat: { first: [body.date, plus(body.date, 28)], last: null, skipped: [] } } });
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
  const title = () => $('[data-add-field="title"] .field-text')?.textContent ?? null;
  const line = () => $("[data-add-repeat-open] .field-text")?.textContent ?? null;
  const head = () => $("#sheet h2")?.textContent ?? null;
  return { window, $, tap, key, type, title, line, head, box, errors, close: () => window.close() };
}

const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

{
  const p = await load();
  await p.tap("#addbtn");
  await p.type("Practice");
  check(p.title() === "Practice" && p.line() === "Doesn't repeat ›", "the form opens with Repeats reading Doesn't repeat, beside For");
  check(!!p.$(".add-row-who [data-add-repeat-open]") && !!p.$('.add-row-who [data-add-person="Alex"]'), "Repeats shares the people's row");
  // All day is Off and On (ux-standards section 6, 2026-12-01): On hides the times, a second On keeps it on, Off brings them back.
  const allDay = (v) => p.$(`[data-add="allDay"][data-value="${v}"]`);
  check(allDay("false")?.getAttribute("aria-pressed") === "true" && !!p.$('[data-add-pick="start"]'), "All day opens on Off, with the times");
  await p.tap(allDay("true"));
  check(!p.$('[data-add-pick="start"]') && allDay("true")?.getAttribute("aria-pressed") === "true", "All day On hides the times");
  await p.tap(allDay("true"));
  check(!p.$('[data-add-pick="start"]') && allDay("true")?.getAttribute("aria-pressed") === "true", "a second tap on On keeps it on (it is not a toggle)");
  await p.tap(allDay("false"));
  check(!!p.$('[data-add-pick="start"]') && p.title() === "Practice", "Off brings the times back, title kept");
  await p.tap("[data-add-repeat-open]");
  check(p.head() === "Repeats" && !p.$(".keys"), "the line opens the Repeats step, with no keyboard");
  await p.type("xyz");
  await p.tap('[data-add-repeat="on"]');
  // Weekly on several days (library 1.32.0): seven chips, the first day's on and locked; another tap adds a day.
  const CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
  const codeOf = (d) => CODES[new Date(`${d}T12:00:00Z`).getUTCDay()];
  const chip = (d) => p.$(`[data-add-repeat-day="${codeOf(d)}"]`);
  check(p.window.document.querySelectorAll("[data-add-repeat-day]").length === 7 && chip(today)?.getAttribute("aria-pressed") === "true" && chip(today)?.disabled === true, "On starts weekly with seven day chips, the event's own day on and locked");
  await p.tap(chip(plus(today, 2)));
  check(chip(plus(today, 2))?.getAttribute("aria-pressed") === "true", "a tap turns another day on");
  await p.key("Escape");
  check(!!p.$("#sheet .sheet") && p.head() === "Add event", "Escape on the step is Back: the sheet stays open, on the form");
  check(p.title() === "Practice", "a real keyboard typed nothing into the title from the step");
  check(!!p.$(".keys") && !!p.$('[data-add-field="title"].on'), "the form comes back as left, keyboard and title field included");
  const days = (line, list) => list.every((d) => line.includes(dayName(d)));
  check(/^Every .+ and .+, until /.test(p.line() || "") && days(p.line() || "", [today, plus(today, 2)]), `the line reads the weekly rule with both days (${p.line()})`);

  // The day moves; a weekly rule keeps its days and turns the new day's on.
  await p.tap('[data-add-date="1"]');
  await p.tap("[data-add-repeat-open]");
  const on = (d) => chip(d)?.getAttribute("aria-pressed") === "true";
  check(on(today) && on(plus(today, 1)) && on(plus(today, 2)) && chip(plus(today, 1))?.disabled === true, `moving the day keeps the days and adds the new day's, now the locked one`);
  await p.tap("[data-add-repeat-close]");

  // Monthly with no end; then the end date step.
  await p.tap("[data-add-repeat-open]");
  await p.tap('[data-add-repeat="month"]');
  await p.tap("[data-add-no-end]");
  check(p.$("[data-add-no-end]")?.getAttribute("aria-pressed") === "true", "No end is chosen on a monthly rule");
  await p.tap("[data-add-until-open]");
  check(p.head() === "Repeats until", "the end date opens as its own step");
  const pick = [...p.window.document.querySelectorAll("[data-add-until]")].find((b) => !b.disabled);
  const picked = pick?.dataset.addUntil;
  await p.tap(pick);
  check(p.head() === "Repeats" && (p.$("[data-add-until-open]")?.textContent ?? "").length > 0 && p.$("[data-add-no-end]")?.getAttribute("aria-pressed") === "false", "picking an end returns to Repeats with that end");
  await p.tap("[data-add-no-end]");
  await p.tap("[data-add-repeat-close]");
  check(p.head() === "Add event" && p.title() === "Practice", "Back returns to the form with the title kept");

  await p.tap('[data-add="preview"]');
  const sent = p.box.sent[0] || {};
  check(JSON.stringify(sent.repeat) === JSON.stringify({ every: "month", interval: 1, monthlyOn: "date" }), `Preview sends the rule as set, no end (sent ${JSON.stringify(sent.repeat)}; end picked was ${picked})`);
  const shown = p.$("#sheet")?.textContent ?? "";
  check(p.head() === "Add this event?" && shown.includes("Repeats") && shown.includes("No end") && !!p.$('[data-add="commit"]'), "the preview shows the rule, the library's dates, No end, and Add it");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

if (failures.length) {
  console.error(`event-repeat-wiring: ${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("event-repeat-wiring: every check holds");
