#!/usr/bin/env node
// The phone site at iPhone sizes, in Chrome (David's brief, 2026-12-22, stage 4). Starts the demo phone site itself
// (scripts/demo-phone.ts: the real Worker, a made-up household) and checks, light and dark, at 320, 375, 390 and 430
// wide, every page a person opens:
//   - nothing wider than the screen; one heading; every control at least 44 px each way; no field under 16 px (an
//     iPhone zooms in on one); no words under 13 px; no script errors; every field has a name for a screen reader;
// and once, at 390:
//   - no connection: a form is not sent, the typed words stay and a line says so; opening a page gives Mantel's own
//     "No connection" page, and its button opens the page once there is a connection again;
//   - Skylight failing: Home, Calendar and Meals say so, with a way to try again, and Add Event keeps what was typed;
//   - an address that isn't there, and a form's own address opened by itself: a page with the way out;
//   - a keyboard up (the screen 300 px shorter): the field being typed in is on screen and not under the tab bar;
//   - a page that follows something (a note on its way to the wall): it catches up in place, keeps the focus, says when
//     it may be out of date, asks for nothing in the background, and ends at the sign-in when that has ended;
//   - Tab reaches the first control with a visible focus ring.
// Exit 0 only if every check holds. This is Chrome acting as a phone, not Safari on an iPhone: safe areas, the real
// keyboard, the Home Screen app, sign-in and notifications are only proven on a real one.
//
// Not part of `npm test` (it needs Chrome):  node scripts/phone-sizes-chrome.mjs [shot-folder]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("phone-sizes-chrome: needs Playwright and its Chromium");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startDemoPhone } = await import(path.join(repo, "scripts/demo-phone.ts"));
const PORT = 8800 + Math.floor(Math.random() * 90);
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

async function phone(width, scheme = "light", workers = "block") {
  const context = await browser.newContext({ viewport: { width, height: width < 380 ? 667 : 844 }, colorScheme: scheme, isMobile: true, hasTouch: true, serviceWorkers: workers });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${SITE}/demo/signin?as=Avery`);
  return { context, page, errors };
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };

/** What is wrong with the page as drawn, in words. */
const faults = () => {
  const out = [];
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== "hidden"; };
  const over = document.documentElement.scrollWidth - innerWidth;
  if (over > 0) out.push(`${over} px wider than the screen`);
  if (document.querySelectorAll("h1").length !== 1) out.push(`${document.querySelectorAll("h1").length} h1`);
  for (const e of document.querySelectorAll("a,button,summary,select,textarea,input:not([type=radio]):not([type=checkbox]):not([type=hidden])")) {
    if (!shown(e) || (getComputedStyle(e).display === "inline" && e.closest("p,dd,li"))) continue;
    const r = e.getBoundingClientRect();
    if (r.width < 43.5 || r.height < 43.5) out.push(`"${(e.textContent || e.name).trim().slice(0, 24)}" is ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  for (const e of document.querySelectorAll("select,textarea,input:not([type=hidden])")) {
    if (!["radio", "checkbox"].includes(e.type) && shown(e) && parseFloat(getComputedStyle(e).fontSize) < 16) out.push(`field ${e.name} under 16 px`);
    if (!e.labels?.length && !e.getAttribute("aria-label") && !e.getAttribute("aria-labelledby")) out.push(`field ${e.name} has no name`);
  }
  for (const e of document.querySelectorAll("a,button")) if (shown(e) && !e.textContent.trim() && !e.getAttribute("aria-label")) out.push(`${e.outerHTML.slice(0, 60)} has no name`);
  for (const e of document.querySelectorAll("main *")) {
    if (shown(e) && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 13) out.push(`"${e.textContent.trim().slice(0, 24)}" under 13 px`);
  }
  return [...new Set(out)];
};

const LONG = "https://example.com/averyveryverylongaddresswithnobreaksanywhereinit/abcdefghijklmnop";
const PAGES = ["", "calendar", "calendar?view=week", "calendar?view=month", "add", "meal-plan", "meal-plan/add", "family", "notes", "polls", "polls/new", "countdowns", "countdowns/add", "trivia", "photos", "house", "more", "more/name", "notifications", "setup", "setup?tab=skylight", "setup?tab=calendars", "setup?tab=texts", "setup?tab=photos", "not-a-page"];

