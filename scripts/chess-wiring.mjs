#!/usr/bin/env node
// Chess on the real page (David, 2026-12-20, thread "Build a 3D chess game for the wall"). Runs the real server
// (dist/server.js) with a temporary settings file (so chess.json is temporary too), the wall page and the chess page
// in Chrome at 1920x1080 with REAL touch input (a touch screen context) and WebGL through SwiftShader, /api/week faked
// with two made-up people:
//   - Apps has a Chess tile after Duck Dash; it opens chess in a frame over the main area with a filled Close at the
//     top right; Close and the rail take the frame away;
//   - New game lists the wall's people (names escaped), the guests and Guest; Start stays off until both are picked;
//   - a tap on a piece then a tap on a square moves it; a drag moves it; a tap on a square it cannot reach does
//     nothing; a capture goes to the taker's tray; Undo and Redo walk the line;
//   - the game is on the Pi after every move: a reload shows Continue, which opens the same position and moves;
//   - a pawn reaching the end asks what to promote to, and the choice is played; fool's mate ends with the banner;
//   - against the computer (Easy and Hard) it answers with a legal move, and no piece moves while it thinks;
//     resigning asks first;
//   - Saved games deletes a game after asking; Players adds a guest with the on-screen keys, who then shows on
//     New game;
//   - Flip board turns the camera round; View from above looks down; every button on every screen is at least 48 px
//     and inside the window; no page errors.
// Exit 0 only if every check holds. Touch on the wall's own screen, and the Pi's GPU, are proven only at the wall.
//
// Not part of `npm test` (it needs Chrome and a build):  npm run build && node scripts/chess-wiring.mjs [shot-folder]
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
  console.error("chess-wiring: needs Playwright and its Chromium");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8820 + Math.floor(Math.random() * 9); // clear of the Pi's own services (8788 screen, 8790 doorbell)
const week = {
  today: new Date().toISOString().slice(0, 10), timezone: "America/Los_Angeles",
  events: { status: "ok", items: [] }, meals: { status: "ok", items: [] },
  profiles: { status: "ok", items: [{ label: "Person One", color: "#2f7d4f" }, { label: "<b>Two</b>", color: "#8a2f6b" }] },
  labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" },
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-chess-"));
fs.mkdirSync(path.join(tmp, "media"));
const settingsFile = path.join(tmp, "settings.json");
fs.writeFileSync(settingsFile, JSON.stringify({ textSize: "medium", idleSeconds: 300, sleep: { enabled: false, from: 1260, to: 390 } }));
const env = { ...process.env, SCREENSAVER_PORT: String(PORT), SCREENSAVER_MEDIA_DIR: path.join(tmp, "media"), MANTEL_SETTINGS_FILE: settingsFile };
const server = spawn(process.execPath, ["dist/server.js"], { cwd: repo, env, stdio: "ignore" });
for (let i = 0; i < 50; i++) {
  try { if ((await fetch(`http://127.0.0.1:${PORT}/api/settings`)).ok) break; } catch { /* not yet */ }
  await new Promise((r) => setTimeout(r, 100));
}

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.argv[2] || null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `chess-${name}.png`) }); };

const browser = await chromium.launch({ args: ["--no-proxy-server", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
async function context() {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, timezoneId: "America/Los_Angeles", hasTouch: true });
  await ctx.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.port === "8788" || u.port === "8790") return r.fulfill({ status: 404, body: "" });
    if (u.pathname === "/api/week" || u.pathname === "/api/week/at") {
      return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ state: "ok", fetchedAt: new Date().toISOString(), data: week }) });
    }
    return r.continue();
  });
  return ctx;
}
const missing = [];
function watch(p, chessOnly = false) {
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => { if (m.type() === "error" && !/^Failed to load resource/.test(m.text())) errors.push(m.text()); });
  // The wall page asks for things the test does not run (the screen service, the Worker); the chess page must find
  // everything it asks for.
  if (chessOnly) p.on("response", (r) => { if (r.status() >= 400) missing.push(`${r.status()} ${new URL(r.url()).pathname}`); });
}

