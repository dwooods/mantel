#!/usr/bin/env node
// Apps > YouTube on the real page (David, 2026-12-02: "a section for Apps and have YouTube on there, below Photos";
// he chose picks only). Runs the real server (dist/server.js) with a placeholder apps file and the real page in
// Chrome at 1920x1080, at Small, Medium and Large, with /api/week and the screen service (127.0.0.1:8788) faked:
//   - the rail (buttons shown) reads Calendar, Meals, Weather, Photos, Apps, then Settings and Sleep at the bottom, and fits;
//   - Apps shows a YouTube heading and a tile per pick, the household's text escaped, never an id in the page;
//   - the tiles fit the screen without scrolling; more picks than fit page with the same bar as Photos, in the
//     same place, and the arrows, a swipe and the arrow keys turn it;
//   - a tile asks the screen service for {youtube: n}, its place in the whole list, and the Close bar names YouTube;
//   - Apps opens on a tile per app: YouTube (with its count) and each web app (Plex, David 2026-12-02); a web app's
//     tile asks the screen service for {app: n} and the Close bar names it; the page never holds its address;
//   - YouTube's picks are one step in, with a filled Close at the top right, and Escape goes back too;
//   - Timer is Apps' last tile, always (David, 2026-12-08), with Daily word and Trivia before it (2026-12-13); the rail has no
//     Timer while none runs; at Large two rows of tiles leave room for one corner scene only (the other hides);
//   - with no apps file: only Daily word, Trivia, Polls and Timer, no bar.
// Exit 0 only if every check holds. Touch is proven only on the Pi.
//
// Not part of `npm test` (it needs Chrome and a build):  npm run build && node scripts/apps-wiring.mjs [shot-folder]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("apps-wiring: needs Playwright and its Chromium");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8790 + Math.floor(Math.random() * 9);
const TODAY = "2026-12-01";
const week = {
  today: TODAY, timezone: "America/Los_Angeles",
  events: { status: "ok", items: [] }, meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [] },
  labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" },
};
const media = { items: Array.from({ length: 45 }, (_v, i) => ({ id: `f${String(i).padStart(15, "0")}`, type: "image", url: `/media/f${i}`, thumb: `/thumb/f${i}`, source: "upload", at: Date.parse(`${TODAY}T10:00:00-08:00`) - i * 864e5 })) };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

// Placeholder picks: public-shaped ids, made-up titles; the third is over the file's 40-character cut, and is cut.
const ID = (c) => c.repeat(22);
const picks = [
  { title: "Weeknight cooking", channel: "UC" + ID("a") },
  { title: "<b>Not bold</b> & friends", playlist: "PL" + "b".repeat(16) },
  { title: "Stretching for ten minutes every morning before school", playlist: "PL" + "c".repeat(16) },
  { title: "Bread basics", video: "abcDEF12_-x" },
  ...Array.from({ length: 46 }, (_v, i) => ({ title: `Channel ${i + 5}`, channel: "UC" + ID(String.fromCharCode(100 + (i % 20))) })),
];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-apps-"));
fs.mkdirSync(path.join(tmp, "media"));
const appsFile = path.join(tmp, "apps.json");
// A placeholder web app: an example.org address, so a leak of the address into the page is easy to see.
fs.writeFileSync(appsFile, JSON.stringify({ youtube: picks, web: [{ title: "Plex", url: "https://app.plex.tv/desktop/" }, { title: "<i>Films</i>", url: "https://films.example.org/" }] }));
const settingsFile = path.join(tmp, "settings.json");

