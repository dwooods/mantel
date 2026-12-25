#!/usr/bin/env node
// Adding photos on the phone's Photos page, in Chrome (David, 2026-12-23), against the demo phone site
// (scripts/demo-phone.ts: the real Worker with a local store). The picture work happens in the browser, so only a
// browser can prove it:
//   - three files picked at once: a photo held sideways with a place written in it, a see-through PNG, and a file that
//     isn't a picture. The first two land, upright, at most 1920 on the longest side, with no place left; the third is
//     marked and stops nothing;
//   - the print sent is the one the wall works out for the same file (src/photo-ledger.ts), and picking the same file
//     again says "Already added";
//   - no connection: nothing is claimed, the words say so, and Try Again finishes it once there is one;
//   - Stop stops the rest; adding turned off says where to turn it on;
//   - with a NAS at home the file itself follows, byte for byte with its place; one that doesn't arrive says so, and Try
//     Those Again sends just that; a PNG isn't sent;
//   - a dish on its meal (2026-12-24): one small copy, upright, no place; a lost answer and Try Again make one photo;
//     Remove asks first; it never joins Photos;
//   - the grid's pictures load under the page's own rules, and nothing breaks at 320 and 390 wide.
// Exit 0 only if every check holds. Chrome acting as a phone: an iPhone's own picker and HEIC are only proven on one.
//
// Not part of `npm test` (it needs Chrome):  node --no-warnings scripts/phone-photos-chrome.mjs [shot-folder]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("phone-photos-chrome: needs Playwright and its Chromium");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startDemoPhone } = await import(path.join(repo, "scripts/demo-phone.ts"));
const { fingerprint } = await import(path.join(repo, "src/photo-ledger.ts"));
const PORT = 8900 + Math.floor(Math.random() * 90);
const SITE = `http://127.0.0.1:${PORT}`;
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
let bad = 0;
let held = 0;
const check = (ok, what) => {
  if (ok) { held++; return; }
  bad++;
  console.log(`FAIL ${what}`);
};

const demo = await startDemoPhone({ port: PORT, wallPort: null });
const browser = await chromium.launch();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "phone-photos-"));
const PLACE = "PLACE-51.0001-0.0002";

/** Made-up pictures, drawn here. */
async function picture(page, type, w, h, hue) {
  const b64 = await page.evaluate(async ([type, w, h, hue]) => {
    const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
    const x = c.getContext("2d");
    if (type === "image/jpeg") { x.fillStyle = `hsl(${hue} 45% 70%)`; x.fillRect(0, 0, w, h); }
    x.fillStyle = `hsl(${hue} 60% 40%)`; x.beginPath(); x.arc(w / 2, h, h * 0.55, 0, 7); x.fill();
    x.fillStyle = "#c00"; x.fillRect(0, 0, w / 4, h / 4); // the corner that shows which way up it is
    return c.toDataURL(type, 0.9).split(",")[1];
  }, [type, w, h, hue]);
  return Buffer.from(b64, "base64");
}
/** An Exif segment: orientation 6 (turn a quarter clockwise), then the place as loose text. */
function withExif(jpeg) {
  const tiff = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from("Exif\0\0"), tiff, Buffer.from(PLACE)]);
  const len = body.length + 2;
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, len >> 8, len & 255]), body, jpeg.subarray(2)]);
}
const save = (name, bytes) => { const f = path.join(tmp, name); fs.writeFileSync(f, bytes); return f; };
const bucket = await demo.mf.getR2Bucket("PHOTO_BACKUP");
const keys = async (prefix) => (await bucket.list({ prefix })).objects.map((o) => o.key);
const done = (page) => page.locator("#p-done").waitFor({ state: "visible", timeout: 30_000 });
const words = (page) => page.locator(".go-words > span").allTextContents();

