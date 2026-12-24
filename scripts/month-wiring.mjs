#!/usr/bin/env node
// Is the month view wired right on the real page (David, 2026-11-27)? Bundles public/panel.mjs (with the
// real panel-render.mjs) and runs it in jsdom against the real public/index.html, with /api/* answered by
// a fake. Checks: Month saves the choice and reads only the weeks the month shows; › and Today move by
// months; a day opens its sheet; Week goes back; a page loaded dark in Month reads no other weeks.
// Exit 0 only if every check holds. Nothing is written but the fake's settings.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the calendar screen or panel.mjs:
//   npm i --no-save jsdom && node scripts/month-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("month-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const publicRoot = { name: "public-root", setup(build) { build.onResolve({ filter: /^\/[^/]+\.mjs$/ }, (a) => ({ path: path.join(root, a.path) })); } };
const bundle = await esbuild.build({ entryPoints: [path.join(root, "panel.mjs")], bundle: true, format: "iife", write: false, plugins: [publicRoot] });
const code = bundle.outputFiles[0].text;
const html = fs.readFileSync(path.join(root, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<link[^>]*>/g, "");

const TODAY = "2026-11-27";
const addDays = (d, n) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const week = (k) => ({
  today: TODAY, timezone: "America/Los_Angeles",
  // Each reading covers its week and the next, as the Pi's do.
  events: { status: "ok", items: [k, k + 1].map((w) => ({ id: "w" + w, title: `Week ${w} game`, start: `${addDays("2026-11-22", 7 * w + 2)}T18:00:00-08:00`, end: `${addDays("2026-11-22", 7 * w + 2)}T19:00:00-08:00`, allDay: false, tags: [] })) },
  meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [] }, labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" },
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// How the other weeks answer: at once (default), slowly, or not at all (a network blip).
const atMode = { delay: 0, fail: false, partial: false };
const minute = new Date().getHours() * 60 + new Date().getMinutes();

async function load(view, sleep) {
  const settings = {
    screensaver: { weather: true, clock: true, events: true, meals: true }, schedule: { times: [] }, sleep, idleSeconds: 300,
    slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 }, calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view },
    calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false }, mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
    mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 }, textSize: "medium",
  };
  const calls = [];
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const fakeFetch = async (url, init) => {
    const u = String(url);
    const method = (init && init.method) || "GET";
    calls.push(`${method} ${u}`);
    if (u.startsWith("http://127.0.0.1:8788")) throw new TypeError("Failed to fetch");
    if (u.startsWith("/api/settings") && method === "PUT") {
      const p = JSON.parse(init.body);
      if (p.calendar) Object.assign(settings.calendar, p.calendar);
      return reply({ settings, persistent: true });
    }
    if (u.startsWith("/api/settings")) return reply({ settings, persistent: true });
    if (u.startsWith("/api/week/at") && atMode.fail) return reply({ state: "unavailable", fetchedAt: null, data: null });
    if (u.startsWith("/api/week/at") && atMode.delay) await wait(atMode.delay);
    if (u.startsWith("/api/week/at") && atMode.partial) {
      const d = week(Number(new URL(u, "http://x").searchParams.get("offset")));
      return reply({ state: "ok", fetchedAt: new Date().toISOString(), data: { ...d, events: { ...d.events, status: "partial" } } });
    }
    if (u.startsWith("/api/week/at")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data: week(Number(new URL(u, "http://x").searchParams.get("offset"))) });
    if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data: week(0) });
    // dayMode.fail: the first reads of a day fail as a network error does (UI review F4, 2026-12-02).
    if (u.startsWith("/api/events/day") && dayMode.fail > 0) { dayMode.fail--; throw new TypeError("Failed to fetch"); }
    if (u.startsWith("/api/events/day")) return reply({ ok: true, items: [] });
    if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
    return reply({}, 503);
  };
  const dom = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  window.fetch = fakeFetch;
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
  return { window, $, tap, calls, errors, settings, close: () => window.close() };
}

