#!/usr/bin/env node
// The house guide on Mantel (David, 2026-12-27). Runs the demo wall (made-up household) and the real page in Chrome, at
// 1920x1080 and 1080x1920, at Small, Medium and Large, and checks:
//   - a sitter here: one line on Week and Month, at least 48 px tall, nothing past its edge, and every task of today either
//     shown or counted; no day's list runs over its tile because of it. Nobody here: no line, no room taken; a guest: a
//     button for the code, with no way into the guide;
//   - the tile is on Apps, Timer still last; it opens the guide, which fits, never scrolls, and shows every row and every
//     word whole across its pages, tasks in view on each; every button is at least 48 px;
//   - a tap ticks a task off, on the page and in the line, and a second tap takes it back; one that didn't save says so and
//     goes back;
//   - the guest Wi-Fi code is on the page, whole and at least 140 px, Escape closes, and nothing the page is sent holds the password.
// Each is done with the demo's guide and with a very long one. Exit 0 only if every check holds.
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

// A guide far longer than a real one: forty tasks at their limit, and a long page in each box.
const LONG_NOTES = Array.from({ length: 60 }, (_v, i) => `Note ${i + 1}. Wipe every paw dry by the door first, then hang the towel on the hook to the left of the washing machine so it dries before the next walk.`).join("\n");
const ids = Array.from({ length: 40 }, (_v, i) => `0e0000${String(i).padStart(2, "0")}-aaaa-4bbb-8ccc-dddddddddddd`);
const long = {
  state: "ok", babysitter: "2099-01-01T06:00", housesitter: { from: "2020-01-01", to: "2099-01-01" }, guest: true, wifi: true,
  contacts: Array.from({ length: 12 }, (_v, i) => `Contact ${i + 1}: (217) 555-01${String(i).padStart(2, "0")}`).join("\n"), notes: LONG_NOTES, day: "", done: [],
  tasks: ids.map((id, i) => ({ id, title: `Give both dogs their dinner in the garage, number ${i + 1}`.padEnd(80, "!"), when: i < 20 ? "daily" : "once", ...(i < 20 ? { time: `${String(4 + i).padStart(2, "0")}:15` } : { date: "2099-01-01" }) })),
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
  // A box counts as shown when all of it is inside the page; one partly inside is cut.
  const boxOf = (e) => { const k = e.closest(".guide-clip"); return k && k.getBoundingClientRect(); };
  const where = (q, c) => (!c || q.right < c.left + 1 || q.left > c.right - 1 ? "off" : q.left >= c.left - 1 && q.right <= c.right + 1 && q.top >= c.top - 1 && q.bottom <= c.bottom + 1 ? "in" : "cut");
  const rows = [], cut = [];
  for (const li of s.querySelectorAll(".guide-list li, h3")) { const w = where(li.getBoundingClientRect(), boxOf(li)); if (w === "in") rows.push(li); else if (w === "cut") cut.push(li.textContent); }
  // Every line of the text, as the browser laid it out.
  const lines = []; let all = 0;
  for (const t of s.querySelectorAll(".guide-text")) {
    const range = document.createRange();
    range.selectNodeContents(t);
    for (const q of range.getClientRects()) { if (q.width < 10) continue; /* a space hanging past the end of a line */ all++; const w = where(q, boxOf(t)); if (w === "in") lines.push(all); else if (w === "cut") cut.push(`text at ${Math.round(q.left)},${Math.round(q.top)}`); }
  }
  return {
    fits: s.scrollHeight <= s.clientHeight + 1 && s.scrollWidth <= s.clientWidth + 1 && r.top >= 0 && r.bottom <= innerHeight, cut,
    small: [...s.querySelectorAll("button")].filter((b) => { const q = b.getBoundingClientRect(); return q.height < 48 || q.width < 48; }).map((b) => b.textContent),
    rows: rows.filter((e) => e.tagName === "LI").map((e) => e.querySelector(".ev-title").textContent), heads: rows.filter((e) => e.tagName === "H3").map((e) => `${e.getBoundingClientRect().left < r.left + r.width / 2 - 5 ? "left" : "right"} ${e.textContent}`), lines, all,
    title: s.querySelector("h2").textContent, text: s.textContent, qr: !!s.querySelector(".phone-qr svg"),
    code: [...s.querySelectorAll(".guide-qr svg")].some((e) => { const q = e.getBoundingClientRect(); return where(q, boxOf(e)) === "in" && q.width >= 140; }),
    next: !!s.querySelector('[data-guide-page="1"]:not([disabled])'),
  };
});

