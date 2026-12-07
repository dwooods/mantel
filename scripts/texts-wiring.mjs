#!/usr/bin/env node
// Texts to the wall on the real page (David, 2026-11-22 design, 2026-12-03 build). Runs the real server
// (dist/server.js) and the real page in Chrome at 1920x1080, at Small, Medium and Large, with /api/texts, /api/week
// and the screen service faked:
//   - over the slideshow: today's texts top left, newest first, five down the left, then five down the right, then
//     "+N more", the newest large, the older small; clear of the clock corner and Up next; inside the screen; no button; the family's text escaped;
//   - on this week's Week view: no row; loose sticky notes laid over today's card and hanging past it, part of the
//     day still showing, a small x on each (48 px target), no time; dragging one moves it (not the week) and it
//     stays put through a redraw; the x sends that text's id;
//   - the same floating notes over today on Month; none on another week or month, nor on any other screen (Meals
//     here) (David, 2026-12-04: "notes should only show on calendar page", "if i forward a week ... i shouldnt see
//     notes"); each sender's notes have their own colour;
//   - a text that lands while the page is up drops in once (David, 2026-12-05: "Stick on when it arrives").
// Exit 0 only if every check holds. Touch is proven only on the Pi.
//
// Not part of `npm test` (it needs Chrome and a build):  npm run build && node scripts/texts-wiring.mjs [shot-folder]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// The fixture's times are the wall's: Pacific, whatever machine runs this.
process.env.TZ = "America/Los_Angeles";
const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("texts-wiring: needs Playwright and its Chromium");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8790 + Math.floor(Math.random() * 9);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const media = { items: Array.from({ length: 5 }, (_v, i) => ({ id: `f${String(i).padStart(15, "0")}`, type: "image", url: `/media/f${i}`, thumb: `/thumb/f${i}`, source: "upload", at: Date.now() - i * 864e5 })) };
const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// The longest real values: a 300-character text and a 24-character name; markup that must stay text.
const LONG = "Running late at practice, coach wants a team photo after so we will be about forty minutes behind. Can someone start dinner and take the chicken out of the fridge? Also the dog needs to go out and the side gate is open again. Back by 7:15 at the latest, will text from the car when we leave. Thanks!!".slice(0, 300);
const ID = (n) => `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`;
const notes = () => {
  const now = Date.now();
  return [
    { id: ID(1), at: now - 2 * 60_000, from: "Alexandria-Josephine Mae", text: LONG },
    { id: ID(2), at: now - 25 * 60_000, from: "Mom", text: '<img src=x onerror=alert(1)> see https://example.com/a' },
    { id: ID(3), at: now - 50 * 60_000, from: "Dad", text: "Home at 6 <3 🍕" },
    { id: ID(4), at: now - 70 * 60_000, from: "Mom", text: "Older one" },
  ];
};

