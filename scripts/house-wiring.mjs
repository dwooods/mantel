#!/usr/bin/env node
// Is the House screen (thermostats and lights, David 2026-12-02) wired and laid out right? Runs the real server
// (dist/server.js) and the real page in Chrome at 1920x1080, with /api/* answered by fixtures, and checks:
//   - the rail's House button is hidden while nothing is set up, and shows once either service is;
//   - at Small, Medium and Large, with two thermostats (one in Heat · Cool, the busiest card) and four lights
//     (two offline), the screen fits with no scroll, the rail fits the screen, and every control is 48 px or more;
//   - a light card is one button: a tap sends {key, on: true} once, shows On (warm) while it is out, and keeps it;
//   - Mode, Eco and the fan are behind More (one card open at a time), and an open card still fits;
//   - offline devices go after the ones that can be switched;
//   - Eco On sends {key, eco: true} and the card shows Eco in place of the set point;
//   - Run the fan, 30 min, sends {key, fan: 30} and the card says when it stops;
//   - the first tap on a set point's + is sent at once; taps made while it is out go as one follow-up change;
//   - a refused change says so in a toast and puts the control back as it was;
//   - a section that could not be read says so with Try again, and one that is not set up is left out;
//   - the guest Wi-Fi's code is beside the lights, whole and 140 px or more, in both orientations, with nothing scrolling (smaller while More is open at Large);
//   - the free plan's end shows in the row under the header when it is near.
// Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs Chrome and a build). Run after changing the House screen:
//   npm run build && npm i --no-save puppeteer-core && CHROME=/path/to/chrome node scripts/house-wiring.mjs [shot-folder]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("house-wiring: needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome (CHROME=..., default /usr/bin/google-chrome)");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { qrSvg } = await import(path.join(repo, "dist/qr.js"));
const WIFI = { state: "ok", name: "Example guest network, 32 letters", qr: qrSvg(`WIFI:T:WPA;S:Example guest network, 32 letters;P:${"x".repeat(63)};;`) };
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const PORT = 8800 + Math.floor(Math.random() * 9);
const SHOTS = process.argv[2] || null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };

