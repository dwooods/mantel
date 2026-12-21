#!/usr/bin/env node
// Lightkeeper on the real page (the games thread, David 2026-12-14). Runs the real server (dist/server.js) with a
// temporary settings file (so its arcade-scores.json is temporary too) and the real page in Chrome at 1920x1080, at
// Small, Medium and Large, with /api/week faked (two made-up people), and REAL touch input (a touch screen context):
//   - Apps has a Lightkeeper tile before Timer; it opens one step in, with the filled Close at the top right;
//   - the card asks who is playing: the people and Guest, names escaped, Play off until a name is picked, every
//     chip and button at least 48 px, the card inside the view; the canvas fills the view at device pixels;
//   - a touch on the sky opens a shield and spends one light, which fills back up (the game is running); a touch
//     on the ground opens nothing;
//   - the page going hidden pauses the game; back on screen it says Paused, and a touch carries on;
//   - (Medium) left alone the town goes dark: the result card shows the score and Play Again, the board has the
//     player's row, and the score is in the server's file;
//   - Close and Escape go back to the tiles.
// Exit 0 only if every check holds. Touch on the wall's own screen is proven only at the wall.
//
// Not part of `npm test` (it needs Chrome and a build):  npm run build && node scripts/sky-wiring.mjs [shot-folder]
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
  console.error("word-wiring: needs Playwright and its Chromium");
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-sky-"));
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
  const root = view.querySelector(".sky");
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
    chips: card ? [...card.querySelectorAll("[data-sky-player]")].map((c) => c.textContent) : [],
    playOff: !!card && !!card.querySelector('[data-sky-act="play"]') && card.querySelector('[data-sky-act="play"]').disabled,
    rawHtml: view.innerHTML.includes("<b>Two</b>"),
    d: root ? { ...root.dataset } : {},
    board: card ? [...card.querySelectorAll(".sky-table tbody tr")].map((r) => r.textContent) : [],
  };
});
/** A touch at a share of the canvas (fx across, fy down). */
async function touchSky(p, box, fx, fy) {
  await p.touchscreen.tap(box.x + box.w * fx, box.y + box.h * fy);
}

for (const size of ["small", "medium", "large"]) {
  fs.rmSync(path.join(tmp, "arcade-scores.json"), { force: true });
  await startServer(size);
  const { p, ctx } = await open();
  await touch(p, '#rail [data-view="apps"]');
  const order = await p.evaluate(() => [...document.querySelectorAll("#pview .app-name")].map((n) => n.textContent));
  check(order.filter((n) => n !== "Polls").slice(-4).join(",") === "Lightkeeper,Duck Dash,Chess,Timer", `${size}: Apps has Lightkeeper and Duck Dash before Chess, (Polls and) Timer (${order.join(", ")})`);
  await touch(p, '[data-apps-open="sky"]');
  let s = await look(p);
  check(s.open, `${size}: Lightkeeper opens one step in`);
  check(!!s.close && s.close.text === "Close" && s.close.filled && s.close.right > 1800 && s.close.h >= 48, `${size}: Close is filled, at the top right like the other apps, at least 48 px`);
  check(s.canvasFills && s.canvasPixels, `${size}: the canvas fills the view at device pixels (${JSON.stringify(s.canvasBox)})`);
  check(/Who's playing/.test(s.card) && s.playOff, `${size}: the card asks who is playing, and Play is off until a name is picked`);
  check(s.chips.join("|") === "PPerson One|<<b>Two</b>|Guest" && !s.rawHtml, `${size}: chips are the people and Guest, names escaped (${s.chips.join(" | ")})`);
  check(s.cardInside && !s.scrolls && s.minHit >= 48, `${size}: the card fits the view, no scrolling, every button at least 48 px (${Math.round(s.minHit)})`);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `sky-${size}-pick.png`) });
  await touch(p, '[data-sky-player="Person One"]');
  s = await look(p);
  check(!s.playOff, `${size}: touching a name turns Play on`);
  await touch(p, '[data-sky-act="play"]');
  s = await look(p);
  check(s.d.phase === "play" && s.d.wave === "1" && s.card === "", `${size}: Play starts wave 1 with no card over the game (phase ${s.d.phase})`);
  const box = s.canvasBox;
  const before = Number(s.d.light);
  await touchSky(p, box, 0.3, 0.4);
  await wait(60);
  s = await look(p);
  check(Number(s.d.shields) >= 1 && Number(s.d.light) === before - 1, `${size}: a touch on the sky opens a shield and spends one light (${before} -> ${s.d.light}, shields ${s.d.shields})`);
  await wait(1500);
  s = await look(p);
  check(Number(s.d.light) === before, `${size}: the light fills back up, so the game is running (${s.d.light})`);
  const light = Number(s.d.light);
  await touchSky(p, box, 0.5, 0.97);
  await wait(60);
  s = await look(p);
  check(Number(s.d.light) === light, `${size}: a touch on the ground opens nothing`);
  if (SHOTS) { await touchSky(p, box, 0.6, 0.3); await wait(150); await p.screenshot({ path: path.join(SHOTS, `sky-${size}-play.png`) }); }
  // Hidden: paused; back: "Paused", and a touch carries on.
  await p.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
  const frozen = (await look(p)).d.score;
  await wait(400);
  await p.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
  await wait(1300);
  s = await look(p);
  check(/Paused/.test(s.card), `${size}: hidden pauses the game, and back on screen it says Paused`);
  check(s.d.score === frozen, `${size}: nothing moves while paused`);
  await touch(p, '[data-sky-act="resume"]');
  s = await look(p);
  check(s.card === "" && s.d.phase === "play", `${size}: a touch carries on`);
  if (size === "medium") {
    // Left alone, the town goes dark.
    for (let i = 0; i < 240 && (await look(p)).d.phase !== "over"; i++) await wait(1000);
    await wait(1200);
    s = await look(p);
    check(s.d.phase === "over" && /gone dark/.test(s.card) && /Play Again/.test(s.card), `medium: left alone the town goes dark, with the score and Play Again (${s.card.slice(0, 80)})`);
    check(s.board.some((r) => r.startsWith("Person One")), `medium: the board has the player's row (${s.board.join(" / ")})`);
    let kept = null;
    try { kept = JSON.parse(fs.readFileSync(path.join(tmp, "arcade-scores.json"), "utf8")); } catch { kept = null; }
    check(!!kept && kept.games.sky["Person One"].best === Number(s.d.score) && kept.games.sky["Person One"].played === 1, `medium: the score is in the server's file (${JSON.stringify(kept)})`);
    check(s.cardInside && s.minHit >= 48, "medium: the result card fits, every button at least 48 px");
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `sky-${size}-over.png`) });
    await touch(p, '[data-sky-act="again"]');
    s = await look(p);
    check(s.d.phase === "play" && s.d.score === "0" && s.d.wave === "1", "medium: Play Again starts a new game for the same player");
  }
  await touch(p, "#phead [data-apps-back]");
  check(await p.evaluate(() => !!document.querySelector("#pview .apps-home")), `${size}: Close goes back to the tiles`);
  await touch(p, '[data-apps-open="sky"]');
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