// A busy day: 12 texts, so five each side and "+2 more"; the newest two inside 10 minutes (large), one long.
const busy = () => {
  const now = Date.now();
  return Array.from({ length: 12 }, (_v, i) => ({ id: ID(10 + i), at: now - (2 + i * 4) * 60_000, from: i % 2 ? "Mom" : "Alexandria-Josephine Mae", text: i === 0 ? LONG : `Text number ${i + 1} 🍕` }));
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-texts-"));
fs.mkdirSync(path.join(tmp, "media"));
const settingsFile = path.join(tmp, "settings.json");
let server = null;
async function startServer(textSize) {
  if (server) { server.kill(); await new Promise((r) => server.once("exit", r)); }
  fs.writeFileSync(settingsFile, JSON.stringify({ textSize, idleSeconds: 30, sleep: { enabled: false, from: 1260, to: 390 }, schedule: { enabled: false, weekdays: [], weekends: [] } }));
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
async function open(make = notes) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, hasTouch: true, timezoneId: "America/Los_Angeles", reducedMotion: "reduce" });
  const p = await ctx.newPage();
  // Every drop-in that starts, from the first paint on, by text id.
  await p.addInitScript(() => {
    window.__stuck = [];
    document.addEventListener("animationstart", (e) => { if (e.animationName === "stick-on") window.__stuck.push(e.target.dataset.noteId); }, true);
  });
  const dismissed = [];
  let list = make();
  const today = new Date();
  const at = (h, m) => new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, m).toISOString();
  const events = [21, 22, 23].map((h, i) => ({ id: `e${i}`, seriesId: `s${i}`, title: `Late thing ${i}`, start: at(h, 0), end: at(h, 30), allDay: false, people: [] }));
  const week = {
    today: day(today), timezone: "America/Los_Angeles",
    events: { status: "ok", items: events }, meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [{ label: "Mom", color: "#1f4fd1" }] },
    labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" },
  };
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    const json = (body, status = 200) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (u.port === "8788") return r.fulfill({ status: 404, body: "" });
    if (u.pathname === "/api/texts") return json({ state: "ok", notes: list });
    if (u.pathname === "/api/texts/dismiss") {
      const id = JSON.parse(r.request().postData() || "{}").id;
      dismissed.push(id);
      list = list.filter((n) => n.id !== id);
      return json({ ok: true });
    }
    if (u.pathname === "/api/week" || u.pathname === "/api/week/at") return json({ state: "ok", fetchedAt: new Date().toISOString(), data: week });
    if (u.pathname === "/api/media") return r.fetch().then((res) => res.json()).then((real) => json({ ...real, ...media })).catch(() => json(media));
    if (u.pathname.startsWith("/media/") || u.pathname.startsWith("/thumb/")) return r.fulfill({ status: 200, contentType: "image/png", body: PNG });
    return r.continue();
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await wait(1500);
  return { p, ctx, dismissed, add: (n) => { list = [n, ...list]; } };
}

