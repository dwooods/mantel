#!/usr/bin/env node
// Duck Dash on the real page (the games thread, David 2026-12-14). Runs the real server (dist/server.js) with a
// temporary settings file (so its arcade-scores.json is temporary too) and the real page in Chrome at 1920x1080, at
// Small, Medium and Large, with /api/week faked (two made-up people), and REAL touch input (a touch screen context):
//   - Apps has a Duck Dash tile after Lightkeeper, before Timer; it opens one step in, with the filled Close at the
//     top right;
//   - the card asks who is playing: the people and Guest, names escaped, Play off until a name is picked, every
//     chip and button at least 48 px, the card inside the view; the canvas fills the view at device pixels;
//   - a touch above the duckling hops it up a row and scores; a touch beside it hops it sideways; a touch below
//     hops it back down; the arrow keys hop too;
//   - the page going hidden pauses the game; back on screen it says Paused, and a touch carries on;
//   - (Medium) left alone the duckling runs out of time three times: the result card shows the score and Play
//     Again, the board has the player's row in levels, and the score is in the server's file under "hop";
//   - Close and Escape go back to the tiles.
// Exit 0 only if every check holds. Touch on the wall's own screen is proven only at the wall.
//
// Not part of `npm test` (it needs Chrome and a build):  npm run build && node scripts/hop-wiring.mjs [shot-folder]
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
  console.error("hop-wiring: needs Playwright and its Chromium");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { localDate } = await import(path.join(repo, "dist/word-game.js"));
const PORT = 8790 + Math.floor(Math.random() * 9);
const today = localDate();
const week = {
  today, timezone: "America/Los_Angeles",
  events: { status: "ok", items: [] }, meals: { status: "ok", items: [] },
  profiles: { status: "ok", items: [{ label: "Person One", color: "#2f7d4f" }, { label: "<b>Two</b>", color: "#8a2f6b" }] },
  labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" },
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-hop-"));
fs.mkdirSync(path.join(tmp, "media"));
const settingsFile = path.join(tmp, "settings.json");

let server = null;
async function startServer(textSize, idleSeconds = 300) {
  if (server) { server.kill(); await new Promise((r) => server.once("exit", r)); }
  fs.writeFileSync(settingsFile, JSON.stringify({ textSize, idleSeconds, sleep: { enabled: false, from: 1260, to: 390 } }));
  const env = { ...process.env, SCREENSAVER_PORT: String(PORT), SCREENSAVER_MEDIA_DIR: path.join(tmp, "media"), MANTEL_SETTINGS_FILE: settingsFile };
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
async function open() {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, timezoneId: "America/Los_Angeles", hasTouch: true });
  const p = await ctx.newPage();
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    const json = (body, status = 200) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (u.port === "8788") return r.fulfill({ status: 404, body: "" });
    if (u.pathname === "/api/week" || u.pathname === "/api/week/at") return json({ state: "ok", fetchedAt: new Date().toISOString(), data: week });
    return r.continue();
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await p.mouse.click(60, 760);
  await wait(1200);
  return { p, ctx };
}
// Buttons are touched, not clicked: the wall has a touch screen.
const touch = async (p, sel) => { await p.tap(sel); await wait(500); };
const look = (p) => p.evaluate(() => {
  const view = document.getElementById("pview");
  const vb = view.getBoundingClientRect();
  const root = view.querySelector(".hop");
  const canvas = root && root.querySelector("canvas");
  const card = root && root.querySelector(".sky-card");
  const cb = canvas ? canvas.getBoundingClientRect() : null;
  const inside = (el) => { const b = el.getBoundingClientRect(); return b.top >= vb.top - 1 && b.bottom <= vb.bottom + 1 && b.left >= vb.left - 1 && b.right <= vb.right + 1; };
  const hits = card ? [...card.querySelectorAll("button")] : [];
  const close = document.querySelector("#phead [data-apps-back]");
  const cr = close ? close.getBoundingClientRect() : null;
  return {
    open: !!root,
    close: close ? { text: close.textContent.trim(), filled: close.classList.contains("btn-primary"), right: cr.right, h: cr.height } : null,
    canvasFills: !!cb && Math.abs(cb.width - vb.width) < 40 && cb.height > vb.height * 0.85,
    canvasPixels: !!canvas && canvas.width === Math.round(cb.width * devicePixelRatio) && canvas.height === Math.round(cb.height * devicePixelRatio),
    canvasBox: cb ? { x: cb.left, y: cb.top, w: cb.width, h: cb.height } : null,
    card: card ? card.textContent : "",
    cardInside: !card || inside(card),
    scrolls: view.scrollHeight > view.clientHeight + 1,
    minHit: hits.length ? Math.min(...hits.map((b) => b.getBoundingClientRect().height)) : 0,
    chips: card ? [...card.querySelectorAll("[data-hop-player]")].map((c) => c.textContent) : [],
    playOff: !!card && !!card.querySelector('[data-hop-act="play"]') && card.querySelector('[data-hop-act="play"]').disabled,
    rawHtml: view.innerHTML.includes("<b>Two</b>"),
    d: root ? { ...root.dataset } : {},
    board: card ? [...card.querySelectorAll(".sky-table tbody tr")].map((r) => r.textContent) : [],
  };
});
/** A touch at a point in game units (the canvas maps the game's W across and its h down). */
async function touchGame(p, box, d, gx, gy) {
  const h = (1600 * box.h) / box.w;
  await p.touchscreen.tap(box.x + (gx / 1600) * box.w, box.y + (gy / h) * box.h);
}
/** The middle of the duckling's row, in game units. */
const rowMid = (box, row) => ((row + 0.5) * ((1600 * box.h) / box.w)) / 13;

