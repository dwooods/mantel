// Does the real slideshow (public/app.js) get over a photo list gone stale (2026-12-18)? The photo job renamed
// every photo while the slideshow still held the old list, and "Media files are not loading." showed until the
// list was read again 10 minutes later. Runs app.js in jsdom against the real public/index.html, with /api/media
// answered by a fake whose list changes under the slideshow; a photo whose file is gone fails to load.
// Checks: (1) after the files are renamed, the next photo shown is a new one, with no message, and the list was
// read again; (2) when every photo fails even on a fresh list, the message still shows. Exit 0 only if both hold.
//
// Not part of `npm test` (it needs jsdom):
//   npm i --no-save jsdom && node scripts/slideshow-stale-wiring.mjs
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM;
try {
  ({ JSDOM } = await import("jsdom"));
} catch {
  console.error("slideshow-stale-wiring: needs jsdom (npm i --no-save jsdom)");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const html = await readFile(path.join(root, "index.html"), "utf8");
const appJs = await readFile(path.join(root, "app.js"), "utf8");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const oldIds = ["a", "b", "c", "d", "e", "f", "g", "h"].map((c) => c.repeat(16));
const newIds = ["1", "2", "3", "4", "5", "6", "7", "8"].map((c) => c.repeat(16));
let listed = oldIds; // what /api/media answers now
let onDisk = new Set(oldIds); // which files load
let reads = 0;

function page() {
  const dom = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  w.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith("/api/media")) reads++;
    const body = u.startsWith("/api/media")
      ? { settings: { photoSeconds: 12, videoMaxSeconds: 60, rescanSeconds: 600, quiet: null }, items: listed.map((id) => ({ id, type: "image", url: `/media/${id}`, source: "nas" })) }
      : { weather: null };
    return { ok: true, status: 200, json: async () => body };
  };
  // A file that is on disk loads; one that is gone fails, a moment later (as a 404 would).
  Object.defineProperty(w.HTMLImageElement.prototype, "src", {
    set(v) {
      this.setAttribute("src", v);
      const id = v.replace("/media/", "");
      setTimeout(() => this.dispatchEvent(new w.Event(onDisk.has(id) ? "load" : "error")), 5);
    },
    get() { return this.getAttribute("src"); },
  });
  // The slideshow's hold on a photo and its 30 s back-off are recorded, not run: the test plays on by hand.
  let pending = null;
  const realSet = w.setTimeout.bind(w);
  w.setTimeout = (fn, ms, ...rest) => {
    if (ms === 12000 || ms === 30000 || ms === 600000) { pending = fn; return realSet(() => {}, 0); }
    return realSet(fn, ms, ...rest);
  };
  w.eval(appJs);
  return { w, playOn: () => { const f = pending; pending = null; if (f) f(); } };
}

const shown = (w) => {
  const vis = w.document.querySelector("#layer-a.visible img, #layer-b.visible img, .layer.visible img");
  return vis ? vis.getAttribute("src").replace("/media/", "") : null;
};
const message = (w) => { const m = w.document.getElementById("message"); return m && !m.hidden ? m.textContent : ""; };

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

// 1. The files are renamed under a running slideshow.
{
  const { w, playOn } = page();
  w.MantelShow.claim();
  await wait(100);
  w.MantelShow.start();
  await wait(200);
  check(oldIds.includes(shown(w) ?? ""), "the slideshow starts on a photo from the first list");
  // The photo job renames every photo (old names gone, new ones there); the slideshow still holds the old list.
  listed = newIds;
  onDisk = new Set(newIds);
  const readsBefore = reads;
  playOn();
  await wait(600);
  check(newIds.includes(shown(w) ?? ""), `a renamed photo shows next (shown: ${shown(w)})`);
  check(message(w) === "", `no message (got "${message(w)}")`);
  check(reads > readsBefore, "the list was read again after the miss");
  w.close();
}

// 2. Every photo fails, even on a fresh list: the message still shows.
{
  listed = oldIds;
  onDisk = new Set(oldIds);
  const { w, playOn } = page();
  w.MantelShow.claim();
  await wait(100);
  w.MantelShow.start();
  await wait(200);
  onDisk = new Set(); // nothing loads any more, whatever the list says
  playOn();
  await wait(4000);
  check(message(w) === "Media files are not loading.", `the message shows when nothing loads (got "${message(w)}")`);
  w.close();
}

console.log(failed === 0 ? "slideshow-stale-wiring: all checks hold" : `slideshow-stale-wiring: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
