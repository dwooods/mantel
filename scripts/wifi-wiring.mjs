#!/usr/bin/env node
// Is the Wi-Fi sheet's wiring right on the real page? Bundles public/panel.mjs (with the real panel-render.mjs)
// and runs it in jsdom against the real public/index.html, with /api/* answered by a small fake that plays
// NetworkManager. Then it taps through Settings > Display > Wi-Fi the way a person does:
//   - the line shows the network the wall is on, and opens a sheet listing the networks;
//   - the network in use cannot be picked; a secured one asks for its password with the wall keyboard;
//   - Join is off until the password is usable, the password shows as dots, and it goes out only in the join's body;
//   - a failed join says so without blaming the password alone, names the network the wall went back to, and Try
//     again keeps what was typed; a refused one (an old list) says nothing changed, never "not on Wi-Fi";
//   - a good one says "The wall is on X now." and the Settings line follows;
//   - an open network joins at once, with no password; Escape steps back; Close forgets the password;
//   - with MANTEL_WIFI off (the route answers 404) there is no Wi-Fi line at all.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom). Run it after changing the Wi-Fi sheet or panel.mjs:
//   npm i --no-save jsdom && node scripts/wifi-wiring.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM, esbuild;
try {
  ({ JSDOM } = await import("jsdom"));
  esbuild = await import("esbuild");
} catch {
  console.error("wifi-wiring: needs jsdom (npm i --no-save jsdom); esbuild comes with vite");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

// "/panel-render.mjs" and "/measure.mjs" are served from public/ in the browser; do the same here.
const publicRoot = {
  name: "public-root",
  setup(build) {
    build.onResolve({ filter: /^\/[^/]+\.mjs$/ }, (a) => ({ path: path.join(root, a.path) }));
  },
};
const bundle = await esbuild.build({ entryPoints: [path.join(root, "panel.mjs")], bundle: true, format: "iife", write: false, plugins: [publicRoot] });
const code = bundle.outputFiles[0].text;
const html = fs.readFileSync(path.join(root, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<link[^>]*>/g, "");

const settings = {
  screensaver: { weather: true, clock: true, events: true, meals: true },
  // No schedule and no sleep: a run at night must not turn the page dark between taps.
  schedule: { enabled: false, weekdays: [], weekends: [] },
  sleep: { enabled: false, from: 1200, to: 420 },
  idleSeconds: 300,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 },
  textSize: "medium",
};
const OFF = process.argv.includes("--off");
const PASSWORD = "Correct horse $battery_9{~}";
const air = [
  { ssid: "Example Guest", signal: 80, secure: true, enterprise: false },
  { ssid: "Example Home", signal: 61, secure: true, enterprise: false, saved: true },
  { ssid: "Example Office", signal: 50, secure: true, enterprise: true },
  { ssid: "Example <Cafe>", signal: 30, secure: false, enterprise: false },
];
let current = "Example Home";
const joins = [];
let refuseSaved = false;
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const fakeFetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith("/api/settings")) return reply({ settings, persistent: true });
  if (u.startsWith("/api/version")) return reply({ fingerprint: "x" });
  if (u.startsWith("/api/wifi")) {
    if (OFF) return reply({ error: "off" }, 404);
    if (u === "/api/wifi") return reply({ available: true, current, busy: false });
    if (u === "/api/wifi/networks") return reply({ ok: true, networks: air.map((n) => ({ ...n, current: n.ssid === current })) });
    if (u === "/api/wifi/join" && opts.method === "POST") {
      const ask = JSON.parse(opts.body);
      joins.push({ ask, headers: opts.headers });
      await new Promise((r) => setTimeout(r, 40));
      const net = air.find((n) => n.ssid === ask.ssid);
      if (ask.password === "stale list") return reply({ ok: false, reason: "stale", back: null, tried: false, previous: null });
      if (net.saved && ask.password === "" && refuseSaved) return reply({ ok: false, reason: "wrong_password", back: current, tried: true, previous: current });
      if (net.secure && !(net.saved && ask.password === "") && ask.password !== PASSWORD) return reply({ ok: false, reason: "wrong_password", back: current, tried: true, previous: current });
      current = ask.ssid;
      return reply({ ok: true, current });
    }
  }
  return reply({}, 503);
};