// ---- The wall: the tile, the frame, Close ----
{
  const ctx = await context();
  const p = await ctx.newPage();
  watch(p);
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await p.mouse.click(60, 760);
  await wait(1200);
  await p.tap('#rail [data-view="apps"]');
  await wait(600);
  const order = await p.evaluate(() => [...document.querySelectorAll("#pview .app-name")].map((n) => n.textContent));
  check(order.filter((n) => n !== "Polls").slice(-3).join(",") === "Duck Dash,Chess,Timer", `Apps has Chess after Duck Dash, before (Polls and) Timer (${order.join(", ")})`);
  const tilesFit = await p.evaluate(() => [...document.querySelectorAll("#pview .app-launch")].every((t) => { const b = t.getBoundingClientRect(); const v = document.getElementById("pview").getBoundingClientRect(); return b.bottom <= v.bottom + 1 && b.right <= v.right + 1; }));
  check(tilesFit, "every Apps tile is inside the view");
  await shot(p, "apps");
  await p.tap('[data-apps-open="chess"]');
  const frameEl = await p.waitForSelector("iframe.chess-frame", { timeout: 5000 }).catch(() => null);
  check(!!frameEl, "the Chess tile opens chess in a frame");
  const box = await p.evaluate(() => { const f = document.querySelector("iframe.chess-frame"); const m = document.getElementById("pmain").getBoundingClientRect(); const b = f.getBoundingClientRect(); return { f: [b.left, b.top, b.width, b.height], m: [m.left, m.top, m.width, m.height] }; });
  check(JSON.stringify(box.f) === JSON.stringify(box.m), `the frame covers the main area, header included, and leaves the rail (${box.f} vs ${box.m})`);
  const frame = await frameEl.contentFrame();
  await frame.waitForFunction(() => window.__chess && window.__chess.S.screen === "home", null, { timeout: 60_000 });
  await wait(400);
  const close = await frame.evaluate(() => { const c = document.getElementById("close"); const b = c.getBoundingClientRect(); return { text: c.textContent.trim(), filled: c.classList.contains("btn-primary"), right: innerWidth - b.right, top: b.top, h: b.height }; });
  check(close.text === "Close" && close.filled && close.right < 60 && close.top < 60 && close.h >= 48, `chess has a filled Close at the top right, at least 48 px (${JSON.stringify(close)})`);
  await shot(p, "wall-home");
  await frame.tap('[data-go="new"]');
  await wait(400);
  const chips = await frame.evaluate(() => [...document.querySelectorAll("[data-white]")].map((c) => c.querySelector("span").textContent));
  const raw = await frame.evaluate(() => document.getElementById("screen").innerHTML.includes("<b>Two</b>"));
  check(chips.join("|") === "Person One|<b>Two</b>|Guest" && !raw, `New game lists the wall's people and Guest, names escaped (${chips.join(" | ")})`);
  await shot(p, "wall-new");
  await frame.tap('[data-go="home"]');
  await wait(300);
  await frame.tap("#close");
  await wait(800);
  const after = await p.evaluate(() => ({ frame: !!document.querySelector("iframe.chess-frame"), tiles: document.querySelectorAll("#pview .app-launch").length }));
  check(!after.frame && after.tiles > 3, "Close takes the frame away and shows the Apps tiles again");
  await p.tap('[data-apps-open="chess"]');
  await p.waitForSelector("iframe.chess-frame");
  await p.tap('#rail [data-view="calendar"]');
  await wait(500);
  check(!(await p.$("iframe.chess-frame")), "going to another screen from the rail takes the frame away");
  await ctx.close();
}