const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
const lookShow = (p) => p.evaluate(() => {
  const box = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
  const notes = document.getElementById("notes");
  const right = document.getElementById("notes-right");
  const cards = [...notes.querySelectorAll(".note")];
  const rcards = [...right.querySelectorAll(".note")];
  const shown = (el) => el && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden" && el.getBoundingClientRect().height > 0;
  const inBox = (cs, el) => cs.every((c) => { const b = c.getBoundingClientRect(); return b.bottom <= el.getBoundingClientRect().bottom + 1 && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; });
  return {
    mode: document.body.classList.contains("mode-panel") ? "panel" : document.body.classList.contains("mode-sleep") ? "sleep" : "show",
    visible: shown(notes),
    rightVisible: shown(right),
    cards: cards.length,
    rcards: rcards.length,
    big: cards.map((c) => c.classList.contains("note-big")),
    more: notes.querySelector(".note-more")?.textContent || right.querySelector(".note-more")?.textContent || null,
    moreRight: !!right.querySelector(".note-more"),
    froms: cards.map((c) => c.querySelector(".note-from").textContent),
    buttons: notes.querySelectorAll("button").length + right.querySelectorAll("button").length,
    img: notes.querySelectorAll("img, a").length + right.querySelectorAll("img, a").length,
    box: box(notes),
    rbox: shown(right) ? box(right) : null,
    cardsIn: inBox(cards, notes) && inBox(rcards, right) && (!right.querySelector(".note-more") || right.querySelector(".note-more").getBoundingClientRect().bottom <= right.getBoundingClientRect().bottom + 1),
    info: shown(document.getElementById("clock")) ? box(document.getElementById("info")) : null,
    upnext: shown(document.getElementById("upnext")) ? box(document.getElementById("upnext")) : null,
    bigPx: cards[0] ? parseFloat(getComputedStyle(cards[0].querySelector(".note-text")).fontSize) : 0,
    smallPx: cards[cards.length - 1] ? parseFloat(getComputedStyle(cards[cards.length - 1].querySelector(".note-text")).fontSize) : 0,
  };
});
const lookStack = (p) => p.evaluate(() => {
  const box = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
  const layer = document.getElementById("todaynotes");
  const card = document.querySelector("#pview .day-today, #pview .mday-today");
  const view = document.getElementById("pview");
  if (!layer || !card) return { stack: !!layer, card: !!card };
  const notes = [...layer.querySelectorAll(".snote")];
  const v = box(view), c = box(card);
  const boxes = notes.map(box);
  // Part of today still shows: a fifth in from the left or from the right of the card's event area is not under any
  // note (the notes hang right of today, or left of it when today is the last column).
  const evs = (card.querySelector(".evs, .mlist") || card).getBoundingClientRect();
  const todayAt = (f) => { const el = document.elementFromPoint(c.left + (c.right - c.left) * f, evs.top + 30); return !!el && !el.closest(".snote") && !!el.closest(".day-today, .mday-today"); };
  return {
    stack: true, card: true,
    notes: notes.length,
    froms: notes.map((n) => n.querySelector(".note-from").textContent),
    papers: notes.map((n) => getComputedStyle(n).getPropertyValue("--sticky").trim()),
    times: layer.querySelectorAll(".note-time").length + document.querySelectorAll("#notes .note-time, #notes-right .note-time").length,
    buttons: layer.querySelectorAll("button").length,
    more: layer.querySelector(".snote-more")?.textContent || null,
    // "+N more" sits over the day's events, so it must read on its own: one line, on its own paper.
    moreLook: (() => {
      const m = layer.querySelector(".snote-more");
      if (!m) return null;
      const cs = getComputedStyle(m);
      return { oneLine: m.getBoundingClientRect().height < parseFloat(cs.lineHeight || cs.fontSize) * 1.6 + 12, bg: cs.backgroundColor, belowNotes: boxes.length > 0 && m.getBoundingClientRect().top >= Math.max(...boxes.map((b) => b.bottom)) - 2 };
    })(),
    onToday: boxes.length > 0 && boxes[0].left < c.right && boxes[0].right > c.left && boxes[0].top < c.bottom && boxes[0].bottom > c.top,
    pastCard: boxes.some((b) => b.right > c.right + 1),
    dayShows: todayAt(0.2) || todayAt(0.8),
    inView: boxes.every((b) => b.left >= v.left - 1 && b.right <= v.right + 1 && b.top >= v.top - 1 && b.bottom <= v.bottom + 1),
    xMin: Math.min(...notes.map((n) => { const r = n.querySelector(".note-x").getBoundingClientRect(); return Math.min(r.width, r.height); })),
    xMark: Math.max(...notes.map((n) => n.querySelector(".note-x span").getBoundingClientRect().width)),
    first: boxes[0] || null,
    weekLabel: document.querySelector("#pweek")?.textContent || "",
    img: layer.querySelectorAll("img, a").length,
    viewScroll: view.scrollHeight > view.clientHeight + 1,
    scrollWithout: (() => { layer.style.display = "none"; const r = view.scrollHeight > view.clientHeight + 1; layer.style.display = ""; return r; })(),
  };
});

