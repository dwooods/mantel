#!/usr/bin/env node
// The house guide on Mantel (David, 2026-12-26). Runs the demo wall (made-up household) and the real page in Chrome, at
// 1920x1080 and 1080x1920, at Small, Medium and Large, and checks:
//   - a sitter here: one line on Week and Month, at least 48 px tall, nothing past its edge, and every item of today and
//     every one good to know either shown or counted; no day's list runs over its tile because of it. Nobody here: no
//     line, no room taken; a guest: a button for the code, with no way into the guide;
//   - the tile is on Apps, Timer still last; it opens the guide, which fits, never scrolls, and shows every row once
//     across its pages, today's calendar events among them; every button is at least 48 px;
//   - a row opens its instructions, whole; Back and Escape return to the list; Close closes;
//   - Guest Wi-Fi shows its code, and nothing the page is sent holds the password.
// Each is done with the demo's guide and with the longest one the phone accepts. Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs Chrome and a build):
//   npm run build && npm i --no-save puppeteer-core && node scripts/guide-wiring.mjs [shot-folder]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("guide-wiring: needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome (CHROME=..., default /usr/bin/google-chrome)");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startDemoWall, clockOffset } = await import(path.join(repo, "dist/demo/wall.js"));
const PORT = 8740 + Math.floor(Math.random() * 9);
const SHOTS = process.argv[2] || null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };

const demo = await startDemoWall({ port: PORT, here: ["housesitter"], offsetMs: clockOffset({ DEMO_TIME: "12:10" }), photoSize: { w: 480, h: 270 } });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox", "--no-proxy-server"] });
const errors = [];

// The longest guide the phone accepts: twenty items, each at its limits.
const LONG_TEXT = Array.from({ length: 12 }, (_v, i) => `${i + 1}. Wipe every paw dry by the door first.`).join("\n").slice(0, 500);
const long = {
  state: "ok", babysitter: "2099-01-01T06:00", housesitter: { from: "2020-01-01", to: "2099-01-01" }, guest: true, wifi: true,
  items: Array.from({ length: 20 }, (_v, i) => ({ id: `0e0000${String(i).padStart(2, "0")}-aaaa-4bbb-8ccc-dddddddddddd`, who: ["babysitter", "housesitter"], title: `Give both dogs their dinner, number ${i + 1}`.padEnd(40, "!"), icon: "dog", text: LONG_TEXT, when: i < 14 ? "daily" : i < 17 ? "any" : "weekly", ...(i < 14 ? { time: `${String(6 + i).padStart(2, "0")}:15` } : i < 17 ? {} : { days: [0, 1, 2, 3, 4, 5, 6] }) })),
};

/** Text size, as Settings saves it. */
async function setSize(textSize) {
  const p = await browser.newPage();
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "load" });
  await p.evaluate((t) => fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ textSize: t }) }).then((r) => r.text()), textSize);
  await p.close();
}

async function open(width, height, guide) {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport({ width, height });
  p.on("pageerror", (e) => errors.push(e.message));
  p.sent = [];
  p.on("response", async (r) => { if (r.url().includes("/api/guide")) p.sent.push(await r.text().catch(() => "")); });
  if (guide) {
    await p.setRequestInterception(true);
    p.on("request", (r) => (new URL(r.url()).pathname === "/api/guide" ? r.respond({ status: 200, contentType: "application/json", body: JSON.stringify(guide) }) : r.continue()));
  }
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "load" });
  await wait(1200);
  await p.keyboard.press("Shift"); // a key wakes the panel
  await wait(900);
  return p;
}
const tap = async (p, sel, ms = 250) => { await p.click(sel); await wait(ms); };