try {
  // Something in every list, with long words.
  const first = await phone(390);
  await first.page.goto(`${SITE}/app/more/name`);
  await first.page.locator(".chip").first().click();
  await first.page.getByRole("button", { name: "Save" }).click();
  await first.page.goto(`${SITE}/app/polls/new`);
  await first.page.locator("[name=question]").fill("What should we have for dinner on Friday after practice?");
  await first.page.locator("[name=choice]").nth(0).fill("Tacos");
  await first.page.locator("[name=choice]").nth(1).fill("Homemade pizza with everything on it");
  await first.page.locator("main button[type=submit]").click();
  await first.page.goto(`${SITE}/app/countdowns/add`);
  await first.page.locator("input[type=text]").first().fill("Grandparents visit");
  await first.page.locator("input[type=date]").first().fill(new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10));
  await first.page.locator("main button[type=submit]").first().click();
  await first.page.goto(`${SITE}/app/notes`);
  await first.page.locator("textarea").fill(`Practice runs late.\n${LONG}`);
  await first.page.locator("main button[type=submit]").click();
  await first.context.close();

  for (const scheme of ["light", "dark"]) {
    for (const width of [320, 375, 390, 430]) {
      const { context, page, errors } = await phone(width, scheme);
      for (const name of PAGES) {
        await page.goto(`${SITE}/app/${name}`);
        const found = [...(await page.evaluate(faults)), ...errors.splice(0)];
        check(found.length === 0, `${scheme} ${width} /app/${name}: ${found.slice(0, 4).join("; ")}`);
        await shot(page, `${scheme}-${width}-${name.replace(/\W+/g, "-") || "home"}`);
      }
      await context.close();
    }
  }

  // No connection.
  {
    const { context, page } = await phone(390, "light", "allow");
    await page.goto(`${SITE}/app/notes`);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    // Loaded again, so the service worker has it (waitForFunction can't be used: the page's own rules refuse eval).
    await page.reload();
    await page.locator("textarea").fill("Back at six");
    await context.setOffline(true);
    await page.locator("main button[type=submit]").click();
    await page.waitForTimeout(300);
    check((await page.locator("[role=alert]").textContent().catch(() => ""))?.startsWith("No connection. Nothing was sent."), "offline: the form says nothing was sent");
    check((await page.locator("textarea").inputValue()) === "Back at six", "offline: the typed words stay");
    check(await page.locator("main button[type=submit]").isEnabled(), "offline: Send can be tapped again");
    await shot(page, "offline-form");
    await page.goto(`${SITE}/app/calendar`).catch(() => undefined);
    check((await page.locator("h1").textContent()) === "No connection", "offline: a page opens as Mantel's own No connection page");
    await shot(page, "offline-page");
    await context.setOffline(false);
    await page.getByRole("link", { name: "Try Again" }).click();
    await page.waitForLoadState();
    check((await page.locator("h1").textContent()) === "Calendar", "back online: Try Again opens the page that was asked for");
    await context.close();
  }

  // Skylight failing.
  {
    const { context, page } = await phone(390);
    await page.goto(`${SITE}/app/add`);
    await page.locator("[name=title]").fill("Dentist");
    for (const what of ["/calendar_events", "/meals/sittings", "/source_calendars", "/categories"]) demo.fake.failing.add(what);
    await page.locator("main button[type=submit]").last().click();
    await page.waitForLoadState();
    await page.waitForTimeout(500);
    check(await page.locator("[role=alert],.error").first().isVisible(), "Skylight failing: Add Event says something went wrong");
    check((await page.locator("[name=title]").first().inputValue().catch(() => "")) === "Dentist", "Skylight failing: Add Event keeps the title");
    await shot(page, "failing-add");
    for (const name of ["", "calendar", "meal-plan"]) {
      await page.goto(`${SITE}/app/${name}`);
      check(await page.locator(".error").first().isVisible().catch(() => false), `Skylight failing: /app/${name} says so`);
      check((await page.getByRole("link", { name: "Try Again" }).count()) > 0, `Skylight failing: /app/${name} offers Try Again`);
      const found = await page.evaluate(faults);
      check(found.length === 0, `Skylight failing: /app/${name}: ${found.join("; ")}`);
      await shot(page, `failing-${name || "home"}`);
    }
    demo.fake.failing.clear();
    await context.close();
  }

  // Dead ends.
  {
    const { context, page } = await phone(390);
    for (const name of ["not-a-page", "notes/send", "polls/add"]) {
      await page.goto(`${SITE}/app/${name}`);
      check((await page.getByRole("link", { name: "Go Home" }).count()) === 1, `/app/${name}: a page with the way out`);
    }
    await context.close();
  }

  // Following a note to the wall.
  {
    const { context, page, errors } = await phone(390);
    await context.request.get(`${SITE}/demo/wall?state=bad`);
    await page.goto(`${SITE}/app/notes`);
    await page.locator("textarea").fill("Bring towels");
    await page.locator("main button[type=submit]").click();
    await page.getByText("Waiting for the wall").waitFor();
    await page.evaluate(() => { window.sameDocument = true; });
    const link = page.locator("main a").last();
    await link.focus();
    const linkText = await link.textContent();
    let asked = 0;
    page.on("request", (r) => { if (r.resourceType() === "fetch") asked++; });
    await context.setOffline(true);
    await page.getByText("No connection. This may be out of date.").waitFor({ timeout: 12_000 });
    await shot(page, "following-offline");
    await context.setOffline(false);
    await page.getByText("This may be out of date.").waitFor({ state: "detached", timeout: 12_000 });
    await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); });
    await page.waitForTimeout(300);
    asked = 0;
    await page.waitForTimeout(7000);
    check(asked === 0, "following: nothing is asked for in the background");
    await context.request.get(`${SITE}/demo/wall?state=ok`);
    await page.waitForTimeout(11_000);
    await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event("visibilitychange")); });
    await page.locator("main").getByText("The wall has it").first().waitFor({ timeout: 3000 });
    check(await page.evaluate(() => window.sameDocument === true), "following: the page caught up without reloading");
    check((await page.evaluate(() => document.activeElement.textContent)) === linkText, "following: the focus stayed on the same link");
    const found = [...(await page.evaluate(faults)), ...errors];
    check(found.length === 0, `following: ${found.join("; ")}`);
    await page.goto(`${SITE}/app/trivia`);
    await context.clearCookies();
    await page.getByText("pick who you are").waitFor({ timeout: 14_000 });
    check(true, "following: a sign-in that ended opens the sign-in");
    await context.close();
  }

  // The keyboard, and Tab.
  for (const width of [320, 390]) {
    const { context, page } = await phone(width);
    const size = page.viewportSize();
    for (const [name, field] of [["add", "[name=title]"], ["add", "[name=location]"], ["notes", "textarea"], ["polls/new", "[name=choice] >> nth=1"], ["meal-plan/add", "[name=title]"], ["countdowns/add", "input[type=text]"]]) {
      await page.setViewportSize(size);
      await page.goto(`${SITE}/app/${name}`);
      const el = page.locator(field).first();
      if (!(await el.count())) { check(false, `${name}: no field ${field}`); continue; }
      await el.focus();
      await page.setViewportSize({ width, height: size.height - 300 });
      await el.evaluate((e) => e.scrollIntoView({ block: "nearest" }));
      const free = await el.evaluate((e) => {
        const r = e.getBoundingClientRect();
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height, 44) / 2);
        return r.top >= 0 && (at === e || e.contains(at));
      });
      check(free, `${width}, keyboard up, /app/${name} ${field}: the field can be seen`);
    }
    await page.setViewportSize(size);
    await page.goto(`${SITE}/app/`);
    await page.keyboard.press("Tab");
    check(await page.evaluate(() => document.activeElement !== document.body && parseFloat(getComputedStyle(document.activeElement).outlineWidth) >= 2), `${width}: Tab shows where it is`);
    await context.close();
  }
} catch (e) {
  bad++;
  console.log(`FAIL ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await browser.close();
  await demo.close();
}
console.log(bad ? `phone-sizes-chrome: ${bad} FAILED, ${held} held` : `phone-sizes-chrome: all ${held} checks hold`);
process.exit(bad ? 1 : 0);
