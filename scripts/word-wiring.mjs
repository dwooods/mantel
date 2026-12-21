#!/usr/bin/env node
// Daily word on the real page (David, 2026-12-12/13). Runs the real server (dist/server.js) with a temporary settings
// file (so its word-games.json is temporary too) and the real page in Chrome at 1920x1080, at Small, Medium and Large,
// with /api/week faked (two made-up people):
//   - Apps has a Daily word tile before Timer; it opens one step in, with "Close" in the Week/Month slot;
//   - before a name is picked the pad is off and the note asks who is playing; the chips are the people and Guest;
//   - the board, the chips, the pad and the streaks all fit the view with no scrolling, every key at least 48 px;
//   - a word not in the list is refused and stays typed; a wrong word comes back marked; the day's word solves it,
//     the note says so, and the streak board has the player's row; the page never held the answer before that;
//   - the game is kept across a server restart; Back and Escape go back to Apps and forget the player;
//   - (Medium only) left alone past the wall's idle time (30 s here) the game stays up until five minutes.
// Exit 0 only if every check holds. Touch is proven only on the Pi.
//
// Not part of `npm test` (it needs Chrome and a build):  npm run build && node scripts/word-wiring.mjs [shot-folder]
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
const { wordOfDay, localDate } = await import(path.join(repo, "dist/word-game.js"));
const { ANSWERS } = await import(path.join(repo, "dist/word-lists.js"));
const PORT = 8790 + Math.floor(Math.random() * 9);
const today = localDate();
const answer = wordOfDay(today);
// A wrong guess that shares a letter with the answer, so a near or right mark shows in the shots.
const wrong = ANSWERS.find((w) => w !== answer && [...w].some((c) => answer.includes(c)) && new Set(w).size === 5) || ANSWERS.find((w) => w !== answer);
const week = {
  today, timezone: "America/Los_Angeles",
  events: { status: "ok", items: [] }, meals: { status: "ok", items: [] },
  profiles: { status: "ok", items: [{ label: "Person One", color: "#2f7d4f" }, { label: "<b>Two</b>", color: "#8a2f6b" }] },
  labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" },
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-word-"));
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
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, timezoneId: "America/Los_Angeles" });
  const p = await ctx.newPage();
  const bodies = [];
  p.on("response", async (res) => { if (new URL(res.url()).pathname.startsWith("/api/word")) bodies.push(await res.text().catch(() => "")); });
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
  return { p, ctx, bodies };
}
const tap = async (p, sel) => { await p.click(sel); await wait(500); };
const look = (p) => p.evaluate(() => {
  const view = document.getElementById("pview");
  const vb = view.getBoundingClientRect();
  const inside = (el) => { const b = el.getBoundingClientRect(); return b.top >= vb.top - 1 && b.bottom <= vb.bottom + 1 && b.left >= vb.left - 1 && b.right <= vb.right + 1; };
  const keys = [...view.querySelectorAll(".word-key")];
  const parts = [".word-board", ".word-who", ".word-pad", ".word-streaks", ".word-note"].map((s) => view.querySelector(s));
  return {
    open: !!view.querySelector(".word"),
    back: !!document.querySelector("#phead [data-apps-back]"),
    close: (() => { const b = document.querySelector("#phead [data-apps-back]"); if (!b) return null; const r = b.getBoundingClientRect(); return { text: b.textContent.trim(), filled: b.classList.contains("btn-primary"), right: r.right, h: r.height }; })(),
    scrolls: view.scrollHeight > view.clientHeight + 1,
    allInside: parts.every((el) => el && inside(el)) && keys.every(inside),
    minKey: keys.length ? Math.min(...keys.map((k) => Math.min(k.getBoundingClientRect().height, k.getBoundingClientRect().width))) : 0,
    minChip: Math.min(...[...view.querySelectorAll(".word-who .chip")].map((c) => c.getBoundingClientRect().height)),
    chips: [...view.querySelectorAll(".word-who .chip")].map((c) => c.textContent),
    padOff: keys.every((k) => k.disabled),
    note: view.querySelector(".word-note")?.textContent || "",
    rows: [...view.querySelectorAll(".word-row")].map((r) => [...r.querySelectorAll(".word-cell")].map((c) => (c.textContent || "") + (c.className.match(/mark-(\w+)/)?.[1] ? ":" + c.className.match(/mark-(\w+)/)[1] : "")).join(" ")),
    streakRows: [...view.querySelectorAll(".word-table tbody tr")].map((r) => r.textContent),
    family: view.querySelector(".word-family")?.textContent || "",
    rawHtml: view.innerHTML.includes("<b>Two</b>"),
  };
});
async function type(p, word) {
  for (const c of word) await p.click(`[data-word-key="${c}"]`);
  await p.click('[data-word-key="check"]');
  await wait(600);
}

