#!/usr/bin/env node
// Can a meal's instructions be changed on the kitchen screen (David, 2026-12-24)? Starts the demo wall (made-up household)
// and drives the real page in Chrome, with /api/meals/* answered by a small fake that records what the Pi would get.
// jsdom can't show this: a tap puts the cursor where the finger was, and long text scrolls in its own box.
//   1. Edit has an Instructions field with the first line; it opens the whole text with the cursor at the end;
//   2. a tap on a line moves the cursor there, and Remove line takes out that line only;
//   3. letters, symbols, Return, the arrows and delete work at the cursor, on the screen's keys and a real keyboard;
//   4. Preview names the lines that change; Back returns to the text; Save sends exactly what the preview did;
//   5. text that has not changed is not sent; text at the length limit can't be opened;
//   6. at every text size, both ways up, with 80 lines: nothing off screen, the cursor in view, keys at least 48 px,
//      and typing in the middle doesn't jump the text.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs Chrome and a build):
//   npm run build && npm i --no-save puppeteer-core && node scripts/meal-text-wiring.mjs [shot-folder]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("meal-text-wiring: needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome (CHROME=..., default /usr/bin/google-chrome)");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startDemoWall, clockOffset } = await import(path.join(repo, "dist/demo/wall.js"));
const PORT = 8790 + Math.floor(Math.random() * 9);
const SHOTS = process.argv[2] || null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };
const demo = await startDemoWall({ port: PORT, offsetMs: clockOffset({ DEMO_DATE: "2027-03-09", DEMO_TIME: "12:00" }), photoSize: { w: 480, h: 270 } });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox", "--no-proxy-server"] });
const errors = [];

async function open({ text, size = "medium", portrait = false, refuse = null }) {
  const p = await browser.newPage();
  await p.setViewport(portrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 });
  p.on("pageerror", (e) => errors.push(e.message));
  await p.evaluateOnNewDocument(({ text, size, refuse }) => {
    window.__posts = [];
    const real = window.fetch.bind(window);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    window.fetch = async (url, init) => {
      const u = String(url);
      if (u.startsWith("/api/settings") && !(init && init.method === "POST")) {
        const body = await (await real(url, init)).json();
        if (body.settings) body.settings.textSize = size;
        return json(body);
      }
      if (!u.startsWith("/api/meals/")) return real(url, init);
      const day = new URL(u, location.href).searchParams.get("date");
      if (day) {
        const items = (await (await real(url, init)).json()).items;
        return json({ ok: true, items: items.map((m) => ({ ...m, description: text })) });
      }
      const body = JSON.parse(init.body);
      window.__posts.push({ u, body });
      if (refuse) return json({ ok: false, reason: refuse }, 422);
      const c = body.changes;
      const before = { title: "x", category: "Dinner", profiles: [], recurring: false, detached: false };
      if (u.endsWith("/preview")) return json({ ok: true, before, after: { ...(c.title ? { title: c.title } : {}), ...("description" in c ? { description: c.description || null } : {}) }, scope: null });
      return json({ ok: true, meal: before });
    };
  }, { text, size, refuse });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "load" });
  await wait(1500);
  await p.keyboard.press("Shift"); // a key wakes the panel
  await wait(1000);
  await tap(p, '#rail button[data-view="meals"]', 700);
  await tap(p, "#pview [data-meal-open]", 700);
  await tap(p, '#sheet [data-meal-act="edit"]');
  return p;
}
const tap = async (p, sel, ms = 120) => { try { await p.click(sel); } catch (e) { await shot(p, "failed"); throw new Error(`${sel}: ${e.message}`); } await wait(ms); };
const key = (p, k) => tap(p, `#sheet [data-key="${k}"]`, 40);
const act = (p, k) => tap(p, `#sheet [data-key-act="${k}"]`, 40);
/** The text on the Instructions page, with | where the cursor is. */
const shown = (p) => p.$eval("[data-meal-text]", (b) => [...b.childNodes].map((n) => (n.nodeName === "BR" ? "" : n.nodeType === 1 ? "|" : n.data)).join(""));
/** Taps the middle of the given words in the text. */
const tapWords = async (p, words) => {
  const at = await p.evaluate((words) => {
    const w = document.createTreeWalker(document.querySelector("[data-meal-text]"), NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(words);
      if (i === -1) continue;
      const r = document.createRange();
      r.setStart(n, i); r.setEnd(n, i + words.length);
      const b = r.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    }
    return null;
  }, words);
  if (!at) throw new Error("not on the page: " + words);
  await p.mouse.click(at.x, at.y);
  await wait(80);
};
const shot = (p, name) => (SHOTS ? p.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : null);
const posts = (p) => p.evaluate(() => window.__posts);

