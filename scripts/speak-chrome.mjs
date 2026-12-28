#!/usr/bin/env node
// Speak on the kitchen's Add event form (David, 2026-12-28), tried in Chrome with a made-up mic that plays a WAV.
// Checks: with no mic there is no Speak; a tap listens, it stops by itself after the talking, sends one WAV of the
// right kind and length, and the form is filled in with no keys until a field is tapped; Back, and a sheet closed
// while listening, close the mic and send nothing; an answer that comes after Back is dropped; Done ends it early; a
// mic that is refused is said in words. The mic must be closed each time. Exit 0 only if every check holds.
//
// Run: npm run demo:wall   (in another terminal)   then   node scripts/speak-chrome.mjs [shot-folder]
// Needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome at CHROME or /usr/bin/google-chrome.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toWav } from "../public/speak.mjs";

let puppeteer;
try {
  puppeteer = (await import("puppeteer-core")).default;
} catch {
  console.error("speak-chrome: needs puppeteer-core (npm i --no-save puppeteer-core)");
  process.exit(2);
}
const BASE = process.env.WALL || "http://127.0.0.1:8787";
const shots = process.argv[2];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "speak-"));
// A hissing room, then two seconds of a buzz with gaps like words from 1 s on, then the room again.
const talk = path.join(tmp, "talk.wav");
fs.writeFileSync(talk, toWav([Float32Array.from({ length: 16_000 * 10 }, (_v, i) => {
  const t = i / 16_000;
  const hiss = (Math.random() - 0.5) * 0.004;
  return t > 1 && t < 3 && t % 0.5 < 0.4 ? hiss + 0.4 * Math.sin(2 * Math.PI * 180 * t) * Math.sin(2 * Math.PI * 4 * t) : hiss;
})]));
let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? "ok  " : "FAIL"}  ${what}`); };

async function open(args, name) {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox", ...args], defaultViewport: { width: 1920, height: 1080 } });
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(() => {
    window.T = { tracks: [], sent: [], delay: 0 };
    const md = navigator.mediaDevices;
    const gum = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => { const s = await gum(c); window.T.tracks.push(...s.getTracks()); return s; };
    const real = window.fetch;
    window.fetch = async (url, init) => {
      if (String(url) !== "/api/speak") return real(url, init);
      window.T.sent.push({ type: init.headers["Content-Type"], bytes: init.body.length, riff: String.fromCharCode(...init.body.slice(0, 4)) });
      const r = await real(url, init);
      if (window.T.delay) await new Promise((d) => setTimeout(d, window.T.delay));
      return r;
    };
  });
  await page.goto(BASE + "/", { waitUntil: "load" });
  await wait(2000);
  await page.mouse.click(900, 500); // Wakes the screensaver.
  await wait(1200);
  const t = {
    page, browser,
    tap: async (sel) => { await page.evaluate((s) => document.querySelector(s).click(), sel); await wait(150); },
    has: (sel) => page.evaluate((s) => !!document.querySelector(s), sel),
    title: () => page.evaluate(() => document.querySelector("#sheet h2")?.textContent ?? ""),
    text: () => page.evaluate(() => document.querySelector("#sheet").textContent),
    mics: () => page.evaluate(() => window.T.tracks.map((x) => x.readyState)),
    sent: () => page.evaluate(() => window.T.sent),
    until: async (sel, ms) => page.waitForFunction((s) => !!document.querySelector(s), { timeout: ms }, sel).then(() => true, () => false),
    shot: async (what) => { if (shots) await page.screenshot({ path: path.join(shots, `speak-${name}-${what}.png`) }); },
  };
  await t.tap("#addbtn");
  await wait(600);
  return t;
}
const FAKE = ["--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${talk}%noloop`];
const ALLOWED = [...FAKE, "--use-fake-ui-for-media-stream"];

