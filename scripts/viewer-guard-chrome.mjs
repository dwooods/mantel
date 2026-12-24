#!/usr/bin/env node
// Does Chromium enforce the viewer's guard (src/viewer-guard.ts)? Writes the real guard for one allowed host
// (localhost), loads it into a throwaway Chromium profile, and checks against a local page:
//   - full screen is refused and reported as unavailable;
//   - a target=_blank link leaves one tab, the original; window.open does nothing;
//   - a page on another host (127.0.0.1) does not load;
//   - on an Apps host (apps.localhost) a video may go full screen, with Mantel's bar over it (volume, Exit full screen,
//     Close): it goes after a few seconds, comes back on a touch, its buttons reach the real screen service, and the
//     page gets none of those taps;
//   - a browser profile that already ran another version of the guard runs the new one, there and back;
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
const { guardOrigin, writeGuard } = await import("../dist/viewer-guard.js");
const { createScreenServer } = await import("../dist/screen.js");
const { VolumeService } = await import("../dist/volume.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "guard-chrome-"));
const playerHtml = fs.readFileSync(new URL("../public/player.html", import.meta.url), "utf8");
const srv = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  const port = srv.address().port;
  if (req.url.startsWith("/player.html")) return res.end(playerHtml);
  if (req.url === "/app") {
    res.setHeader("content-security-policy", "require-trusted-types-for 'script'");
    return res.end(`<style>div,button{display:none!important}#v,#fill{display:block!important}</style><div id=v style="background:#234;color:#fff">video</div><video id=bare></video><button id=fill>fill</button><script>window.taps=0;document.addEventListener("click",()=>window.taps++);document.exitFullscreen=()=>Promise.reject(new Error("no"));document.getElementById("fill").onclick=()=>document.getElementById("v").requestFullscreen();</script>`);
  }
  res.end(`<p>page ${req.url}</p><a id=blank href="http://localhost:${port}/two" target=_blank>new</a><a id=off href="http://127.0.0.1:${port}/off">off</a><div id=v>v</div>`);
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const port = srv.address().port;
// YouTube is listed too, so the player-page rule (a regexFilter) is in the ruleset: an invalid rule disables the
// whole ruleset, and the checks below would then fail.
const player = `http://127.0.0.1:${port}/player.html`;
const SCREEN_PORT = 18788;
const guard = writeGuard(path.join(tmp, "guard"), [{ host: "localhost", kind: "recipe" }, { host: "youtube.com", kind: "video" }], player, false, ["apps.localhost"], `http://127.0.0.1:${SCREEN_PORT}`);
// The real screen service, with a stand-in viewer and sound output, so the guard's origin is checked for real.
let loud = 0.7;
let viewerOpen = true;
const volume = new VolumeService({ scope: "wall", target: { read: async () => loud, set: async (v) => { loud = v; return true; } } });
await volume.request(70);
const viewer = { status: () => ({ open: viewerOpen, host: viewerOpen ? "YouTube" : null }), closeShown: () => { viewerOpen = false; } };
const screenSrv = createScreenServer({}, { origin: "http://127.0.0.1:8787", port: SCREEN_PORT, viewer, volume, guardOrigin: guardOrigin(guard) });
await new Promise((r) => screenSrv.listen(SCREEN_PORT, "127.0.0.1", r));

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : "  (" + detail + ")"}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = await chromium.launchPersistentContext(path.join(tmp, "profile"), {
  channel: "chromium",
  headless: true,
  hasTouch: true,
  viewport: { width: 1920, height: 960 },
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
  check("full screen is refused", fs1 === "Full screen is off on Mantel", fs1);
  // An Apps page, strict like YouTube's (Trusted Types), whose own exitFullscreen is broken and which counts its taps.
  await page.goto(`http://apps.localhost:${port}/app`);
  check("an Apps page may go full screen", (await page.evaluate(() => document.fullscreenEnabled)) === true);
  await page.click("#fill");
  await wait(600);
  // The bar is in a closed shadow root, so it is found by what is on top at its place, and pressed there, as a finger
  // does. Its places at 1920 wide: Close, Exit full screen, + and -.
  const onTop = (x = 1770) => page.evaluate((x) => { const e = document.elementFromPoint(x, 60); return !!(e && e.popover === "manual"); }, x);
  const full = () => page.evaluate(() => !!document.fullscreenElement);
  const tap = async (x) => { await page.touchscreen.tap(x, 60); await wait(400); };
  const taps = () => page.evaluate(() => window.taps);
  const at = { close: 1730, exit: 1440, up: 1190, down: 970 };
  check("...with Mantel's bar on top, across the whole width", (await full()) && (await onTop()) && (await onTop(20)));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  const before = await taps();
  await tap(at.down);
  await tap(at.down);
  check("...− twice: 70 to 50, through the real screen service", Math.round(loud * 100) === 50, String(loud));
  await tap(at.up);
  check("...+ once: 60", Math.round(loud * 100) === 60, String(loud));
  check("...the page got none of those taps, and full screen stays", (await taps()) === before && (await full()));
  await wait(4300);
  check("...the bar goes after a few seconds", !(await onTop()));
  await tap(at.exit);
  check("...a touch brings it back, even where Exit is, without leaving", (await onTop()) && (await full()));
  await page.evaluate(() => { for (const e of document.querySelectorAll("[popover]")) e.click(); });
  await tap(at.exit);
  check("...Exit full screen leaves, and the bar goes", !(await onTop()) && !(await full()) && viewerOpen);
  await page.click("#fill");
  await wait(600);
  await tap(at.close);
  check("...Close leaves and closes the viewer", !(await full()) && !viewerOpen);
  viewerOpen = true;
  const denied = await page.evaluate((p) => fetch(`http://127.0.0.1:${p}/viewer/bar?do=close`, { method: "POST", mode: "no-cors" }).then(() => 0, () => 0), SCREEN_PORT);
  check("...a page itself can't ask the screen service", denied === 0 && viewerOpen);
  // A bare video element can't hold the exit, so it may not stay full screen.
  await page.evaluate(() => { document.getElementById("fill").onclick = () => document.getElementById("bare").requestFullscreen(); });
  await page.click("#fill");
  await wait(800);
  check("a bare video element, which can't hold the exit, does not stay full screen", (await page.evaluate(() => document.fullscreenElement === null)));
  await page.goto(`http://localhost:${port}/one`);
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
  // The viewer keeps its profile, and Chromium kept running the guard's old background script there: no volume in the
  // bar (on Mantel, 2026-12-24). One profile, the guard as it was before, then two versions of today's, there and back.
  const kept = path.join(tmp, "kept");
  const asks = async (write) => {
    fs.rmSync(kept, { recursive: true, force: true });
    write();
    const c = await chromium.launchPersistentContext(path.join(tmp, "kept-profile"), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${kept}`, `--load-extension=${kept}`] });
    try {
      await wait(1500);
      return await c.serviceWorkers()[0]?.evaluate(() => chrome.runtime.onMessage.hasListeners() + " " + chrome.runtime.getManifest().version);
    } finally { await c.close(); }
  };
  const today = (host) => () => writeGuard(kept, [{ host, kind: "recipe" }], player, false, ["apps.localhost"], `http://127.0.0.1:${SCREEN_PORT}`);
  const before1 = await asks(() => {
    writeGuard(kept, [], player);
    const m = JSON.parse(fs.readFileSync(path.join(kept, "manifest.json"), "utf8"));
    fs.rmSync(path.join(kept, m.background.service_worker));
    fs.writeFileSync(path.join(kept, "background.js"), "// the old guard: takes no questions from the bar\n");
    fs.writeFileSync(path.join(kept, "manifest.json"), JSON.stringify({ ...m, version: "1.0", background: { service_worker: "background.js" } }));
  });
  const one = await asks(today("localhost"));
  const two = await asks(today("example.org"));
  const back = await asks(today("localhost"));
  check("a profile that ran the old guard runs the new one, there and back", before1 === "false 1.0" && !!one?.startsWith("true ") && !!two?.startsWith("true ") && two !== one && back === one, [before1, one, two, back].join(" | "));
  // Add site on a meal (David, 2026-12-24): the guard is written again and the next window, in the same profile, opens it.
  const loads = async (sites) => {
    writeGuard(kept, sites, player, false, [], `http://127.0.0.1:${SCREEN_PORT}`);
    const c = await chromium.launchPersistentContext(path.join(tmp, "added-profile"), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${kept}`, `--load-extension=${kept}`] });
    try {
      await wait(1500);
      const p = c.pages()[0] ?? (await c.newPage());
      await p.goto(`http://localhost:${port}/added`).catch(() => undefined);
      await wait(500);
      return (await p.content()).includes("page /added");
    } finally { await c.close(); }
  };
  const listed = [{ host: "example.org", kind: "recipe" }];
  const blocked = await loads(listed);
  const added = await loads([...listed, { host: "localhost", kind: "recipe" }]);
  check("a site added since the last window opens in the next one", !blocked && added, `before ${blocked}, after ${added}`);
} finally {
  await ctx.close();
  srv.close();
  screenSrv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed === 0 ? "viewer-guard-chrome: all checks hold" : `viewer-guard-chrome: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
