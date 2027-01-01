#!/usr/bin/env node
// Records the product page's clips from demo mode: the real wall page at 1920x1080 and the real phone site at
// 390x844 (drawn at 2x), with scripted taps and short pauses, as MP4 (H.264). A soft circle shows each tap.
//
//   npm run build && npm i --no-save puppeteer-core && node scripts/demo-record.mjs <out-folder>
//
// Needs Chrome (CHROME=..., default /usr/bin/google-chrome) and ffmpeg on PATH. Everything shown is the demo's
// made-up family (src/demo/); nothing reaches a real account. One clip only: ONLY=4 node scripts/demo-record.mjs out
//
//   1-week-with-dinner          5-text-note-drops          9a-holiday-christmas
//   2-slideshow                 6-week-to-month-person     9b-holiday-halloween
//   3a-phone-add-event          7-thermostat-tap           stills: weather, house, photos, settings-*
//   3b-wall-shows-phone-event   8-music-behind-calendar
//   4-timer-from-meal (a jump cut over the minute's wait, marked by the countdown)
//   phone stills (ONLY=phone): phone-calendar, phone-meals, phone-manage-wall-green / -amber / -red
//   10-poll-vote-on-wall       12-trivia-with-phones      still-history-card, still-apps-games, still-polls-qr
//   11-daily-word              13-lightkeeper             14-duck-dash, still-duck-dash
//   15a-countdown-chip-and-sheet, 15b-countdown-christmas-eve, 15c-countdown-the-day (DEMO_DATE Dec 23-25),
//   still-countdown-*; 16-phone-add-countdown, still-phone-countdown-change, still-phone-countdowns
//   18-volume (the music bar's − level +, then the Playing sheet), still-apps-spotify (with 8)
//   19-phone-add-photos, 20-phone-tour, phone-photos, phone-family (with ONLY=phone)
//
// The phone clips leave Ask Mantel out, since the product page doesn't cover it yet; DEMO_ASK=on puts it back.
//
// For the product page: every clip also gets a <name>-poster.jpg, and SITE=1 writes <out-folder>/site/ with the site's
// own names and sizes (wall clips 1600x900, stills as JPEG, the three Manage states side by side). Everything on the
// site that shows Mantel's name, in one command:
//   SITE=1 ONLY=8,16,18,19,20,phone,settings node scripts/demo-record.mjs out
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startDemoWall, clockOffset } = await import(path.join(repo, "dist/demo/wall.js"));
const { wordOfDay } = await import(path.join(repo, "dist/word-game.js"));
const { ymd } = await import(path.join(repo, "dist/demo/fixtures.js"));
const OUT = path.resolve(process.argv[2] || "demo-clips");
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
const want = (n) => !ONLY || ONLY.has(String(n));
const TMP = path.join(OUT, ".raw");
mkdirSync(TMP, { recursive: true });
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const PORT = 8770 + Math.floor(Math.random() * 9);
const PHONE = PORT + 20;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const made = [];
const SITE = process.env.SITE === "1" ? path.join(OUT, "site") : null;
if (SITE) mkdirSync(SITE, { recursive: true });
/** Seconds into a clip for its poster, where the first frame says little. */
const POSTER = { "16-phone-add-countdown": -0.5, "18-volume": 5, "19-phone-add-photos": 4.5 };
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args]);

const browser = await puppeteer.launch({
  executablePath: CHROME,
  args: ["--no-sandbox", "--no-proxy-server", "--autoplay-policy=no-user-gesture-required", "--hide-scrollbars"],
});

/** The phone's pages: a screencast is as large as Chrome's own scale makes it, so this Chrome draws at 2x (780x1688). */
let phones = null;
const phoneTab = async () => (await (phones ??= puppeteer.launch({ executablePath: CHROME, args: ["--no-sandbox", "--no-proxy-server", "--hide-scrollbars", "--force-device-scale-factor=2"] }))).newPage();

/**
 * A soft circle where a finger lands, so a viewer can follow the taps. Recording only; the page is unchanged. The
 * screencast takes a frame only when something is redrawn, so a page that stands still after it opens would never be
 * seen: a dot too faint to see is redrawn ten times a second.
 */
function tapMarks() {
  addEventListener("DOMContentLoaded", () => {
    const dot = document.createElement("div");
    dot.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;pointer-events:none;z-index:2147483647";
    document.documentElement.appendChild(dot);
    let on = false;
    setInterval(() => { on = !on; dot.style.background = `rgba(128,128,128,${on ? 0.02 : 0.01})`; }, 100);
  });
  addEventListener("pointerdown", (e) => {
    const d = document.createElement("div");
    const size = innerWidth < 600 ? 44 : 72;
    d.style.cssText = `position:fixed;left:${e.clientX - size / 2}px;top:${e.clientY - size / 2}px;width:${size}px;height:${size}px;border-radius:50%;background:rgba(255,255,255,.45);border:3px solid rgba(40,40,40,.55);box-shadow:0 2px 10px rgba(0,0,0,.25);pointer-events:none;z-index:2147483647;transition:transform .45s ease-out,opacity .45s ease-out;transform:scale(.6);opacity:1`;
    document.documentElement.appendChild(d);
    requestAnimationFrame(() => requestAnimationFrame(() => { d.style.transform = "scale(1.15)"; d.style.opacity = "0"; }));
    setTimeout(() => d.remove(), 700);
  }, true);
}

