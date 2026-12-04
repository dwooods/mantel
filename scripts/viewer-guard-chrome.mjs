#!/usr/bin/env node
// Does Chromium enforce the viewer's guard (src/viewer-guard.ts)? Writes the real guard for one allowed host
// (localhost), loads it into a throwaway Chromium profile, and checks against a local page:
//   - full screen is refused and reported as unavailable;
//   - a target=_blank link leaves one tab, the original; window.open does nothing;
//   - a page on another host (127.0.0.1) does not load;
//   - the wall's YouTube player page (public/player.html) loads, holds only the player, without full screen.
// Exit 0 only if every check holds. This proves the guard in Playwright's Chromium, not on the Pi: whether the
// Pi's Chromium loads an extension from a folder is checked there.
//
// Not part of `npm test`. Run after changing src/viewer-guard.ts:   npm run build && node scripts/viewer-guard-chrome.mjs
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("viewer-guard-chrome: needs playwright");
  process.exit(2);
}
const { writeGuard } = await import("../dist/viewer-guard.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "guard-chrome-"));
const playerHtml = fs.readFileSync(new URL("../public/player.html", import.meta.url), "utf8");
const srv = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  const port = srv.address().port;
  if (req.url.startsWith("/player.html")) return res.end(playerHtml);
  res.end(`<p>page ${req.url}</p><a id=blank href="http://localhost:${port}/two" target=_blank>new</a><a id=off href="http://127.0.0.1:${port}/off">off</a><div id=v>v</div>`);
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const port = srv.address().port;
// YouTube is listed too, so the player-page rule (a regexFilter) is in the ruleset: an invalid rule disables the
// whole ruleset, and the checks below would then fail.
const player = `http://127.0.0.1:${port}/player.html`;
const guard = writeGuard(path.join(tmp, "guard"), [{ host: "localhost", kind: "recipe" }, { host: "youtube.com", kind: "video" }], player);

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : "  (" + detail + ")"}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = await chromium.launchPersistentContext(path.join(tmp, "profile"), {
  channel: "chromium",
  headless: true,
  args: [`--disable-extensions-except=${guard}`, `--load-extension=${guard}`],
});
try {
  await wait(1500);
  check("the guard loads", ctx.serviceWorkers().length === 1, `${ctx.serviceWorkers().length} service workers`);
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto(`http://localhost:${port}/one`);
  check("an allowed page loads", (await page.textContent("p")) === "page /one");
  check("full screen reads as unavailable", (await page.evaluate(() => document.fullscreenEnabled)) === false);
  const fs1 = await page.evaluate(() => document.getElementById("v").requestFullscreen().then(() => "entered", (e) => e.message));
  check("full screen is refused", fs1 === "Full screen is off on the wall", fs1);
  await page.click("#blank");
  await wait(1500);
  check("a target=_blank link leaves one tab, the original", ctx.pages().length === 1 && !page.isClosed(), `${ctx.pages().length} tabs: ${ctx.pages().map((p) => p.url()).join(" ")}; original closed ${page.isClosed()}`);
  const opened = await page.evaluate(() => window.open("/three") === null);
  await wait(1500);
  check("window.open does nothing", opened && ctx.pages().length === 1 && !page.isClosed(), `${ctx.pages().length} tabs; original closed ${page.isClosed()}`);
  for (let i = 0; i < 3; i++) await page.click("#blank");
  await wait(1500);
  check("three new-tab links in a row leave the original, alone", ctx.pages().length === 1 && !page.isClosed(), `${ctx.pages().length} tabs; original closed ${page.isClosed()}`);
  await page.click("#off").catch(() => undefined);
  await wait(1500);
  check("a page on another host does not load", !(await page.content()).includes("page /off"), page.url());
  // The wall's player page loads (its YouTube frame may not, offline); the same page with anything else after the id does not.
  await page.goto(`${player}?v=aqz-KE-bpKQ`).catch(() => undefined);
  check("the wall's player page loads", page.url().startsWith(player) && (await page.locator("iframe").count()) === 1, page.url());
  const f = await page.locator("iframe").first().evaluate((e) => ({ src: e.src, allow: e.allow, fs: e.allowFullscreen })).catch(() => null);
  check("...holding only the video's player, without full screen", f && f.src.startsWith("https://www.youtube.com/embed/aqz-KE-bpKQ?") && f.fs === false && !f.allow.includes("fullscreen"), JSON.stringify(f));
  await page.goto(`${player}?v=aqz-KE-bpKQ&next=x`).catch(() => undefined);
  await wait(1000);
  const iframes = await page.evaluate(() => document.querySelectorAll("iframe").length).catch(() => 0);
  check("...and the page with anything else after the id is blocked", iframes === 0, `${page.url()}, ${iframes} frames`);
  // Apps > YouTube (2026-12-02): one playlist (a channel's uploads, or a listed playlist) in the same player.
  await page.goto(`${player}?list=PLx1y2z3_-abcdefghij`).catch(() => undefined);
  const pl = await page.locator("iframe").first().evaluate((e) => e.src).catch(() => null);
  check("a playlist opens in the same player", page.url().startsWith(player) && pl === "https://www.youtube.com/embed/videoseries?list=PLx1y2z3_-abcdefghij&rel=0&playsinline=1", `${page.url()} ${pl}`);
  await page.goto(`${player}?list=PLx1y2z3_-abcdefghij&next=x`).catch(() => undefined);
  await wait(1000);
  const plFrames = await page.evaluate(() => document.querySelectorAll("iframe").length).catch(() => 0);
  check("...and a playlist page with anything after the id is blocked", plFrames === 0, `${page.url()}, ${plFrames} frames`);
} finally {
  await ctx.close();
  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed === 0 ? "viewer-guard-chrome: all checks hold" : `viewer-guard-chrome: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