try {
  const one = async (w, h, size, guide) => {
    const at = `${w}x${h} ${size}${guide ? ", longest" : ""}`;
    const name = `${w}-${size}${guide ? "-long" : ""}`;
    const p = await open(w, h, guide);
    const today = guide ? 20 : 5;
    for (const view of ["week", "month"]) {
      await tap(p, `[data-cal-view="${view}"]`, 500);
      const b = await band(p);
      check(b && b.h >= 48 && b.h < 110 && !b.wide, `${at}: ${view}'s line is one row, tall enough, inside the screen ${JSON.stringify(b)}`);
      check(b && b.shown > 0 && b.shown + b.more === today, `${at}: ${view}'s line shows or counts all ${today}`);
      check(b && !b.over.length, `${at}: ${view}'s days still fit ${b && b.over.join(", ")}`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}-${view}.png`) });
    }
    await tap(p, "[data-cal-view=week]");
    await tap(p, "#pguide .guide-band", 600);
    let s = await sheet(p);
    const title = "House instructions and contacts";
    check(s && s.title === title, `${at}: the line opens the guide`);
    const rows = [], heads = new Set(), lines = new Set();
    let all = 0, pages = 1, codes = 0, right = true;
    for (; ; pages++) {
      s = await sheet(p);
      check(s.fits && !s.small.length && !s.cut.length, `${at}: page ${pages} fits, nothing cut, buttons 48 px ${[...s.small, ...s.cut].slice(0, 3).join(", ")}`);
      rows.push(...s.rows); s.heads.forEach((x) => heads.add(x)); s.lines.forEach((x) => lines.add(x)); right = s.rows.length > 0 && right; all = s.all; codes += s.code ? 1 : 0;
      if (SHOTS && pages < 3) await p.screenshot({ path: path.join(SHOTS, `${name}-guide${pages}.png`) });
      if (!s.next || pages > 40) break;
      await tap(p, '[data-guide-page="1"]', 120);
    }
    const want = guide ? guide.tasks.map((t) => t.title) : ["Feed the dog", "Dinner for the dog", "Black bin to the curb", "Bring in the big package", "Water the plants", "Last walk"];
    check(want.every((t) => rows.includes(t)), `${at}: every task shows across the ${pages} pages`);
    check(all > 0 && lines.size === all, `${at}: every line of the text shows (${lines.size} of ${all})`);
    check(rows.length > want.length, `${at}: today's events are among them`);
    check([...heads].sort().join() === "left Contacts,left Instructions,right Guest Wi-Fi,right Other days,right Today", `${at}: contacts and instructions left, Wi-Fi and tasks right (${[...heads].join()})`);
    check(right, `${at}: tasks are in view on every page`);
    if (!guide) {
      check(pages === 1, `${at}: a real guide is one page`);
      const box = '[data-guide-tick^="0d000002"]';
      const ticked = () => p.$eval(box, (b) => b.getAttribute("aria-checked"));
      const inLine = () => p.$$eval("#pguide .gb-item", (n) => n.some((x) => x.textContent.includes("\u2713") && x.textContent.includes("Dinner")));
      const before = await ticked();
      await tap(p, box, 400);
      check(before === "false" && (await ticked()) === "true", `${at}: a tap ticks a task off`);
      if (size === "small" && w > h) check(await inLine(), `${at}: and in the line`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}-ticked.png`) });
      await tap(p, box, 400);
      check((await ticked()) === "false" && !(await inLine()), `${at}: a second tap takes it back`);
    } else {
      // The long guide is only this page's: the demo has no such task, so the tick is refused as it would be offline.
      while (await p.$('[data-guide-page="-1"]:not([disabled])')) await tap(p, '[data-guide-page="-1"]', 60);
      await tap(p, "[data-guide-tick]", 500);
      s = await sheet(p);
      check((await p.$eval("[data-guide-tick]", (b) => b.getAttribute("aria-checked"))) === "false" && s.text.includes("That didn't save") && s.fits && !s.cut.length, `${at}: a tick that didn't save says so and goes back`);
    }
    check(codes > 0 && s.text.includes("Example Guest") && !(await p.$("[data-guide=wifi]")), `${at}: the Wi-Fi code is on the page, whole, with nothing to tap (${codes})`);
    check(p.sent.length > 0 && !p.sent.join().includes("not-a-real-one"), `${at}: the password never reaches the page as text`);
    await p.keyboard.press("Escape"); await wait(100);
    check((await sheet(p)) === null, `${at}: Escape closes`);
    await tap(p, "#pguide .guide-band");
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
  const bare = await open(1920, 1080, { state: "ok", babysitter: "2099-01-01T06:00", housesitter: null, guest: true, wifi: false, contacts: "", notes: "", tasks: [], day: "", done: [] });
  await tap(off, '[data-cal-view="month"]', 500);
  const plain = await off.$eval("#pview", (v) => v.scrollHeight - v.clientHeight);
  check(plain <= MONTH_EDGE, `Month alone is ${plain} px over (its border), as with the line`);
  check((await bare.$eval("#pguide", (e) => e.textContent)).startsWith("House instructions and contacts"), "a sitter with nothing for today still sees where to look");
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
