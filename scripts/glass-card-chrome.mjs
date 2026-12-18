// Checks in Chrome that the screensaver's glass corner card stays readable over every photo (David, 2026-12-18:
// light glass with dark text over bright photos, dark glass with white text over dark ones, like Mac glass).
// It shows each demo photo, screenshots the card, and measures the backdrop between the lines against the text
// colour: the contrast must be at least 4.5:1 on every photo, and both tones must be used across the set.
// Run: npm run demo:wall   (in another terminal)   then   node scripts/glass-card-chrome.mjs
// Needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome at CHROME or /usr/bin/google-chrome.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let puppeteer;
try {
  puppeteer = require("puppeteer-core");
} catch {
  console.error("glass-card-chrome: needs puppeteer-core (npm i --no-save puppeteer-core)");
  process.exit(2);
}
const BASE = process.env.WALL || "http://127.0.0.1:8787";
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || "/usr/bin/google-chrome",
  args: ["--no-sandbox"],
  defaultViewport: { width: 1920, height: 1080 },
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function lum([r, g, b]) {
  const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
let failed = 0;
const tones = new Set();
try {
  const page = await browser.newPage();
  await page.goto(BASE + "/", { waitUntil: "load" });
  await wait(4000);
  const items = await page.evaluate(async () => (await (await fetch("/api/media")).json()).items.filter((i) => i.type === "image").map((i) => i.id));
  if (items.length === 0) throw new Error("no photos: is the demo wall running?");
  for (const id of items) {
    // A photo touched on Photos (data-photo), then the idle screensaver's extras back on so the card shows.
    await page.evaluate((photo) => {
      const el = document.createElement("button");
      el.dataset.photo = photo;
      document.getElementById("panel").appendChild(el);
      el.click();
      el.remove();
    }, id);
    await wait(3000);
    await page.evaluate(() => {
      document.body.classList.remove("clean-show");
      const el = document.getElementById("history");
      el.style.color = "transparent"; // measure the glass itself, not the letters
      el.style.textShadow = "none";
    });
    await wait(1800);
    const info = await page.evaluate(() => {
      const el = document.getElementById("history");
      const r = el.getBoundingClientRect();
      return { light: document.body.classList.contains("glass-light"), x: r.left, y: r.top, w: r.width, h: r.height };
    });
    const shot = await page.screenshot({ clip: { x: info.x + 12, y: info.y + 12, width: info.w - 24, height: info.h - 24 }, encoding: "binary" });
    await page.evaluate(() => { const el = document.getElementById("history"); el.style.color = ""; el.style.textShadow = ""; });
    const L = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = "data:image/png;base64," + b64;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      const cx = c.getContext("2d");
      cx.drawImage(img, 0, 0);
      return Array.from(cx.getImageData(0, 0, c.width, c.height).data);
    }, Buffer.from(shot).toString("base64"));
    const lums = [];
    for (let i = 0; i < L.length; i += 16) lums.push(lum([L[i], L[i + 1], L[i + 2]]));
    lums.sort((a, b) => a - b);
    // Worst 5% of the backdrop: its brightest part under white text, its darkest part under dark text.
    const ratio = info.light
      ? (lums[Math.floor(lums.length * 0.05)] + 0.05) / (lum([21, 23, 31]) + 0.05)
      : 1.05 / (lums[Math.floor(lums.length * 0.95)] + 0.05);
    tones.add(info.light ? "light" : "dark");
    const ok = ratio >= 4.5;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${id} ${info.light ? "light" : "dark "} glass, text contrast ${ratio.toFixed(1)}:1`);
  }
  if (tones.size < 2) { failed++; console.log(`FAIL only ${[...tones].join("")} glass was used across ${items.length} photos`); }
} finally {
  await browser.close();
}
console.log(failed ? `glass-card-chrome: ${failed} failed` : "glass-card-chrome: all passed");
process.exit(failed ? 1 : 0);
