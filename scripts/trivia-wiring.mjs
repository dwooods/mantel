#!/usr/bin/env node
// Family trivia on the real page (the games thread, 2026-12-13). Runs the real server (dist/server.js) and the real
// page in Chrome at 1920x1080, at Small, Medium and Large, with /api/week faked and /api/trivia faked by a small game
// in this script (the Worker's room is tested in workerd, tests/trivia-worker.test.ts):
//   - Apps has a Trivia tile between Daily word and Timer; it opens one step in, with "Close";
//   - setup: ten categories and 10 or 20, New Game sends the picks; everything fits, every control at least 48 px;
//   - the lobby: the join code, Start off with nobody, on once someone joins;
//   - a question with the longest text the bank allows: the clock, four answers and the scores fit with no scrolling,
//     and the page has no right answer; the reveal marks it; the end names the winner; Play Again goes to setup;
//   - End Game asks first; Close and Escape go back, and the screen stops reading the game once it is left;
//   - (Medium only) left alone past the wall's idle time (30 s here) during a game, the screen stays up.
// Exit 0 only if every check holds. Touch is proven only on the Pi.
//
// Not part of `npm test` (it needs Chrome and a build):  npm run build && node scripts/trivia-wiring.mjs [shot-folder]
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
  console.error("trivia-wiring: needs Playwright and its Chromium");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8790 + Math.floor(Math.random() * 9);