const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true });
const { window } = dom;
window.fetch = fakeFetch;
const errors = [];
window.addEventListener("error", (e) => errors.push(e.message));
window.eval(code);

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
await tick(100);
const $ = (sel) => window.document.querySelector(sel);
const sheet = () => $("#sheet");
const tap = async (sel, wait) => {
  const el = $(sel);
  if (!el) throw new Error("nothing to tap: " + sel);
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await tick(wait);
};
// Types with the on-screen keys only: Shift for a capital, the "#+=" page for a symbol it lacks.
const type = async (text) => {
  const find = (c) => [...window.document.querySelectorAll("#sheet [data-key]")].find((k) => k.dataset.key === c);
  for (const ch of text) {
    if (ch === " ") { await tap('#sheet [data-key-act="space"]', 1); continue; }
    const lower = ch.toLowerCase();
    let k = find(ch) || (lower !== ch ? find(lower) : null);
    if (!k) { await tap('#sheet [data-key-act="sym"]', 1); k = find(ch); }
    if (!k) throw new Error("no key for " + ch);
    if (lower !== ch && !$('#sheet [data-key-act="shift"][aria-pressed="true"]')) { await tap('#sheet [data-key-act="shift"]', 1); k = find(lower); }
    k.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await tick(1);
  }
  if ($('#sheet [data-key-act="sym"][aria-label="Letters"]')) await tap('#sheet [data-key-act="sym"]', 1);
};
const key = async (k) => { window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true })); await tick(); };

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : detail ? "  (" + detail + ")" : ""}`);
};

await tap('#rail [data-view="settings"]');
await tap('[data-settings-tab="display"]', 60);
if (OFF) {
  check("with Wi-Fi settings off there is no Wi-Fi line", !$("[data-wifi-open]") && !/Wi-Fi/.test($("#pview").textContent));
  check("no script error on the way", errors.length === 0, errors.join("; "));
  console.log(failed === 0 ? "wifi-wiring (off): every check holds" : `wifi-wiring (off): ${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}
check("Display shows the Wi-Fi line with the network the wall is on", /Example Home/.test(($("[data-wifi-open]") || { textContent: "" }).textContent));

await tap("[data-wifi-open]", 60);
check("the sheet opens and lists the networks", !sheet().hidden && sheet().querySelectorAll("[data-wifi-pick]").length === 4, sheet().innerHTML.slice(0, 200));
check("a network's name is text, not markup", sheet().textContent.includes("Example <Cafe>") && !sheet().querySelector("cafe"));
await tap('#sheet [data-wifi-pick="1"]');
check("the network in use cannot be picked", !!$('#sheet [data-wifi-pick="1"]') && !$("#sheet .wifi-pw"));
await tap('#sheet [data-wifi-pick="2"]');
check("an enterprise network cannot be picked", !$("#sheet .wifi-pw"));