async function wallPage() {
  const p = await browser.newPage();
  await p.setViewport({ width: 1920, height: 1080 });
  // Recording only: the arcade games' modules hand their game to the recorder, so the scripted player can aim at
  // the comets (clip 13) or read the traffic (clip 14). Nothing else on the page changes.
  const hooks = { "/sky-game.mjs": "__skyGame", "/hop-game.mjs": "__hopGame" };
  await p.setRequestInterception(true);
  p.on("request", async (req) => {
    const hook = Object.entries(hooks).find(([f]) => req.url().endsWith(f));
    if (!hook) return req.continue();
    const body = await (await fetch(req.url())).text();
    req.respond({ status: 200, contentType: "text/javascript; charset=utf-8", body: body.replace("export function step(g, ms) {", `export function step(g, ms) { globalThis.${hook[1]} = g;`) });
  });
  await p.evaluateOnNewDocument(tapMarks);
  await p.evaluateOnNewDocument(() => {
    window.__stuck = [];
    document.addEventListener("animationstart", (e) => { if (e.animationName === "stick-on") window.__stuck.push(e.target.dataset.noteId); }, true);
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "load" });
  await wait(2500);
  await p.keyboard.press("Shift"); // a key wakes the panel without a tap
  await wait(1200);
  return p;
}

/** The panel dozes into the slideshow after 60 s with no touch: a key brings it back (and counts as a touch). */
async function wake(p) {
  const railUp = () => p.evaluate(() => !!document.elementFromPoint(78, 60)?.closest("#rail"));
  for (let i = 0; i < 3 && !(await railUp()); i++) { await p.keyboard.press("Shift"); await wait(1500); }
  await p.keyboard.press("Shift"); // counts as a touch: a full minute before the next doze
  await wait(200);
}

/** A tap where a finger would land: the element's centre, through the mouse, so the tap mark shows. */
async function tap(p, sel, ms = 1100) {
  const el = typeof sel === "string"
    ? await p.waitForSelector(sel, { visible: true, timeout: 8000 }).catch(async (e) => { await p.screenshot({ path: path.join(OUT, `failed-${Date.now()}.png`) }); throw e; })
    : sel;
  await el.evaluate((e) => { const r = e.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) e.scrollIntoView({ block: "center" }); });
  await wait(150);
  const box = await el.boundingBox();
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await p.mouse.down(); await wait(90); await p.mouse.up();
  await wait(ms);
}

/** Starts recording a page; `mark()` gives seconds since the recording began, for trimming. */
async function record(p, name) {
  const raw = path.join(TMP, `${name}.webm`);
  if (existsSync(raw)) rmSync(raw);
  const rec = await p.screencast({ path: raw, fps: 30 });
  const t0 = Date.now();
  await wait(300);
  return { name, raw, rec, mark: () => (Date.now() - t0) / 1000 };
}

/**
 * Stops a recording and queues the MP4, keeping only the given [from, to] spans (seconds), joined. Encoding waits
 * for the end: it takes long enough that the wall would doze into the slideshow meanwhile.
 */
const queue = [];
// A failed run still writes the clips it finished.
process.on("uncaughtException", (e) => { console.error(e); for (const job of queue.splice(0)) { try { encode(job); } catch {} } try { phone?.kill("SIGTERM"); } catch {} process.exit(1); });
process.on("unhandledRejection", (e) => { console.error(e); for (const job of queue.splice(0)) { try { encode(job); } catch {} } try { phone?.kill("SIGTERM"); } catch {} process.exit(1); });
async function finish(r, spans) {
  await r.rec.stop();
  await wait(500);
  queue.push({ r, spans });
}

function encode({ r, spans }) {
  const out = path.join(OUT, `${r.name}.mp4`);
  // The last frame is held to the end of the clip, in case nothing was redrawn there.
  const parts = spans.map(([a, b], i) => `[0:v]tpad=stop_mode=clone:stop_duration=30,trim=start=${a.toFixed(2)}:end=${b.toFixed(2)},setpts=PTS-STARTPTS[v${i}]`);
  const join = spans.length > 1 ? `;${spans.map((_, i) => `[v${i}]`).join("")}concat=n=${spans.length}:v=1:a=0[v]` : "";
  const filter = parts.join(";") + join;
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", r.raw, "-filter_complex", filter, "-map", spans.length > 1 ? "[v]" : "[v0]",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-preset", "slow", "-movflags", "+faststart", "-r", "30", out]);
  const secs = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out]).toString());
  made.push(`${r.name}.mp4 (${secs.toFixed(1)} s)`);
  const at = POSTER[r.name] ?? 0;
  const poster = (from, dir) => ffmpeg("-ss", String(Math.max(0, at < 0 ? secs + at : at)), "-i", from, "-frames:v", "1", "-update", "1", "-q:v", "3", path.join(dir, `${r.name}-poster.jpg`));
  poster(out, OUT);
  if (SITE) {
    const small = path.join(SITE, `${r.name}.mp4`);
    ffmpeg("-i", out, ...(/phone/.test(r.name) ? [] : ["-vf", "scale=1600:900:flags=lanczos"]), "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "23", "-preset", "slow", "-movflags", "+faststart", "-r", "30", small);
    poster(small, SITE);
  }
  console.log(`wrote ${out} (${secs.toFixed(1)} s)`);
}

const still = async (p, name) => { await p.screenshot({ path: path.join(OUT, `${name}.png`) }); made.push(`${name}.png`); console.log(`wrote ${name}.png`); };
/** A still under the site's name and size, from one already taken. */
const siteStill = (from, name, filter = "null") => { if (SITE) ffmpeg("-i", path.join(OUT, `${from}.png`), "-vf", filter, "-frames:v", "1", "-update", "1", "-q:v", "3", path.join(SITE, `${name}.jpg`)); };

// The phone demo builds the Worker (half a minute): start it now.
const phone = ["3", "phone", "16", "19", "20"].some(want) ? spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/demo-phone.ts"], { cwd: repo, env: { DEMO_ASK: "off", ...process.env, DEMO_PHONE_PORT: String(PHONE), DEMO_WALL_PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] }) : null;
const phoneUp = phone ? new Promise((resolve) => { let out = ""; phone.stdout.on("data", (c) => { out += c; if (out.includes("demo phone site")) resolve(true); }); phone.on("exit", () => resolve(false)); }) : Promise.resolve(false);