// ---- The chess page itself ----
const ctx = await context();
const cdp = { s: null };
let p = await ctx.newPage();
watch(p, true);
const C = (fn, arg) => p.evaluate(fn, arg);
async function load() {
  await p.goto(`http://127.0.0.1:${PORT}/chess/`, { waitUntil: "networkidle" });
  await p.waitForFunction(() => window.__chess && window.__chess.S.screen === "home", null, { timeout: 60_000 });
  await wait(1500); // the standalone page reads the wall's people after 1.2 s
}
const state = () => C(() => {
  const { S } = window.__chess;
  return { screen: S.screen, dialog: S.dialog && S.dialog.kind, sans: S.game ? S.game.sans() : [], fen: S.game ? S.game.fen() : null, over: S.game ? S.game.outcome() : null, thinking: S.thinking, selected: S.selected, targets: (S.targets || []).map((t) => t.to), id: S.rec && S.rec.id };
});
const at = (sq) => C((s) => window.__chess.scene.screenOf(s), sq);
async function tapSq(sq) {
  const pt = await at(sq);
  await p.touchscreen.tap(pt.x, pt.y);
  await wait(120);
}
async function moveTap(from, to) {
  await tapSq(from);
  await tapSq(to);
  await wait(450);
}
async function drag(from, to) {
  cdp.s ??= await ctx.newCDPSession(p);
  const a = await at(from), b = await at(to);
  const pt = (x, y) => [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 }];
  await cdp.s.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pt(a.x, a.y) });
  for (let i = 1; i <= 8; i++) {
    await cdp.s.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pt(a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8) });
    await wait(16);
  }
  await cdp.s.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await wait(450);
}
const tap = async (sel) => { await p.tap(sel); await wait(350); };
async function newGame({ white = "guest:Guest", black = "guest:Guest", computer = null } = {}) {
  await tap((await state()).screen === "game" ? '[data-act="new"]' : '[data-go="new"]');
  if (computer) {
    await tap('[data-type="computer"]');
    await tap(`[data-human="${computer.human}"]`);
    await tap(`[data-human-color="${computer.color}"]`);
    await tap(`[data-level="${computer.level}"]`);
  } else {
    await tap('[data-type="two"]');
    await tap(`[data-white="${white}"]`);
    await tap(`[data-black="${black}"]`);
  }
  await tap('[data-new="start"]');
  await wait(1200);
}
/** Every visible button: at least 48 px tall and wide, and inside the window. */
const buttonsOk = (where) => C((w) => {
  const bad = [...document.querySelectorAll("button")].filter((b) => {
    const r = b.getBoundingClientRect();
    if (!r.width || getComputedStyle(b).visibility === "hidden" || b.closest("[hidden]")) return false;
    return r.height < 47.5 || r.width < 47.5 || r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1;
  });
  return bad.map((b) => `${w}: ${b.textContent.trim().slice(0, 20) || b.className} ${Math.round(b.getBoundingClientRect().width)}x${Math.round(b.getBoundingClientRect().height)}`);
}, where);
const allBad = [];

await load();
allBad.push(...(await buttonsOk("home")));
await tap('[data-go="new"]');
allBad.push(...(await buttonsOk("new game")));
const startOff = await C(() => document.querySelector('[data-new="start"]').disabled);
check(startOff, "Start game is off until both players are picked");
await tap('[data-go="home"]');

// Two players, by touch.
await newGame({ white: "person:Person One", black: "guest:Guest" });
let s = await state();
check(s.screen === "game" && s.sans.length === 0, "Start game opens the board");
allBad.push(...(await buttonsOk("game")));
await shot(p, "game-start");
await tapSq("e2");
s = await state();
check(s.selected === "e2" && s.targets.sort().join(",") === "e3,e4", `a tap on a pawn picks it and shows where it can go (${s.targets})`);
await tapSq("e4");
await wait(400);
s = await state();
check(s.sans.join(" ") === "e4", `a tap on a square it can reach moves it there (${s.sans})`);
await drag("d7", "d5");
s = await state();
check(s.sans.join(" ") === "e4 d5", `a drag moves a piece (${s.sans})`);
await moveTap("e1", "e3");
s = await state();
check(s.sans.length === 2, "a tap on a square the piece cannot reach moves nothing");
await tapSq("b1"); // drop the king's selection
await tapSq("b1");
await moveTap("e4", "d5");
s = await state();
const trays = await C(() => window.__chess.S.game.captured());
check(s.sans.join(" ") === "e4 d5 exd5" && trays.w.join("") === "p", `a capture is played and goes to White's taken pieces (${s.sans}; ${JSON.stringify(trays)})`);
await shot(p, "game-capture");
await tap('[data-act="undo"]');
s = await state();
check(s.sans.join(" ") === "e4 d5", "Undo takes the last move back");
await tap('[data-act="redo"]');
s = await state();
check(s.sans.join(" ") === "e4 d5 exd5", "Redo plays it again");
const fenBefore = s.fen;
const idBefore = s.id;
await wait(800);
const onDisk = JSON.parse(fs.readFileSync(path.join(tmp, "chess.json"), "utf8"));
check(onDisk.games.some((g) => g.id === idBefore && g.moves.join(" ") === "e2e4 d7d5 e4d5"), `the game is in the Pi's chess.json after the moves (${idBefore}: ${JSON.stringify(onDisk.games.map((g) => [g.id, g.moves.join(" ")]))})`);