for (const size of ["small", "medium", "large"]) {
  fs.rmSync(path.join(tmp, "word-games.json"), { force: true });
  await startServer(size);
  const { p, ctx, bodies } = await open();
  await tap(p, '#rail [data-view="apps"]');
  const order = await p.evaluate(() => [...document.querySelectorAll("#pview .app-name")].map((n) => n.textContent));
  check(order.slice(-6).join(",") === "Daily word,Trivia,Lightkeeper,Duck Dash,Chess,Timer", `${size}: Apps ends with Daily word, Trivia, Lightkeeper, Duck Dash, Chess, then Timer (${order.join(", ")})`);
  await tap(p, '[data-apps-open="word"]');
  let s = await look(p);
  check(s.open && s.back, `${size}: Daily word opens one step in, with Close`);
  check(!!s.close && s.close.text === "Close" && s.close.filled && s.close.right > 1800 && s.close.h >= 48, `${size}: Close is filled, at the top right like the viewer's, at least 48 px`);
  check(s.padOff && /Who's playing/.test(s.note), `${size}: before a name the pad is off and the note asks who is playing`);
  // Each chip is the person's initial, then the name (shown as text, never as markup), then Guest.
  check(s.chips.join("|") === "PPerson One|<<b>Two</b>|Guest", `${size}: chips are the people and Guest (${s.chips.join(" | ")})`);
  check(!s.rawHtml, `${size}: a person's name is escaped`);
  await tap(p, '[data-word-player="Person One"]');
  s = await look(p);
  check(!s.padOff, `${size}: picking a name turns the pad on`);
  check(s.allInside && !s.scrolls, `${size}: board, chips, pad, note and streaks all fit with no scrolling`);
  check(s.minKey >= 48 && s.minChip >= 48, `${size}: every key and chip at least 48 px (key ${Math.round(s.minKey)}, chip ${Math.round(s.minChip)})`);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `word-${size}-start.png`) });
  await type(p, "qqqqq");
  s = await look(p);
  check(/isn't in the list/.test(s.note) && s.rows[0].replace(/\s/g, "") === "QQQQQ", `${size}: a word not in the list is refused and stays typed (${s.note})`);
  for (let i = 0; i < 5; i++) await p.click('[data-word-key="back"]');
  await type(p, wrong);
  s = await look(p);
  check(s.rows[0].split(" ").every((c) => /:(no|near|right)$/.test(c)), `${size}: a wrong word comes back marked (${s.rows[0]})`);
  check(!bodies.some((b) => b.includes(`"${answer}"`)), `${size}: the page never received the answer before the game was over`);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `word-${size}-one.png`) });
  // Kept across a restart.
  await startServer(size);
  await p.reload({ waitUntil: "networkidle" });
  await p.mouse.click(60, 760); await wait(1000);
  await tap(p, '#rail [data-view="apps"]');
  await tap(p, '[data-apps-open="word"]');
  await tap(p, '[data-word-player="Person One"]');
  s = await look(p);
  check(s.rows[0].split(" ").every((c) => /:(no|near|right)$/.test(c)), `${size}: the guess is still there after a server restart`);
  await type(p, answer);
  s = await look(p);
  check(/Solved in 2/.test(s.note), `${size}: the day's word solves it (${s.note})`);
  check(s.streakRows.some((r) => r.startsWith("Person One") && /Solved in 2/.test(r) && /1 day/.test(r)), `${size}: the streak board has the player's row (${s.streakRows.join(" / ")})`);
  check(/Family streak\s*1 day/.test(s.family), `${size}: the family streak is 1 day (${s.family})`);
  check(s.allInside && !s.scrolls, `${size}: still fits with the board full and a streak row`);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `word-${size}-solved.png`) });
  // Back forgets the player.
  await tap(p, "#phead [data-apps-back]");
  check(await p.evaluate(() => !!document.querySelector("#pview .apps-home")), `${size}: Close goes back to the tiles`);
  await tap(p, '[data-apps-open="word"]');
  s = await look(p);
  check(s.padOff, `${size}: opening it again asks who is playing (the last player is forgotten)`);
  await p.keyboard.press("Escape"); await wait(400);
  check(await p.evaluate(() => !!document.querySelector("#pview .apps-home")), `${size}: Escape goes back to Apps`);
  if (size === "medium") {
    await startServer(size, 30);
    await p.reload({ waitUntil: "networkidle" });
    await p.mouse.click(60, 760); await wait(1000);
    await tap(p, '#rail [data-view="apps"]');
    await tap(p, '[data-apps-open="word"]');
    await tap(p, '[data-word-player="Guest"]');
    await wait(40_000);
    s = await look(p);
    check(s.open && await p.evaluate(() => document.body.classList.contains("mode-panel")), "medium: left alone past the 30 s idle time, the game stays up");
  }
  await ctx.close();
}

await browser.close();
if (server) server.kill();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