await tap('#sheet [data-wifi-pick="0"]');
check("a secured network asks for its password with the keyboard", !!$("#sheet .wifi-pw") && !!$("#sheet .keys") && /Join Example Guest/.test(sheet().textContent));
check("Join is off before anything is typed", $('#sheet [data-wifi="join"]').disabled === true);
await type("wrong one");
check("the password shows as dots", $("#sheet .wifi-pw").textContent.replace(/[^\u2022]/g, "").length === 9 && !sheet().innerHTML.includes("wrong"));
await tap('#sheet [data-wifi-show="on"]');
check("Show On shows what was typed", $("#sheet .wifi-pw").textContent.startsWith("wrong one"));
await tap('#sheet [data-wifi-show="off"]');
check("Join is on for a usable password", $('#sheet [data-wifi="join"]').disabled === false);
await tap('#sheet [data-wifi="join"]', 5);
check("while joining there is no Close and it says how long it can take", !$('#sheet [data-wifi="close"]') && /up to 3 minutes/.test(sheet().textContent));
await tick(80);
check("the join sent the network and the password, as JSON", joins.length === 1 && joins[0].ask.ssid === "Example Guest" && joins[0].ask.password === "wrong one" && /json/.test(joins[0].headers["Content-Type"]), JSON.stringify(joins));
check("a failed join says so and names where the wall is", /couldn't join Example Guest\. The password may be wrong/.test(sheet().textContent) && /back on Example Home/.test(sheet().textContent), sheet().textContent);
await tap('#sheet [data-wifi="retry"]');
check("Try again keeps what was typed", /^\u2022{9}/.test($("#sheet .wifi-pw").textContent));
for (let i = 0; i < 9; i++) await tap('#sheet [data-key-act="back"]', 1);
await type("stale list");
await tap('#sheet [data-wifi="join"]', 120);
check("a join refused for an old list says nothing changed, not off Wi-Fi", /out of date/.test(sheet().textContent) && /Nothing changed\. The wall is still on Example Home/.test(sheet().textContent) && !/isn't on Wi-Fi/.test(sheet().textContent) && !!$('#sheet [data-wifi="list"]'), sheet().textContent);
await tap('#sheet [data-wifi="list"]', 120);
await tap('#sheet [data-wifi-pick="0"]');
await type(PASSWORD);
await tap('#sheet [data-wifi="join"]', 120);
check("a good password joins and says so", /The wall is on Example Guest now/.test(sheet().textContent), sheet().textContent);
check("the second join carried the new password", joins.length === 3 && joins[2].ask.password === PASSWORD);
await tap('#sheet [data-wifi="close"]', 60);
check("Done closes the sheet and the Settings line follows", sheet().hidden && /Example Guest/.test($("[data-wifi-open]").textContent), $("[data-wifi-open]").textContent);

await tap("[data-wifi-open]", 60);
await tap('#sheet [data-wifi-pick="3"]', 120);
check("an open network joins at once with no password", joins.length === 4 && joins[3].ask.password === "" && /The wall is on Example <Cafe> now/.test(sheet().textContent), sheet().textContent);
await tap('#sheet [data-wifi="close"]', 60);

await tap("[data-wifi-open]", 60);
await tap('#sheet [data-wifi-pick="0"]');
await type("half typed");
await key("Escape");
check("Escape on the password goes back to the list", !$("#sheet .wifi-pw") && sheet().querySelectorAll("[data-wifi-pick]").length === 4);
await tap('#sheet [data-wifi-pick="0"]');
check("and the password is not kept", $("#sheet .wifi-pw").textContent.replace(/[^\u2022]/g, "") === "");
await key("x"); await key("y");
check("a real keyboard types into the password", $("#sheet .wifi-pw").textContent.replace(/[^\u2022]/g, "").length === 2);
await key("Escape");
await key("Escape");
check("Escape on the list closes the sheet", sheet().hidden);

current = "Example <Cafe>";
await tap("[data-wifi-open]", 60);
check("a saved network says Saved, not Password", /Example Home\s*Saved/.test(sheet().textContent), sheet().textContent);
await tap('#sheet [data-wifi-pick="1"]', 5);
check("a saved network joins at once, with no password step", !$("#sheet .wifi-pw") && /Joining Example Home/.test(sheet().textContent), sheet().textContent);
await tick(80);
check("the saved join sent no password", joins.at(-1).ask.ssid === "Example Home" && joins.at(-1).ask.password === "" && /The wall is on Example Home now/.test(sheet().textContent), JSON.stringify(joins.at(-1)));
await tap('#sheet [data-wifi="close"]', 60);

current = "Example <Cafe>";
refuseSaved = true;
await tap("[data-wifi-open]", 60);
await tap('#sheet [data-wifi-pick="1"]', 120);
check("a saved network turned away says so", /couldn't join Example Home/.test(sheet().textContent), sheet().textContent);
await tap('#sheet [data-wifi="retry"]');
check("Try again then asks for the password", !!$("#sheet .wifi-pw") && $('#sheet [data-wifi="join"]').disabled === true);
await type(PASSWORD);
await tap('#sheet [data-wifi="join"]', 120);
check("and joins with the typed password", joins.at(-1).ask.password === PASSWORD && /The wall is on Example Home now/.test(sheet().textContent), sheet().textContent);
await tap('#sheet [data-wifi="close"]', 60);

check("no script error on the way", errors.length === 0, errors.join("; "));
console.log(failed === 0 ? "wifi-wiring: every check holds" : `wifi-wiring: ${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