// Flip and the view from above.
const az0 = await C(() => window.__chess.scene.view.azimuth);
await tap('[data-act="flip"]');
await wait(800);
const az1 = await C(() => window.__chess.scene.view.azimuth);
check(Math.abs(Math.abs(az1 - az0) - Math.PI) < 0.01, `Flip board turns the camera half way round (${az0.toFixed(2)} -> ${az1.toFixed(2)})`);
await tap('[data-act="flip"]');
await tap('[data-act="view"]');
await wait(800);
const el = await C(() => window.__chess.scene.view.elevation);
check(el > 80, `View from above looks down on the board (${el})`);
await shot(p, "game-top");
await tap('[data-act="view"]');

// A reload, then Continue.
await load();
const contText = await C(() => document.querySelector('[data-go="continue"]').textContent);
check(/Person One vs Guest/.test(contText), `after a reload, Continue names the game (${contText.trim()})`);
await tap('[data-go="continue"]');
await wait(1200);
s = await state();
check(s.fen === fenBefore && s.sans.join(" ") === "e4 d5 exd5", "Continue opens the same position and moves");

// Promotion, from a loaded position.
await tap('[data-act="new"]');
await tap('[data-go="import"]');
await p.keyboard.type("7k/P7/8/8/8/8/8/K7 w - - 0 1");
await tap('[data-type="ok"]');
await tap('[data-white="guest:Guest"]').catch(() => {});
await tap('[data-black="guest:Guest"]').catch(() => {});
await tap('[data-new="start"]');
await wait(1200);
await moveTap("a7", "a8");
s = await state();
check(s.dialog === "promotion", "a pawn reaching the end asks what it becomes");
allBad.push(...(await buttonsOk("promotion")));
await shot(p, "promotion");
await tap('[data-promote="n"]');
await wait(600);
s = await state();
check(s.sans.join(" ") === "a8=N", `the choice is played (${s.sans})`);

// Fool's mate.
await newGame();
for (const [a, b] of [["f2", "f3"], ["e7", "e5"], ["g2", "g4"], ["d8", "h4"]]) await moveTap(a, b);
await wait(600);
s = await state();
const banner = await C(() => document.getElementById("banner").textContent);
check(s.over && s.over.reason === "checkmate" && /Checkmate/.test(banner), `fool's mate ends the game with the banner (${banner.trim()})`);
await shot(p, "checkmate");

// Against the computer: Easy, then Hard.
for (const level of ["easy", "hard"]) {
  await newGame({ computer: { human: "guest:Guest", color: "w", level } });
  const t0 = Date.now();
  await moveTap("e2", "e4");
  s = await state();
  check(s.thinking, `${level}: the computer thinks after the move`);
  await moveTap("d2", "d4");
  s = await state();
  check(s.sans.length <= 2 && !s.sans.includes("d4"), `${level}: no move can be made while it thinks`);
  await p.waitForFunction(() => window.__chess.S.game.sans().length === 2 && !window.__chess.S.thinking, null, { timeout: 30_000 }).catch(() => {});
  s = await state();
  check(s.sans.length === 2, `${level}: it answers with a legal move, ${((Date.now() - t0) / 1000).toFixed(1)} s after the move (${s.sans})`);
}
await shot(p, "computer");
await tap('[data-act="resign"]');
s = await state();
check(s.dialog === "confirm", "Resign asks first");
await tap('[data-confirm="yes"]');
s = await state();
check(s.over && s.over.reason === "resigned" && s.over.winner === "b", "resigning ends the game for the computer");

