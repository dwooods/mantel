#!/usr/bin/env node
// Settings > Display > Status > Check now loads a waiting deploy (David, 2026-12-03): on the real server and page in Chrome,
// with /api/version answered here. Checks:
//   - with a new build waiting, a tap on Check now reloads the page at once, even though the tap itself
//     counts as a touch (the minute-by-minute check waits 30 s after a touch);
//   - with no new build, the same tap reads the calendar and does not reload.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs Chrome and a build):
//   npm run build && npm i --no-save puppeteer-core && node scripts/check-now-wiring.mjs
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("check-now-wiring: needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const PORT = 8810 + Math.floor(Math.random() * 9);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-checknow-"));
fs.mkdirSync(path.join(tmp, "media"));
const settingsFile = path.join(tmp, "settings.json");
fs.writeFileSync(settingsFile, JSON.stringify({ textSize: "medium", sleep: { enabled: false, from: 1260, to: 390 } }));
const server = spawn(process.execPath, ["dist/server.js"], { cwd: repo, env: { ...process.env, SCREENSAVER_PORT: String(PORT), SCREENSAVER_MEDIA_DIR: path.join(tmp, "media"), MANTEL_SETTINGS_FILE: settingsFile }, stdio: "ignore" });
let serverSettings = null;
for (let i = 0; i < 50 && !serverSettings; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/api/media`); if (r.ok) serverSettings = (await r.json()).settings; } catch { /* not yet */ }
  if (!serverSettings) await new Promise((r) => setTimeout(r, 100));
}
if (!serverSettings) { server.kill(); throw new Error("server did not start"); }

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: CHROME, args: ["--no-sandbox", "--no-proxy-server"] });

async function run(newBuild) {
  let build = "aaaaaaaaaaaa";
  let loads = 0;
  let readNows = 0;
  const p = await browser.newPage();
  await p.setViewport({ width: 1920, height: 1080 });
  await p.setRequestInterception(true);
  p.on("request", (r) => {
    const u = new URL(r.url());
    const json = (body) => r.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (r.isNavigationRequest() && u.pathname === "/") loads++;
    if (u.pathname === "/api/version") return json({ build });
    if (u.pathname === "/api/week/read-now") { readNows++; return json({ ok: true }); }
    if (u.pathname === "/api/media") return json({ items: [], settings: serverSettings });
    r.continue();
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle0" });
  await wait(800); // the first version read sets the page's own build
  await p.keyboard.press("Shift"); // a key wakes the panel (the rail's middle now holds Timer)
  await wait(900);
  await p.click('#rail button[data-view="settings"]');
  await wait(600);
  await p.click('[data-settings-tab="general"]');
  await wait(600);
  if (newBuild) build = "bbbbbbbbbbbb";
  const before = loads;
  await p.click("[data-read-now]");
  await wait(2500);
  const out = { reloaded: loads > before, readNows };
  await p.close();
  return out;
}

const waiting = await run(true);
check(waiting.reloaded, `a new build waiting: Check now reloads the page at once (${JSON.stringify(waiting)})`);
const same = await run(false);
check(!same.reloaded && same.readNows === 1, `no new build: Check now reads the calendar and does not reload (${JSON.stringify(same)})`);

await browser.close();
server.kill();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