// --- Today at 5:30 PM, dinner still to come ------------------------------------------------------------------
let demo = await startDemoWall({ port: PORT, offsetMs: clockOffset({ DEMO_TIME: "17:30" }) });
{
  const p = await wallPage();
  await tap(p, '#rail button[data-view="calendar"]', 400);
  await tap(p, '[data-cal-view="week"]', 1500);

  if (want(1)) { await wake(p); // 1. The week with dinner: the week, then the next week and back.
    const r = await record(p, "1-week-with-dinner");
    await wait(3500);
    const next = await p.$('[data-week="1"]');
    if (next) { await tap(p, next, 2600); const prev = await p.$('[data-week="-1"]'); if (prev) await tap(p, prev, 2200); }
    else await wait(3000);
    await finish(r, [[0.2, r.mark()]]);
  }

  if (want(5)) { await wake(p); // 5. A text note drops onto today's card (the page reads texts every 15 s; the wait is cut).
    const r = await record(p, "5-text-note-drops");
    const t = demo.dropText();
    let at = null;
    for (let i = 0; i < 250 && at === null; i++) { await wait(100); if (await p.evaluate((id) => window.__stuck.includes(id), t.id)) at = r.mark(); }
    await wait(4500);
    const end = r.mark();
    await finish(r, [[Math.max(0.2, (at ?? end - 5) - 3), end]]);
  }

  if (want(6)) { await wake(p); // 6. Week to Month, then a person's chip, then back to everyone.
    const r = await record(p, "6-week-to-month-person");
    await wait(1500);
    await tap(p, '[data-cal-view="month"]', 2500);
    await tap(p, '[data-person="Casey"]', 3000);
    await tap(p, "[data-person-all]", 2500);
    await finish(r, [[0.2, r.mark()]]);
    await wake(p);
    await tap(p, '[data-cal-view="week"]', 600);
  }

  if (want(4)) { await wake(p); // 4. A timer from a meal, then its alarm a minute later (the minute is cut).
    await tap(p, '#rail button[data-view="meals"]', 1200);
    const r = await record(p, "4-timer-from-meal");
    await wait(600);
    await tap(p, "#pview [data-meal-open]", 1200);
    await tap(p, '#sheet [data-meal-act="timer"]', 1000);
    await tap(p, '[data-timer="pick"][data-minutes="1"]', 800);
    await tap(p, '[data-timer="start"]', 1600);
    const cut = r.mark();
    let alarm = false;
    for (let i = 0; i < 180 && !alarm; i++) { await wait(500); if (i % 30 === 29) await p.keyboard.press("Shift"); alarm = !(await p.$eval("#sheet", (e) => e.hidden)) && /Stop/i.test(await p.$eval("#sheet", (e) => e.textContent)); }
    const back = r.mark() - 2.5; // the last seconds of the countdown, then the alarm
    await wait(3000);
    await tap(p, '#sheet [data-timer="stop"]', 1200);
    await finish(r, [[0.2, cut], [back, r.mark()]]);
    for (let i = 0; i < 3 && !(await p.$eval("#sheet", (e) => e.hidden)); i++) {
      const close = await p.$('#sheet [data-meal-act="close"], #sheet [data-timer="close"]');
      if (!close) break;
      await close.click(); await wait(700);
    }
  }

  if (want(7)) { await wake(p); // 7. A thermostat tap, and a light.
    await tap(p, '#rail button[data-view="house"]', 1800);
    await still(p, "still-house");
    const r = await record(p, "7-thermostat-tap");
    await wait(1500);
    // The card redraws after each tap: find the button again every time.
    const nth = async (sel, n) => (await p.$$(sel))[n];
    for (const ms of [1300, 2200]) { const up = await nth('[data-house-set="heat"]', 1); if (up) await tap(p, up, ms); }
    const light = await nth("[data-house-light]", 1); // Backyard lights, off: the tap turns them on
    if (light) await tap(p, light, 2000);
    await finish(r, [[0.2, r.mark()]]);
  }

  // Stills: Weather, Photos, Settings (each tab).
  if (want("stills") || want("settings")) { await wake(p);
    if (want("stills")) {
      await tap(p, '#rail button[data-view="weather"]', 2000);
      await still(p, "still-weather");
      await tap(p, '#rail button[data-view="photos"]', 2000);
      await still(p, "still-photos");
    }
    await tap(p, '#rail button[data-view="settings"]', 1500);
    for (const tab of ["display", "calendar", "meals", "general"]) {
      const b = await p.$(`[data-settings-tab="${tab}"]`);
      if (!b) continue;
      await tap(p, b, 1200);
      await still(p, `still-settings-${tab}`);
    }
    siteStill("still-settings-display", "still-settings-display", "scale=1600:900:flags=lanczos");
  }

  if (want(8)) { await wake(p); // 8. Music behind the calendar: from Back (the Spotify tap is off camera).
    await tap(p, '#rail button[data-view="apps"]', 1500);
    const tiles = await p.$$eval("#pview .app-launch", (ts) => ts.map((t) => t.getAttribute("aria-label")));
    await (await p.$$("#pview .app-launch"))[tiles.indexOf("Spotify")].click();
    await p.waitForSelector('[data-viewer="back"]', { timeout: 8000 });
    await wait(800);
    await still(p, "still-apps-spotify");
    siteStill("still-apps-spotify", "tile-apps", "scale=800:450:flags=lanczos");
    const r = await record(p, "8-music-behind-calendar");
    await wait(1500);
    await tap(p, '[data-viewer="back"]', 1500);
    await tap(p, '#rail button[data-view="calendar"]', 3500);
    await finish(r, [[0.2, r.mark()]]);
  }

  if (want(2)) { await wake(p); // 2. The slideshow, from a photo on Photos; one swipe, then it plays on.
    await tap(p, '#rail button[data-view="calendar"]', 600);
    const r = await record(p, "2-slideshow");
    await wait(1000);
    await tap(p, '#rail button[data-view="photos"]', 2000);
    await tap(p, "#pview [data-photo]", 4000);
    await p.keyboard.press("ArrowRight"); await wait(3500);
    await finish(r, [[0.2, r.mark()]]);
    await p.mouse.click(960, 540); await wait(1500);
  }
  if (want(10)) { await wake(p); // 10. A poll voted on the wall: the last person votes, and the poll closes.
    await tap(p, '#rail button[data-view="calendar"]', 1200);
    const r = await record(p, "10-poll-vote-on-wall");
    await wait(1500);
    await tap(p, "[data-poll-open]", 2000);
    await tap(p, '[data-poll-vote="0"]', 1500);
    await tap(p, '[data-poll-name="3"]', 3500);
    const close = await p.$('[data-poll="close"]');
    if (close) await tap(p, close, 1500);
    await finish(r, [[0.2, r.mark()]]);
  }

  if (want("stills")) { await wake(p); // The Apps tiles with the games, and the Polls tile's code.
    await tap(p, '#rail button[data-view="apps"]', 1800);
    await still(p, "still-apps-games");
    const polls = await p.$('[data-polls-qr="open"]');
    if (polls) { await tap(p, polls, 1800); await still(p, "still-polls-qr"); await tap(p, '[data-polls-qr="close"]', 800); }
  }

  if (want(11)) { await wake(p); // 11. Daily word: two guesses, then the word.
    await tap(p, '#rail button[data-view="apps"]', 1200);
    const r = await record(p, "11-daily-word");
    await wait(1000);
    await tap(p, '[data-apps-open="word"]', 1500);
    await tap(p, '[data-word-player="Avery"]', 1500);
    const today = ymd(new Date(Date.now() + clockOffset({ DEMO_TIME: "17:30" })));
    const d = new Date(`${today}T12:00:00`);
    const other = (n) => wordOfDay(ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 40 - n)));
    for (const word of [other(1), other(2), wordOfDay(today)]) {
      for (const c of word) await tap(p, `[data-word-key="${c}"]`, 160);
      await tap(p, '[data-word-key="check"]', 2200);
    }
    await wait(2500);
    await finish(r, [[0.2, r.mark()]]);
    const back = await p.$("#phead [data-apps-back]");
    if (back) await tap(p, back, 800);
  }

  if (want(12)) { await wake(p); // 12. Trivia: phones join, two questions play out with scores (the phones are the demo's).
    await tap(p, '#rail button[data-view="apps"]', 1200);
    const r = await record(p, "12-trivia-with-phones");
    await wait(1000);
    await tap(p, '[data-apps-open="trivia"]', 1500);
    await tap(p, '[data-trivia-cat="mix"]', 600);
    await tap(p, '[data-trivia-count="10"]', 600);
    await tap(p, '[data-trivia-act="new"]', 7500);
    await tap(p, '[data-trivia-act="start"]', 500);
    // Two questions and their reveals; a key now and then keeps the screen from dozing.
    for (let i = 0; i < 34; i++) { await wait(1000); if (i % 15 === 14) await p.keyboard.press("Shift"); }
    await finish(r, [[0.2, r.mark()]]);
    await p.keyboard.press("Shift"); await wait(1500); // on a slow machine the screen may have dozed by now
    await tap(p, '[data-trivia-act="end"]', 600);
    const yes = await p.$('[data-trivia-act="end-yes"]');
    if (yes) await tap(p, yes, 800);
    const back = await p.$("#phead [data-apps-back]");
    if (back) await tap(p, back, 800);
  }

  if (want(13)) { await wake(p); // 13. Lightkeeper: a player taps shields over the falling comets.
    await tap(p, '#rail button[data-view="apps"]', 1200);
    const r = await record(p, "13-lightkeeper");
    await wait(1000);
    await tap(p, '[data-apps-open="sky"]', 1500);
    await tap(p, '[data-sky-player="Avery"]', 1000);
    await tap(p, '[data-sky-act="play"]', 1500);
    const box = await (await p.$("#pview canvas")).boundingBox();
    const aimed = new Set();
    const until = Date.now() + 28_000;
    while (Date.now() < until) {
      // The lowest comet not yet aimed at, met a little below where it is now (a shield takes a moment to grow).
      const c = await p.evaluate(() => {
        const g = globalThis.__skyGame;
        if (!g || g.phase !== "play") return null;
        const list = g.comets.filter((x) => !x.dead && x.y > 60).sort((a, b) => b.y - a.y);
        const x = list[0];
        return x ? { key: `${Math.round(x.tx)}:${Math.round(x.vx * 10)}`, x: x.x + x.vx * 0.35, y: x.y + x.vy * 0.35, h: g.h, W: 1600 } : null;
      });
      if (c && !aimed.has(c.key) && c.y < c.h * 0.8) {
        aimed.add(c.key);
        await p.mouse.move(box.x + (c.x / c.W) * box.width, box.y + (c.y / c.h) * box.height);
        await p.mouse.down(); await wait(60); await p.mouse.up();
        await wait(250);
      } else await wait(120);
    }
    await finish(r, [[0.2, r.mark()]]);
    await p.keyboard.press("Escape"); await wait(600);
  }

  if (want(14)) { await wake(p); // 14. Duck Dash: a player crosses the street and the creek; one duckling falls in.
    await tap(p, '#rail button[data-view="apps"]', 1200);
    await tap(p, '[data-apps-open="hop"]', 1500);
    const r = await record(p, "14-duck-dash");
    await wait(1500);
    await tap(p, '[data-hop-player="Avery"]', 1000);
    await tap(p, '[data-hop-act="play"]', 1200);
    let stillTaken = false;
    const until = Date.now() + 30_000;
    while (Date.now() < until) {
      // A careful player: hop up only when the next row is clear for a second (or a log will be under the duckling);
      // hop back or along a log when staying put would go wrong. The second duckling hops into the creek too early.
      const move = await p.evaluate(() => {
        const g = globalThis.__hopGame;
        if (!g || g.phase !== "play" || g.duck.hopT > 0) return null;
        const d = g.duck;
        const lane = (row) => g.lanes.find((l) => l.row === row);
        const at = (it, l, t) => it.x + l.dir * l.speed * t;
        const roadClear = (row, x, h) => {
          const l = lane(row);
          if (!l || l.kind === "log") return true;
          for (let t = 0; t <= h; t += 0.05) if (l.items.some((it) => x + 34 > at(it, l, t) && x - 34 < at(it, l, t) + it.len)) return false;
          return true;
        };
        const logUnder = (row, x, t) => { const l = lane(row); return l.items.find((it) => x >= at(it, l, t) + 40 && x <= at(it, l, t) + it.len - 40); };
        const isRiver = (row) => lane(row)?.kind === "log";
        const oops = g.home === 1 && g.lives === 3;
        const up = d.row - 1;
        if (isRiver(up)) {
          if (oops && d.row === 6) return { dir: "up", tap: [d.x, (up + 0.5) * g.h / 13] };
          if (logUnder(up, d.x, 0.2)) return { dir: "up", tap: [d.x, (up + 0.5) * g.h / 13] };
        } else if (roadClear(up, d.x, 1.0)) return { dir: "up", tap: [d.x, (up + 0.5) * g.h / 13] };
        // On a log near an edge: step along it toward the middle.
        if (isRiver(d.row) && (d.x < 260 || d.x > 1340)) {
          const nx = d.x < 800 ? d.x + 100 : d.x - 100;
          if (logUnder(d.row, nx, 0.2)) return { dir: "side", tap: [d.x < 800 ? d.x + 400 : d.x - 400, (d.row + 0.5) * g.h / 13] };
        }
        // Standing in the street with a car coming: step back.
        if (!isRiver(d.row) && !roadClear(d.row, d.x, 0.45) && roadClear(d.row + 1, d.x, 0.6)) return { dir: "down", tap: [d.x, (d.row + 1.5) * g.h / 13] };
        return { wait: true, h: g.h };
      });
      if (move && move.tap) {
        const box = await (await p.$("#pview canvas")).boundingBox();
        const h = await p.evaluate(() => globalThis.__hopGame.h);
        await p.mouse.move(box.x + (move.tap[0] / 1600) * box.width, box.y + (move.tap[1] / h) * box.height);
        await p.mouse.down(); await wait(50); await p.mouse.up();
        await wait(200);
        if (!stillTaken && (await p.evaluate(() => globalThis.__hopGame.duck.row <= 4 && globalThis.__hopGame.home >= 1))) { await still(p, "still-duck-dash"); stillTaken = true; }
      } else await wait(60);
    }
    if (!stillTaken) await still(p, "still-duck-dash");
    console.log("duck dash:", await p.evaluate(() => { const g = globalThis.__hopGame; return { score: g.score, home: g.home, lives: g.lives, level: g.level }; }));
    await finish(r, [[0.2, r.mark()]]);
    await p.keyboard.press("Escape"); await wait(600);
  }

  if (want("stills")) { await wake(p); // Today in history on the screensaver (the card at the top right), after a minute alone.
    await tap(p, '#rail button[data-view="calendar"]', 1200);
    for (let i = 0; i < 120 && !(await p.evaluate(() => { const h = document.getElementById("history"); return !!h && h.getClientRects().length > 0 && !h.hidden && h.textContent.trim() !== ""; })); i++) await wait(1000);
    await wait(2500);
    await still(p, "still-history-card");
    await p.keyboard.press("Shift"); await wait(1500);
  }
  await p.close();

  if (want(3)) { // 3. Adding an event on a phone, then the wall shows it.
    if (!(await phoneUp)) throw new Error("the phone demo did not start");
    const q = await phoneTab();
    await q.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: false });
    await q.evaluateOnNewDocument(tapMarks);
    await q.goto(`http://127.0.0.1:${PHONE}/`);
    await Promise.all([q.waitForNavigation(), q.click('a[href="/demo/signin?as=Avery"]')]);
    await wait(1000);
    const r = await record(q, "3a-phone-add-event");
    await wait(1200);
    const add = await q.$('a[href="/app/add"]');
    if (add) await Promise.all([q.waitForNavigation(), tap(q, add, 0)]);
    else await q.goto(`http://127.0.0.1:${PHONE}/app/add`);
    await wait(1000);
    const when = new Date(Date.now() + 864e5);
    const date = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")}`;
    await tap(q, 'input[name="title"]', 200);
    await q.type('input[name="title"]', "Haircut", { delay: 110 });
    await wait(400);
    await q.$eval('input[name="date"]', (e, v) => { e.value = v; }, date);
    await q.$eval('input[name="startTime"]', (e) => { e.value = "16:00"; });
    await q.$eval('input[name="endTime"]', (e) => { e.value = "16:30"; });
    const people = await q.$$('input[name="people"]');
    for (const d of people) if (await d.evaluate((x) => x.value === "Drew")) {
      const lab = await d.evaluateHandle((x) => x.closest("label") || x.labels?.[0] || x);
      await tap(q, lab, 800);
      if (!(await d.evaluate((x) => x.checked))) throw new Error("the tap on Drew did not pick Drew");
    }
    const submit = await q.$('button[type="submit"]');
    await submit.evaluate((b) => b.scrollIntoView({ block: "center" }));
    await wait(500);
    await Promise.all([q.waitForNavigation(), tap(q, submit, 0)]);
    await wait(2200);
    const buttons = await q.$$("main button");
    const labels = await Promise.all(buttons.map((b) => b.evaluate((x) => x.textContent.trim())));
    await buttons[labels.indexOf("Add")].evaluate((b) => b.scrollIntoView({ block: "center" }));
    await wait(400);
    await Promise.all([q.waitForNavigation(), tap(q, buttons[labels.indexOf("Add")], 0)]);
    await wait(2500);
    await finish(r, [[0.2, r.mark()]]);
    await q.close();

    // The wall reads again on a reload; record it settling on the week with the new event.
    const p9 = await wallPage();
    await tap(p9, '#rail button[data-view="calendar"]', 600);
    const r2 = await record(p9, "3b-wall-shows-phone-event");
    await wait(1200);
    const next = await p9.$$eval("#pview .ev", (es) => es.findIndex((e) => /Haircut/.test(e.textContent)));
    if (next >= 0) {
      const ev = (await p9.$$("#pview .ev"))[next];
      await ev.evaluate((e) => { e.style.transition = "box-shadow .4s"; e.style.boxShadow = "0 0 0 4px rgba(255,255,255,.95), 0 0 18px 6px rgba(255,200,0,.75)"; });
      await wait(3000);
      await ev.evaluate((e) => { e.style.boxShadow = ""; });
    }
    await wait(1500);
    await finish(r2, [[0.2, r2.mark()]]);
    await p9.close();
  }
}
if (want("phone")) { // Phone stills: Calendar, Meals, and Manage with the Mantel tile ok, amber and red.
  if (!(await phoneUp)) throw new Error("the phone demo did not start");
  const q = await phoneTab();
  await q.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: false });
  const go = async (u) => { await q.goto(`http://127.0.0.1:${PHONE}${u}`, { waitUntil: "load" }); await wait(1200); };
  await go("/demo/signin?as=Avery");
  await go("/app/");
  await still(q, "phone-calendar");
  await go("/app/meal-plan");
  await still(q, "phone-meals");
  for (const [state, name] of [["ok", "phone-manage-wall-green"], ["warn", "phone-manage-wall-amber"], ["bad", "phone-manage-wall-red"]]) {
    await go(`/demo/wall?state=${state}`);
    await still(q, name);
  }
  // Side by side, as the site shows them: the top of each page.
  if (SITE) {
    ffmpeg(...["green", "amber", "red"].flatMap((c) => ["-i", path.join(OUT, `phone-manage-wall-${c}.png`)]),
      "-filter_complex", "[0:v]crop=780:1080:0:0[a];[1:v]crop=780:1080:0:0[b];[2:v]crop=780:1080:0:0[c];[a][b][c]hstack=3,scale=1170:540:flags=lanczos",
      "-frames:v", "1", "-update", "1", "-q:v", "2", path.join(SITE, "phone-manage-three-states.jpg"));
  }
  await go("/demo/wall?state=ok");
  await go("/app/family");
  await still(q, "phone-family");
  siteStill("phone-family", "phone-family");
  await q.close();
}
/** A phone signed in to the demo as Avery, on `where`. */
async function phonePage(where) {
  if (!(await phoneUp)) throw new Error("the phone demo did not start");
  const q = await phoneTab();
  await q.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: false });
  await q.evaluateOnNewDocument(tapMarks);
  await q.goto(`http://127.0.0.1:${PHONE}/demo/signin?as=Avery`, { waitUntil: "load" });
  await q.goto(`http://127.0.0.1:${PHONE}${where}`, { waitUntil: "load" });
  await wait(1000);
  return q;
}
/** A tap that opens another page, then `ms` to read it. */
async function follow(q, sel, ms) {
  await Promise.all([q.waitForNavigation({ waitUntil: "load" }), tap(q, sel, 0)]);
  await wait(ms);
}
const tab = (href) => `nav.tabs a[href="${href}"]`;
/** Scrolls the page as a finger would, over about a second. */
async function scrollBy(q, by) {
  for (let i = 0; i < 24; i++) { await q.evaluate((y) => window.scrollBy(0, y), by / 24); await wait(33); }
}
if (["19", "20", "phone"].some(want)) { // 19. Adding six photos from Home, then the grid once Mantel has them (that wait is cut).
  const q = await phonePage("/app/");
  // Made-up landscapes, drawn here.
  const maker = await phoneTab();
  const files = [];
  const looks = [["#a9d3ea", "#6f9f6b", "#3d7a50"], ["#f6b48a", "#8d5f86", "#4d3a66"], ["#dbeaf2", "#8fb3c4", "#4c7286"], ["#f8d796", "#c98a4b", "#7c4d2b"], ["#aee0c8", "#4f9f83", "#1f6a58"], ["#d9c3e6", "#7c78b4", "#444a86"]];
  for (const [i, [sky, far, near]] of looks.entries()) {
    const b64 = await maker.evaluate(([sky, far, near, i]) => {
      const c = Object.assign(document.createElement("canvas"), { width: 2400, height: 1800 });
      const x = c.getContext("2d");
      const g = x.createLinearGradient(0, 0, 0, 1300);
      g.addColorStop(0, sky); g.addColorStop(1, "#fdf6e6");
      x.fillStyle = g; x.fillRect(0, 0, 2400, 1800);
      x.fillStyle = "#fff3c4"; x.beginPath(); x.arc(500 + ((i * 577) % 1400), 480, 130, 0, 7); x.fill();
      for (const [colour, base, high, phase] of [[far, 1050, 190, i], [near, 1350, 150, i * 2 + 1]]) {
        x.fillStyle = colour; x.beginPath(); x.moveTo(0, 1800);
        for (let u = 0; u <= 2400; u += 20) x.lineTo(u, base - high * Math.sin(u / 420 + phase));
        x.lineTo(2400, 1800); x.fill();
      }
      return c.toDataURL("image/jpeg", 0.9).split(",")[1];
    }, [sky, far, near, i]);
    const f = path.join(TMP, `photo-${i + 1}.jpg`);
    writeFileSync(f, Buffer.from(b64, "base64"));
    files.push(f);
  }
  await maker.close();
  await q.bringToFront();
  const r = want("19") ? await record(q, "19-phone-add-photos") : null;
  await wait(900);
  await follow(q, tab("/app/photos"), 1400);
  // Sent at a phone's pace, so each photo's turn can be seen.
  const net = await q.createCDPSession();
  await net.send("Network.emulateNetworkConditions", { offline: false, latency: 60, downloadThroughput: 4e6, uploadThroughput: 5e5 });
  const [chooser] = await Promise.all([q.waitForFileChooser(), tap(q, ".pick-photos", 300)]);
  await chooser.accept(files);
  await q.waitForFunction(() => !document.getElementById("p-done").hidden, { timeout: 60_000 });
  await net.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await wait(2000);
  await follow(q, "#p-done", 1600);
  const cut = r?.mark();
  for (let i = 0; i < 40 && (await q.evaluate(() => /On its way/.test(document.body.textContent))); i++) { await wait(1500); await q.reload({ waitUntil: "load" }); }
  await wait(700);
  const back = r?.mark();
  await wait(2200);
  if (r) await finish(r, [[0.2, cut], [back, r.mark()]]);
  await still(q, "phone-photos");
  siteStill("phone-photos", "phone-photos");
  await q.close();
}
if (want("20")) { // 20. The five tabs, Home to Family (after 19, which leaves its photos on Photos).
  const q = await phonePage("/app/");
  const r = await record(q, "20-phone-tour");
  await wait(1500);
  await scrollBy(q, 280);
  await wait(900);
  await follow(q, tab("/app/calendar"), 1400);
  for (const view of ["week", "month"]) await follow(q, `.views a.seg-btn:nth-of-type(${view === "week" ? 2 : 3})`, 1300);
  await follow(q, tab("/app/meal-plan"), 1300);
  await scrollBy(q, 320);
  await wait(700);
  await follow(q, tab("/app/photos"), 2000);
  await follow(q, tab("/app/family"), 2600);
  await finish(r, [[0.2, r.mark()]]);
  await q.close();
}
if (want("16")) { // 16. Adding a countdown on a phone, then Change: a time and a milestone (the wall's demo has its own list).
  if (!(await phoneUp)) throw new Error("the phone demo did not start");
  const q = await phoneTab();
  await q.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: false });
  await q.evaluateOnNewDocument(tapMarks);
  await q.goto(`http://127.0.0.1:${PHONE}/demo/signin?as=Avery`, { waitUntil: "load" });
  await q.goto(`http://127.0.0.1:${PHONE}/app/countdowns`, { waitUntil: "load" });
  await wait(1000);
  const day = (n) => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const r = await record(q, "16-phone-add-countdown");
  await wait(1200);
  await Promise.all([q.waitForNavigation(), tap(q, await q.$('main a[href="/app/countdowns/add"], a.plus'), 0)]);
  await wait(800);
  await tap(q, 'form[action$="/add"] input[name="name"]', 200);
  await q.type('form[action$="/add"] input[name="name"]', "Trip to the lake", { delay: 100 });
  await q.$eval('form[action$="/add"] input[name="date"]', (e, v) => { e.value = v; }, day(20));
  await q.select('form[action$="/add"] select[name="look"]', "trip");
  await wait(500);
  const sleeps = await q.$('form[action$="/add"] input[name="unit"][value="sleeps"]');
  await tap(q, await sleeps.evaluateHandle((x) => x.closest("label") || x), 700);
  const addBtn = await q.$('form[action$="/add"] button[type="submit"]');
  await addBtn.evaluate((b) => b.scrollIntoView({ block: "center" }));
  await wait(500);
  await Promise.all([q.waitForNavigation(), tap(q, addBtn, 0)]);
  await wait(2200);
  const change = await q.$('a[href*="/app/countdowns/change"]');
  await change.evaluate((b) => b.scrollIntoView({ block: "center" }));
  await wait(600);
  await Promise.all([q.waitForNavigation(), tap(q, change, 0)]);
  await wait(1500);
  const m1 = await q.$('input[name="m1_name"]');
  await m1.evaluate((b) => b.scrollIntoView({ block: "center" }));
  await wait(600);
  await tap(q, m1, 200);
  await q.type('input[name="m1_name"]', "Book the cabin", { delay: 100 });
  await q.$eval('input[name="m1_date"]', (e, v) => { e.value = v; }, day(5));
  await wait(800);
  await still(q, "still-phone-countdown-change");
  const save = await q.$('form[action$="/save"] button[type="submit"]:not([formaction])');
  await save.evaluate((b) => b.scrollIntoView({ block: "center" }));
  await wait(500);
  await Promise.all([q.waitForNavigation(), tap(q, save, 0)]);
  await wait(2500);
  await finish(r, [[0.2, r.mark()]]);
  await still(q, "still-phone-countdowns");
  await q.close();
}
phone?.kill("SIGTERM");
await demo.close();

