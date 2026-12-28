#!/usr/bin/env node
// The house guide on Mantel (David, 2026-12-27). Runs the demo wall (made-up household) and the real page in Chrome, at
// 1920x1080 and 1080x1920, at Small, Medium and Large, and checks:
//   - a sitter here: one line on Week and Month, at least 48 px tall, nothing past its edge, and every task of today either
//     shown or counted; no day's list runs over its tile because of it. Nobody here: no line, no room taken; a guest: a
//     button for the code, with no way into the guide;
//   - the tile is on Apps, Timer still last; it opens the guide, which fits; a half too long for it scrolls by itself under
//     a bar that shows, to its last line, by a finger on the words or on the bar, and stays put through a tick; a half that
//     fits has no bar; nothing is wider than its half; every button is at least 48 px;
//   - headings are bigger than the words, bold is bold; a link opens its site in the viewer once that site is on the list,
//     and Add site asks first;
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
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox", "--no-proxy-server"], ignoreDefaultArgs: ["--hide-scrollbars"] });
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
  const halves = [...s.querySelectorAll(".guide-half")].map((h) => {
    const q = h.getBoundingClientRect(), end = [...h.querySelectorAll("li, p, h3, h4, .guide-join")].reduce((m, e) => Math.max(m, e.getBoundingClientRect().bottom), 0);
    return { x: q.right - 8, top: q.top, bottom: q.bottom, mid: (q.left + q.right) / 2, more: h.scrollHeight - h.clientHeight, at: h.scrollTop, bar: h.offsetWidth - h.clientWidth, wide: h.scrollWidth - h.clientWidth, end, inside: q.top >= r.top && q.bottom <= r.bottom + 1 };
  });
  const side = (e) => `${e.getBoundingClientRect().left < r.left + r.width / 2 - 5 ? "left" : "right"} ${e.textContent}`;
  return {
    fits: s.scrollHeight <= s.clientHeight + 1 && s.scrollWidth <= s.clientWidth + 1 && r.top >= 0 && r.bottom <= innerHeight && halves.every((h) => h.inside && h.wide <= 0), halves,
    small: [...s.querySelectorAll("button")].filter((b) => { const q = b.getBoundingClientRect(); return q.height < 48 || q.width < 48; }).map((b) => b.textContent),
    rows: [...s.querySelectorAll(".guide-list .ev-title")].map((e) => e.textContent), heads: [...s.querySelectorAll("h3")].map(side),
    title: s.querySelector("h2").textContent, text: s.textContent, qr: !!s.querySelector(".phone-qr svg"),
    code: [...s.querySelectorAll(".guide-qr svg")].some((e) => { const q = e.getBoundingClientRect(), h = e.closest(".guide-half").getBoundingClientRect(); return q.width >= 140 && q.top >= h.top && q.bottom <= h.bottom; }),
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
    s = await sheet(p);
    check(s.fits && !s.small.length, `${at}: fits, nothing wider than its half, buttons 48 px ${s.small.join(", ")} ${JSON.stringify(s.halves)}`);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}-guide.png`) });
    check(s.halves.length === 2 && s.halves.every((h) => (h.more > 1 ? h.bar >= 14 : h.bar === 0)), `${at}: a bar shows on a half with more, and only there`);
    const want = guide ? guide.tasks.map((t) => t.title) : ["Feed the dog", "Dinner for the dog", "Black bin to the curb", "Bring in the big package", "Water the plants", "Last walk"];
    check(want.every((t) => s.rows.includes(t)) && s.rows.length > want.length, `${at}: every task is there, among today's events`);
    check([...s.heads].sort().join() === "left Contacts,left Instructions,right Guest Wi-Fi,right Other days,right Today", `${at}: contacts and instructions left, Wi-Fi and tasks right (${s.heads.join()})`);
    check(s.code && s.text.includes("Example Guest") && !(await p.$("[data-guide=wifi]")), `${at}: the Wi-Fi code is on the page, whole, with nothing to tap`);
    if (!guide) {
      const fonts = await p.evaluate(() => ["h3", "h4", ".guide-text", ".guide-text b"].map((q) => { const c = getComputedStyle(document.querySelector(`.guide-half ${q}`)); return [parseFloat(c.fontSize), Number(c.fontWeight)]; }));
      check(fonts[0][0] > fonts[1][0] && fonts[1][0] > fonts[2][0] * 1.1 && fonts[3][1] >= 700 && fonts[2][1] < 600, `${at}: headings are bigger than the words, and bold is bold ${JSON.stringify(fonts)}`);
      check(s.text.includes("www.example.com/book-a-visit") && !s.text.includes("**") && !s.text.includes("# "), `${at}: where no site can be added a link shows as its address, and no marks show`);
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
      const cdp = await p.createCDPSession();
      const swipe = async (x, from, to) => {
        const touch = (type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
        await touch("touchStart", from);
        for (let i = 1; i <= 10; i++) { await touch("touchMove", from + ((to - from) * i) / 10); await wait(16); }
        await touch("touchEnd");
        // A swipe glides on; look once it has stopped.
        for (let last = -1, now = 0; last !== now; last = now, now = await p.$$eval(".guide-half", (n) => n.reduce((t, h) => t + h.scrollTop, 0))) await wait(250);
        return sheet(p);
      };
      const { x, mid, top, bottom, more } = s.halves[0];
      let t = await swipe(mid, bottom - 60, top + 60);
      check(t.halves[0].at > 100 && t.halves[1].at === 0, `${at}: a swipe on the words scrolls that half alone (${t.halves.map((h) => Math.round(h.at)).join()})`);
      const before = t.halves[0].at;
      // From the middle of the bar's thumb, back up to the top.
      const h = bottom - top;
      t = await swipe(x, top + (h * (before + h / 2)) / (more + h), top + 5);
      check(t.halves[0].at < before - 100, `${at}: so does a finger on the bar (${Math.round(before)} to ${Math.round(t.halves[0].at)})`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}-scrolled.png`) });
      t = await swipe(mid, bottom - 60, top + 60);
      const stay = t.halves[0].at;
      await tap(p, "[data-guide-tick]", 500);
      s = await sheet(p);
      check(stay > 0 && Math.abs(s.halves[0].at - stay) < 1, `${at}: a tick leaves the words where they were (${stay} ${s.halves[0].at})`);
      await p.$$eval(".guide-half", (hs) => hs.forEach((h) => { h.scrollTop = 1e6; }));
      await wait(100);
      const ends = await sheet(p);
      check(ends.halves.every((h) => h.end <= h.bottom + 1 && h.end > h.top), `${at}: each half scrolls to its last line ${JSON.stringify(ends.halves)}`);
      check((await p.$eval("[data-guide-tick]", (b) => b.getAttribute("aria-checked"))) === "false" && s.text.includes("That didn't save") && s.fits, `${at}: a tick that didn't save says so and goes back`);
    }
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
  // Links, with the Pi's list and its viewer stood in for: one site listed, one not until Add it is tapped.
  await setSize("medium");
  const linkPage = await (await browser.createBrowserContext()).newPage();
  await linkPage.setViewport({ width: 1920, height: 1080 });
  linkPage.on("pageerror", (e) => errors.push(e.message));
  const sites = [{ host: "docs.google.com", kind: "doc" }], opened = [], added = [];
  const linked = { ...long, tasks: [], contacts: "Vet www.example.com/book", notes: "House rules: https://docs.google.com/document/d/your_document_id/edit" };
  const json = (r, body) => r.respond({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(body) });
  await linkPage.setRequestInterception(true);
  linkPage.on("request", (r) => {
    const { pathname } = new URL(r.url());
    if (pathname === "/api/guide") return json(r, linked);
    if (pathname === "/api/links") return json(r, { sites, canAdd: true });
    if (pathname === "/api/links/add") {
      added.push(JSON.parse(r.postData()).host);
      sites.push({ host: added.at(-1), kind: "recipe" });
      return json(r, { ok: true });
    }
    if (pathname === "/viewer/open") {
      opened.push(JSON.parse(r.postData()).url);
      return json(r, { ok: true });
    }
    return r.continue();
  });
  await linkPage.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "load" });
  await wait(1200);
  await linkPage.keyboard.press("Shift");
  await wait(900);
  await tap(linkPage, "#pguide .guide-band", 500);
  check((await sheet(linkPage)).text.includes("Can't open example.com yet"), "a site that isn't listed can't be opened");
  await tap(linkPage, "[data-guide=site]");
  check((await sheet(linkPage)).title === "Add example.com?" && !added.length, "Add site asks first");
  await tap(linkPage, "[data-guide=back]");
  check((await sheet(linkPage)).title === "House instructions and contacts" && !added.length, "Back leaves it");
  await tap(linkPage, "[data-guide=site]");
  await tap(linkPage, "[data-guide=site-add]", 500);
  check(added.join() === "example.com" && (await linkPage.$$("[data-guide-link]")).length === 2, "Add it lists the site, and its link is a button at once");
  if (SHOTS) await linkPage.screenshot({ path: path.join(SHOTS, "links.png") });
  await tap(linkPage, "[data-guide-field=notes]", 500);
  check(opened.join() === "https://docs.google.com/document/d/your_document_id/edit", `a tap opens the Google Doc in the viewer (${opened.join()})`);
  check(errors.length === 0, `no page errors ${errors.join("; ")}`);
} finally {
  await browser.close();
  await demo.close();
}
console.log(failures.length === 0 ? "guide-wiring: all checks hold" : `guide-wiring: ${failures.length} failed`);
process.exit(failures.length === 0 ? 0 : 1);