const TEXT = "Start by noon.\nhttps://www.example.com/chicken\nhttps://recipes.example.org/roast\nRoast 25 minutes.";
{
  const p = await open({ text: TEXT });
  const field = await p.$eval('#sheet [data-meal-act="text"]', (b) => b.textContent);
  check(field === "InstructionsStart by noon.", `1. the form shows Instructions and its first line (${field})`);
  await shot(p, "1-form");
  await tap(p, '#sheet [data-meal-act="text"]');
  check(await shown(p) === `${TEXT}|`, "1. it opens the whole text, the cursor at the end");
  await shot(p, "2-text");

  await tapWords(p, "recipes");
  const at = (await shown(p)).split("\n")[2];
  check(/^https:\/\/recip?e?s?\|?/.test(at) && at.includes("|") && at.indexOf("|") > 8 && at.indexOf("|") < 16, `2. a tap puts the cursor in the word tapped (${at})`);
  await shot(p, "3-cursor");
  await tap(p, '#sheet [data-meal-act="text-line"]');
  check(await shown(p) === "Start by noon.\nhttps://www.example.com/chicken\n|Roast 25 minutes.", "2. Remove line takes out that line only");

  await key(p, "a"); await act(p, "sym"); await key(p, "/"); await act(p, "sym"); await act(p, "shift"); await key(p, "b"); await act(p, "enter"); await act(p, "space"); await act(p, "back"); await act(p, "left"); await act(p, "left"); await key(p, "c"); await act(p, "right");
  check((await shown(p)).endsWith("chicken\na/cB|\nRoast 25 minutes."), `3. the screen's keys work at the cursor (${JSON.stringify((await shown(p)).slice(-30))})`);
  await p.keyboard.type("Zx?"); await p.keyboard.press("Enter"); await p.keyboard.press("Backspace"); await p.keyboard.press("ArrowLeft"); await p.keyboard.press("Backspace"); await wait(80);
  check((await shown(p)).endsWith("\na/cBZ|?\nRoast 25 minutes."), `3. so does a real keyboard (${JSON.stringify((await shown(p)).slice(-30))})`);

  const want = "Start by noon.\nhttps://www.example.com/chicken\na/cBZ?\nRoast 25 minutes.";
  await tap(p, '#sheet [data-meal-act="preview"]', 300);
  const lines = await p.$$eval("#sheet .text-change", (l) => l.map((e) => [...e.children].map((c) => c.textContent).join(" ")));
  check(JSON.stringify(lines) === JSON.stringify(["Remove https://recipes.example.org/roast", "Add a/cBZ?"]), `4. the preview names the lines that change (${lines.join("; ")})`);
  await shot(p, "4-preview");
  await tap(p, '#sheet [data-meal-act="back"]');
  check((await shown(p)).replace("|", "") === want, "4. Back returns to the text as it was left");
  await tap(p, '#sheet [data-meal-act="preview"]', 300);
  await tap(p, '#sheet [data-meal-act="save"]', 500);
  const sent = await posts(p);
  check(sent.length === 3 && sent[2].u.endsWith("/commit") && JSON.stringify(sent[2].body) === JSON.stringify(sent[1].body) && JSON.stringify(sent[2].body.changes) === JSON.stringify({ description: want }), `4. Save sends exactly what the preview did (${JSON.stringify(sent.at(-1))})`);
  await shot(p, "5-saved");
  await p.close();
}
{
  const p = await open({ text: TEXT });
  await p.keyboard.type("s"); await wait(80);
  await tap(p, '#sheet [data-meal-act="text"]');
  await tap(p, '#sheet [data-meal-act="back"]');
  await tap(p, '#sheet [data-meal-act="preview"]', 300);
  const [one] = await posts(p);
  check(Object.keys(one.body.changes).join() === "title", `5. text that hasn't changed is not sent (${JSON.stringify(one.body.changes)})`);
  await p.close();
  const q = await open({ text: "x".repeat(5000) });
  check(await q.$eval('#sheet [data-meal-act="text"]', (b) => b.disabled && b.textContent.includes("Too long to change here")), "5. text at the limit can't be opened");
  await shot(q, "6-too-long");
  await q.close();
  const e = await open({ text: null });
  check(await e.$eval('#sheet [data-meal-act="text"]', (b) => b.textContent) === "InstructionsAdd", "5. a meal with none says Add");
  await tap(e, '#sheet [data-meal-act="text"]');
  await shot(e, "7-empty");
  await e.close();
}
const LONG = Array.from({ length: 80 }, (_v, i) => (i === 40 ? "Middle of the recipe" : `${i + 1}. Stir the sauce for ${i + 2} minutes, then taste it again.`)).join("\n");
for (const portrait of [false, true]) for (const size of ["small", "medium", "large"]) {
  const p = await open({ text: LONG, size, portrait, refuse: "not_confirmed" });
  const name = `${size}${portrait ? ", portrait" : ""}`;
  const fits = () => p.evaluate(() => {
    const s = document.querySelector("#sheet .sheet"), b = s.getBoundingClientRect(), box = s.querySelector("[data-meal-text]"), c = box && box.querySelector(".caret").getBoundingClientRect(), t = box && box.getBoundingClientRect();
    const btns = [...s.querySelectorAll("button")].map((x) => x.getBoundingClientRect());
    return {
      on: b.top >= 0 && b.bottom <= innerHeight && s.scrollHeight <= s.clientHeight + 1 && s.scrollWidth <= s.clientWidth + 1 && btns.every((x) => x.right <= b.right + 1 && x.left >= b.left - 1 && x.bottom <= b.bottom + 1),
      small: Math.round(Math.min(...btns.map((x) => Math.min(x.height, x.width)))),
      caret: !box || (c.top >= t.top && c.bottom <= t.bottom), room: box ? Math.round(t.height) : 0, top: box ? box.scrollTop : 0,
    };
  });
  const form = await fits();
  check(form.on && form.small >= 48, `6. ${name}: the form fits, smallest button ${form.small} px`);
  if (SHOTS) await shot(p, `8-form-${size}${portrait ? "-portrait" : ""}`);
  await tap(p, '#sheet [data-meal-act="text"]');
  const end = await fits();
  check(end.on && end.caret && end.small >= 48 && end.top > 0, `6. ${name}: 80 lines open at the end, cursor in view, smallest button ${end.small} px, text box ${end.room} px`);
  await p.evaluate(() => {
    const box = document.querySelector("[data-meal-text]");
    const r = document.createRange(), n = box.firstChild, i = n.data.indexOf("Middle");
    r.setStart(n, i); r.setEnd(n, i + 6);
    box.scrollTop += r.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 2;
  });
  await tapWords(p, "Middle");
  const before = await fits();
  await key(p, "q");
  const after = await fits();
  check(after.caret && Math.abs(after.top - before.top) < 2, `6. ${name}: typing in the middle doesn't move the text (${Math.round(before.top)} to ${Math.round(after.top)})`);
  await tap(p, '#sheet [data-meal-act="preview"]', 300);
  const banner = await p.$("#sheet .banner-bad");
  const withError = await fits();
  check(!!banner && withError.on && withError.caret && withError.room >= 100, `6. ${name}: a refusal shows on the text page and it still fits, text box ${withError.room} px`);
  if (SHOTS) await shot(p, `9-long-${size}${portrait ? "-portrait" : ""}`);
  await p.close();
}
await demo.close();
await browser.close();
check(errors.length === 0, `no page errors (${errors.join("; ") || "none"})`);
console.log(failed ? `\nmeal-text-wiring: ${failed} failed` : "\nmeal-text-wiring: all checks hold");
process.exit(failed ? 1 : 0);