// --- 9. Holiday themes on a forced date ---------------------------------------------------------------------
for (const [name, date] of [["9a-holiday-christmas", "2026-12-25"], ["9b-holiday-halloween", "2026-10-31"]]) {
  if (!want(9)) break;
  demo = await startDemoWall({ port: PORT, offsetMs: clockOffset({ DEMO_DATE: date, DEMO_TIME: "17:30" }) });
  const p = await wallPage();
  await tap(p, '#rail button[data-view="calendar"]', 400);
  await tap(p, '[data-cal-view="week"]', 1500);
  const r = await record(p, name);
  await wait(3500);
  await tap(p, '#rail button[data-view="weather"]', 3500);
  await tap(p, '#rail button[data-view="calendar"]', 1500);
  await finish(r, [[0.2, r.mark()]]);
  await p.close();
  await demo.close();
}

// --- 15. Countdowns: the chip, the sheet with its path, Christmas Eve, the day's reveal, the corner card ---------
/** A wall page whose first wake is recorded (the reveal shows on the first wake of the day). */
async function wallPageRaw() {
  const p = await browser.newPage();
  await p.setViewport({ width: 1920, height: 1080 });
  await p.evaluateOnNewDocument(tapMarks);
  return p;
}
if (want(15) || want("15a") || want("15corner")) {
  // Dec 23: Christmas (2 sleeps, the advent doors) is the nearest; Gran's birthday, the lake trip and the dentist follow.
  demo = await startDemoWall({ port: PORT, offsetMs: clockOffset({ DEMO_DATE: "2026-12-23", DEMO_TIME: "17:30" }) });
  let p = await wallPage();
  await tap(p, '#rail button[data-view="calendar"]', 400);
  await tap(p, '[data-cal-view="week"]', 1500);
  await wake(p);
  if (want(15) || want("15a")) {
    const r = await record(p, "15a-countdown-chip-and-sheet");
    await wait(2500);
    await still(p, "still-countdown-chip");
    await tap(p, ".cd-chip", 7000);
    await still(p, "still-countdown-sheet");
    await tap(p, '[data-countdowns="close"]', 1500);
    await finish(r, [[0.2, r.mark()]]);
  }
  await p.close();
  await demo.close();
  // The corner card takes its turn over the slideshow after a minute alone. Its kinds (history, joke, quote,
  // countdowns) change every 10 minutes of the clock, so try the next 10 minutes until the countdowns' turn comes.
  for (const t of ["17:30", "17:40", "17:50", "18:00"]) {
    demo = await startDemoWall({ port: PORT, offsetMs: clockOffset({ DEMO_DATE: "2026-12-23", DEMO_TIME: t }) });
    const q = await wallPage();
    for (let i = 0; i < 90 && !(await q.evaluate(() => { const h = document.getElementById("history"); return !!h && !h.hidden && h.getClientRects().length > 0; })); i++) await wait(1000);
    await wait(2500);
    const got = await q.evaluate(() => !!document.querySelector("#history .cd-corner"));
    if (got) await still(q, "still-countdown-corner");
    await q.close();
    await demo.close();
    if (got) break;
  }
}
if (want(15) || want("15b")) {
  // Christmas Eve, 7:30 PM: the last day ticks hours, minutes and seconds.
  demo = await startDemoWall({ port: PORT, offsetMs: clockOffset({ DEMO_DATE: "2026-12-24", DEMO_TIME: "19:30" }) });
  const p = await wallPage();
  await tap(p, '#rail button[data-view="calendar"]', 400);
  await tap(p, '[data-cal-view="week"]', 1500);
  await wake(p);
  const r = await record(p, "15b-countdown-christmas-eve");
  await wait(2000);
  await tap(p, ".cd-chip", 6000);
  await still(p, "still-countdown-eve-sheet");
  await tap(p, '[data-countdowns="close"]', 1200);
  await finish(r, [[0.2, r.mark()]]);
  await p.close();
  await demo.close();
}
if (want(15) || want("15c")) {
  // Christmas morning, 8 AM: the first wake of the day brings the reveal, then the dressed-up day.
  demo = await startDemoWall({ port: PORT, offsetMs: clockOffset({ DEMO_DATE: "2026-12-25", DEMO_TIME: "08:00" }) });
  const p = await wallPageRaw();
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "load" });
  await wait(2500);
  const r = await record(p, "15c-countdown-the-day");
  await p.keyboard.press("Shift");
  for (let i = 0; i < 40 && !(await p.$("#reveal")); i++) await wait(250);
  await wait(3500);
  await still(p, "still-countdown-reveal");
  await wait(4000);
  if (await p.$("#reveal")) await tap(p, "#reveal", 1200);
  await tap(p, '[data-countdowns="close"]', 1200); // the day's own sheet stays until Close (2027-01-01)
  await tap(p, '#rail button[data-view="calendar"]', 400);
  await tap(p, '[data-cal-view="week"]', 3000);
  await still(p, "still-countdown-day-week");
  await tap(p, ".cd-chip", 4000).catch(() => undefined);
  await finish(r, [[0.2, r.mark()]]);
  await p.close();
  await demo.close();
}

