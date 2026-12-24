#!/usr/bin/env node
// Do the demo wall's clips work (David, 2026-12-09: the product page records them)? Starts the demo wall
// (dist/demo/wall.js, made-up household, nothing real) and drives the real page in Chrome at 1920x1080:
//   1. the week, with a dinner on every day;
//   2. the slideshow, started from a photo on Photos, showing a made-up photo;
//   3. a timer started from a meal, and its alarm (a 1 minute timer: this takes a minute);
//   4. a text that drops onto today's card (the stick-on animation runs);
//   5. Week to Month, then a person's chip shows only their events;
//   6. a thermostat's + raises the set point and stays raised;
//   7. Spotify from Apps, Back to Mantel, and the rail says it is playing while on Calendar;
//   8. a holiday theme on a forced date (DEMO_DATE 2027-07-04: the Fourth of July scene shows);
//   9. the phone site (scripts/demo-phone.ts, the real Worker in workerd): sign in, add an event, see the preview,
//      add it, and the demo wall's week has it.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs Chrome and a build):
//   npm run build && npm i --no-save puppeteer-core && node scripts/demo-wiring.mjs [shot-folder]
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("demo-wiring: needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome (CHROME=..., default /usr/bin/google-chrome)");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startDemoWall, clockOffset } = await import(path.join(repo, "dist/demo/wall.js"));
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const PORT = 8770 + Math.floor(Math.random() * 9);
const SHOTS = process.argv[2] || null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };
const shot = (p, name) => (SHOTS ? p.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : null);

const browser = await puppeteer.launch({ executablePath: CHROME, args: ["--no-sandbox", "--no-proxy-server", "--autoplay-policy=no-user-gesture-required"] });
const errors = [];
async function open() {
  const p = await browser.newPage();
  await p.setViewport({ width: 1920, height: 1080 });
  p.on("pageerror", (e) => errors.push(e.message));
  await p.evaluateOnNewDocument(() => {
    window.__stuck = [];
    document.addEventListener("animationstart", (e) => { if (e.animationName === "stick-on") window.__stuck.push(e.target.dataset.noteId); }, true);
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "load" });
  await wait(2000);
  await p.keyboard.press("Shift"); // a key wakes the panel
  await wait(1200);
  return p;
}
const tap = async (p, sel, ms = 900) => { await p.click(sel); await wait(ms); };
const text = (p, sel) => p.$eval(sel, (e) => e.textContent).catch(() => "");

// The phone demo builds the Worker (half a minute): start it now, use it at 9.
const PHONE = PORT + 20;
const phone = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/demo-phone.ts"], { cwd: repo, env: { ...process.env, DEMO_PHONE_PORT: String(PHONE), DEMO_WALL_PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] });
const phoneUp = new Promise((resolve) => { let out = ""; phone.stdout.on("data", (c) => { out += c; if (out.includes("demo phone site")) resolve(true); }); phone.on("exit", () => resolve(false)); });

