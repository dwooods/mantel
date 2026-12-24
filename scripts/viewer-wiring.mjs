#!/usr/bin/env node
// Is a link in a meal wired to the viewer window right on the real page (David, 2026-12-02)? Bundles
// public/panel.mjs (with the real panel-render.mjs) and runs it in jsdom against the real public/index.html, with
// /api/* and the screen service (127.0.0.1:8788) answered by a small fake. Then it taps the way a person does:
//   - a meal whose instructions hold an allowlisted link shows a "Recipe on ..." button; another link stays text;
//   - the button asks the screen service to open that link (the address the meal's text holds, as text/plain);
//   - the Close bar shows the site, never the path; Close asks the service to close and the bar goes;
//   - a tap just after the viewer goes is dropped (nothing under the finger is pressed);
//   - a viewer that closes by itself (idle, crash) takes the bar with it;
//   - a refused open says so and clears; the wall never goes idle while the viewer is up;
//   - a page loaded while the viewer is already up (a deploy's reload) shows the Close bar again;
//   - a link to a site that isn't listed says so and can be added, after a question (David, 2026-12-24);
//   - the bar has no keyboard button and the page never asks about the Pi's keyboard (David, 2026-12-03).
// Exit 0 only if every check holds. Touch is proven only in Chrome on the Pi; this checks the wiring.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the meal sheet, the Close bar or panel.mjs:
//   npm i --no-save jsdom && node scripts/viewer-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("viewer-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const publicRoot = {
  name: "public-root",
  setup(build) {
    build.onResolve({ filter: /^\/[^/]+\.mjs$/ }, (a) => ({ path: path.join(root, a.path) }));
  },
};
const bundle = await esbuild.build({ entryPoints: [path.join(root, "panel.mjs")], bundle: true, format: "iife", write: false, plugins: [publicRoot] });
const code = bundle.outputFiles[0].text;
const html = fs.readFileSync(path.join(root, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<link[^>]*>/g, "");

const SETTINGS = {
  screensaver: { weather: true, clock: true, events: true, meals: true },
  schedule: { times: [] },
  sleep: { enabled: false, from: 1200, to: 420 },
  idleSeconds: 30,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
  mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 },
  textSize: "medium",
};
const TODAY = "2026-11-24";
const LINK = "https://www.example.org/2019/11/30/sliders/";
const week = {
  today: TODAY, timezone: "America/Los_Angeles",
  events: { status: "ok", items: [] },
  meals: { status: "ok", items: [
    { dates: [TODAY], title: "Sliders", category: "Dinner", recurring: false, profiles: [], description: `Leftovers night.\n${LINK}\nAlso https://example.com/other\nOr https://www.example.org/blocked` , note: "Double the glaze." },
  ] },
  profiles: { status: "ok", items: [] }, labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] },
  sources: { skylight: "ok", google: "ok" },
};
const opened = [];
// Add site (David, 2026-12-24): off for the first checks, then on.
const sites = [{ host: "example.org", kind: "recipe" }];
const adds = [];
let canAdd = false;
let addFails = false;
let closes = 0;
let viewerOpen = false;
let kbAsks = 0;
// Music behind the wall (David, 2026-12-07): the service says the app went behind; its tile brings it back.
let hidden = false;
let shows = 0;
let backs = 0;
// A recipe over music kept playing behind the wall (David, 2026-12-20): Close ends the page, the music is still there.
let pageOver = false;
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const fakeFetch = async (url, init = {}) => {
  const u = String(url);
  if (u === "http://127.0.0.1:8788/viewer/open") {
    const ct = (init.headers || {})["Content-Type"];
    const link = JSON.parse(init.body).url;
    opened.push(`${ct} ${link}`);
    if (link !== LINK) return reply({ error: "not_allowed" }, 403);
    viewerOpen = true;
    return reply({ open: true, host: "example.org" });
  }
  if (u === "http://127.0.0.1:8788/viewer/close" && pageOver) { closes++; pageOver = false; hidden = true; return reply({ open: true, host: "Spotify", hidden: true, app: 0, music: true }); }
  if (u === "http://127.0.0.1:8788/viewer" && pageOver) return reply({ open: true, host: "example.org", hidden: false, app: null, music: false });
  if (u === "http://127.0.0.1:8788/viewer/close") { closes++; viewerOpen = false; return reply({ open: false, host: null }); }
  if (u.startsWith("http://127.0.0.1:8788/viewer/keyboard")) { kbAsks++; return reply({ visible: true }); }
  if (u === "http://127.0.0.1:8788/viewer/show") { shows++; hidden = false; return reply({ open: viewerOpen, host: "Spotify", hidden: false, app: 0, music: true }); }
  if (u === "http://127.0.0.1:8788/viewer/back") { backs++; hidden = true; return reply({ open: viewerOpen, host: "Spotify", hidden: true, app: 0, music: true }); }
  if (u === "http://127.0.0.1:8788/viewer") return reply(hidden ? { open: viewerOpen, host: "Spotify", hidden: viewerOpen, app: 0, music: true } : { open: viewerOpen, host: viewerOpen ? (shows ? "Spotify" : "example.org") : null, hidden: false, app: viewerOpen && shows ? 0 : null, music: viewerOpen && shows > 0 });
  if (u.startsWith("/api/apps")) return reply({ youtube: [], web: [{ title: "Spotify", icon: "spotify" }] });
  if (u.startsWith("http://127.0.0.1:8788/screen")) return reply({ power: "on", wakes: 0 });
  if (u === "/api/links/add") { adds.push(JSON.parse(init.body).host); if (addFails) return reply({ ok: false, reason: "not_saved" }, 503); sites.push({ host: adds.at(-1), kind: "recipe" }); return reply({ ok: true, host: adds.at(-1) }); }
  if (u.startsWith("/api/links")) return reply({ sites, canAdd });
  if (u.startsWith("/api/meals/day")) return reply({ ok: false, reason: "unavailable" }, 503);
  if (u.startsWith("/api/week")) return reply({ state: "ok", fetchedAt: new Date().toISOString(), data: week });
  if (u.startsWith("/api/settings")) return reply({ settings: SETTINGS, persistent: true });
  if (u.startsWith("/api/version")) return reply({ build: "aaaabbbbcccc" });
  return reply({}, 503);
};