/** Month's own border puts it 2 px over its box, with the line or without (checked at the end). */
const MONTH_EDGE = 2;
const band = (p) => p.evaluate((edge) => {
  const b = document.querySelector("#pguide .guide-band");
  if (!b) return null;
  const r = document.querySelector("#pguide .guide-bar").getBoundingClientRect();
  const box = b.querySelector(".gb-items");
  const more = b.querySelector(".gb-more");
  const view = document.getElementById("pview");
  return {
    h: r.height, wide: r.right > innerWidth + 1 || box.scrollWidth > box.clientWidth + 1,
    shown: b.querySelectorAll(".gb-item").length, more: more.hidden ? 0 : Number(/\d+/.exec(more.textContent)[0]),
    over: [view, ...view.querySelectorAll(".day, .mday")].filter((d) => d.scrollHeight > d.clientHeight + edge).map((d) => `${d.className || d.id} ${d.scrollHeight - d.clientHeight}`),
  };
}, MONTH_EDGE);
const sheet = (p) => p.evaluate(() => {
  const s = document.querySelector("#sheet .sheet");
  if (!s || document.getElementById("sheet").hidden) return null;
  const r = s.getBoundingClientRect();
  return {
    fits: s.scrollHeight <= s.clientHeight + 1 && s.scrollWidth <= s.clientWidth + 1 && r.top >= 0 && r.bottom <= innerHeight,
    small: [...s.querySelectorAll("button")].filter((b) => { const q = b.getBoundingClientRect(); return q.height < 48 || q.width < 48; }).map((b) => b.textContent),
    rows: [...s.querySelectorAll(".day-row .ev-title")].map((e) => e.textContent),
    heads: [...s.querySelectorAll("li h3")].map((e) => e.textContent),
    title: s.querySelector("h2").textContent, text: s.textContent, qr: !!s.querySelector(".phone-qr svg"),
    next: !!s.querySelector('[data-guide-page="1"]:not([disabled])'),
  };
});

