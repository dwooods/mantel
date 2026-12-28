#!/usr/bin/env node
// The house guide's two boxes on the phone (worker/guide-edit-script.ts), typed and pasted into as a person would, in
// Chrome, against the demo phone site (the real Worker, a made-up household). It checks what is kept, read back from the
// page after Save:
//   - opening and saving changes nothing; Bold and Heading do and undo what they say, from the button and the keyboard;
//   - a page pasted from Google Docs or a web page keeps its headings, bold, lists and links, and nothing else runs or shows;
//   - too much text is said and not sent; with no script the boxes still work; Cancel still asks;
//   - the buttons stay in view over a long page, and nothing is wider than a 320 px screen.
// Exit 0 only if every check holds. Not Safari on an iPhone: its keyboard, its own Bold menu and its paste are only proven there.
//
// Not part of `npm test` (it needs Chrome):  node scripts/guide-edit-chrome.mjs [shot-folder]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {
  console.error("guide-edit-chrome: needs Playwright and its Chromium");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startDemoPhone } = await import(path.join(repo, "scripts/demo-phone.ts"));
const PORT = 8900 + Math.floor(Math.random() * 90);
const SITE = `http://127.0.0.1:${PORT}`;
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
let bad = 0, held = 0;
const check = (ok, what) => { if (ok) held++; else { bad++; console.log(`FAIL ${what}`); } };
const same = (got, want, what) => check(got === want, `${what}\n   got  ${JSON.stringify(got)}\n   want ${JSON.stringify(want)}`);

const demo = await startDemoPhone({ port: PORT, wallPort: null, google: true });
const browser = await chromium.launch();
const errors = [];
async function phone(more = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "block", deviceScaleFactor: 2, ...more });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`${SITE}/demo/signin?as=Avery`);
  return page;
}
const EDIT = `${SITE}/app/guide/edit`;
const notes = (p) => p.locator("#notes .rich");
const button = (p, name) => p.locator("#notes").getByRole("button", { name });
/** The browser tells a page about the cursor a moment later. */
const pressed = (p, name, on) => p.waitForFunction(([n, want]) => [...document.querySelectorAll("#notes .fmt button")].find((b) => b.textContent === n).getAttribute("aria-pressed") === want, [name, String(on)], { timeout: 2000 }).then(() => true, () => false);
const marks = (p) => p.locator("[name=notes]").evaluate((a) => a.value);
/** Saves, and gives what the page then has in its box. */
async function saved(p) {
  await p.getByRole("button", { name: "Save" }).click();
  await p.waitForURL(/m=saved/);
  await p.goto(EDIT);
  return marks(p);
}
async function empty(p) {
  await p.goto(EDIT);
  await notes(p).click();
  await p.keyboard.press("Control+A");
  await p.keyboard.press("Backspace");
}
const paste = (p, data) => notes(p).evaluate((box, d) => {
  const t = new DataTransfer();
  for (const [k, v] of Object.entries(d)) t.setData(k, v);
  // True when the page took it: left to the browser, the HTML itself would go in.
  return !box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: t, bubbles: true, cancelable: true }));
}, data);