const runs = {
  async "no mic"(name) {
    const t = await open([], name);
    check(await t.has('[data-add="cancel"]'), "no mic: the form opens");
    check(!(await t.has('[data-add="speak"]')), "no mic: no Speak");
    return t;
  },
  async spoken(name) {
    const t = await open(ALLOWED, name);
    check(await t.has('[data-add="speak"]'), "a mic: Speak is there");
    await t.shot("1-form");
    await t.tap('[data-add="speak"]');
    check(await t.until('[data-add="speak-done"]:not([disabled])', 4000), "a tap listens");
    await wait(1600);
    const bars = await t.page.evaluate(() => [...document.querySelectorAll(".speak-bars i")].map((b) => parseFloat(b.style.height)));
    check(Math.max(...bars) > 40, `the bars follow the voice (highest ${Math.max(...bars)}%)`);
    await t.shot("2-listening");
    check(await t.until(".speak-said", 6000), "it stops by itself and fills in the form");
    const sent = await t.sent();
    const seconds = sent.length ? (sent[0].bytes - 44) / 32_000 : 0;
    check(sent.length === 1 && sent[0].type === "audio/wav" && sent[0].riff === "RIFF" && seconds > 3 && seconds < 7, `one WAV is sent, ${seconds} s long`);
    check((await t.mics()).join() === "ended", "the mic is closed");
    const text = await t.text();
    check(/You said: “Dentist for Casey on Tuesday at 3”/.test(text) && /Tuesday/.test(text) && /3:00/.test(text), "the form holds what was said");
    check(!(await t.has("#sheet .keys")), "no keys until a field is tapped");
    await t.shot("3-filled");
    await t.tap('[data-add-field="title"]');
    check(await t.has("#sheet .keys"), "a tap on Title brings the keys");
    await t.tap('[data-add="preview"]');
    await wait(500);
    check((await t.title()) === "Add this event?" && /Dentist/.test(await t.text()), "Preview shows it, and nothing is added before Add it");
    return t;
  },
  async left(name) {
    const t = await open(ALLOWED, name);
    await t.tap('[data-add="speak"]');
    await t.until('[data-add="speak-done"]:not([disabled])', 4000);
    await t.tap('[data-add="speak-back"]');
    check((await t.title()) === "Add event" && (await t.has("#sheet .keys")), "Back goes to the form as it was");
    check((await t.mics()).join() === "ended", "Back closes the mic");
    await t.tap('[data-add="speak"]');
    await t.page.keyboard.press("Escape");
    await wait(1500);
    check((await t.mics()).every((m) => m === "ended"), "leaving while the mic is still opening closes it too");
    check((await t.sent()).length === 0, "and nothing was sent");
    // Done, then Back before the answer.
    await t.page.evaluate(() => { window.T.delay = 1500; });
    await t.tap('[data-add="speak"]');
    await t.until('[data-add="speak-done"]:not([disabled])', 4000);
    await wait(500);
    await t.tap('[data-add="speak-done"]');
    check((await t.title()) === "One moment..." && (await t.sent()).length === 1, "Done ends it early and sends it");
    check((await t.mics()).every((m) => m === "ended"), "Done closes the mic");
    await t.tap('[data-add="speak-back"]');
    await wait(2000);
    check((await t.title()) === "Add event" && !(await t.has(".speak-said")), "an answer after Back is dropped");
    return t;
  },
  async refused(name) {
    const t = await open(FAKE, name);
    await t.browser.defaultBrowserContext().setPermission?.(BASE, { permission: { name: "microphone" }, state: "denied" }).catch(() => {});
    if (await t.has('[data-add="speak"]')) {
      await t.tap('[data-add="speak"]');
      check(await t.until("#sheet .banner-bad", 5000) && /The mic can't be used/.test(await t.text()), "a refused mic is said in words");
    } else check(false, "refused: Speak was not offered, so this was not tried");
    return t;
  },
};
for (const r of await Promise.allSettled(Object.entries(runs).map(async ([name, run]) => { const t = await run(name.replace(" ", "-")); await t.browser.close(); }))) if (r.status === "rejected") check(false, String(r.reason));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(bad ? `${bad} failed` : "all held");
process.exit(bad ? 1 : 0);
