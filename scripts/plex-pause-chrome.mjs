// Checks in Chromium that the viewer guard breaks Plex Web's own pause/play loop (seen at the wall 2026-12-13) and
// still lets a real tap pause the video. Pages are faked with route(); nothing is fetched from Plex. The video plays
// a canvas stream, so no media file is needed.
// Run: npm run build && node scripts/plex-pause-chrome.mjs   (needs Playwright with its Chromium)
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("plex-pause-chrome: needs playwright");
  process.exit(2);
}
import { GUARD_PAGE_LIMITS } from "../dist/viewer-guard.js";

// A page that loops like Plex did: pause then play every 50 ms, from its own code. A tap on the video asks for a
// real pause and stops the loop.
const page_ = `<!doctype html><body style="margin:0"><canvas id=c width=64 height=36 hidden></canvas>
<video id=v muted style="width:400px;height:300px"></video><script>
const c = document.getElementById("c"), g = c.getContext("2d"), v = document.getElementById("v");
setInterval(() => { g.fillStyle = "#" + Math.floor(Math.random() * 4095).toString(16).padStart(3, "0"); g.fillRect(0, 0, 64, 36); }, 30);
v.srcObject = c.captureStream(30);
window.pauses = 0; v.addEventListener("pause", () => window.pauses++);
window.loop = setInterval(() => { v.pause(); v.play().catch(() => {}); }, 50);
v.addEventListener("pointerdown", () => { clearInterval(window.loop); v.pause(); });
v.play().catch(() => {});
</script></body>`;

let failed = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name} ${ok ? "" : extra}`); if (!ok) failed++; };

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
for (const [url, plex] of [["https://app.plex.tv/desktop/", true], ["http://192.168.1.50:32400/web/index.html", true], ["https://www.example.com/", false]]) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(GUARD_PAGE_LIMITS);
  await ctx.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: page_ }));
  const page = await ctx.newPage();
  await page.goto(url);
  await page.waitForTimeout(2000);
  const pauses = await page.evaluate(() => window.pauses);
  if (plex) check(`${url}: the page's own pause loop is cut to a few pauses`, pauses <= 4, `pauses=${pauses}`);
  else check(`${url}: another site is left alone`, pauses >= 20, `pauses=${pauses}`);
  const playing = await page.evaluate(() => !document.getElementById("v").paused);
  if (plex) check(`${url}: the video keeps playing through the loop`, playing, "paused");
  await page.click("#v");
  await page.waitForTimeout(100);
  const pausedByTap = await page.evaluate(() => document.getElementById("v").paused);
  check(`${url}: a real tap still pauses the video`, pausedByTap, "still playing");
  await ctx.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