try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && /Content Security/.test(m.text())) errors.push(m.text()); });
  const maker = await context.newPage();
  const sideways = save("sideways.jpg", withExif(await picture(maker, "image/jpeg", 4000, 3000, 200)));
  const png = save("clear.png", await picture(maker, "image/png", 300, 200, 30));
  const broken = save("broken.jpg", Buffer.from("not a picture"));
  const more = [];
  for (let i = 0; i < 4; i++) more.push(save(`more-${i}.jpg`, await picture(maker, "image/jpeg", 2400, 1800, i * 80)));
  check(fs.readFileSync(sideways).includes(PLACE), "the test photo has a place in it to begin with");

  await page.goto(`${SITE}/demo/signin?as=Avery`);
  await page.goto(`${SITE}/app/photos`);
  check(await page.getByText("No photos yet.").isVisible(), "empty: says so");
  if (shots) await page.screenshot({ path: path.join(shots, "empty.png") });

  await page.locator("#p-files").setInputFiles([sideways, png, broken]);
  await done(page);
  check((await page.locator("#p-title").textContent()) === "Added 2 photos, 1 not added", `the end says how it went: ${await page.locator("#p-title").textContent()}`);
  check((await words(page)).join("|") === "Added|Added|This photo couldn't be opened here.", `each photo says how it went: ${await words(page)}`);
  if (shots) await page.screenshot({ path: path.join(shots, "added.png") });
  const stored = await keys("photos/");
  check(stored.length === 2, "two photos stored");
  const sizes = [];
  for (const k of stored) {
    const b = Buffer.from(await (await bucket.get(k)).arrayBuffer());
    check(!b.includes(PLACE) && !b.includes("Exif"), "no place or Exif left in a stored photo");
    sizes.push(await maker.evaluate(async (s) => {
      const i = new Image(); i.src = `data:image/jpeg;base64,${s}`; await i.decode();
      const c = Object.assign(document.createElement("canvas"), { width: i.naturalWidth, height: i.naturalHeight });
      const x = c.getContext("2d"); x.drawImage(i, 0, 0);
      const at = (px, py) => [...x.getImageData(px, py, 1, 1).data.slice(0, 3)];
      return { size: `${i.naturalWidth}x${i.naturalHeight}`, topRight: at(i.naturalWidth - 9, 9), bottomRight: at(i.naturalWidth - 3, 90) };
    }, b.toString("base64")));
  }
  const up = sizes.find((s) => s.size === "1440x1920");
  check(up && up.topRight[0] > 150 && up.topRight[1] < 60, `the sideways photo stands upright: ${JSON.stringify(sizes)}`);
  const clear = sizes.find((s) => s.size === "300x200");
  check(clear && clear.bottomRight.every((v) => v > 240), "a see-through picture is on white, at its own size");
  const print = await fingerprint(sideways, fs.statSync(sideways).size);
  check((await keys("seen/")).includes(`seen/${print}`), "the print is the wall's own for the same file");

  // The grid, and one photo.
  await page.locator("#p-done").click();
  await page.waitForLoadState("networkidle");
  const drawn = () => page.evaluate(() => [...document.querySelectorAll("main img")].map((i) => i.complete && i.naturalWidth > 0));
  check((await drawn()).length === 2 && (await drawn()).every(Boolean), "the grid's pictures load");
  await page.locator(".pic").first().click();
  await page.waitForLoadState("networkidle");
  check((await drawn()).every(Boolean), "one photo loads whole");
  if (shots) await page.screenshot({ path: path.join(shots, "one.png") });

  // The same file again.
  await page.goto(`${SITE}/app/photos`);
  await page.locator("#p-files").setInputFiles([sideways]);
  await done(page);
  check((await words(page))[0] === "Already added" && (await keys("photos/")).length === 2, "the same file again is not a second photo");

  // No connection, then again.
  await context.setOffline(true);
  await page.locator("#p-files").setInputFiles(more.slice(0, 2));
  await done(page);
  check((await page.locator("#p-title").textContent()) === "No photos added", "no connection: claims nothing");
  check((await page.locator("#p-note").textContent()).startsWith("No answer."), "no connection: says what to do");
  if (shots) await page.screenshot({ path: path.join(shots, "offline.png") });
  await context.setOffline(false);
  await page.locator("#p-again").click();
  await page.locator("#p-done").waitFor({ state: "hidden" }).catch(() => undefined);
  await done(page);
  check((await page.locator("#p-title").textContent()) === "Added 2 photos" && (await keys("photos/")).length === 4, "Try Again finishes it");

  // An answer that is lost after the photo arrived: trying again doesn't add it twice.
  await page.route("**/app/photos/add", async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await page.locator("#p-files").setInputFiles([more[2]]);
  await done(page);
  check((await words(page))[0] === "Not added" && (await keys("photos/")).length === 5, "a lost answer isn't called added");
  await page.locator("#p-again").click();
  await page.getByText("Already added").waitFor();
  check((await keys("photos/")).length === 5, "trying again after a lost answer adds nothing twice");

  // Stop.
  await page.route("**/app/photos/add", async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.abort().catch(() => undefined); }, { times: 1 });
  await page.locator("#p-files").setInputFiles([more[3], broken, png]);
  await page.locator("#p-title").getByText("Adding 1 of 3").waitFor();
  if (shots) await page.screenshot({ path: path.join(shots, "adding.png") });
  await page.locator("#p-stop").click();
  await done(page);
  check((await words(page)).join("|") === "Stopped|Not added|Not added", `Stop stops the rest: ${await words(page)}`);

  // The full size, for the NAS.
  await bucket.put("settings/originals.json", `{"on":true}`);
  await page.reload();
  const big = save("big.jpg", withExif(await picture(maker, "image/jpeg", 2600, 1900, 120)));
  await page.locator("#p-files").setInputFiles([big, save("shot.png", await picture(maker, "image/png", 500, 400, 50))]);
  await done(page);
  check((await words(page)).join("|") === "Added|Added", `full size: both added: ${await words(page)}`);
  const wholes = await keys("originals/");
  check(wholes.length === 1, `only the photo's full size is sent, not the PNG's: ${wholes}`);
  check(wholes[0] && Buffer.from(await (await bucket.get(wholes[0])).arrayBuffer()).equals(fs.readFileSync(big)), "the full size is the phone's own file, place and all");
  const lost = save("lost.jpg", await picture(maker, "image/jpeg", 2500, 1900, 300));
  await page.route("**/app/photos/original/**", (route) => route.abort(), { times: 1 });
  await page.locator("#p-files").setInputFiles([lost]);
  await done(page);
  check((await page.locator("#p-title").textContent()) === "Added 1 photo" && (await words(page))[0] === "Added, but not its full size", "a full size that doesn't arrive: the photo is in, and it says so");
  check((await page.locator("#p-note").textContent()).includes("missing the full size"), "and says what to do");
  if (shots) await page.screenshot({ path: path.join(shots, "part.png") });
  await page.locator("#p-again").click();
  await page.getByText("Already added").waitFor();
  await done(page);
  check((await keys("originals/")).length === 2 && !(await page.locator("#p-again").isVisible()), "Try Again sends just the full size");
  await bucket.put("settings/usage.json", JSON.stringify({ bytes: 6e9, at: Date.now() }));
  await page.locator("#p-files").setInputFiles([save("room.jpg", await picture(maker, "image/jpeg", 2400, 1900, 10))]);
  await done(page);
  check((await words(page))[0] === "Added. No room for its full size just now.", `no room for the full size: ${await words(page)}`);
  await bucket.put("settings/usage.json", JSON.stringify({ bytes: 8.5e9, at: Date.now() }));
  await page.locator("#p-files").setInputFiles([save("none.jpg", await picture(maker, "image/jpeg", 2400, 1900, 20))]);
  await page.locator("#p-note.error").waitFor();
  check((await page.locator("#p-note").textContent()).startsWith("Photo storage is full."), "storage full: says so");
  if (shots) await page.screenshot({ path: path.join(shots, "full.png") });
  await bucket.delete("settings/usage.json");
  await bucket.delete("settings/originals.json");

  // Turned off.
  await bucket.put("settings/backup.json", `{"on":false}`);
  await page.locator("#p-files").setInputFiles([more[3]]);
  await page.locator("#p-note.error").waitFor();
  check((await page.locator("#p-note").textContent()).startsWith("Adding photos is turned off."), "turned off: says where to turn it on");
  await bucket.delete("settings/backup.json");

  // The dish, on its meal.
  const dinner = async () => {
    await page.goto(`${SITE}/app/meal-plan`);
    await page.getByRole("button", { name: "View Meal" }).click();
    await page.locator("#mp-form, .dish").first().waitFor();
    await page.waitForLoadState("networkidle");
  };
  const inPhotos = (await keys("photos/")).length;
  await dinner();
  await page.locator("#mp-file").setInputFiles([broken]);
  await page.locator("#mp-say.error").waitFor();
  check((await page.locator("#mp-say").textContent()) === "This photo couldn't be opened here." && (await page.locator(".pick-photo").isVisible()), "a dish that isn't a picture: says so, and another can be picked");
  await page.route("**/app/meal-plan/photo/add", async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await page.locator("#mp-file").setInputFiles([sideways]);
  await page.locator("#mp-again").waitFor();
  check((await page.locator("#mp-say").textContent()).startsWith("No answer."), "a dish whose answer is lost: says what to do");
  if (shots) await page.screenshot({ path: path.join(shots, "dish-lost.png"), fullPage: true });
  await page.locator("#mp-again").click();
  await page.locator(".dish").waitFor();
  const dishes = await keys("meals/");
  check(dishes.length === 1 && (await page.locator(".dish").count()) === 1, `Try Again makes one photo: ${dishes}`);
  const dish = Buffer.from(await (await bucket.get(dishes[0])).arrayBuffer());
  const size = await maker.evaluate(async (s) => { const i = new Image(); i.src = `data:image/jpeg;base64,${s}`; await i.decode(); return `${i.naturalWidth}x${i.naturalHeight}`; }, dish.toString("base64"));
  check(size === "900x1200" && !dish.includes(PLACE), `the dish is small, upright and has no place in it: ${size}`);
  for (const f of more.slice(0, 2)) {
    const had = await page.locator(".dish").count();
    await page.locator("#mp-file").setInputFiles([f]);
    await page.waitForFunction((n) => document.querySelectorAll(".dish").length > n, had);
  }
  check((await keys("photos/")).length === inPhotos && (await keys("inbox/")).length <= inPhotos, "a dish never joins Photos");
  for (const [width, scheme, large] of [[390, "light", false], [390, "dark", false], [320, "light", false], [320, "light", true]]) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: scheme });
    await dinner();
    if (large) await page.addStyleTag({ content: ":root{font-size:34px!important}" });
    await page.evaluate(() => document.querySelectorAll("img").forEach((i) => { i.loading = "eager"; }));
    await page.waitForLoadState("networkidle");
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    const small = await page.evaluate(() => [...document.querySelectorAll(".dish,.pick-photo")].filter((b) => b.getBoundingClientRect().height < 44 || b.getBoundingClientRect().width < 44).length);
    check(over <= 0 && small === 0 && (await drawn()).length === 3 && (await drawn()).every(Boolean), `dishes ${scheme} ${width}${large ? " large" : ""}: ${over} px over, ${small} too small, drawn ${await drawn()}`);
    if (shots) await page.screenshot({ path: path.join(shots, `dishes-${width}-${scheme}${large ? "-large" : ""}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await dinner();
  await page.locator(".dish").first().click();
  await page.locator(".dish-whole").waitFor();
  if (shots) await page.screenshot({ path: path.join(shots, "dish-one.png") });
  await page.getByRole("button", { name: "Remove Photo" }).click();
  await page.getByRole("heading", { name: "Remove this photo?" }).first().waitFor();
  if (shots) await page.screenshot({ path: path.join(shots, "dish-remove.png") });
  await page.getByRole("button", { name: "Remove Photo" }).click();
  await page.locator(".dish").first().waitFor();
  check((await page.locator(".dish").count()) === 2 && (await keys("meals/")).length === 3, "Remove asks first, takes it off the meal and leaves the stored copy");

  for (const [width, scheme] of [[320, "light"], [320, "dark"], [390, "light"], [390, "dark"]]) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`${SITE}/app/photos`, { waitUntil: "networkidle" });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check(over <= 0, `${width}: ${over} px wider than the screen`);
    if (shots) await page.screenshot({ path: path.join(shots, `grid-${width}-${scheme}.png`) });
  }
  check(errors.length === 0, `no script or page-rule errors: ${errors.slice(0, 2)}`);
} finally {
  await browser.close();
  await demo.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(bad ? `${bad} failed, ${held} held` : `all ${held} checks hold`);
process.exit(bad ? 1 : 0);
