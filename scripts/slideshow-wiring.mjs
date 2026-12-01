// Does the real slideshow (public/app.js) move through photos as a swipe asks (David, 2026-11-29)? Runs
// app.js in jsdom against the real public/index.html, with /api/media answered by a fake and every image
// "loading" at once. Checks: start(id, 20000) shows that photo first and holds it 20 s; step(+1) shows a new
// photo, held 20 s; step(-1) goes back to the one before; step(-1) at the first stays on it; playing on
// after going back goes forward through what was shown before taking new photos; photos left alone use the
// usual time; a fresh start forgets the history. From a touched photo it follows the Photos order, round
// the ends both ways; the wall's own slideshow keeps its order. Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom):
//   npm i --no-save jsdom puppeteer-core && node scripts/slideshow-wiring.mjs
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM;
try {
  ({ JSDOM } = await import("jsdom"));
} catch {
  console.error("slideshow-wiring: needs jsdom (npm i --no-save jsdom puppeteer-core)");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const html = await readFile(path.join(root, "index.html"), "utf8");
const appJs = await readFile(path.join(root, "app.js"), "utf8");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const ids = ["a".repeat(16), "b".repeat(16), "c".repeat(16), "d".repeat(16), "e".repeat(16)];
const dom = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
const w = dom.window;
w.fetch = async (url) => {
  const u = String(url);
  const body = u.startsWith("/api/media")
    ? { settings: { photoSeconds: 12, videoMaxSeconds: 60, rescanSeconds: 600, quiet: null }, items: ids.map((id) => ({ id, type: "image", url: `/media/${id}`, source: "nas" })) }
    : { weather: null };
  return { ok: true, status: 200, json: async () => body };
};
// Every image loads at once, unless a test slows it (the Pi takes a moment to decode a big photo).
let loadMs = 1;
Object.defineProperty(w.HTMLImageElement.prototype, "src", {
  set(v) { this.setAttribute("src", v); setTimeout(() => this.dispatchEvent(new w.Event("load")), loadMs); },
  get() { return this.getAttribute("src"); },
});
// The slideshow's own timers are recorded, not run: the test steps through by hand.
const scheduled = [];
let pending = null; // the slideshow's own "time's up" for the photo on screen, fired by hand (playOn)
const realSet = w.setTimeout.bind(w);
w.setTimeout = (fn, ms, ...rest) => {
  if (ms === 20000 || ms === 12000) { scheduled.push(ms); pending = fn; return realSet(() => {}, 0); }
  return realSet(fn, ms, ...rest);
};
w.eval(appJs);
const show = w.MantelShow;
show.claim();
await wait(100);

const shown = () => {
  const vis = w.document.querySelector(".layer.visible img, #layer-a.visible img, #layer-b.visible img");
  return vis ? vis.getAttribute("src").replace("/media/", "") : null;
};
const lastHold = () => scheduled.at(-1);
// The Photos order is newest first (David, 2026-11-30): the server lists oldest first, the page reverses it.
const P = [...ids].reverse();
// Two photos on in the Photos order.
const around2 = (id) => P[(P.indexOf(id) + 2) % P.length];
const settle = () => wait(40);

const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

// From a photo touched on Photos (David, 2026-11-29: "it seems to be skipping photos"; "I tap the last photo,
// I can't swipe forward to get to the 1st"): the Photos order, round the ends, both ways.
const go = async (by, hold) => { show.step(by, hold); await settle(); return shown(); };
// Playing on by itself: the photo's time runs out (the slideshow's own timer, not a swipe).
const playOn = async () => { const fn = pending; pending = null; if (fn) fn(); await settle(); return shown(); };
show.start(P[2], 20000);
await settle();
check(shown() === P[2], `a touched photo shows first (${shown()})`);
check(lastHold() === 20000, `and is held 20 seconds (${lastHold()})`);
check((await go(1, 20000)) === P[3], "a swipe forward shows the next photo in the Photos order");
check(lastHold() === 20000, "held 20 seconds");
check((await go(1, 20000)) === P[4], "and the next");
check((await go(1, 20000)) === P[0], "from the last photo, forward goes round to the first");
check((await go(-1, 20000)) === P[4], "and back from the first goes round to the last");
check((await go(-1, 20000)) === P[3], "a swipe back shows the one before in the Photos order");
check((await playOn()) === P[4] && lastHold() === 12000, "left alone, it plays on in the Photos order, at the usual 12 seconds");
check((await playOn()) === P[0], "and round from the last to the first");
show.start(P[4], 20000);
await settle();
check((await go(1, 20000)) === P[0], "touching the last photo, then swiping forward, reaches the first");

// Starting from another touched photo never shows the last one while it loads (David, 2026-11-29: "the
// wall has the last photo loaded, then loads the new photo"). Checked before the new picture can load.
{
  const before = shown();
  show.start(P[2], 20000);
  const during = [...w.document.querySelectorAll("#layer-a, #layer-b")].filter((l) => l.classList.contains("visible") && l.querySelector("img")?.getAttribute("src") === `/media/${before}`);
  check(during.length === 0, `starting from another photo, the last one (${before}) is not left on screen while the new one loads`);
  await settle();
}

// The wall's own slideshow (started with no photo): its own order (shuffle here); a swipe back goes
// through what was shown; playing on goes forward through that before new photos.
show.start();
await settle();
const first = shown();
check(first !== null, "the wall's own slideshow starts");
check(lastHold() === 12000, "at the usual time");
const second = await go(1, 20000);
check(second && second !== first && lastHold() === 20000, "a swipe forward shows another photo, held 20 seconds");
const third = await go(1, 20000);
check(third && third !== second && third !== first, "and another");
check((await go(-1, 20000)) === second, "a swipe back shows the one before");
check((await go(-1, 20000)) === first, "and the one before that");
const holdsBefore = scheduled.length;
check((await go(-1, 20000)) === first && scheduled.length === holdsBefore + 1, "at the first photo shown, a swipe back stays on it (and holds it)");
check((await playOn()) === second && lastHold() === 12000, "playing on goes forward through what was shown, at the usual 12 seconds");
check((await playOn()) === third, "then the next one shown before");
const fourth = await playOn();
check(fourth && ![first, second, third].includes(fourth), "then new photos");

// A fresh start of the wall's slideshow forgets where it had been.
show.start();
await settle();
const restart = shown();
check((await go(-1, 20000)) === restart, "after a fresh start there is nothing to go back to");

// Quick swipes never leave the screen black (David, 2026-11-29: "after a couple of swipes I got the black
// screen; it recovers with the slideshow").
// (a) A swipe less than 2 s after the last one: the old picture's cleanup must not wipe the new one.
show.start(ids[0], 20000);
await settle();
await go(1, 20000);
const quick = await go(1, 20000);
await wait(2300); // past the 2 s cleanup of the layer the quick swipe reused
check(shown() === quick, `a second swipe within 2 seconds stays on screen after the cleanup (${shown()})`);
// (b) Two swipes while the first photo is still loading: the screen ends on the second, never on neither.
loadMs = 300;
show.step(1, 20000);
await wait(50);
show.step(1, 20000);
await wait(900);
const afterRace = shown();
check(afterRace !== null, "two swipes while a photo loads never leave both layers hidden");
check(afterRace === around2(quick), `and it shows the second swipe's photo (${afterRace})`);
await wait(2300);
check(shown() === afterRace, "and it is still there after the cleanup");
loadMs = 1;

// Delete from the held photo (David, 2026-11-30): the panel needs to know which photo is up, to hold the slideshow
// while a question is open, and to drop a deleted photo and show the next one.
const seen = [];
w.document.addEventListener("mantel-photo", (e) => seen.push(e.detail.id));
show.start(ids[1], 20000);
await settle();
check(show.current() === ids[1] && shown() === ids[1] && seen.at(-1) === ids[1], "a photo up from Photos is announced by id once it is on screen, and current() names it");
show.start();
await settle();
check(show.current() === null, "the wall's own slideshow has no current photo to delete");

// Paused: a photo that finishes loading while a question is open does not set the next time-out.
show.start(ids[2], 20000);
await settle();
loadMs = 300;
show.step(1, 20000);
show.pause();
const before = scheduled.length;
await wait(700);
check(scheduled.length === before, "paused: nothing is scheduled, so the slideshow does not play on");
show.resume(20000);
check(scheduled.length === before + 1 && lastHold() === 20000, "resume holds the photo again for the time given");
loadMs = 1;

// A deleted photo goes out of the list and the slideshow, and the next one in the Photos order is shown.
show.start(ids[3], 20000);
await settle();
const afterD = P[(P.indexOf(ids[3]) + 1) % P.length];
const left = show.discard(ids[3], 20000);
await settle();
check(left === 4 && shown() === afterD && show.current() === afterD, `discard shows the next photo in the Photos order (${shown()})`);
check(!show.items().some((i) => i.id === ids[3]), "and the photo is gone from the Photos list");
check(lastHold() === 20000, "held 20 seconds");
// Discarding a photo that is not on screen leaves the screen alone.
const onScreen = shown();
const left2 = show.discard(ids[4], 20000);
await settle();
check(left2 === 3 && shown() === onScreen && !show.items().some((i) => i.id === ids[4]), "a photo not on screen goes from the list and the screen stays");
// Down to none.
const rest = show.items().map((i) => i.id);
let n = -1;
for (const id of rest) n = show.discard(id, 20000);
check(n === 0 && show.items().length === 0, "the last photo gone leaves nothing to show (0)");

show.stop();
w.close();
if (failures.length) { console.error(`slideshow-wiring: ${failures.length} failed`); process.exit(1); }
console.log("slideshow-wiring: all checks passed");
process.exit(0);