// --- 18. Volume: the music bar's − level +, Back, then the rail's Playing sheet ----------------------
if (want(18)) {
  demo = await startDemoWall({ port: PORT, offsetMs: clockOffset({ DEMO_TIME: "17:30" }) });
  const p = await wallPage();
  await tap(p, '#rail button[data-view="apps"]', 1500);
  const tiles = await p.$$eval("#pview .app-launch", (ts) => ts.map((t) => t.getAttribute("aria-label")));
  await (await p.$$("#pview .app-launch"))[tiles.indexOf("Spotify")].click();
  await p.waitForSelector('[data-viewer="vol-down"]', { timeout: 8000 });
  await wait(800);
  const r = await record(p, "18-volume");
  await wait(1500);
  await tap(p, '[data-viewer="vol-down"]', 900);
  await tap(p, '[data-viewer="vol-down"]', 2400);
  await tap(p, '[data-viewer="back"]', 1800);
  await tap(p, '#rail button[data-view="apps"]', 1800);
  await tap(p, '[data-playing="vol-up"]', 1500);
  await tap(p, '[data-playing="close"]', 1500);
  await finish(r, [[0.2, r.mark()]]);
  await p.close();
  await demo.close();
}

await browser.close();
await (await phones)?.close();
for (const job of queue.splice(0)) encode(job);
rmSync(TMP, { recursive: true, force: true });
console.log(`\n${made.length} files in ${OUT}:\n  ${made.join("\n  ")}`);