const dom = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
const { window } = dom;
window.fetch = fakeFetch;
const errors = [];
window.addEventListener("error", (e) => errors.push(e.message));
window.eval(code);

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
await tick(150);
const $ = (sel) => window.document.querySelector(sel);
const tap = async (sel) => {
  const el = typeof sel === "string" ? $(sel) : sel;
  if (!el) throw new Error("nothing to tap: " + sel);
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await tick();
};
const sheet = () => ($("#sheet") || { textContent: "" }).textContent;
const bar = () => $("#viewerbar");
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : detail ? "  (" + detail + ")" : ""}`);
};
const openMeal = async () => {
  await tap('[data-view="meals"]');
  const card = [...window.document.querySelectorAll("[data-meal-open]")].find((b) => b.textContent.includes("Sliders"));
  if (!card) throw new Error("no meal card: " + ($(".meals") || {}).innerHTML);
  await tap(card);
  await tick(60);
};

check("no Close bar before any link is tapped", bar() && bar().hidden);
await openMeal();
const chips = [...window.document.querySelectorAll("#sheet .link-chip")];
check("the meal shows a button for each allowlisted link", chips.length === 2 && chips[0].textContent.includes("Recipe on example.org"), chips.map((c) => c.textContent).join("|"));
check("...a link not on the list stays text", sheet().includes("Also https://example.com/other"));
check("...and no address is in the markup", !$("#sheet").innerHTML.includes(LINK) && !$("#sheet a"));
await tap(chips[0]);
await tick(60);
check("the button asks the screen service to open that link, as text/plain", opened.join() === `text/plain ${LINK}`, opened.join());
check("...and the Close bar shows the site, not the path", !bar().hidden && bar().textContent.includes("example.org") && !bar().textContent.includes("Showing") && !bar().innerHTML.includes("sliders"), bar().innerHTML);
check("the meal stays open under the viewer", sheet().includes("Leftovers night."));
await tick(1200);
check("no keyboard button on the bar, only Close (David, 2026-12-03)", !$('#viewerbar [data-viewer="keyboard"]') && !!$('#viewerbar [data-viewer="close"]'), bar().innerHTML);
check("...and no Back for a link: only music apps get it (David, 2026-12-07)", !$('#viewerbar [data-viewer="back"]'), bar().innerHTML);
check("...and the page never asks the service about the keyboard", kbAsks === 0, `asks ${kbAsks}`);
// Ten minutes pass with no touch the wall can see (the idle limit here is 30 s).
const realNow = window.Date.now.bind(window.Date);
let skew = 0;
window.Date.now = () => realNow() + skew;
skew = 10 * 60_000;
await tick(5600);
check("...and the wall does not go idle while the viewer is up: the meal stays, the viewer stays", !bar().hidden && sheet().includes("Leftovers night.") && window.document.body.classList.contains("mode-panel") && closes === 0, `sheet ${sheet().slice(0, 40)}, mode-panel ${window.document.body.classList.contains("mode-panel")}, closes ${closes}`);
await tap('#viewerbar [data-viewer="close"]');
check("Close asks the service to close, and the bar goes", closes === 1 && bar().hidden, `closes ${closes}`);
const before = sheet();
await tap(window.document.querySelector('#sheet [data-meal-act="close"]'));
check("a tap just after the viewer goes is dropped", sheet() === before && !!$("#sheet .sheet"));
await tick(600);

// The viewer closes by itself (idle on the Pi, or it crashed): the bar goes with it.
await tap(window.document.querySelectorAll("#sheet .link-chip")[0]);
await tick(60);
check("open again", !bar().hidden && viewerOpen);
viewerOpen = false;
await tick(3400);
check("a viewer that closed by itself takes the bar with it", bar().hidden, bar().innerHTML);
await tick(600);

// A link the service refuses says so, then clears.
await tap(window.document.querySelectorAll("#sheet .link-chip")[1]);
await tick(60);
check("a refused link says it couldn't open", !bar().hidden && bar().textContent.includes("Couldn't open example.org"), bar().textContent);
check("...and asked for the second address", opened[opened.length - 1] === "text/plain https://www.example.org/blocked", opened.join());

// The page reloads (a deploy) while the viewer is up: the new page finds it and shows Close again (2026-12-03).
viewerOpen = true;
const dom2 = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
dom2.window.fetch = fakeFetch;
dom2.window.addEventListener("error", (e) => errors.push(e.message));
dom2.window.eval(code);
await tick(300);
const bar2 = dom2.window.document.querySelector("#viewerbar");
check("a page loaded while the viewer is up shows the Close bar again", bar2 && !bar2.hidden && bar2.textContent.includes("example.org") && !!bar2.querySelector('[data-viewer="close"]'), bar2 && bar2.outerHTML);
bar2.querySelector('[data-viewer="close"]').dispatchEvent(new dom2.window.MouseEvent("click", { bubbles: true }));
await tick(60);
check("...and its Close closes the viewer", !viewerOpen && bar2.hidden, `open ${viewerOpen}`);
dom2.window.close();

// An app playing behind the wall: no bar, the rail says Playing, and its tile on Apps brings it back.
viewerOpen = true;
hidden = true;
const dom3 = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
dom3.window.fetch = fakeFetch;
dom3.window.addEventListener("error", (e) => errors.push(e.message));
dom3.window.eval(code);
await tick(300);
const d3 = dom3.window.document;
const railApps = () => d3.querySelector('#rail button[data-view="apps"]');
check("behind the wall: no Close bar over the wall", d3.querySelector("#viewerbar").hidden, d3.querySelector("#viewerbar").outerHTML);
check("...and the rail's Apps reads Playing, in the accent", railApps().textContent.trim() === "Playing" && railApps().classList.contains("apps-playing"), railApps().outerHTML.slice(0, 80));
railApps().dispatchEvent(new dom3.window.MouseEvent("click", { bubbles: true }));
await tick(200);
// The rail's Playing opens the Playing sheet (David, 2026-12-20); its All apps goes on to Apps.
const allApps = d3.querySelector('#sheet [data-playing="apps"]');
check("...the rail's Playing opens the Playing sheet, with All apps", !!allApps && !d3.querySelector("#sheet").hidden, d3.querySelector("#sheet").innerHTML.slice(0, 200));
allApps.dispatchEvent(new dom3.window.MouseEvent("click", { bubbles: true }));
await tick(200);
const tile = d3.querySelector("#pview [data-app-show]");
check("...Apps marks the playing app's tile, which brings it back instead of opening it again", !!tile && tile.dataset.appShow === "0" && tile.textContent.includes("Playing") && !d3.querySelector("#pview [data-app]"), d3.querySelector("#pview") && d3.querySelector("#pview").innerHTML.slice(0, 200));
const openedBefore = opened.length;
tile.dispatchEvent(new dom3.window.MouseEvent("click", { bubbles: true }));
await tick(100);
check("...the tile asks the service to show it, and the Close bar is back", shows === 1 && opened.length === openedBefore && !d3.querySelector("#viewerbar").hidden && d3.querySelector("#viewerbar").textContent.includes("Spotify"), `shows ${shows}`);
check("...and the rail reads Apps again", railApps().textContent.trim() === "Apps" && !railApps().classList.contains("apps-playing"));
// The service drops it behind the wall on its own: the next status check takes the bar away.
hidden = true;
await tick(3400);
check("dropped behind the wall by the service: the bar goes at the next check", d3.querySelector("#viewerbar").hidden && railApps().textContent.trim() === "Playing");
// Back (David, 2026-12-07): bring it back, then send it behind the wall from the bar.
d3.querySelector("#pview [data-app-show]").dispatchEvent(new dom3.window.MouseEvent("click", { bubbles: true }));
await tick(100);
const backBtn = d3.querySelector('#viewerbar [data-viewer="back"]');
check("a music app's bar has Back beside Close", !!backBtn && backBtn.textContent.trim() === "Back" && !!d3.querySelector('#viewerbar [data-viewer="close"]'), d3.querySelector("#viewerbar").innerHTML);
const closesBefore = closes;
backBtn.dispatchEvent(new dom3.window.MouseEvent("click", { bubbles: true }));
await tick(100);
check("...Back asks the service to send it behind, never to close it; the bar goes and the rail reads Playing", backs === 1 && closes === closesBefore && d3.querySelector("#viewerbar").hidden && railApps().textContent.trim() === "Playing", `backs ${backs}, closes ${closes - closesBefore}`);
// A recipe opened over the music: the service keeps the music behind it; Close on the recipe brings back Playing.
hidden = false;
pageOver = true;
await tick(3400);
check("a recipe over the music shows its own Close bar", !d3.querySelector("#viewerbar").hidden && d3.querySelector("#viewerbar").textContent.includes("example.org"), d3.querySelector("#viewerbar").textContent);
d3.querySelector('#viewerbar [data-viewer="close"]').dispatchEvent(new dom3.window.MouseEvent("click", { bubbles: true }));
await tick(300);
check("...Close on the recipe: the bar goes and the rail reads Playing again (the music is still behind the wall)", d3.querySelector("#viewerbar").hidden && railApps().textContent.trim() === "Playing", railApps().textContent.trim());
viewerOpen = false;
await tick(3400);
check("...and once it closes (silent), the rail reads Apps", railApps().textContent.trim() === "Apps");
dom3.window.close();

// Add site (David, 2026-12-24): a link to a site that isn't listed says so; adding it makes it a button at once.
canAdd = true;
const dom4 = new JSDOM(html, { url: "http://127.0.0.1:8787/", runScripts: "outside-only", pretendToBeVisual: true });
dom4.window.fetch = fakeFetch;
dom4.window.addEventListener("error", (e) => errors.push(e.message));
dom4.window.eval(code);
await tick(300);
const d4 = dom4.window.document;
const tap4 = async (el) => { if (!el) throw new Error("nothing to tap: " + d4.querySelector("#sheet").innerHTML); el.dispatchEvent(new dom4.window.MouseEvent("click", { bubbles: true })); await tick(80); };
const act = (a) => d4.querySelector(`#sheet [data-meal-act="${a}"]`);
const text4 = () => d4.querySelector("#sheet").textContent;
await tap4(d4.querySelector('[data-view="meals"]'));
await tap4([...d4.querySelectorAll("[data-meal-open]")].find((b) => b.textContent.includes("Sliders")));
check("a link to a site that isn't listed says so, with Add site", text4().includes("Can't open example.com yet") && act("site") && act("site").textContent === "Add site", text4());
await tap4(act("site"));
check("...Add site asks first, naming the site", text4().includes("Add example.com?") && adds.length === 0, text4());
await tap4(act("back"));
check("...Back returns to the meal and adds nothing", text4().includes("Leftovers night.") && adds.length === 0, text4());
await tap4(act("site"));
addFails = true;
await tap4(act("site-add"));
check("...a save that fails says so and can be tried again", text4().includes("Couldn't add example.com. Try again.") && act("site-add") && !act("site-add").disabled, text4());
addFails = false;
await tap4(act("site-add"));
check("...Add it sends the site's name only, and the link is a button at once", adds.join() === "example.com,example.com" && text4().includes("Recipe on example.com") && !act("site"), `${adds.join()} ${text4()}`);
check("...and the other links are still there", d4.querySelectorAll("#sheet .link-chip").length === 3, String(d4.querySelectorAll("#sheet .link-chip").length));
dom4.window.close();

check("nothing threw", errors.length === 0, errors.join("; "));
console.log(failed === 0 ? "viewer-wiring: all checks hold" : `viewer-wiring: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