let server = null;
async function startServer(textSize, withApps = true) {
  if (server) { server.kill(); await new Promise((r) => server.once("exit", r)); }
  fs.writeFileSync(settingsFile, JSON.stringify({ textSize, sleep: { enabled: false, from: 1260, to: 390 } }));
  const env = { ...process.env, SCREENSAVER_PORT: String(PORT), SCREENSAVER_MEDIA_DIR: path.join(tmp, "media"), MANTEL_SETTINGS_FILE: settingsFile };
  if (withApps) env.MANTEL_APPS = appsFile;
  server = spawn(process.execPath, ["dist/server.js"], { cwd: repo, env, stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/settings`)).ok) return; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
}

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.argv[2] || null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const browser = await chromium.launch({ args: ["--no-proxy-server"] });
let appsOverride = null;
let viewerAnswer = { open: true, host: "YouTube" }; // what GET /viewer says // a stand-in /api/apps answer, to draw more apps through the real screen
async function open() {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, timezoneId: "America/Los_Angeles" });
  const p = await ctx.newPage();
  const asked = [];
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    const json = (body, status = 200) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (u.port === "8788") {
      if (u.pathname === "/viewer/open") { const b = r.request().postData(); asked.push(b); viewerAnswer = { open: true, host: JSON.parse(b).app === 0 ? "Plex" : "YouTube", sound: true }; return json(viewerAnswer); }
      if (u.pathname === "/viewer") return json(viewerAnswer);
      return r.fulfill({ status: 404, body: "" });
    }
    if (appsOverride && u.pathname === "/api/apps") return json(appsOverride);
    if (u.pathname === "/api/week" || u.pathname === "/api/week/at") return json({ state: "ok", fetchedAt: new Date().toISOString(), data: week });
    // Keep the server's own answer (its settings) and put the fixture's photos in, or the slideshow script finds no
    // settings, says "Cannot reach the screensaver server" and reloads the page every 15 s.
    if (u.pathname === "/api/media") return r.fetch().then((res) => res.json()).then((real) => json({ ...real, ...media })).catch(() => json(media));
    if (u.pathname.startsWith("/media/") || u.pathname.startsWith("/thumb/")) return r.fulfill({ status: 200, contentType: "image/png", body: PNG });
    return r.continue();
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await p.mouse.click(60, 760); // a touch wakes the panel (the rail's empty middle, so it opens nothing)
  await wait(1200);
  return { p, ctx, asked };
}
const tap = async (p, sel) => { await p.click(sel); await wait(800); };
const look = (p) => p.evaluate(() => {
  const r = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.width)]; };
  const rail = document.getElementById("rail");
  const view = document.getElementById("pview");
  const vb = view.getBoundingClientRect();
  const tiles = [...view.querySelectorAll(".app-tile")];
  const launch = [...view.querySelectorAll(".app-launch")];
  return {
    names: launch.map((t) => t.querySelector(".app-name").textContent),
    icons: launch.map((t) => [...t.querySelector(".app-icon").classList].find((c) => c !== "app-icon")),
    iconSquare: launch.every((t) => { const b = t.querySelector(".app-icon").getBoundingClientRect(); return Math.abs(b.width - b.height) < 1 && b.width >= 96; }),
    iconMin: launch.length ? Math.round(Math.min(...launch.map((t) => t.querySelector(".app-icon").getBoundingClientRect().width))) : 0,
    rows: new Set(launch.map((t) => Math.round(t.getBoundingClientRect().top))).size,
    // The tiles' block sits in the middle of the view: equal space left and right, and above and below.
    centred: (() => { const row = view.querySelector(".apps-row"); if (!row) return false; const kids = [...row.children].map((c) => c.getBoundingClientRect());
      const l = Math.min(...kids.map((b) => b.left)), r2 = Math.max(...kids.map((b) => b.right)), t = Math.min(...kids.map((b) => b.top)), btm = Math.max(...kids.map((b) => b.bottom));
      return Math.abs((l - vb.left) - (vb.right - r2)) <= 4 && Math.abs((t - vb.top) - (vb.bottom - btm)) <= 4; })(),
    launchFits: launch.every((t) => t.getBoundingClientRect().bottom <= vb.bottom + 1 && t.getBoundingClientRect().right <= vb.right + 1),
    nameCut: launch.some((t) => { const s = t.querySelector(".app-name"); return s.scrollWidth > s.clientWidth + 1 || s.scrollHeight > s.clientHeight + 1; }),
    remote: [...document.querySelectorAll("#pview img, #pview [style*='url(']")].length,
    // The holiday theme on Apps (David, 2026-12-03: "like on calendar"): the panel carries it, the rail has its art,
    // and no corner scene that shows sits on a tile.
    theme: document.getElementById("panel").dataset.theme || null,
    railArt: document.querySelectorAll("#rail-theme span").length,
    scenes: ["ptheme-left", "ptheme-right"].filter((id) => { const e = document.getElementById(id); return e && getComputedStyle(e).display !== "none" && getComputedStyle(e).visibility !== "hidden"; }).length,
    sceneOver: ["ptheme-left", "ptheme-right"].map((id) => document.getElementById(id)).filter((e) => e && getComputedStyle(e).display !== "none" && getComputedStyle(e).visibility !== "hidden")
      .some((e) => { const a = e.getBoundingClientRect(); return [...view.querySelectorAll(".app-launch, .app-tile")].some((t) => { const b = t.getBoundingClientRect(); return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2; }); }),
    rail: [...rail.querySelectorAll("button:not([hidden])")].map((b) => b.textContent.trim()),
    railFits: rail.scrollHeight <= rail.clientHeight + 1 && [...rail.querySelectorAll("button")].every((b) => b.getBoundingClientRect().bottom <= innerHeight),
    railMinTap: Math.min(...[...rail.querySelectorAll("button:not([hidden])")].map((b) => b.getBoundingClientRect().height)),
    heading: view.querySelector(".apps-head")?.textContent || null,
    kindsAll: tiles.map((t) => t.querySelector(".app-kind").textContent),
    italic: !!view.querySelector(".app-title i"),
    back: !!document.querySelector("#phead [data-apps-back]"),
    close: (() => { const b = document.querySelector("#phead [data-apps-back]"); if (!b) return null; const r = b.getBoundingClientRect(); return { text: b.textContent.trim(), filled: b.classList.contains("btn-primary"), right: r.right, h: r.height }; })(),
    pager: (() => { const b = document.querySelector("#pweek .week-bar"); if (!b) return null; const r = b.getBoundingClientRect(); return { right: r.right, top: r.top, bottom: r.bottom }; })(),
    addresses: /example\.org/.test(document.body.innerHTML),
    tiles: tiles.length,
    titles: tiles.map((t) => t.querySelector(".app-title").textContent),
    kinds: [...new Set(tiles.map((t) => t.querySelector(".app-kind").textContent))],
    places: tiles.map((t) => t.dataset.youtube),
    fits: view.scrollHeight <= view.clientHeight + 1 && tiles.every((t) => t.getBoundingClientRect().bottom <= vb.bottom + 1),
    minTile: tiles.length ? Math.min(...tiles.map((t) => t.getBoundingClientRect().height)) : null,
    // Cut sideways, or clamped (its full two lines hidden): neither may happen to a title within the 40-character cut.
    titleCut: tiles.filter((t) => { const s = t.querySelector(".app-title"); return s.scrollWidth > s.clientWidth + 1 || s.scrollHeight > s.clientHeight + 1; }).map((t) => t.querySelector(".app-title").textContent),
    titleCutAny: tiles.some((t) => { const s = t.querySelector(".app-title"); return s.scrollWidth > s.clientWidth + 1 || s.scrollHeight > s.clientHeight + 1; }),
    bold: !!view.querySelector(".app-title b"),
    ids: /UC[a-z]{22}|PL[a-z]{16}|abcDEF12/.test(document.body.innerHTML),
    label: document.querySelector("#pweek .week-range")?.textContent || null,
    step: document.querySelector("#pweek .week-step") ? r(document.querySelector("#pweek .week-step")) : null,
    empty: view.querySelector(".apps-empty")?.textContent || null,
    bar: document.getElementById("viewerbar").hidden ? null : document.querySelector("#viewerbar .viewer-bar-text")?.textContent,
    on: rail.querySelector("button.on")?.textContent.trim() || null,
  };
});

try {
  for (const size of ["small", "medium", "large"]) {
    await startServer(size);
    const { p, ctx, asked } = await open();
    await tap(p, '#rail button[data-view="photos"]');
    const photos = await look(p);
    await tap(p, '#rail button[data-view="apps"]');
    await wait(600);
    const home = await look(p);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `apps-home-${size}.png`) });
    check(JSON.stringify(home.names) === JSON.stringify(["YouTube picks", "Plex", "<i>Films</i>", "Daily word", "Trivia", "Polls", "Timer"]) && !home.italic, `${size}: Apps shows YouTube picks, then the web apps as text (${home.names.join(", ")})`);
    check(JSON.stringify(home.icons) === JSON.stringify(["app-icon-youtube", "app-icon-plex", "app-icon-letter", "app-icon-word", "app-icon-trivia", "app-icon-polls", "app-icon-timer"]), `${size}: each tile has its service's icon, else a letter, Timer its own (${home.icons.join(", ")})`);
    check(home.iconSquare && home.launchFits && !home.nameCut, `${size}: square icons of 96 px or more, every tile and name in view`);
    // Six tiles with Daily word and Trivia (2026-12-13): rows of four, so two centred rows.
    check(home.iconMin >= 240 && home.rows === 2 && home.centred, `${size}: 6 tiles sit in two centred rows of icons 240 px or more (${home.iconMin} px, ${home.rows} rows)`);
    check(home.remote === 0, `${size}: no image loaded from anywhere on Apps`);
    check(home.theme === "christmas" && home.railArt === 3 && (home.scenes === 2 || (size === "large" && home.scenes === 1)) && !home.sceneOver, `${size}: Apps shows the holiday theme (${home.theme}, ${home.railArt} rail pieces, ${home.scenes} scenes), no scene on a tile`);
    // The rail art shows on every page (David, 2026-12-04), and Photos has the theme too (David, 2026-12-08).
    check(photos.theme === "christmas" && photos.railArt === 3, `${size}: Photos has the rail art (${photos.railArt}) and the theme (${photos.theme})`);
    check(home.label === null && home.back === false, `${size}: no page bar and no Back on Apps itself`);
    check(!home.addresses, `${size}: no web app's address in the page`);
    // A running timer (David, 2026-12-08): the Timer tile starts it; the rail gains its countdown and still fits; the
    // tile carries the same countdown; Cancel takes the rail's away again.
    await tap(p, "#pview .app-timer");
    await tap(p, '[data-timer="pick"][data-minutes="5"]');
    await tap(p, '[data-timer="start"]');
    await wait(1200);
    const run = await p.evaluate(() => {
      const b = document.querySelector("#timerfloat");
      const tag = document.querySelector("#pview .app-timer .timer-tag");
      const rail = document.getElementById("rail");
      const r = b ? b.getBoundingClientRect() : null;
      return { shown: !!b && !b.hidden, label: b ? b.querySelector(".tf-left").textContent : null, tag: tag ? tag.textContent : null,
        fits: rail.scrollHeight <= rail.clientHeight + 1, tap: r ? Math.round(r.height) : 0,
        inside: !!r && r.left >= rail.getBoundingClientRect().right && r.right <= innerWidth && r.bottom <= innerHeight && r.top >= 0 };
    });
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `apps-timer-running-${size}.png`) });
    check(run.shown && /^[45]:\d\d$/.test(run.label) && run.tag && run.tag.slice(0, 2) === run.label.slice(0, 2) && run.fits && run.tap >= 48 && run.inside, `${size}: a running timer floats on screen, right of the rail (${run.label}), the tile shows ${run.tag}`);
    await tap(p, "#timerfloat");
    await tap(p, '[data-timer="cancel"]');
    await tap(p, '[data-timer="close"]');
    check(await p.evaluate(() => document.querySelector("#timerfloat").hidden), `${size}: Cancel: the floating timer goes`);
    await p.click('[data-app="0"]'); await wait(800);
    check(asked.at(-1) === JSON.stringify({ app: 0 }) && (await look(p)).bar === "Plex", `${size}: Plex's tile asks for {app: 0}; the Close bar names Plex (${asked.at(-1)})`);
    await p.click('[data-viewer="close"]'); await wait(900);
    asked.length = 0;
    await tap(p, '[data-apps-open="youtube"]');
    await wait(600);
    const a = await look(p);
    check(a.back === true && !!a.close && a.close.text === "Close" && a.close.filled && a.close.right > 1800 && a.close.h >= 48, `${size}: YouTube's picks have the filled Close at the top right, like every app (${JSON.stringify(a.close)})`);
    check(!a.pager || a.pager.right <= a.close.right - 100, `${size}: the page bar sits left of Close, not under it`);
    check(a.theme === "christmas" && !a.sceneOver, `${size}: YouTube picks keep the theme, no scene on a tile`);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `apps-${size}.png`) });
    check(JSON.stringify(a.rail) === JSON.stringify(["Calendar", "Meals", "Weather", "Photos", "Apps", "Settings", "Sleep"]), `${size}: the rail reads ${a.rail.join(", ")}`);
    check(a.railFits, `${size}: the rail fits the screen`);
    check(a.railMinTap >= 48, `${size}: rail buttons are at least 48 px (${a.railMinTap})`);
    check(a.on === "Apps", `${size}: Apps is marked as the screen shown (${a.on})`);
    check(a.heading === "YouTube", `${size}: a YouTube heading`);
    check(a.tiles > 0 && a.tiles < picks.length, `${size}: ${a.tiles} of ${picks.length} tiles on page 1`);
    check(a.fits, `${size}: the tiles fit without scrolling`);
    check(a.minTile >= 48, `${size}: tiles are at least 48 px tall (${a.minTile})`);
    check(!a.titleCutAny, `${size}: no title runs out of its tile (${a.titleCut.join(", ") || "none"})`);
    check(a.titles[1] === "<b>Not bold</b> & friends" && !a.bold, `${size}: the household's text is shown as text`);
    check(!a.ids, `${size}: no id in the page`);
    check(JSON.stringify(a.kinds) === JSON.stringify(["Channel", "Playlist", "Video"]), `${size}: tiles say Channel, Playlist or Video (${a.kinds.join(", ")})`);
    const pages = Math.ceil(picks.length / a.tiles);
    check(a.label === `Page 1 of ${pages}`, `${size}: the page bar reads "${a.label}"`);
    check(photos.step && a.step && a.step[1] === photos.step[1], `${size}: the bar is on Photos' line, left of Close (${a.step} vs ${photos.step})`);
    await tap(p, '[data-apps-page="1"]');
    const b = await look(p);
    check(b.label === `Page 2 of ${pages}` && b.places[0] === String(a.tiles), `${size}: the arrow turns the page (${b.label}, first place ${b.places[0]})`);
    await p.keyboard.press("ArrowLeft"); await wait(400);
    check((await look(p)).label === `Page 1 of ${pages}`, `${size}: the left arrow key turns back`);
    await p.mouse.move(1400, 600); await p.mouse.down(); await p.mouse.move(900, 610, { steps: 8 }); await p.mouse.up(); await wait(600);
    check((await look(p)).label === `Page 2 of ${pages}`, `${size}: a swipe turns the page`);
    await wait(500);
    await p.click(".app-tile >> nth=1"); await wait(800);
    const c = await look(p);
    check(asked.length === 1 && asked[0] === JSON.stringify({ youtube: a.tiles + 1 }), `${size}: a tile asks for its place in the whole list (${asked.join(" ")})`);
    check(c.bar === "YouTube", `${size}: the Close bar names YouTube ("${c.bar}")`);
    if (SHOTS && size === "medium") await p.screenshot({ path: path.join(SHOTS, `apps-medium-playing.png`) });
    await p.click('[data-viewer="close"]'); await wait(900);
    await p.keyboard.press("Escape"); await wait(500);
    check((await look(p)).names[0] === "YouTube picks", `${size}: Escape goes back to Apps`);
    await tap(p, '[data-apps-open="youtube"]');
    await tap(p, '[data-apps-back]');
    check((await look(p)).names[0] === "YouTube picks", `${size}: Close goes back to Apps`);
    // More apps later (David, 2026-12-03: Pandora, Spotify, iHeartRadio may be added): the same screen with 6 and with
    // the most it can hold (8 web apps and the picks tile) still fits, centred, with no name cut.
    for (const n of [6, 8]) {
      const web = Array.from({ length: n - 1 }, (_, i) => ({ title: ["Plex", "Prime Video", "YouTube", "YouTube TV", "Pandora", "Spotify", "iHeartRadio", "A long app name here"][i], icon: ["plex", "primevideo", "youtube", "youtubetv", "pandora", "spotify", null, null][i] }));
      appsOverride = { youtube: [{ title: "x", kind: "channel" }], web, youtubeAt: 0 };
      await tap(p, '#rail button[data-view="photos"]');
      await tap(p, '#rail button[data-view="apps"]');
      await p.waitForFunction((n) => document.querySelectorAll("#pview .app-launch").length === n + 3, n, { timeout: 5000 }).catch(() => {});
      await wait(300);
      const m = await look(p);
      check(!m.sceneOver, `${size}: ${n} apps: no holiday scene on a tile`);
      check(m.names.length === n + 4 && m.names.at(-4) === "Daily word" && m.names.at(-3) === "Trivia" && m.names.at(-2) === "Polls" && m.names.at(-1) === "Timer" && m.iconSquare && m.launchFits && !m.nameCut && m.centred && m.rows === (n + 4 <= 10 ? 2 : 3), `${size}: ${n} apps, Daily word, Trivia, Polls and Timer fit in centred rows, no name cut (${m.iconMin} px icons, ${m.rows} rows)`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `apps-home-${n}-${size}.png`) });
    }
    // Music behind the wall (David, 2026-12-07): the playing app's tile says Playing, the rail's Apps too, and
    // nothing moves or gets cut.
    appsOverride = { youtube: [], web: ["Plex", "Prime Video", "YouTube", "YouTube TV", "Spotify", "Pandora"].map((title, i) => ({ title, icon: ["plex", "primevideo", "youtube", "youtubetv", "spotify", "pandora"][i] })) };
    viewerAnswer = { open: true, host: "Spotify", hidden: true, app: 4 };
    await p.reload();
    await p.waitForTimeout(800);
    await tap(p, '#rail button[data-view="apps"]');
    // The rail's Playing opens the Playing sheet (David, 2026-12-20); its All apps goes on to Apps.
    await p.waitForSelector('#sheet [data-playing="apps"]', { timeout: 5000 }).catch(() => {});
    await tap(p, '#sheet [data-playing="apps"]');
    await p.waitForFunction(() => document.querySelector("#pview [data-app-show]"), null, { timeout: 5000 }).catch(() => {});
    const pl = await look(p);
    const playing = await p.evaluate(() => {
      const t = document.querySelector("#pview [data-app-show]");
      const tag = t && t.querySelector(".app-playing-tag");
      const r = t && t.getBoundingClientRect();
      const rail = document.querySelector('#rail button[data-view="apps"]');
      return { at: t ? t.dataset.appShow : null, tag: tag ? tag.textContent : null, inView: !!r && r.bottom <= innerHeight && r.right <= innerWidth, rail: rail.textContent.trim(), bar: document.querySelector("#viewerbar").hidden };
    });
    check(playing.at === "4" && playing.tag === "Playing" && playing.inView && playing.rail === "Playing" && playing.bar && pl.launchFits && !pl.nameCut, `${size}: Spotify playing behind the wall: its tile says Playing, the rail says Playing, no bar, all in view (${JSON.stringify(playing)})`);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `apps-playing-${size}.png`) });
    // Back to Mantel (David, 2026-12-07): a music app's bar has it beside Close; both fit, neither cut or touching.
    viewerAnswer = { open: true, host: "Spotify", hidden: false, app: 4, music: true };
    await p.reload();
    await p.waitForFunction(() => document.querySelector('#viewerbar [data-viewer="back"]'), null, { timeout: 5000 }).catch(() => {});
    const bar = await p.evaluate(() => {
      const b = document.querySelector('#viewerbar [data-viewer="back"]');
      const c = document.querySelector('#viewerbar [data-viewer="close"]');
      const t = document.querySelector("#viewerbar .viewer-bar-text");
      if (!b || !c || !t) return null;
      const rb = b.getBoundingClientRect(), rc = c.getBoundingClientRect(), rt = t.getBoundingClientRect();
      const cut = (el) => el.scrollWidth > el.clientWidth + 1;
      return { back: b.textContent.trim(), gap: Math.round(rc.left - rb.right), textGap: Math.round(rb.left - rt.right), h: Math.round(rb.height), right: Math.round(rc.right), cut: cut(b) || cut(c) || cut(t), text: t.textContent };
    });
    check(!!bar && bar.back === "Back to Mantel" && bar.gap >= 12 && bar.textGap >= 0 && bar.h >= 64 && bar.right <= 1920 && !bar.cut, `${size}: a music app's bar shows Back to Mantel beside Close, both whole and apart (${JSON.stringify(bar)})`);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `viewer-bar-music-${size}.png`) });
    viewerAnswer = { open: true, host: "YouTube" };
    appsOverride = null;
    await ctx.close();
  }
  await startServer("medium", false);
  const { p, ctx } = await open();
  await tap(p, '#rail button[data-view="apps"]');
  const e = await look(p);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `apps-medium-none.png`) });
  check(JSON.stringify(e.names) === JSON.stringify(["Daily word", "Trivia", "Polls", "Timer"]) && e.tiles === 0 && e.label === null && e.launchFits && e.centred, `no apps file: only Daily word, Trivia, Polls and Timer, centred, no bar (${e.names.join(", ")})`);
  await ctx.close();
} finally {
  await browser.close();
  if (server) server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failures.length === 0 ? "apps-wiring: all checks hold" : `apps-wiring: ${failures.length} failed`);
process.exit(failures.length === 0 ? 0 : 1);