try {
  const p = await phone();
  await p.goto(EDIT);
  const first = await marks(p);
  check(first.startsWith("# Dog\nOne scoop"), "the demo's guide is in the box");
  same(await notes(p).locator("h3").first().textContent(), "Dog", "a heading shows as a heading, without its mark");
  check((await p.locator("textarea").filter({ visible: true }).count()) === 0, "each box is there once");
  if (shots) await p.screenshot({ path: path.join(shots, "edit-390.png") });
  await notes(p).click();
  await p.keyboard.press("End");
  await p.keyboard.type("x");
  await p.keyboard.press("Backspace");
  same(await saved(p), first, "opening, touching and saving changes nothing");

  // Typing, with the buttons.
  await empty(p);
  await button(p, "Heading").tap();
  await p.keyboard.type("Cat");
  check((await pressed(p, "Heading", true)) && (await button(p, "Bold").isDisabled()), "in a heading, Heading is on and Bold rests");
  await p.keyboard.press("Enter");
  check(await pressed(p, "Heading", false), "the line after a heading is ordinary");
  await p.keyboard.type("Feed ");
  await button(p, "Bold").tap();
  check(await pressed(p, "Bold", true), "Bold is on");
  await p.keyboard.type("twice ");
  await button(p, "Bold").tap();
  await p.keyboard.type("a day");
  await p.keyboard.press("Enter");
  await p.keyboard.press("Enter");
  await p.keyboard.type("<i>x</i> & y");
  same(await saved(p), "# Cat\nFeed **twice** a day\n\n<i>x</i> & y", "typed text, with a heading, bold and a blank line");
  const shown = await (await p.goto(`${SITE}/app/guide`), p.locator("main").innerHTML());
  check(shown.includes('<h4 class="g-sub">Cat</h4>') && shown.includes("<b>twice</b>") && !shown.includes("<i>x"), "the guide shows it so");

  // Undoing them, on picked words.
  await p.goto(EDIT);
  await notes(p).locator("h3").click();
  await button(p, "Heading").tap();
  await notes(p).locator("b").dblclick();
  await p.keyboard.press("Control+B");
  await p.keyboard.press("Control+I");
  await p.keyboard.press("Control+U");
  check((await notes(p).locator("i,em,u").count()) === 0, "no italics or underline, which would be gone after Save");
  same(await saved(p), "Cat\nFeed twice a day\n\n<i>x</i> & y", "Heading and Bold come off again");
  await notes(p).locator("div").first().click();
  await p.keyboard.press("Control+A");
  await button(p, "Bold").tap();
  same(await marks(p), "**Cat**\n**Feed twice a day**\n\n**<i>x</i> & y**", "Bold on several lines marks each");

  // Pasting.
  const GOOGLE = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><h1 dir="ltr"><span style="font-size:20pt;font-weight:400;">Dog</span></h1><p dir="ltr"><span style="font-weight:400;">One </span><span style="font-weight:700;">big</span><span style="font-weight:400;">\n scoop</span></p><br /><ul><li dir="ltr"><p role="presentation"><span style="font-weight:400;">Leash by the door</span></p></li><li><p><span>Towel</span></p></li></ul><p><a href="https://example.com/vet"><span>The vet</span></a> <a href="https://example.com/">example.com</a></p></b>';
  await empty(p);
  check(await paste(p, { "text/html": GOOGLE, "text/plain": "no" }), "a paste is never left to the browser");
  same(await marks(p), "# Dog\nOne **big** scoop\n\n\u2022 Leash by the door\n\u2022 Towel\nThe vet (https://example.com/vet) example.com", "a page pasted from Google Docs");
  await empty(p);
  await p.keyboard.type("Before after");
  for (let i = 0; i < 5; i++) await p.keyboard.press("ArrowLeft");
  await paste(p, { "text/html": "<strong>mid</strong>", "text/plain": "mid" });
  same(await marks(p), "Before **mid**after", "a few words pasted into a line stay in it");
  await empty(p);
  await p.keyboard.type("Top");
  await p.keyboard.press("Enter");
  await paste(p, { "text/html": "<h2>Trash</h2><p>Blue bin</p>", "text/plain": "no" });
  same(await marks(p), "Top\n# Trash\nBlue bin", "a heading pasted on a line of its own");
  await empty(p);
  await paste(p, { "text/plain": "One\r\nTwo\r\n\r\n\r\n\r\nThree" });
  same(await marks(p), "One\nTwo\n\nThree", "plain text keeps its lines");
  await empty(p);
  await paste(p, { "text/html": '<img src=x onerror="window.ran=1"><script>window.ran=1</script><style>p{}</style><p onclick="window.ran=1">Safe <a href="javascript:window.ran=1">link</a></p><table><tr><td>Vet</td><td>555-0123</td></tr></table>', "text/plain": "no" });
  await p.waitForTimeout(100);
  same(await marks(p), "Safe link\nVet  555-0123", "only the words of a page come in");
  check(!(await p.evaluate(() => window.ran)) && (await notes(p).locator("img,script,a,table,[onclick]").count()) === 0, "nothing pasted runs or is kept as HTML");

  // Too much.
  await empty(p);
  await paste(p, { "text/plain": "x".repeat(12_005) });
  check((await p.locator("#notes .error").textContent()).startsWith("This is 5 letters too long"), "too much is said at once");
  await p.getByRole("button", { name: "Save" }).click();
  await p.waitForTimeout(300);
  check(p.url() === EDIT && (await marks(p)).length === 12_005, "and is not sent or cut");
  await notes(p).click();
  await p.keyboard.press("Control+End");
  for (let i = 0; i < 5; i++) await p.keyboard.press("Backspace");
  check(!(await p.locator("#notes .error").isVisible()), "the words go once it fits");
  await p.locator(".cancel").first().click();
  check(await p.getByRole("button", { name: "Keep Editing" }).isVisible(), "Cancel asks before it drops them");
  await p.getByRole("button", { name: "Discard" }).click();

  // How it sits on a phone.
  await p.goto(EDIT);
  await notes(p).click();
  await paste(p, { "text/plain": Array.from({ length: 80 }, (_v, i) => `Line ${i} averyveryverylongwordwithnobreaksanywhereinitatallnotone`).join("\n") });
  for (const width of [320, 390]) {
    await p.setViewportSize({ width, height: 844 });
    await notes(p).locator("div").nth(50).scrollIntoViewIfNeeded();
    const at = await p.evaluate(() => { const b = document.querySelector("#notes .fmt").getBoundingClientRect(), n = document.querySelector(".nav-bar").getBoundingClientRect(); const small = [...document.querySelectorAll(".fmt button")].filter((x) => x.getBoundingClientRect().height < 43.5 || x.getBoundingClientRect().width < 43.5).length; return { top: b.top, nav: n.bottom, over: document.documentElement.scrollWidth - innerWidth, small }; });
    check(Math.abs(at.top - at.nav) <= 6 && at.over <= 0 && !at.small, `at ${width} the buttons stay under the bar, big enough, nothing wider ${JSON.stringify(at)}`);
    if (shots) await p.screenshot({ path: path.join(shots, `edit-long-${width}.png`) });
  }

  // Without the script the boxes are what they were.
  const plain = await phone({ javaScriptEnabled: false });
  await plain.goto(EDIT);
  await plain.locator("[name=notes]").fill("# Fish\nA **pinch**");
  await plain.getByRole("button", { name: "Save" }).click();
  await plain.goto(EDIT);
  same(await plain.locator("[name=notes]").inputValue(), "# Fish\nA **pinch**", "with no script, the marks are typed");
  const dark = await phone({ colorScheme: "dark" });
  await dark.goto(EDIT);
  if (shots) await dark.screenshot({ path: path.join(shots, "edit-dark.png") });
  check(errors.length === 0, `no page errors: ${errors.join("; ")}`);
} finally {
  await browser.close();
  await demo.close();
}
console.log(bad === 0 ? `guide-edit-chrome: all ${held} checks hold` : `guide-edit-chrome: ${bad} failed, ${held} held`);
process.exit(bad === 0 ? 0 : 1);