// Saved games: delete one, after asking.
await tap('[data-act="new"]');
await tap('[data-go="home"]');
await tap('[data-go="saved"]');
allBad.push(...(await buttonsOk("saved games")));
await shot(p, "saved");
const before = await C(() => window.__chess.S.games.length);
const delId = await C(() => document.querySelector("[data-delete]").dataset.delete);
await tap(`[data-delete="${delId}"]`);
s = await state();
check(s.dialog === "confirm", "Delete asks first");
await tap('[data-confirm="yes"]');
await wait(500);
const afterDel = await C(() => window.__chess.S.games.length);
const disk = JSON.parse(fs.readFileSync(path.join(tmp, "chess.json"), "utf8"));
check(afterDel === before - 1 && !disk.games.some((g) => g.id === delId), `the game is gone from the list and the file (${before} -> ${afterDel})`);

// Players: a guest added with the on-screen keys.
await tap('[data-go="home"]');
await tap('[data-go="players"]');
allBad.push(...(await buttonsOk("players")));
await tap('[data-guest-add="1"]');
allBad.push(...(await buttonsOk("typing")));
await tap('[data-key-act="shift"]');
for (const k of ["s", "a", "m"]) await tap(`[data-key="${k}"]`);
await tap('[data-type="ok"]');
const guestNames = await C(() => window.__chess.S.guests.map((g) => g.name));
check(guestNames.includes("Sam"), `the on-screen keys add a guest (${guestNames})`);
await shot(p, "players");
await tap('[data-go="home"]');
await tap('[data-go="new"]');
const roster = await C(() => [...document.querySelectorAll("[data-white], [data-human]")].map((c) => c.dataset.white || c.dataset.human));
check(roster.includes("guest:Sam"), `the new guest is on New game (${roster})`);
await tap('[data-go="home"]');
await tap('[data-go="settings"]');
allBad.push(...(await buttonsOk("settings")));
await shot(p, "settings");

// A screen standing on end (the wall's Portrait setting): the panels are bands above and below, the board between.
await p.setViewportSize({ width: 1080, height: 1800 });
await wait(600);
await tap('[data-go="back"]'); // Settings back to the menu
await newGame();
await wait(800);
const tall = await C(() => {
  const { scene } = window.__chess;
  const bands = [...document.querySelectorAll(".side > .card")].map((c) => c.getBoundingClientRect());
  const topBand = Math.max(...bands.filter((b) => b.top < innerHeight / 2).map((b) => b.bottom));
  const lowBand = Math.min(...bands.filter((b) => b.top > innerHeight / 2).map((b) => b.top));
  const corners = ["a1", "h1", "a8", "h8"].map((q) => scene.screenOf(q));
  const tops = ["a8", "h8"].map((q) => scene.screenOf(q, 1.3)); // the heads of the far pieces
  return { topBand, lowBand, ok: [...corners, ...tops].every((pt) => pt.y > topBand && pt.y < lowBand && pt.x > 0 && pt.x < innerWidth), width: corners[1].x - corners[0].x };
});
check(tall.ok && tall.width > 600, `portrait: the board and its pieces sit between the bands of panels (${JSON.stringify(tall)})`);
allBad.push(...(await buttonsOk("portrait game")));
await shot(p, "portrait");
await moveTap("e2", "e4");
s = await state();
check(s.sans.join(" ") === "e4", `portrait: a tap-tap move works (${JSON.stringify({ ...s, fen: undefined })})`);
await p.setViewportSize({ width: 1920, height: 1080 });

check(allBad.length === 0, `every button is at least 48 px and inside the window${allBad.length ? ": " + allBad.join("; ") : ""}`);
const real = errors.filter((e) => !/GPU stall|ReadPixels/.test(e));
check(real.length === 0 && missing.length === 0, `no page errors and nothing missing${real.length || missing.length ? ": " + [...real, ...missing].slice(0, 6).join(" | ") : ""}`);

await browser.close();
server.kill();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