for (const size of ["small", "medium", "large"]) {
  fs.rmSync(path.join(tmp, "arcade-scores.json"), { force: true });
  await startServer(size);
  const { p, ctx } = await open();
  await touch(p, '#rail [data-view="apps"]');
  const order = await p.evaluate(() => [...document.querySelectorAll("#pview .app-name")].map((n) => n.textContent));
  check(order.filter((n) => n !== "Polls").slice(-4).join(",") === "Lightkeeper,Duck Dash,Chess,Timer", `${size}: Apps has Duck Dash after Lightkeeper, before Chess (Polls) and Timer (${order.join(", ")})`);
  const tilesFit = await p.evaluate(() => [...document.querySelectorAll("#pview .app-launch")].every((t) => { const b = t.getBoundingClientRect(); const v = document.getElementById("pview").getBoundingClientRect(); return b.bottom <= v.bottom + 1 && b.right <= v.right + 1; }));
  check(tilesFit, `${size}: every Apps tile is inside the view`);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `hop-${size}-apps.png`) });
  await touch(p, '[data-apps-open="hop"]');
  let s = await look(p);
  check(s.open, `${size}: Duck Dash opens one step in`);
  check(!!s.close && s.close.text === "Close" && s.close.filled && s.close.right > 1800 && s.close.h >= 48, `${size}: Close is filled, at the top right like the other apps, at least 48 px`);
  check(s.canvasFills && s.canvasPixels, `${size}: the canvas fills the view at device pixels (${JSON.stringify(s.canvasBox)})`);
  check(/Who's playing/.test(s.card) && s.playOff, `${size}: the card asks who is playing, and Play is off until a name is picked`);
  check(s.chips.join("|") === "PPerson One|<<b>Two</b>|Guest" && !s.rawHtml, `${size}: chips are the people and Guest, names escaped (${s.chips.join(" | ")})`);
  check(s.cardInside && !s.scrolls && s.minHit >= 48, `${size}: the card fits the view, no scrolling, every button at least 48 px (${Math.round(s.minHit)})`);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `hop-${size}-pick.png`) });
  await touch(p, '[data-hop-player="Person One"]');
  s = await look(p);
  check(!s.playOff, `${size}: touching a name turns Play on`);
  await touch(p, '[data-hop-act="play"]');
  s = await look(p);
  check(s.d.phase === "play" && s.d.level === "1" && s.d.row === "12" && s.d.lives === "3" && s.card === "", `${size}: Play starts level 1 in the meadow with 3 lives and no card over the game (${JSON.stringify(s.d)})`);
  const box = s.canvasBox;
  // Sideways first, in the meadow (nothing drives there).
  const x0 = Number(s.d.x);
  await touchGame(p, box, s.d, x0 + 500, rowMid(box, 12));
  await wait(300);
  s = await look(p);
  check(Number(s.d.x) === x0 + 100 && s.d.row === "12", `${size}: a touch beside the duckling hops it one step that way (${x0} -> ${s.d.x})`);
  await p.keyboard.press("ArrowLeft"); await wait(300);
  s = await look(p);
  check(Number(s.d.x) === x0, `${size}: the arrow keys hop too (${s.d.x})`);
  // Up into the street and straight back down. Traffic is random, so a car may get there first: then wait for the
  // next duckling and try again (up to 6 times). Either way the hop up happened.
  let upOk = false;
  let downOk = false;
  let hits = 0;
  for (let t = 0; t < 6 && !downOk; t++) {
    s = await look(p);
    const score0 = Number(s.d.score);
    await touchGame(p, box, s.d, Number(s.d.x), rowMid(box, 10));
    await wait(200);
    s = await look(p);
    if (s.d.row === "11") upOk = upOk || (s.d.phase === "hurt" || Number(s.d.score) >= score0);
    if (s.d.phase !== "play") { hits++; await wait(1600); continue; }
    const score1 = Number(s.d.score);
    await touchGame(p, box, s.d, Number(s.d.x), rowMid(box, 12.2));
    await wait(250);
    s = await look(p);
    if (s.d.phase !== "play") { hits++; await wait(1600); continue; }
    downOk = s.d.row === "12" && Number(s.d.score) === score1;
  }
  check(upOk, `${size}: a touch above the duckling hops it up a row into the street`);
  check(downOk, `${size}: a touch below hops it back down to the meadow, for no points (cars got there first ${hits} time(s))`);
  if (SHOTS) { await touchGame(p, box, s.d, Number(s.d.x), rowMid(box, 10)); await wait(250); await p.screenshot({ path: path.join(SHOTS, `hop-${size}-play.png`) }); }
  // Hidden: paused; back: "Paused", and a touch carries on.
  await p.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
  const frozen = await p.evaluate(() => document.querySelector(".hop canvas").toDataURL("image/jpeg", 0.5).length);
  await wait(400);
  await p.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
  await wait(1300);
  s = await look(p);
  check(/Paused/.test(s.card), `${size}: hidden pauses the game, and back on screen it says Paused`);
  const still = await p.evaluate(() => document.querySelector(".hop canvas").toDataURL("image/jpeg", 0.5).length);
  check(still === frozen, `${size}: nothing moves while paused`);
  await touch(p, '[data-hop-act="resume"]');
  s = await look(p);
  check(s.card === "" && (s.d.phase === "play" || s.d.phase === "hurt"), `${size}: a touch carries on (${s.d.phase})`);
  if (size === "medium") {
    // Left alone in the meadow, the trip's time runs out three times.
    for (let i = 0; i < 120 && (await look(p)).d.phase !== "over"; i++) await wait(1000);
    await wait(1200);
    s = await look(p);
    check(s.d.phase === "over" && /No ducklings left/.test(s.card) && /Play Again/.test(s.card), `medium: left alone the ducklings run out, with the score and Play Again (${s.card.slice(0, 80)})`);
    check(s.board.some((r) => r.startsWith("Person One") && /Level 1/.test(r)), `medium: the board has the player's row in levels (${s.board.join(" / ")})`);
    let kept = null;
    try { kept = JSON.parse(fs.readFileSync(path.join(tmp, "arcade-scores.json"), "utf8")); } catch { kept = null; }
    check(!!kept && kept.games.hop["Person One"].best === Number(s.d.score) && kept.games.hop["Person One"].played === 1, `medium: the score is in the server's file under "hop" (${JSON.stringify(kept)})`);
    check(s.cardInside && s.minHit >= 48, "medium: the result card fits, every button at least 48 px");
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `hop-${size}-over.png`) });
    await touch(p, '[data-hop-act="again"]');
    s = await look(p);
    check(s.d.phase === "play" && s.d.score === "0" && s.d.level === "1" && s.d.lives === "3", "medium: Play Again starts a new game for the same player");
  }
  await touch(p, "#phead [data-apps-back]");
  check(await p.evaluate(() => !!document.querySelector("#pview .apps-home")), `${size}: Close goes back to the tiles`);
  await touch(p, '[data-apps-open="hop"]');
  s = await look(p);
  check(s.playOff, `${size}: opening it again asks who is playing (the last player is forgotten)`);
  await p.keyboard.press("Escape"); await wait(400);
  check(await p.evaluate(() => !!document.querySelector("#pview .apps-home")), `${size}: Escape goes back to Apps`);
  await ctx.close();
}

await browser.close();
if (server) server.kill();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