const K = (n) => String(n).repeat(16).slice(0, 16);
const thermo = (key, label, over = {}) => ({ key, label, online: true, scale: "F", ambient: 69, humidity: 41, mode: "heat", modes: ["heat", "cool", "heatcool", "off"], eco: false, canEco: true, ecoHeat: 62, ecoCool: 81, fan: true, fanUntil: null, hvac: "heating", heat: 68, cool: null, min: 50, max: 90, step: 1, ...over });
const light = (key, label, over = {}) => ({ key, label, online: true, on: false, canSwitch: true, kind: "light", ...over });
const soon = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
function fixture() {
  return {
    ok: true,
    data: {
      nest: { state: "ok", thermostats: [thermo(K(1), "Upstairs"), thermo(K(2), "Downstairs family room", { mode: "heatcool", heat: 66, cool: 76, hvac: "off" })] },
      lights: { state: "ok", renewBy: soon, renewSoon: true, devices: [light(K(3), "Outdoor lights"), light(K(4), "Side light", { on: true }), light(K(5), "Xmas plug", { online: false, on: null, kind: "plug" }), light(K(6), "Smart plug", { online: false, on: null, canSwitch: false, kind: "plug" })] },
    },
  };
}
let control = fixture();
let posts = [];
let refuse = null;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-house-"));
fs.mkdirSync(path.join(tmp, "media"));
const settingsFile = path.join(tmp, "settings.json");
let server = null;
let serverSettings = null;
async function startServer(textSize) {
  if (server) { server.kill(); await new Promise((r) => server.once("exit", r)); }
  fs.writeFileSync(settingsFile, JSON.stringify({ textSize, calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" }, sleep: { enabled: false, from: 1260, to: 390 } }));
  server = spawn(process.execPath, ["dist/server.js"], { cwd: repo, env: { ...process.env, SCREENSAVER_PORT: String(PORT), SCREENSAVER_MEDIA_DIR: path.join(tmp, "media"), MANTEL_SETTINGS_FILE: settingsFile }, stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/media`); if (r.ok) { serverSettings = (await r.json()).settings; return; } } catch { /* not yet */ }
    await wait(100);
  }
  throw new Error("server did not start");
}

const browser = await puppeteer.launch({ executablePath: CHROME, args: ["--no-sandbox", "--no-proxy-server"] });
async function open(width = 1920, height = 1080) {
  const p = await browser.newPage();
  await p.setViewport({ width, height });
  await p.setRequestInterception(true);
  p.on("request", (r) => {
    const u = new URL(r.url());
    const json = (body, status = 200) => r.respond({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (u.pathname === "/api/week") return json({ state: "ok", fetchedAt: new Date().toISOString(), data: { today: new Date().toISOString().slice(0, 10), timezone: "America/Los_Angeles", events: { status: "ok", items: [] }, meals: { status: "ok", items: [] }, profiles: { status: "ok", items: [] }, labels: { status: "ok", items: [] }, chores: { status: "ok", items: [] }, sources: { skylight: "ok", google: "ok" } } });
    if (u.pathname === "/api/media") return json({ items: [], settings: serverSettings });
    if (u.pathname === "/api/guide") return json({ state: "ok", babysitter: null, housesitter: null, wifi: true, contacts: "", notes: "", tasks: [], day: "", done: [] });
    if (u.pathname === "/api/guide/wifi") return json(WIFI);
    if (u.pathname === "/api/control") return json(control);
    if (u.pathname === "/api/control/switch" || u.pathname === "/api/control/thermostat") {
      const body = JSON.parse(r.postData() || "{}");
      posts.push({ path: u.pathname, body });
      return wait(400).then(() => {
        if (refuse) return json({ ok: false, reason: refuse });
        if (u.pathname.endsWith("switch")) {
          const d = control.data.lights.devices.find((x) => x.key === body.key);
          return json({ ok: true, light: { ...d, on: body.on } });
        }
        const t = control.data.nest.thermostats.find((x) => x.key === body.key);
        const { fan, ...rest } = body;
        return json({ ok: true, thermostat: { ...t, ...rest, ...(fan !== undefined ? { fanUntil: fan ? Date.now() + fan * 60000 : null } : {}) } });
      });
    }
    r.continue();
  });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle0" });
  await p.mouse.click(78, 820); // the empty rail: wakes the panel and presses nothing
  await wait(800);
  if (height > width) { await p.keyboard.press("Escape"); await wait(200); } // upright, that is a day: its sheet opened
  return p;
}
/** The guest Wi-Fi's code: its size, whether all of it is on screen, and whether anything is cut or scrolls. */
const code = (p) => p.evaluate(() => {
  const v = document.getElementById("pview"), svg = v.querySelector(".house-wifi svg");
  if (!svg) return null;
  const q = svg.getBoundingClientRect(), c = v.querySelector(".house-wifi").getBoundingClientRect(), b = v.getBoundingClientRect();
  return { shown: !!v.querySelector(".house-wifi p").offsetHeight, px: Math.round(Math.min(q.width, q.height)), whole: q.top >= c.top && q.bottom <= c.bottom && q.left >= c.left && q.right <= c.right && c.bottom <= b.bottom + 1 && c.right <= b.right + 1, scrolls: v.scrollHeight > v.clientHeight + 1 || v.scrollWidth > v.clientWidth + 1, name: v.querySelector(".house-wifi").textContent };
});
const codeOk = (c) => !!c && c.px >= 140 && c.whole && !c.scrolls && c.name.includes("Example guest network");
const railHome = (p) => p.evaluate(() => { const b = document.querySelector('#rail button[data-view="house"]'); return b ? { hidden: b.hidden, shown: b.getBoundingClientRect().height > 0, label: b.textContent.trim() } : null; });
const tap = async (p, sel) => { const el = await p.$(sel); if (!el) throw new Error(`no ${sel}`); const b = await el.boundingBox(); await p.mouse.click(b.x + b.width / 2, b.y + b.height / 2); };

try {
  // Nothing set up: no House button.
  control = { ok: true, data: { nest: { state: "not_set_up", thermostats: [] }, lights: { state: "not_set_up", devices: [], renewBy: null, renewSoon: false } } };
  await startServer("medium");
  let p = await open();
  const none = await railHome(p);
  check(none && none.hidden && !none.shown, "House is not in the rail while nothing is set up");
  await p.close();

  for (const size of ["small", "medium", "large"]) {
    control = fixture();
    await startServer(size);
    p = await open();
    const r = await railHome(p);
    check(r && !r.hidden && r.shown && r.label === "House", `${size}: House shows in the rail once set up, labelled House`);
    await tap(p, '#rail button[data-view="house"]');
    await wait(600);
    if (process.env.DEBUG) { console.log(await p.evaluate(() => [document.querySelector("#rail .on")?.dataset.view, document.getElementById("pview").innerHTML.slice(0, 300), document.getElementById("panel").hidden])); await p.screenshot({ path: "/tmp/claude-0/-home-user/e84fe46f-0fb3-59fd-9190-ea2a29615485/scratchpad/shots/dbg.png" }); }
    const m = await p.evaluate(() => {
      const view = document.getElementById("pview");
      const rail = [...document.querySelectorAll("#rail button")].filter((b) => !b.hidden);
      const small = [...view.querySelectorAll("button")].map((b) => b.getBoundingClientRect()).filter((b) => b.height < 48 || b.width < 48).length;
      const cut = [...view.querySelectorAll(".house-card h3, .house-light-name, .house-status, .house-status-quiet, .house-note, .house-inside, .house-summary-text")].filter((e) => e.scrollWidth > e.clientWidth + 1).length;
      return {
        cards: view.querySelectorAll(".house-card").length,
        fits: view.scrollHeight <= view.clientHeight + 1,
        railBottom: Math.max(...rail.map((b) => b.getBoundingClientRect().bottom)),
        small, cut,
        banner: document.getElementById("pbanner").textContent,
        addHidden: document.getElementById("addbtn").hidden,
        heatcool: view.querySelectorAll('[data-house-card="2222222222222222"] .house-set').length,
        offline: view.querySelectorAll(".house-offline").length,
        rows: view.querySelectorAll("[data-house-mode], [data-house-eco], [data-house-fan]").length,
        more: view.querySelectorAll("[data-house-more]").length,
        lastLights: [...view.querySelectorAll(".house-grid-lights > *")].slice(-2).map((e) => e.classList.contains("house-offline")),
        whiteButtons: [...view.querySelectorAll(".house-step, .house-more")].filter((b) => getComputedStyle(b).backgroundColor === "rgb(255, 255, 255)").length,
        tileH: Math.min(...[...view.querySelectorAll(".house-light")].map((e) => e.getBoundingClientRect().height)),
        tileBottom: Math.max(...[...view.querySelectorAll(".house-light")].map((e) => e.getBoundingClientRect().bottom)),
        viewBottom: view.getBoundingClientRect().bottom,
        icons: [...view.querySelectorAll(".house-light")].map((e) => (e.querySelector(".house-icon path")?.getAttribute("d") || "").startsWith("M9 2v5") ? "plug" : "bulb").join(","),
      };
    });
    check(m.cards === 7, `${size}: two thermostats, four lights and the guest Wi-Fi (${m.cards})`);
    check(m.fits, `${size}: the House screen fits with no scroll`);
    check(m.railBottom <= 1080, `${size}: the rail fits the screen (last button ends at ${Math.round(m.railBottom)})`);
    check(m.small === 0, `${size}: every control is at least 48 px (${m.small} smaller)`);
    check(m.cut === 0, `${size}: no name or line is cut`);
    check(m.banner.includes("Light control stops on"), `${size}: the free plan's end shows under the header`);
    check(m.addHidden, `${size}: no + Add on House`);
    check(m.heatcool === 2, `${size}: Heat · Cool shows both set points`);
    check(m.offline === 2, `${size}: offline devices show as offline`);
    check(m.rows === 0 && m.more === 2, `${size}: Mode, Eco and the fan stay behind More (${m.rows} shown, ${m.more} More)`);
    check(m.lastLights.every(Boolean), `${size}: offline devices go last`);
    check(m.whiteButtons === 0, `${size}: − / + and More are filled blue, not white (${m.whiteButtons} white)`);
    check(m.icons === "bulb,bulb,plug,plug", `${size}: plugs show a plug icon, lights a bulb (${m.icons})`);
    // With More closed the light tiles take the lower half: tall, and ending near the screen's foot.
    check(m.tileH >= 250 && m.viewBottom - m.tileBottom <= 260, `${size}: the light tiles fill the lower half (tiles ${Math.round(m.tileH)} px, ${Math.round(m.viewBottom - m.tileBottom)} px left below)`);
    const wifi = await code(p);
    check(codeOk(wifi) && (wifi.shown || size === "large"), `${size}: the guest Wi-Fi's code is beside the lights, whole (${JSON.stringify(wifi)})`);
    const tall = await open(1080, 1920);
    await tap(tall, '#rail button[data-view="house"]');
    await wait(600);
    const upright = await code(tall);
    check(codeOk(upright) && upright.shown, `${size}, portrait: so is it there (${JSON.stringify(upright)})`);
    if (SHOTS) await tall.screenshot({ path: path.join(SHOTS, `house-${size}-portrait.png`) });
    await tall.close();
    await tap(p, '[data-house-more="open"][data-house-key="2222222222222222"]');
    await wait(200);
    const openCode = await code(p);
    // At Large with the free plan's line on, an open More leaves one row: the code shrinks until More is closed again.
    check(codeOk(openCode) || (size === "large" && openCode.whole && !openCode.scrolls), `${size}: the code is still whole with More open (${JSON.stringify(openCode)})`);
    const opened = await p.evaluate(() => { const v = document.getElementById("pview"); const small = [...v.querySelectorAll("button")].map((b) => b.getBoundingClientRect()).filter((b) => b.height < 48 || b.width < 48).length; const cut = [...v.querySelectorAll(".house-light")].filter((t) => [...t.children].some((c) => c.getBoundingClientRect().bottom > t.getBoundingClientRect().bottom + 1 || c.getBoundingClientRect().top < t.getBoundingClientRect().top - 1)).length; return { rows: v.querySelectorAll('[data-house-card="2222222222222222"] [data-house-mode]').length, fits: v.scrollHeight <= v.clientHeight + 1, small, cut }; });
    check(opened.rows === 4 && opened.fits && opened.small === 0 && opened.cut === 0, `${size}: More opens Mode, Eco and the fan on the busiest card, still fitting, every control 48 px (${JSON.stringify(opened)})`);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `house-${size}-more.png`) });
    await tap(p, '[data-house-more="close"][data-house-key="2222222222222222"]');
    await wait(200);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `house-${size}.png`) });

    if (size === "medium") {
      posts = [];
      const card3 = '[data-house-card="3333333333333333"]';
      await tap(p, card3);
      await wait(100);
      const during = await p.evaluate((s) => ({ on: document.querySelector(s).getAttribute("aria-pressed"), warm: document.querySelector(s).classList.contains("house-light-on") }), card3);
      await wait(700);
      const after = await p.evaluate((s) => document.querySelector(s).getAttribute("aria-pressed"), card3);
      check(during.on === "true" && during.warm && after === "true", `a tap anywhere on a light card turns it on, warm, at once, and it stays (${JSON.stringify(during)} ${after})`);
      check(posts.length === 1 && JSON.stringify(posts[0].body) === JSON.stringify({ key: "3333333333333333", on: true }), `one switch request with {key, on: true} (${JSON.stringify(posts)})`);

      posts = [];
      const plus = '[data-house-set="heat"][data-house-key="1111111111111111"]:last-of-type';
      await tap(p, plus);
      await wait(100);
      check(posts.length === 1 && posts[0].body.heat === 69, `the first tap is sent at once, to 69° (${JSON.stringify(posts)})`);
      for (let i = 0; i < 2; i++) { await tap(p, plus); await wait(100); }
      const shown = await p.evaluate(() => document.querySelector('[data-house-card="1111111111111111"] .house-target').textContent);
      check(shown === "71°", `three taps on + show 71° at once (${shown})`);
      await wait(2000);
      const stays = await p.evaluate(() => document.querySelector('[data-house-card="1111111111111111"] .house-target').textContent);
      check(posts.length === 2 && posts[1].body.heat === 71 && posts[1].path.endsWith("thermostat"), `the taps made while it was out go as one change, to 71° (${JSON.stringify(posts)})`);
      check(stays === "71°", `71° stays after both answers (${stays})`);

      posts = [];
      refuse = "offline";
      const card4 = '[data-house-card="4444444444444444"]';
      await tap(p, card4);
      await wait(900);
      const back = await p.evaluate((s) => ({ on: document.querySelector(s).getAttribute("aria-pressed"), toast: document.getElementById("toast").hidden ? "" : document.getElementById("toast").textContent }), card4);
      check(back.on === "true" && back.toast === "That one is offline, so nothing changed.", `a refused change says so and goes back (${JSON.stringify(back)})`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, "house-refused.png") });
      refuse = null;

      await wait(3200); // let the toast go
      posts = [];
      await tap(p, '[data-house-more="open"][data-house-key="1111111111111111"]');
      await wait(200);
      await tap(p, '[data-house-eco="on"][data-house-key="1111111111111111"]');
      await wait(900);
      const eco = await p.evaluate(() => { const c = document.querySelector('[data-house-card="1111111111111111"]'); return { word: c.querySelector(".house-hero-word")?.textContent || "", sets: c.querySelectorAll("[data-house-set]").length }; });
      check(posts.length === 1 && JSON.stringify(posts[0].body) === JSON.stringify({ key: "1111111111111111", eco: true }), `Eco On sends {key, eco: true} (${JSON.stringify(posts)})`);
      check(eco.word.startsWith("Eco") && eco.word.includes("Keeps above 62°") && eco.sets === 0, `Eco shows in place of the set point (${JSON.stringify(eco)})`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, "house-eco.png") });

      posts = [];
      await tap(p, '[data-house-more="open"][data-house-key="2222222222222222"]');
      await wait(200);
      await tap(p, '[data-house-fan="30"][data-house-key="2222222222222222"]');
      await wait(900);
      const fan = await p.evaluate(() => { const c = document.querySelector('[data-house-card="2222222222222222"]'); return { until: c.querySelector(".house-fan-until")?.textContent || "", stop: !!c.querySelector('[data-house-fan="0"]') }; });
      check(posts.length === 1 && JSON.stringify(posts[0].body) === JSON.stringify({ key: "2222222222222222", fan: 30 }), `Run the fan 30 min sends {key, fan: 30} (${JSON.stringify(posts)})`);
      check(/^On until \d{1,2}:\d{2} [AP]M$/.test(fan.until) && fan.stop, `the fan says when it stops, with Stop (${JSON.stringify(fan)})`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, "house-fan.png") });
      const fitAfter = await p.evaluate(() => { const v = document.getElementById("pview"); return v.scrollHeight <= v.clientHeight + 1; });
      check(fitAfter, "the screen still fits with Eco and a fan timer showing");

      // The lights could not be read; thermostats not set up.
      control = { ok: true, data: { nest: { state: "not_set_up", thermostats: [] }, lights: { state: "unavailable", devices: [], renewBy: null, renewSoon: false } } };
      await tap(p, '#rail button[data-view="calendar"]');
      await wait(200);
      await tap(p, '#rail button[data-view="house"]');
      await wait(600);
      const failed = await p.evaluate(() => ({ text: document.getElementById("pview").textContent, retry: !!document.querySelector("[data-house-retry]"), sections: document.querySelectorAll(".house-section").length }));
      check(failed.sections === 2 /* the lights and the guest Wi-Fi */ && failed.retry && failed.text.includes("Couldn't reach the lights just now."), `a failed read says so with Try again, and a section not set up is left out (${JSON.stringify(failed)})`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, "house-failed.png") });
    }
    await p.close();
  }
} finally {
  await browser.close();
  if (server) server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