const week = {
  today: new Date().toISOString().slice(0, 10), timezone: "America/Los_Angeles",
  events: { status: "ok", items: [] }, meals: { status: "ok", items: [] },
  profiles: { status: "ok", items: [{ label: "Person One", color: "#2f7d4f" }] },
  labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" },
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-trivia-"));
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

// The longest a question and an answer may be in the bank (scripts: mk-trivia.py caps 160 and 48 characters).
const LONG_Q = "Which of these famous scientists was born in the same year that Galileo Galilei died, and later wrote a book about the laws of motion and gravity?".padEnd(160, ".");
const LONG_A = "The International Union for Conservation of Na".padEnd(48, "x");
const ID = "6f1c1f8e-3f43-4b7e-9a51-1f0f5d7f2a10";
/** The fake game: what /api/trivia answers, moved by the script. */
const fake = { game: null, wins: [{ name: "Person One", wins: 4 }, { name: "<b>Two</b>", wins: 1 }], acts: [], reads: 0 };
const player = (name, score, answered = false, picked = null, gained = 0) => ({ name, score, answered, picked, gained });
function phase(name) {
  const base = { id: ID, cat: "science", of: 10, winners: [] };
  if (name === "lobby") fake.game = { ...base, phase: "lobby", number: 0, question: null, answers: [], right: null, endsAt: Date.now() + 600_000, players: [] };
  if (name === "joined") fake.game.players = [player("Person One", 0), player("<b>Two</b>", 0)];
  if (name === "question") fake.game = { ...base, phase: "question", number: 7, question: LONG_Q, answers: [LONG_A, "Isaac Newton", "Robert Hooke", "Edmond Halley"], right: null, endsAt: Date.now() + 14_000, players: [player("Person One", 540, true), player("<b>Two</b>", 410), player("A third player name", 300, true), player("Four", 120)] };
  if (name === "reveal") fake.game = { ...fake.game, phase: "reveal", right: 1, endsAt: Date.now() + 7000, players: [player("Person One", 640, true, 1, 100), player("<b>Two</b>", 410, true, 0, 0), player("A third player name", 380, true, 1, 80), player("Four", 120)] };
  if (name === "done") fake.game = { ...fake.game, phase: "done", winners: ["Person One"], endsAt: Date.now() + 600_000 };
}

const browser = await chromium.launch({ args: ["--no-proxy-server"] });
async function open() {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, timezoneId: "America/Los_Angeles" });
  const p = await ctx.newPage();
  await p.route("**/*", async (r) => {
    const u = new URL(r.request().url());
    const json = (body, status = 200) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (u.port === "8788") return r.fulfill({ status: 404, body: "" });
    if (u.pathname === "/api/week" || u.pathname === "/api/week/at") return json({ state: "ok", fetchedAt: new Date().toISOString(), data: week });
    if (u.pathname === "/api/trivia") { fake.reads++; return json({ ok: true, state: "ok", game: fake.game, wins: fake.wins, qr: `<svg viewBox="0 0 29 29"><rect width="29" height="29" fill="#000"/></svg>` }); }
    if (u.pathname === "/api/trivia/act") {
      const body = JSON.parse(r.request().postData() || "{}");
      fake.acts.push(body);
      if (body.action === "new") phase("lobby");
      if (body.action === "end") fake.game = null;
      return json({ ok: true, state: "ok", game: fake.game, wins: fake.wins, qr: null });
    }
    return r.continue();
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await p.mouse.click(60, 760);
  await wait(1200);
  return { p, ctx };
}
const tap = async (p, sel) => { await p.click(sel); await wait(500); };
const look = (p) => p.evaluate(() => {
  const view = document.getElementById("pview");
  const vb = view.getBoundingClientRect();
  const inside = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.top >= vb.top - 1 && b.bottom <= vb.bottom + 1 && b.left >= vb.left - 1 && b.right <= vb.right + 1; };
  const all = [...view.querySelectorAll(".trivia *")];
  const controls = [...view.querySelectorAll(".trivia button")];
  const over = (el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
  return {
    open: !!view.querySelector(".trivia"),
    back: !!document.querySelector("#phead [data-apps-back]"),
    close: (() => { const b = document.querySelector("#phead [data-apps-back]"); if (!b) return null; const r = b.getBoundingClientRect(); return { text: b.textContent.trim(), filled: b.classList.contains("btn-primary"), right: r.right, h: r.height }; })(),
    scrolls: view.scrollHeight > view.clientHeight + 1,
    allInside: all.filter((el) => el.getClientRects().length).every(inside),
    minControl: controls.length ? Math.min(...controls.map((c) => c.getBoundingClientRect().height)) : 0,
    cats: view.querySelectorAll("[data-trivia-cat]").length,
    startOff: view.querySelector('[data-trivia-act="start"]')?.disabled ?? null,
    start: view.querySelector('[data-trivia-act="start"]')?.textContent || "",
    qr: !!view.querySelector(".tv-qr svg"),
    answers: [...view.querySelectorAll(".tv-ans")].map((a) => a.className),
    answersFit: [...view.querySelectorAll(".tv-ans-text, .tv-q")].every((el) => !over(el)),
    clock: view.querySelector(".tv-clock")?.textContent || "",
    right: view.querySelectorAll(".tv-right").length,
    winner: view.querySelector(".tv-winner")?.textContent || "",
    confirm: !!view.querySelector('[data-trivia-act="end-yes"]'),
    rawHtml: view.innerHTML.includes("<b>Two</b>"),
    sceneOver: ["ptheme-left", "ptheme-right"].map((id) => document.getElementById(id)).filter((sc) => sc && sc.getClientRects().length && !sc.classList.contains("ptheme-off") && getComputedStyle(sc).display !== "none").some((sc) => {
      const a = sc.getBoundingClientRect();
      return [...view.querySelectorAll(".trivia button, .tv-ans, .tv-scores li, .tv-side, .tv-qr")].some((el) => { const b = el.getBoundingClientRect(); return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2; });
    }),
    escaped: view.textContent.includes("<b>Two</b>"),
  };
});

for (const size of ["small", "medium", "large"]) {
  fake.game = null; fake.acts = [];
  await startServer(size);
  const { p, ctx } = await open();
  await tap(p, '#rail [data-view="apps"]');
  const order = await p.evaluate(() => [...document.querySelectorAll("#pview .app-name")].map((n) => n.textContent));
  check(order.filter((n) => n !== "Polls").slice(-6).join(",") === "Daily word,Trivia,Lightkeeper,Duck Dash,Chess,Timer", `${size}: Apps ends with Daily word, Trivia, Lightkeeper, Duck Dash, Chess, (Polls,) Timer (${order.join(", ")})`);
  await tap(p, '[data-apps-open="trivia"]');
  await wait(800);
  let s = await look(p);
  check(s.open && s.back && s.cats === 10, `${size}: Trivia opens one step in, with Close and ten categories`);
  check(!!s.close && s.close.text === "Close" && s.close.filled && s.close.right > 1800 && s.close.h >= 48, `${size}: Close is filled, at the top right like the viewer's, at least 48 px`);
  check(s.allInside && !s.scrolls && s.minControl >= 48, `${size}: setup fits with no scrolling, every control 48 px or more (${Math.round(s.minControl)})`);
  check(!s.rawHtml && s.escaped, `${size}: a name on the wins board is escaped`);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `trivia-${size}-setup.png`) });
  await tap(p, '[data-trivia-cat="history"]');
  await tap(p, '[data-trivia-count="20"]');
  await tap(p, '[data-trivia-act="new"]');
  await wait(600);
  check(JSON.stringify(fake.acts.at(-1)) === JSON.stringify({ action: "new", cat: "history", count: 20 }), `${size}: New Game sends the picks (${JSON.stringify(fake.acts.at(-1))})`);
  s = await look(p);
  check(s.qr && s.startOff === true, `${size}: the lobby shows the join code, Start off with nobody`);
  phase("joined");
  await wait(1500);
  s = await look(p);
  check(s.startOff === false && /Start with 2/.test(s.start), `${size}: once two have joined Start is on (${s.start})`);
  check(s.allInside && !s.scrolls && !s.sceneOver, `${size}: the lobby fits, no holiday scene on it`);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `trivia-${size}-lobby.png`) });
  await tap(p, '[data-trivia-act="end"]');
  s = await look(p);
  check(s.confirm, `${size}: End Game asks first`);
  await tap(p, '[data-trivia-act="end-no"]');
  phase("question");
  await wait(1500);
  s = await look(p);
  check(s.answers.length === 4 && s.right === 0 && /^\d+$/.test(s.clock), `${size}: a question shows four answers and the clock, and no right answer (${s.clock})`);
  check(!s.sceneOver, `${size}: no holiday scene sits on an answer, a button or the scores`);
  check(s.allInside && !s.scrolls && s.answersFit, `${size}: the longest question and answer, the clock and four players' scores fit with no scrolling`);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `trivia-${size}-question.png`) });
  phase("reveal");
  await wait(1500);
  s = await look(p);
  check(s.right === 1 && s.answers[1].includes("tv-right"), `${size}: the reveal marks the right answer`);
  check(s.allInside && !s.scrolls, `${size}: the reveal fits`);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `trivia-${size}-reveal.png`) });
  phase("done");
  await wait(1500);
  s = await look(p);
  check(/Person One wins!/.test(s.winner) && s.allInside && !s.scrolls, `${size}: the end names the winner and fits (${s.winner})`);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `trivia-${size}-done.png`) });
  await tap(p, '[data-trivia-act="again"]');
  s = await look(p);
  check(s.cats === 10, `${size}: Play Again goes back to setup`);
  await tap(p, "#phead [data-apps-back]");
  const before = fake.reads;
  await wait(3000);
  check(fake.reads === before, `${size}: once left, the screen stops reading the game (${fake.reads - before} reads in 3 s)`);
  await tap(p, '[data-apps-open="trivia"]');
  await p.keyboard.press("Escape"); await wait(400);
  check(await p.evaluate(() => !!document.querySelector("#pview .apps-home")), `${size}: Escape goes back to Apps`);
  if (size === "medium") {
    await startServer(size, 30);
    await p.reload({ waitUntil: "networkidle" });
    await p.mouse.click(60, 760); await wait(1000);
    phase("question");
    fake.game.endsAt = Date.now() + 120_000;
    await tap(p, '#rail [data-view="apps"]');
    await tap(p, '[data-apps-open="trivia"]');
    await wait(40_000);
    s = await look(p);
    check(s.open && await p.evaluate(() => document.body.classList.contains("mode-panel")), "medium: left alone past the 30 s idle time during a game, the screen stays up");
  }
  await ctx.close();
}

await browser.close();
if (server) server.kill();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