// --- 1 to 7 and 9 on today's date, at 17:30 so dinner is still to come -------------------------------------------
let demo = await startDemoWall({ port: PORT, offsetMs: clockOffset({ DEMO_TIME: "17:30" }), photoSize: { w: 960, h: 540 } });
{
  const p = await open();
  await tap(p, '#rail button[data-view="calendar"]');
  await tap(p, '[data-cal-view="week"]');
  const days = await p.$$eval("#pview .day:not(.day-other)", (ds) => ds.map((d) => ({ dinner: !!d.querySelector(".meals-line, .dinner"), evs: d.querySelectorAll(".ev").length })));
  check(days.length === 7, `1. the week has seven days (${days.length})`);
  check(days.every((d) => d.dinner), `1. every day shows its dinner (${days.map((d) => (d.dinner ? "y" : "n")).join("")})`);
  check(days.reduce((a, d) => a + d.evs, 0) >= 12, `1. the week has made-up events (${days.reduce((a, d) => a + d.evs, 0)})`);
  const names = await p.$$eval("#pview .ev", (es) => es.map((e) => e.textContent).join(" "));
  check(/Swim practice|Soccer practice|Movie night/.test(names), "1. generic titles show");
  await shot(p, "1-week");

  // 4. A text drops onto today's card.
  const before = await p.evaluate(() => window.__stuck.length);
  const t = demo.dropText();
  let dropped = false;
  for (let i = 0; i < 40 && !dropped; i++) { await wait(500); dropped = await p.evaluate((id) => window.__stuck.includes(id), t.id); }
  check(dropped, `4. the new text drops on within 20 s (${before} before)`);
  await wait(800);
  await shot(p, "4-text-dropped");

  // 3. A timer from a meal, and its alarm.
  await tap(p, '#rail button[data-view="meals"]');
  const meal = await p.$("#pview [data-meal-open]");
  check(!!meal, "3. Meals has meal cards");
  if (meal) {
    await meal.click(); await wait(1000);
    const sheet = await text(p, "#sheet");
    check(/Timer/.test(sheet), `3. the meal sheet has Timer (${sheet.slice(0, 60).replace(/\s+/g, " ")})`);
    await shot(p, "3-meal-sheet");
    await tap(p, '#sheet [data-meal-act="timer"]');
    await tap(p, '[data-timer="pick"][data-minutes="1"]');
    await tap(p, '[data-timer="start"]');
    const floatShown = await p.$eval("#timerfloat", (e) => !e.hidden);
    check(floatShown, "3. the timer runs (the floating timer shows)");
    await shot(p, "3-timer-running");
    let alarm = false;
    for (let i = 0; i < 80 && !alarm; i++) { await wait(1000); alarm = /Stop|done|Time's up/i.test(await text(p, "#sheet")) && !(await p.$eval("#sheet", (e) => e.hidden)); }
    check(alarm, "3. after a minute the alarm is up");
    await shot(p, "3-alarm");
    await tap(p, '#sheet [data-timer="stop"]');
    // Timers opened from a meal come back to the meal (PR 20): close it too.
    for (let i = 0; i < 3 && !(await p.$eval("#sheet", (e) => e.hidden)); i++) {
      const close = await p.$('#sheet [data-meal-act="close"], #sheet [data-timer="close"]');
      if (!close) break;
      await close.click(); await wait(700);
    }
  }

  // 5. Week to Month, then a person.
  await tap(p, '#rail button[data-view="calendar"]');
  await tap(p, '[data-cal-view="month"]', 1200);
  const cells = await p.$$eval("#pview .mcell, #pview .mday", (c) => c.length);
  check(cells >= 28, `5. Month shows the month (${cells} cells)`);
  await shot(p, "5-month");
  const chip = await p.$('[data-person="Casey"]');
  check(!!chip, "5. the people's chips show");
  if (chip) {
    await chip.click(); await wait(1000);
    const titles = await p.$$eval("#pview .mlist li, #pview .ev", (es) => es.map((e) => e.textContent).join("|"));
    check(/Soccer/.test(titles) && !/Piano lesson|Yoga|Art class/.test(titles), "5. Casey's view shows Casey's events and not the others'");
    await shot(p, "5-month-casey");
    await tap(p, "[data-person-all]");
  }
  await tap(p, '[data-cal-view="week"]');

  // 6. A thermostat tap.
  await tap(p, '#rail button[data-view="house"]', 1500);
  const up = await p.$('[data-house-set="heat"][data-house-to]');
  const before6 = await p.$$eval('[data-house-set="heat"]', (b) => b.map((x) => x.dataset.houseTo).join(","));
  const plus = await p.$$('[data-house-set="heat"]');
  check(plus.length >= 2, `6. House shows the thermostats' set point buttons (${plus.length})`);
  await shot(p, "6-house");
  if (up && plus.length >= 2) {
    await plus[1].click(); await wait(2500);
    const after6 = await p.$$eval('[data-house-set="heat"]', (b) => b.map((x) => x.dataset.houseTo).join(","));
    check(after6 !== before6, `6. the tap moved the set point (${before6} -> ${after6})`);
    await shot(p, "6-house-after");
  }

  // 7. Spotify, Back to Mantel, playing behind the calendar.
  await tap(p, '#rail button[data-view="apps"]', 1200);
  const tiles = await p.$$eval("#pview .app-launch", (ts) => ts.map((t) => t.getAttribute("aria-label")));
  check(tiles.includes("Spotify") && tiles.includes("Pandora"), `7. Apps has the made-up services (${tiles.join(", ")})`);
  await shot(p, "7-apps");
  const spotify = tiles.indexOf("Spotify");
  if (spotify >= 0) {
    await (await p.$$("#pview .app-launch"))[spotify].click();
    // Back to Mantel comes with the screen service's status (music: true), a second or two after the bar; wait for it.
    await p.waitForSelector('[data-viewer="back"]', { timeout: 8000 }).catch(() => {});
    const bar = await text(p, "#viewerbar");
    check(/Back to Mantel/i.test(bar), `7. the viewer bar offers Back to Mantel (${bar.replace(/\s+/g, " ").slice(0, 60)})`);
    if (await p.$('[data-viewer="back"]')) await tap(p, '[data-viewer="back"]', 1500);
    await tap(p, '#rail button[data-view="calendar"]');
    const rail = await text(p, '#rail button[data-view="apps"]');
    check(/Playing/i.test(rail), `7. the rail says music is playing behind the calendar ("${rail}")`);
    await shot(p, "7-playing-behind-calendar");
  }

  // 2. The slideshow, from a photo on Photos.
  await tap(p, '#rail button[data-view="photos"]', 1200);
  const photo = await p.$("#pview [data-photo]");
  check(!!photo, "2. Photos shows the made-up photos");
  await shot(p, "2-photos");
  if (photo) {
    await photo.click(); await wait(3000);
    const show = await p.evaluate(() => ({ panel: !document.getElementById("panel").hidden, img: [...document.querySelectorAll("#stage img")].some((i) => i.complete && i.naturalWidth > 0) }));
    check(!show.panel && show.img, `2. the slideshow is up with a photo (${JSON.stringify(show)})`);
    await shot(p, "2-slideshow");
  }
  await p.close();

  // 9. The phone: sign in, add an event with its preview; it lands on the demo wall's week.
  check(await phoneUp, "9. the phone demo starts");
  const q = await browser.newPage();
  await q.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  q.on("pageerror", (e) => errors.push(e.message));
  await q.goto(`http://127.0.0.1:${PHONE}/`);
  await shot(q, "9-phone-signin");
  await Promise.all([q.waitForNavigation(), q.click('a[href="/demo/signin?as=Avery"]')]);
  const cal = await q.content();
  check(/Swim practice|Soccer practice|Carpool|Movie night/.test(cal) && !/needs attention/.test(cal), "9. signed in: the phone calendar shows the made-up week, nothing needs attention");
  await shot(q, "9-phone-calendar");
  await q.goto(`http://127.0.0.1:${PHONE}/app/add`);
  const when = new Date(Date.now() + 864e5);
  const date = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")}`;
  await q.type('input[name="title"]', "Haircut");
  await q.$eval('input[name="date"]', (e, v) => { e.value = v; }, date);
  await q.$eval('input[name="startTime"]', (e) => { e.value = "16:00"; });
  await q.$eval('input[name="endTime"]', (e) => { e.value = "16:30"; });
  await q.$$eval('input[name="people"]', (es) => es.find((e) => e.value === "Drew")?.click());
  await shot(q, "9-phone-form");
  await Promise.all([q.waitForNavigation(), q.click('button[type="submit"]')]);
  const preview = await q.$eval("main", (m) => m.textContent.replace(/\s+/g, " "));
  check(/Add this event\?/.test(preview) && /Haircut/.test(preview) && /Drew/.test(preview), `9. the preview shows the event (${preview.slice(0, 80)})`);
  await shot(q, "9-phone-preview");
  const buttons = await q.$$("main button");
  const labels = await Promise.all(buttons.map((b) => b.evaluate((x) => x.textContent.trim())));
  await Promise.all([q.waitForNavigation(), buttons[labels.indexOf("Add")].click()]);
  const done = await q.$eval("main", (m) => m.textContent.replace(/\s+/g, " "));
  check(/Haircut/.test(done) && !/couldn't|could not|error/i.test(done), `9. the event is added (${done.slice(0, 80)})`);
  await shot(q, "9-phone-added");
  await q.close();
  let onWall = false;
  for (let i = 0; i < 20 && !onWall; i++) {
    await wait(250);
    const w = await (await fetch(`http://127.0.0.1:${PORT}/api/week`)).json();
    onWall = w.data.events.items.some((e) => e.title === "Haircut" && e.profiles.includes("Drew"));
  }
  check(onWall, "9. the demo wall's week has the event added on the phone");
  const p9 = await open();
  await tap(p9, '#rail button[data-view="calendar"]');
  const wallText = await p9.$eval("#pview", (v) => v.textContent);
  check(wallText.includes("Haircut"), "9. and the wall shows it");
  await shot(p9, "9-wall-after-phone");
  await p9.close();
}
phone.kill("SIGTERM");
await demo.close();

// --- 8. A holiday on a forced date --------------------------------------------------------------------------
demo = await startDemoWall({ port: PORT, offsetMs: clockOffset({ DEMO_DATE: "2027-07-04", DEMO_TIME: "09:00" }), photoSize: { w: 480, h: 270 } });
{
  const p = await open();
  await tap(p, '#rail button[data-view="calendar"]');
  const today = await p.evaluate(() => new Date().toDateString());
  check(/Jul 04 2027/.test(today), `8. the page's clock is on the forced date (${today})`);
  const scene = await p.$$eval(".ptheme", (s) => s.map((e) => getComputedStyle(e).backgroundImage).join(" "));
  check(/july4/.test(scene) && !/christmas/.test(scene), `8. the Fourth of July scene shows (${scene.slice(0, 80)})`);
  await shot(p, "8-july4");
  await p.close();
}
await demo.close();
await browser.close();

check(errors.length === 0, `no page errors (${errors.join("; ") || "none"})`);
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nevery check held");
process.exit(failures.length ? 1 : 0);