const dayMode = { fail: 0 };
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const atReads = (calls) => calls.filter((c) => c.startsWith("GET /api/week/at")).map((c) => Number(/offset=(-?\d+)/.exec(c)[1])).sort((a, b) => a - b);

{
  const p = await load("week", { enabled: false, from: 1200, to: 420 });
  check(!!p.$(".week") && !p.$(".month"), "loads on Week");
  check(p.$('[data-cal-view="week"]').getAttribute("aria-pressed") === "true", "the Week chip is lit");
  await p.tap('[data-cal-view="month"]');
  await wait(200);
  check(p.calls.some((c) => c.startsWith("PUT /api/settings")) && p.settings.calendar.view === "month", "Month is saved as the setting");
  check(!!p.$(".month"), "the month shows");
  check(JSON.stringify(atReads(p.calls)) === "[-3,-1,1]", `it reads only the month's weeks: ${JSON.stringify(atReads(p.calls))}`);
  check(/November 2026/.test(p.$("#pweek").textContent), "the bar names the month");
  const mt = p.$(".month").textContent;
  check(["-3", "-2", "-1", "0", "1"].every((w) => mt.split(`Week ${w} game`).length === 2), "every week's event shows, each once");
  const before = p.calls.length;
  await p.tap('[data-month="1"]');
  await wait(200);
  check(/December 2026/.test(p.$("#pweek").textContent), "› goes to December");
  check(JSON.stringify(atReads(p.calls.slice(before))) === "[3,5]", `December reads only what it lacks: ${JSON.stringify(atReads(p.calls.slice(before)))}`);
  check(!!p.$('[data-month="today"]'), "Today shows away from this month");
  await p.tap('[data-month="today"]');
  check(/November 2026/.test(p.$("#pweek").textContent), "Today comes back to November");
  await p.tap('[data-day="2026-11-24"]');
  await wait(200);
  check(p.calls.some((c) => c.includes("/api/events/day") && c.includes("2026-11-24")), "a day opens its sheet");
  p.$('#sheet [data-day-close], #sheet [data-day-act="close"]')?.dispatchEvent(new p.window.MouseEvent("click", { bubbles: true }));
  await wait(150);
  // A day it cannot read: only why and Try again, never "Nothing planned"; Try again reads it again (F4).
  dayMode.fail = 1;
  await p.tap('[data-day="2026-11-24"]');
  await wait(200);
  const failed = p.$("#sheet").textContent;
  check(/Couldn't read this day/.test(failed) && !/Nothing planned/.test(failed) && !p.$('#sheet [data-day-act="add"]'), `a failed read shows only why: "${failed.trim().slice(0, 90)}"`);
  check(!/isn't set up/.test(failed), "a network failure does not say the calendar isn't set up");
  const reads = p.calls.filter((c) => c.includes("/api/events/day")).length;
  await p.tap('#sheet [data-day-act="retry"]');
  await wait(200);
  check(p.calls.filter((c) => c.includes("/api/events/day")).length === reads + 1, "Try again reads the day again");
  check(/Nothing planned/.test(p.$("#sheet").textContent) && !p.$('#sheet [data-day-act="retry"]'), "and then shows the day as read");
  p.$('#sheet [data-day-act="close"]')?.dispatchEvent(new p.window.MouseEvent("click", { bubbles: true }));
  await wait(150);
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

// Week / Month keeps the date being looked at (David, 2026-12-04).
{
  const p = await load("week", { enabled: false, from: 1200, to: 420 });
  await p.tap('[data-week="1"]');
  await wait(200);
  const bar = () => p.$("#pweek").textContent.replace(/\s+/g, " ");
  check(/Nov 29/.test(bar()), `next week is Nov 29 on: "${bar()}"`);
  await p.tap('[data-cal-view="month"]');
  await wait(200);
  check(!!p.$(".month") && /December 2026/.test(bar()), `Month opens on that week's month (mostly December): "${bar()}"`);
  await p.tap('[data-cal-view="week"]');
  await wait(200);
  check(!!p.$(".week") && /Nov 29/.test(bar()), `Week comes back to the week left: "${bar()}"`);
  await p.tap('[data-cal-view="month"]');
  await wait(200);
  await p.tap('[data-month="1"]');
  await wait(200);
  check(/January 2027/.test(bar()), `› moves Month to January: "${bar()}"`);
  await p.tap('[data-cal-view="week"]');
  await wait(200);
  check(!!p.$(".week") && /Jan 3/.test(bar()), `Week opens January's first week: "${bar()}"`);
  await p.tap('[data-week="today"]');
  await wait(200);
  await p.tap('[data-cal-view="month"]');
  await wait(200);
  check(/November 2026/.test(bar()), `from this week, Month is this month: "${bar()}"`);
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

// Weeks that came without Skylight's events (2026-12-22): the month says so, asks again after 10 s, and stops saying it.
{
  atMode.partial = true;
  const p = await load("month", { enabled: false, from: 1200, to: 420 });
  await wait(300);
  const line = () => p.$("#pbanner").textContent;
  check(/Some events could not be read just now/.test(line()), `Month warns when a week is short of events: "${line()}"`);
  check(!!p.$(".month") && /Week -1 game/.test(p.$(".month").textContent), "and still shows what was read");
  const n = atReads(p.calls).length;
  await wait(2000);
  check(atReads(p.calls).length === n, "it does not ask again at once");
  atMode.partial = false;
  await wait(9000);
  check(atReads(p.calls).length > n, "it asks again after 10 seconds");
  check(line() === "", `and the line goes once every week is whole: "${line()}"`);
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

{
  const p = await load("month", { enabled: false, from: 1200, to: 420 });
  await wait(200);
  check(!!p.$(".month"), "a page loaded on Month shows the month");
  await p.tap('[data-cal-view="week"]');
  await wait(200);
  check(!!p.$(".week") && p.settings.calendar.view === "week", "Week goes back to the week, and is saved");
  p.close();
}

{
  const around = { enabled: true, from: (minute + 1440 - 60) % 1440, to: (minute + 60) % 1440 };
  const p = await load("month", around);
  await wait(400);
  check(atReads(p.calls).length === 0, `loaded dark on Month, it reads no other weeks (${atReads(p.calls).length})`);
  p.close();
}

{
  // 2026-12-01: the other weeks failed for about 20 s; the month must not wait for them. This week and next are
  // drawn at once, the rest are shaded as not read, and they fill in when their readings arrive.
  atMode.fail = true;
  const p = await load("month", { enabled: false, from: 1200, to: 420 });
  await wait(300);
  const today = p.$('[data-day="' + p.$(".mday-today")?.getAttribute("data-day") + '"]');
  check(!!p.$(".month"), "with the other weeks failing, the month still draws (not 'Reading the calendar...')");
  check(!!today && !today.classList.contains("mday-unread"), "today's week is drawn from the wall's own reading");
  check(p.window.document.querySelectorAll(".mday-unread").length > 0, "the weeks not yet read are shaded as not read");
  check(/Week 0 game/.test(p.$(".month").textContent) && !/Week -3 game/.test(p.$(".month").textContent), "this week's events show; an unread week's do not");
  const asked = atReads(p.calls).length;
  await wait(2000);
  check(atReads(p.calls).length === asked, `a failed week is not asked again at once (${atReads(p.calls).length - asked} more reads in 2 s)`);
  atMode.fail = false;
  await wait(9000);
  const mt = p.$(".month").textContent;
  check(["-3", "-2", "-1", "0", "1"].every((w) => mt.split(`Week ${w} game`).length === 2), "once the readings arrive, every week fills in, each event once");
  check(p.errors.length === 0, `no page errors (${p.errors.join("; ")})`);
  p.close();
}

if (failures.length) { console.error(`month-wiring: ${failures.length} failed`); process.exit(1); }
console.log("month-wiring: all checks passed");
process.exit(0);