try {
  for (const size of ["small", "medium", "large"]) {
    await startServer(size);
    const { p, ctx, dismissed, add } = await open();
    // The page opens on the panel; left alone for the shortest idle time (30 s) it goes to the slideshow.
    await wait(37_000);
    const s = await lookShow(p);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `texts-show-${size}.png`) });
    check(s.mode === "show" && s.visible, `${size}: the slideshow shows the texts (${s.mode})`);
    check(s.cards === 4 && s.rcards === 0 && !s.rightVisible && s.more === null, `${size}: four texts, all top left, nothing top right (${s.cards}, ${s.rcards}, ${s.more})`);
    check(s.big[0] === true && s.big.slice(1).every((b) => !b) && s.bigPx > s.smallPx * 1.4, `${size}: the newest is large, the older small (${s.big}; ${s.bigPx} px vs ${s.smallPx} px)`);
    check(s.froms[0] === "Alexandria-Josephine Mae", `${size}: newest first, with the sender's name`);
    check(s.buttons === s.cards && s.img === 0, `${size}: over the slideshow each text has its x and no other control, and no markup (${s.buttons} buttons, ${s.cards} texts)`);
    check(s.cardsIn && s.box.bottom <= 1080 && s.box.right <= 1920, `${size}: every card inside the screen`);
    check(!!s.info && !overlap(s.box, s.info), `${size}: clear of the clock corner`);
    check(!!s.upnext && !overlap(s.box, s.upnext), `${size}: clear of Up next`);

    {
      // A busy day over the slideshow: five each side, then "+2 more" on the right.
      const busyCtx = await open(busy);
      await wait(37_000);
      const t = await lookShow(busyCtx.p);
      if (SHOTS) await busyCtx.p.screenshot({ path: path.join(SHOTS, `texts-show-busy-${size}.png`) });
      check(t.cards === 5 && t.rcards === 5 && t.more === "+2 more" && t.moreRight, `${size}: busy day: five left, five right, "+2 more" on the right (${t.cards}, ${t.rcards}, ${t.more})`);
      check(t.cardsIn, `${size}: busy day: every card whole, none cut off`);
      check(!!t.info && !overlap(t.box, t.info) && !!t.rbox && !!t.upnext && !overlap(t.rbox, t.upnext), `${size}: busy day: clear of the clock and Up next`);
      check(!!t.rbox && !overlap(t.box, t.rbox), `${size}: busy day: the two sides do not touch`);
      await busyCtx.p.mouse.click(60, 760);
      await wait(1200);
      const bk = await lookStack(busyCtx.p);
      if (SHOTS) await busyCtx.p.screenshot({ path: path.join(SHOTS, `texts-today-busy-${size}.png`) });
      const ml = bk.moreLook;
      check(bk.notes === 4 && bk.more === "+8 more", `${size}: busy day on Week: four notes, then "+8 more" (${bk.notes}, ${bk.more})`);
      check(!!ml && ml.oneLine && ml.belowNotes && !/rgba\(0, 0, 0, 0\)|transparent/.test(ml.bg), `${size}: "+8 more" is one line, under the notes, on its own paper (${JSON.stringify(ml)})`);
      // Its x over the photos closes that text and leaves the slideshow up (David, 2026-12-06).
      await wait(37_000);
      const x = await busyCtx.p.evaluate(() => {
        const b = document.querySelector("#notes .note-x");
        const r = b && b.getBoundingClientRect();
        return r ? { id: b.dataset.noteDismiss, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } : null;
      });
      if (x) await busyCtx.p.mouse.click(x.x, x.y);
      await wait(1200);
      const after = x && (await busyCtx.p.evaluate((id) => ({ mode: document.body.classList.contains("mode-panel") ? "panel" : "other", gone: !document.querySelector(`#notes [data-note-id="${id}"], #notes-right [data-note-id="${id}"]`) }), x.id));
      check(!!x && x.w >= 48 && x.h >= 48 && !!after && after.mode === "other" && after.gone && busyCtx.dismissed.includes(x.id), `${size}: tapping a text's x over the photos closes it and keeps the photos (${JSON.stringify({ x, after, dismissed: busyCtx.dismissed })})`);
      await busyCtx.ctx.close();
    }

    await p.mouse.click(60, 760); // a touch wakes the panel (the rail's empty middle, so it opens nothing)
    await wait(1200);
    const k = await lookStack(p);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `texts-today-${size}.png`) });
    check(k.stack && k.card, `${size}: on this week's Week the texts float as notes over today`);
    check(k.notes === 4 && k.froms[0] === "Alexandria-Josephine Mae" && k.more === null, `${size}: all four, newest first (${k.notes}, ${k.froms[0]}, ${k.more})`);
    {
      const by = {};
      k.froms.forEach((f, i) => { (by[f] ||= new Set()).add(k.papers[i]); });
      const one = Object.values(by).every((set) => set.size === 1);
      const distinct = new Set(Object.values(by).map((set) => [...set][0])).size === Object.keys(by).length;
      check(one && distinct, `${size}: each sender has their own note colour (${JSON.stringify(Object.fromEntries(Object.entries(by).map(([f, v]) => [f, [...v]])))})`);
    }
    check(k.onToday && k.pastCard, `${size}: laid over today's card and hanging past its edge`);
    check(k.dayShows, `${size}: part of today still shows beside the notes`);
    check(k.inView && !k.viewScroll, `${size}: every note inside the calendar, no scroll bar`);
    check(k.buttons === 4 && k.xMin >= 48 && k.xMark < 40, `${size}: a small x on each (${Math.round(k.xMark)} px mark, ${Math.round(k.xMin)} px target), no Dismiss`);
    check(k.times === 0, `${size}: no time on any note`);
    check(k.img === 0, `${size}: the family's text stays text`);

    // Drag the newest note by its body with a touch-like pointer: it follows, the week does not change, and it stays
    // put through a redraw.
    {
      const f = k.first;
      const sx = f.left + 40, sy = f.top + (f.bottom - f.top) * 0.6;
      await p.mouse.move(sx, sy);
      await p.mouse.down();
      for (let i = 1; i <= 10; i++) await p.mouse.move(sx - 30 * i, sy + 12 * i);
      await p.mouse.up();
      await wait(600);
      const d = await lookStack(p);
      const moved = d.first && Math.abs(d.first.left - (f.left - 300)) < 6 && Math.abs(d.first.top - (f.top + 120)) < 6;
      check(moved && d.weekLabel === k.weekLabel, `${size}: dragging a note moves it and leaves the week alone (${Math.round(d.first?.left - f.left)}, ${Math.round(d.first?.top - f.top)})`);
      // And with a finger: Chrome's own touch events (touch-action none on the note, so the page gets the moves).
      const cdp = await p.context().newCDPSession(p);
      const t0 = { x: d.first.left + 40, y: d.first.top + (d.first.bottom - d.first.top) * 0.6 };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: t0.x, y: t0.y }] });
      for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: t0.x + 20 * i, y: t0.y - 5 * i }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await wait(600);
      const t = await lookStack(p);
      check(t.first && Math.abs(t.first.left - (d.first.left + 160)) < 6 && Math.abs(t.first.top - (d.first.top - 40)) < 6 && t.weekLabel === k.weekLabel, `${size}: a finger drags it too, and the week stays (${Math.round(t.first?.left - d.first.left)}, ${Math.round(t.first?.top - d.first.top)})`);
      d.first = t.first;
      await p.evaluate(() => window.dispatchEvent(new Event("resize")));
      await wait(500);
      const r = await lookStack(p);
      check(r.first && Math.abs(r.first.left - d.first.left) < 2 && Math.abs(r.first.top - d.first.top) < 2, `${size}: a moved note stays where it was put after a redraw`);
    }

    await p.click(`#todaynotes [data-note-dismiss="${ID(3)}"]`);
    await wait(500);
    const k3 = await lookStack(p);
    check(dismissed.join() === ID(3) && k3.notes === 3 && !k3.froms.includes("Dad"), `${size}: the x sends that text's id and the note goes (${dismissed.join()}; ${k3.notes} left)`);

    const noNotes = () => p.evaluate(() => !document.getElementById("todaynotes") && !document.querySelector("#panel .snote, #panel .pnote"));
    await p.click('#rail [data-view="meals"]');
    await wait(1000);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `texts-meals-${size}.png`) });
    check(await noNotes(), `${size}: Meals shows no texts`);

    await p.click('#rail [data-view="calendar"]');
    await wait(800);
    await p.click('[data-week="1"]');
    await wait(1200);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `texts-nextweek-${size}.png`) });
    check(await noNotes(), `${size}: next week shows no texts (they are today's)`);
    await p.click('[data-week="-1"]');
    await wait(1000);
    check(!(await noNotes()), `${size}: back on this week the notes return`);

    await p.click('[data-cal-view="month"]');
    await wait(1500);
    const mo = await lookStack(p);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `texts-month-${size}.png`) });
    check(mo.stack && mo.card && mo.notes === 3, `${size}: Month floats the notes over today's day (${mo.notes})`);
    check(mo.onToday && mo.inView && mo.viewScroll === mo.scrollWithout, `${size}: on Month they start on today, stay inside the calendar and add no scrolling (${JSON.stringify({ on: mo.onToday, inView: mo.inView, scroll: mo.viewScroll, without: mo.scrollWithout })})`);
    check(mo.dayShows, `${size}: on Month part of today still shows`);
    check(mo.xMin >= 48 && mo.times === 0, `${size}: on Month each x is a 48 px target, no time`);

    // A text that lands while the page is up sticks on, once (David, 2026-12-05): the notes there when the page loaded
    // never moved; the new one drops in with its tilt kept, on the calendar and over the slideshow; a redraw after the
    // drop does not start it again.
    {
      const stuck = () => p.evaluate(() => window.__stuck.slice());
      const before = await stuck();
      check(before.length === 0, `${size}: the texts there when the page opened never dropped in (${before.length})`);
      add({ id: ID(5), at: Date.now(), from: "Dad", text: "Just landed" });
      let mid = null;
      for (let i = 0; i < 180 && !mid; i++) {
        await wait(100);
        mid = await p.evaluate((id) => {
          const el = document.querySelector(`#todaynotes [data-note-id="${id}"].stick-on`);
          if (!el) return null;
          const a = el.getAnimations().find((x) => x.animationName === "stick-on");
          const cs = getComputedStyle(el);
          return { running: !!a && a.playState === "running", transform: cs.transform, scale: cs.scale, translate: cs.translate, hiddenShow: !!document.querySelector(`#notes [data-note-id="${id}"].stick-on`), others: document.querySelectorAll("#todaynotes .stick-on").length, reduce: matchMedia("(prefers-reduced-motion: reduce)").matches };
        }, ID(5));
      }
      check(!!mid && mid.reduce && mid.running && mid.others === 1, `${size}: the new text drops in, and only it, even with the desktop's reduce-motion on as on the Pi (${JSON.stringify(mid)})`);
      check(!!mid && mid.transform !== "none", `${size}: it keeps its tilt while it drops (${mid?.transform})`);
      check(!!mid && !mid.hiddenShow, `${size}: its hidden slideshow copy waits instead of dropping unseen`);
      await wait(2300);
      await p.evaluate(() => window.dispatchEvent(new Event("resize")));
      await wait(300);
      const after = await p.evaluate(() => document.getAnimations().filter((a) => a.animationName === "stick-on" && a.playState === "running").length);
      const ids = await stuck();
      check(after === 0 && ids.every((id) => id === ID(5)), `${size}: only the new text ever dropped in, and a redraw after does not start it again (${after} running; ${ids.length} starts)`);
      // A text that comes while the wall is on another page drops in when Calendar is opened again (David,
      // 2026-12-05: "the message just pops up").
      await p.click('#rail [data-view="meals"]');
      await wait(500);
      add({ id: ID(6), at: Date.now(), from: "Mom", text: "While away" });
      for (let i = 0; i < 180 && !(await p.evaluate((id) => !!document.querySelector(`#notes [data-note-id="${id}"]`), ID(6))); i++) await wait(100);
      await wait(1500);
      const awayStarts = (await stuck()).filter((id) => id === ID(6)).length;
      await p.click('#rail [data-view="calendar"]');
      await wait(150);
      const back = await p.evaluate((id) => {
        const el = document.querySelector(`#todaynotes [data-note-id="${id}"]`);
        const a = el && el.getAnimations().find((x) => x.animationName === "stick-on");
        return { there: !!el, running: !!a && a.playState === "running" };
      }, ID(6));
      check(awayStarts === 0 && back.there && back.running, `${size}: a text that came while on Meals drops in when Calendar opens (${awayStarts} starts away; ${JSON.stringify(back)})`);
    }
    await p.click('[data-month="1"]');
    await wait(1500);
    check(await noNotes(), `${size}: next month shows no texts`);
    await ctx.close();
  }
} finally {
  server?.kill();
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failures.length ? `\n${failures.length} failed` : "\nall passed");
process.exit(failures.length ? 1 : 0);