try {
  const one = async (w, h, size, guide) => {
    const at = `${w}x${h} ${size}${guide ? ", longest" : ""}`;
    const name = `${w}-${size}${guide ? "-long" : ""}`;
    const p = await open(w, h, guide);
    const today = guide ? 20 : 6;
    for (const view of ["week", "month"]) {
      await tap(p, `[data-cal-view="${view}"]`, 500);
      const b = await band(p);
      check(b && b.h >= 48 && b.h < 110 && !b.wide, `${at}: ${view}'s line is one row, tall enough, inside the screen ${JSON.stringify(b)}`);
      check(b && b.shown > 0 && b.shown + b.more === today, `${at}: ${view}'s line shows or counts all ${today}`);
      check(b && !b.over.length, `${at}: ${view}'s days still fit ${b && b.over.join(", ")}`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}-${view}.png`) });
    }
    await tap(p, "[data-cal-view=week]");
    await tap(p, "#pguide .guide-band");
    let s = await sheet(p);
    const title = guide ? "House guide" : "House-sitter";
    check(s && s.title === title, `${at}: the line opens the guide`);
    const rows = [], heads = [];
    for (let page = 1; ; page++) {
      s = await sheet(p);
      check(s.fits && !s.small.length, `${at}: page ${page} fits, buttons 48 px ${s.small.join(", ")}`);
      rows.push(...s.rows); heads.push(...s.heads);
      if (SHOTS && page < 3) await p.screenshot({ path: path.join(SHOTS, `${name}-guide${page}.png`) });
      if (!s.next || page > 40) break;
      await tap(p, '[data-guide-page="1"]', 120);
    }
    const want = guide ? guide.items.map((i) => i.title) : ["Feed the dog", "Dinner for the dog", "Trash out", "Package coming", "Water the plants", "Who to call", "Spare key"];
    check(want.every((t) => rows.filter((r) => r === t).length === 1), `${at}: every item once across the pages`);
    check(rows.length > want.length, `${at}: today's events are among them`);
    check(heads.join() === (guide ? "Today,Good to know" : "Today,Other days,Good to know"), `${at}: the parts in order (${heads.join()})`);
    if (!guide) check(!rows.includes("Bedtime"), `${at}: the babysitter's bedtime is not among them`);
    await tap(p, "[data-guide-row]");
    s = await sheet(p);
    check(s.fits && !s.small.length && s.title !== title, `${at}: the instructions fit`);
    if (guide) check(s.text.includes(LONG_TEXT), `${at}: the instructions are whole`);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}-item.png`) });
    await tap(p, "[data-guide=back]");
    check((await sheet(p)).title === title, `${at}: Back is the list`);
    await tap(p, "[data-guide=wifi]", 500);
    s = await sheet(p);
    check(s.qr && s.fits && !s.small.length && s.text.includes("Example Guest"), `${at}: Guest Wi-Fi shows its code`);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}-wifi.png`) });
    check(p.sent.length > 0 && !p.sent.join().includes("not-a-real-one"), `${at}: the password never reaches the page as text`);
    await p.keyboard.press("Escape"); await wait(100);
    check((await sheet(p)).title === title, `${at}: Escape goes back`);
    await tap(p, "[data-guide=close]");
    check((await sheet(p)) === null, `${at}: Close closes`);
    await tap(p, '#rail button[data-view="apps"]', 500);
    check((await band(p)) === null, `${at}: the line is on Calendar only`);
    const tiles = await p.$$eval(".app-name", (n) => n.map((x) => x.textContent));
    check(tiles.at(-1) === "Timer" && tiles.at(-2) === "House guide", `${at}: the tile, before Timer`);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}-apps.png`) });
    await tap(p, ".app-guide");
    check((await sheet(p)).title === title, `${at}: the tile opens the guide`);
    await p.browserContext().close();
  };
  // The size is one setting for the whole demo, so the four at one size run together.
  for (const size of ["small", "medium", "large"]) {
    await setSize(size);
    await Promise.all([[1920, 1080], [1080, 1920]].flatMap(([w, h]) => [one(w, h, size, null), one(w, h, size, long)]));
  }
  const off = await open(1920, 1080, { ...long, babysitter: null, housesitter: null, guest: false });
  check((await band(off)) === null && (await off.$eval("#pguide", (e) => e.getBoundingClientRect().height)) === 0, "nobody here: no line and no room taken");
  const bare = await open(1920, 1080, { state: "ok", babysitter: "2099-01-01T06:00", housesitter: null, guest: true, wifi: false, items: [] });
  await tap(off, '[data-cal-view="month"]', 500);
  const plain = await off.$eval("#pview", (v) => v.scrollHeight - v.clientHeight);
  check(plain <= MONTH_EDGE, `Month alone is ${plain} px over (its border), as with the line`);
  check((await bare.$eval("#pguide", (e) => e.textContent)).includes("Nothing to do today"), "a sitter with nothing for today is told so");
  await tap(bare, "#pguide .guide-band");
  const s = await sheet(bare);
  check(s.text.includes("Nothing added yet") && !s.text.includes("Guest Wi-Fi"), "an empty guide says where to add, and offers no Wi-Fi that isn't set");
  if (SHOTS) await bare.screenshot({ path: path.join(SHOTS, "empty.png") });
  await setSize("large");
  const guest = await open(1080, 1920, { ...long, babysitter: null, housesitter: null });
  if (SHOTS) await guest.screenshot({ path: path.join(SHOTS, "guest-week.png") });
  await tap(guest, "#pguide .guide-guest", 500);
  const code = await sheet(guest);
  check(code.qr && code.fits && !(await guest.$("[data-guide=back]")), "a guest gets the code, and no way into the guide");
  await guest.keyboard.press("Escape"); await wait(100);
  check((await sheet(guest)) === null, "Escape closes a guest's code");
  check(errors.length === 0, `no page errors ${errors.join("; ")}`);
} finally {
  await browser.close();
  await demo.close();
}
console.log(failures.length === 0 ? "guide-wiring: all checks hold" : `guide-wiring: ${failures.length} failed`);
process.exit(failures.length === 0 ? 0 : 1);
