#!/usr/bin/env node
// The phone site at iPhone sizes, in Chrome (David's brief, 2026-12-22, stage 4). Starts the demo phone site itself
// (scripts/demo-phone.ts: the real Worker, a made-up household) and checks, light and dark, at 320, 375, 390, 402
// and 430 wide, every page a person opens:
//   - nothing wider than the screen; one heading; every control at least 44 px each way; no field under 16 px (an
//     iPhone zooms in on one); no words under 13 px; no script errors; every field has a name for a screen reader;
// and once, at 390:
//   - no connection: a form is not sent, the typed words stay and a line says so; opening a page gives Mantel's own
//     "No connection" page, and its button opens the page once there is a connection again;
//   - Skylight failing: Home, Calendar and Meals say so, with a way to try again, and Add Event keeps what was typed;
//   - an address that isn't there, and a form's own address opened by itself: a page with the way out;
//   - a keyboard up (the screen 380 px shorter: 334 in Apple's iOS 27 kit, and Safari's bar over it): the field being typed in is on screen and not under the tab bar;
//   - a page that follows something (a note on its way to the wall): it catches up in place, keeps the focus, says when
//     it may be out of date, asks for nothing in the background, and ends at the sign-in when that has ended;
//   - Home, Calendar and Meals left open: coming back after a minute updates the page in place, at once; not while a
//     sheet is open; what was unfolded stays so; a site that fails leaves the page as it was, and says so;
//   - an iPhone's largest ordinary text (17 px to 34, twice the size) at 390 and 320: nothing wider than the screen, no
//     word cut off;
//   - a tab whose page is slow: marked at once, a line at the top, and one request however often it is tapped;
//   - a job: Cancel leaves an untouched form, asks once words are typed, and a swipe down on the question keeps them; a
//     short swipe does nothing; the calendar's filter opens, swipes away and picks a person;
//   - Ask Mantel: the first visit says what is sent, a sent question says what is happening, and an answer with its links
//     fits at 390 and 320, light and dark, and at the largest ordinary text;
//   - settings that save on the tap: a person who can send texts, and the Notifications switches (with stand-ins for the
//     push service): saved in one tap, and back where it was when that fails;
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

const demo = await startDemoPhone({ port: PORT, wallPort: null, google: true });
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
const faults = (wide) => {
  const out = [];
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== "hidden"; };
  const over = document.documentElement.scrollWidth - wide; // not innerWidth: a phone's grows with the page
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
  // The bar's name sits in the middle of the screen, unless a long one would run into the way back.
  const name = document.querySelector(".nav-bar .bar-title"), up = document.querySelector(".nav-bar .up");
  if (name && up && shown(name)) {
    const n = name.getBoundingClientRect(), off = (n.left + n.right) / 2 - wide / 2;
    if (Math.abs(off) > 1 && (wide - n.width) / 2 > up.getBoundingClientRect().right + 9) out.push(`the bar's name is ${Math.round(off)} px off centre`);
  }
  // A switch is long, and its knob keeps the same gap at either end.
  for (const e of document.querySelectorAll(".tog")) {
    if (!shown(e)) continue;
    for (const a of e.getAnimations({ subtree: true })) a.finish(); // a tap may still be sliding it
    const w = e.getBoundingClientRect().width, k = getComputedStyle(e, "::after"), gap = parseFloat(k.left), moved = k.transform === "none" ? null : new DOMMatrix(k.transform).e;
    const end = moved ? w - gap - moved - parseFloat(k.width) : gap;
    if (w < 60 || Math.abs(end - gap) > 0.5) out.push(`a switch is ${Math.round(w)} wide with a ${end} px gap`);
  }
  return [...new Set(out)];
};

const LONG = "https://example.com/averyveryverylongaddresswithnobreaksanywhereinit/abcdefghijklmnop";
const PAGES = ["", "calendar", "calendar?view=week", "calendar?view=month", "add", "meal-plan", "meal-plan/add", "family", "notes", "polls", "polls/new", "countdowns", "countdowns/add", "countdowns/birthdays", "countdowns/birthdays/add", "guide", "guide/edit", "guide/edit?box=contacts", "guide/edit?box=notes", "guide/add", "guide/stay", "guide/wifi", "guide/doc", "trivia", "photos", "house", "more", "more/name", "ask", "ask/about", "ask/people", "notifications", "setup", "setup?tab=skylight", "setup?tab=calendars", "setup?tab=texts", "setup?tab=photos", "not-a-page"];

try {
  // Something in every list, with long words.
  const first = await phone(390);
  await first.page.goto(`${SITE}/app/more/name`);
  await Promise.all([first.page.waitForURL(`${SITE}/app/more`), first.page.locator(".choice").first().click()]);
  await first.page.goto(`${SITE}/app/polls/new`);
  await first.page.locator("[name=question]").fill("What should we have for dinner on Friday after practice?");
  await first.page.locator("[name=choice]").nth(0).fill("Tacos");
  await first.page.locator("[name=choice]").nth(1).fill("Homemade pizza with everything on it");
  await first.page.locator("main button[type=submit]").click();
  await first.page.goto(`${SITE}/app/countdowns/add`);
  await first.page.locator("input[type=text]").first().fill("Grandparents visit");
  await first.page.locator("input[type=date]").first().fill(new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10));
  await first.page.locator("main button[type=submit]").first().click();
  // A birthday in this month: its form, then the row that says it counts down, which the page checks below also see.
  await first.page.goto(`${SITE}/app/countdowns/birthdays`);
  await first.page.locator("main .item").first().click();
  await first.page.locator("[name=month]").waitFor();
  for (const width of [320, 390]) {
    await first.page.setViewportSize({ width, height: 844 });
    const found = await first.page.evaluate(faults, width);
    check(found.length === 0, `a birthday at ${width}: ${found.join("; ")}`);
    await shot(first.page, `birthday-${width}`);
  }
  const lastOfMonth = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0);
  await first.page.locator("[name=month]").selectOption(String(lastOfMonth.getMonth() + 1));
  await first.page.locator("[name=day]").selectOption(String(lastOfMonth.getDate()));
  await first.page.getByRole("button", { name: "Save" }).click();
  await first.page.getByText("counting down now").waitFor();
  // Someone not on the calendar, with the longest name allowed; their own page then has a Name field too.
  await first.page.goto(`${SITE}/app/countdowns/birthdays/add`);
  await first.page.locator("[name=name]").fill("Great-Grandmother Wilhelmina W");
  await first.page.locator("[name=month]").selectOption("6");
  await first.page.locator("[name=day]").selectOption("9");
  await first.page.getByRole("button", { name: "Save" }).click();
  await first.page.getByText("June 9").waitFor();
  await shot(first.page, "birthdays-390");
  await first.page.goto(`${SITE}/app/notes`);
  await first.page.locator("textarea").fill(`Practice runs late.\n${LONG}`);
  await first.page.locator("main button[type=submit]").click();
  await first.page.goto(`${SITE}/app/guide/edit`);
  await first.page.locator("#contacts .rich").fill("Avery: (217) 555-0123\nVet, open until 6: (217) 555-0150");
  await first.page.locator("#notes .rich").fill(`Dog\nOne scoop of dry food each time.\n\n${LONG}`);
  await first.page.locator("main button[type=submit]").click();
  // The house guide's task form: the days are there to tap, a date only for who asks for one, and a day in the words is
  // enough. The Wi-Fi form shows a password only when there is one.
  await first.page.goto(`${SITE}/app/guide/add`);
  check(!(await first.page.locator("[name=date]").isVisible()), "guide, a task: no date to fill in at first");
  await shot(first.page, "guide-task-390");
  await first.page.getByText("Only on one date").click();
  check(await first.page.locator("[name=date]").isVisible(), "guide, a task: a date for who wants one");
  check((await first.page.locator(".opt-del:visible").count()) === 0, "guide, a task: no Remove on a blank time or date");
  await first.page.locator("[name=date]").fill(new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10));
  await first.page.locator("[name=time]").fill("09:00");
  for (const width of [320, 390]) {
    await first.page.setViewportSize({ width, height: 844 });
    const found = await first.page.evaluate(faults, width);
    check(found.length === 0, `guide, a task with a date at ${width}: ${found.join("; ")}`);
    await shot(first.page, `guide-task-date-${width}`);
  }
  await first.page.getByRole("button", { name: "Remove date" }).click();
  check((await first.page.locator("[name=date]").inputValue()) === "" && (await first.page.locator("[name=time]").inputValue()) === "09:00", "guide, a task: Remove takes the date off and leaves the time");
  await first.page.getByRole("button", { name: "Remove time" }).click();
  await first.page.locator("[name=title]").fill("Take out the trash cans on Thursday");
  await first.page.getByRole("button", { name: "Add", exact: true }).click();
  await first.page.locator(".item", { hasText: "Take out the trash cans" }).filter({ hasText: "Thu" }).waitFor();
  await shot(first.page, "guide-list-390");
  await first.page.goto(`${SITE}/app/guide/wifi`);
  await first.page.locator("[name=open]").check();
  check(!(await first.page.locator("[name=key]").isVisible()), "guest Wi-Fi: no password field with No password on");
  // The guide's Google Doc: its setup form, a Doc that is refused, then one that works, which the page checks below see too.
  const docAt = async (name) => {
    for (const width of [320, 390]) {
      await first.page.setViewportSize({ width, height: 844 });
      const found = await first.page.evaluate(faults, width);
      check(found.length === 0, `google doc, ${name} at ${width}: ${found.join("; ")}`);
      await shot(first.page, `guide-doc-${name}-${width}`);
    }
  };
  const useDoc = async (id) => {
    await first.page.locator("[name=link]").fill(`https://docs.google.com/document/d/${id}/edit`);
    await first.page.getByRole("button", { name: "Save" }).click();
    await first.page.getByText("Open the Google Doc").waitFor();
  };
  await first.page.goto(`${SITE}/app/guide/doc`);
  await docAt("setup");
  await useDoc("another_document_id_0000000000000000");
  check(await first.page.getByRole("alert").isVisible(), "google doc: a Doc that isn't there is said");
  await docAt("problem");
  await first.page.getByRole("button", { name: "Disconnect" }).click();
  await first.page.getByRole("button", { name: "Disconnect" }).click();
  await first.page.waitForURL(/m=nodoc/);
  await first.page.goto(`${SITE}/app/guide/doc`);
  await useDoc("your_document_id_00000000000000000000");
  check(await first.page.getByRole("status").isVisible(), "google doc: says when it was updated");
  // Ask Mantel's first visit, before this person goes on.
  for (const width of [320, 390]) {
    await first.page.setViewportSize({ width, height: 844 });
    await first.page.goto(`${SITE}/app/ask`);
    const found = await first.page.evaluate(faults, width);
    check(found.length === 0 && (await first.page.locator("[name=q]").count()) === 0, `ask, first visit at ${width}: ${found.join("; ")}`);
    await shot(first.page, `ask-first-${width}`);
  }
  await first.page.getByRole("button", { name: "Continue" }).click();
  // Who can send texts: a person's own page, and a tap on a name saves it.
  await first.page.goto(`${SITE}/app/setup?tab=texts`);
  await first.page.locator("[name=number]").first().fill("(217) 555-0123");
  await first.page.locator("label", { hasText: "Avery" }).first().click();
  await first.page.getByRole("button", { name: "Add", exact: true }).click();
  await first.page.locator(".item", { hasText: "Avery" }).click();
  await first.page.locator(".choice").first().waitFor();
  for (const width of [320, 390]) {
    await first.page.setViewportSize({ width, height: 844 });
    const found = await first.page.evaluate(faults, width);
    check(found.length === 0, `one person who can text at ${width}: ${found.join("; ")}`);
    await shot(first.page, `texts-person-${width}`);
  }
  await first.page.locator(".choice", { hasText: "Blake" }).click();
  await first.page.locator(".item", { hasText: "Blake" }).waitFor();
  check((await first.page.locator(".item", { hasText: "Avery" }).count()) === 0, "a tap on another name saves it");
  await first.context.close();

  // Notifications: the tap on a switch is the save, and a switch that couldn't be saved goes back. The browser's push
  // service and the Worker's answers are stand-ins; what a real iPhone asks is only seen on one.
  {
    const { context, page, errors } = await phone(390, "light", "allow");
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "standalone", { value: true });
      const sub = { endpoint: "https://web.push.apple.com/x", options: {}, unsubscribe: async () => true, toJSON: () => ({ endpoint: "https://web.push.apple.com/x", keys: { p256dh: "a", auth: "b" } }) };
      PushManager.prototype.getSubscription = async () => null;
      PushManager.prototype.subscribe = async () => sub;
      Object.defineProperty(Notification, "permission", { value: "default" });
      Notification.requestPermission = async () => "granted";
    });
    let answer = { status: "ok", first: true };
    const sent = [];
    await page.route("**/app/notifications/*", (r) => { sent.push([new URL(r.request().url()).pathname.split("/").pop(), r.request().postDataJSON().kinds]); return r.fulfill({ json: answer }); });
    await page.goto(`${SITE}/app/notifications`);
    const note = page.locator("[name=note]");
    await page.locator("#n-kinds").waitFor();
    await page.locator("label", { has: note }).click();
    await page.getByText("On. The first one is on its way.").waitFor();
    check(JSON.stringify(sent) === '[["save",["note"]]]' && (await note.isChecked()), `one tap saves a switch: ${JSON.stringify(sent)}`);
    const found = [...(await page.evaluate(faults, 390)), ...errors];
    check(found.length === 0, `notifications with the switches: ${found.join("; ")}`);
    await shot(page, "notifications-on");
    answer = { status: "bad" };
    await page.locator("label", { has: page.locator("[name=event]") }).click();
    await page.getByText("That was not saved. Try again in a minute.").waitFor();
    check(!(await page.locator("[name=event]").isChecked()) && (await note.isChecked()), "a switch that wasn't saved goes back");
    await context.close();
  }

  // An answer, with its links, on small screens and with large text.
  for (const [scheme, width, large] of [["light", 390, false], ["dark", 390, false], ["light", 320, false], ["light", 390, true], ["dark", 320, true]]) {
    const { context, page, errors } = await phone(width, scheme);
    await page.goto(`${SITE}/app/`);
    await page.locator(".ask-field").click();
    await page.locator("[name=q]").first().fill("What is on over the next two weeks?");
    // Playwright holds its own questions while a page is on its way, so the page itself says what it showed.
    let said = "";
    page.on("console", (m) => { if (m.text().startsWith("waiting:")) said = m.text(); });
    await page.evaluate(() => new MutationObserver(() => {
      const line = document.querySelector("form[aria-busy] .wait");
      if (line) console.log(`waiting: ${line.getBoundingClientRect().height > 10 ? line.textContent : ""}`);
    }).observe(document.body, { attributes: true, subtree: true }));
    await page.getByRole("button", { name: "Ask", exact: true }).click({ noWaitAfter: true });
    await page.locator(".answer").waitFor();
    check(said.includes("Looking"), `ask ${scheme} ${width}: says it is looking`);
    if (large) await page.addStyleTag({ content: "html{font-size:200%!important}" });
    const found = [...(await page.evaluate(faults, width)), ...errors];
    check(found.length === 0, `answer ${scheme} ${width}${large ? " large" : ""}: ${found.slice(0, 4).join("; ")}`);
    check((await page.locator(".ev").count()) > 0, `answer ${scheme} ${width}: links to what it used`);
    if (shots) await page.screenshot({ path: path.join(shots, `answer-${scheme}-${width}${large ? "-large" : ""}.png`), fullPage: true });
    if (scheme === "light" && width === 390 && !large) {
      await page.locator(".ev").first().click();
      check((await page.locator(".up").textContent())?.includes("Ask Mantel") === true, "an event opened under an answer goes back to Ask Mantel");
    }
    await context.close();
  }

  // A birthday told to Ask Mantel: the form under the answer, and Save saves it.
  for (const [scheme, width, large] of [["light", 390, false], ["dark", 390, false], ["light", 320, true]]) {
    const { context, page, errors } = await phone(width, scheme);
    await page.goto(`${SITE}/app/ask`);
    await page.locator("[name=q]").first().fill("Grandma's birthday is June 9");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await page.locator("[name=month]").waitFor();
    if (large) await page.addStyleTag({ content: "html{font-size:200%!important}" });
    const found = [...(await page.evaluate(faults, width)), ...errors];
    check(found.length === 0, `birthday answer ${scheme} ${width}: ${found.slice(0, 4).join("; ")}`);
    if (shots) await page.screenshot({ path: path.join(shots, `answer-birthday-${scheme}-${width}${large ? "-large" : ""}.png`), fullPage: true });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("link", { name: "Grandma June 9" }).waitFor();
    check(new URL(page.url()).pathname === "/app/countdowns/birthdays", `birthday answer ${scheme} ${width}: Save opens the Birthdays list`);
    await context.close();
  }

  // Something to count down to: the same, and Add adds it.
  for (const [scheme, width, large] of [["light", 390, false], ["dark", 390, false], ["light", 320, true]]) {
    const { context, page, errors } = await phone(width, scheme);
    await page.goto(`${SITE}/app/ask`);
    await page.locator("[name=q]").first().fill("Count down to the beach trip");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await page.locator("[name=look]").waitFor();
    if (large) await page.addStyleTag({ content: "html{font-size:200%!important}" });
    const found = [...(await page.evaluate(faults, width)), ...errors];
    check(found.length === 0, `countdown answer ${scheme} ${width}: ${found.slice(0, 4).join("; ")}`);
    if (shots) await page.screenshot({ path: path.join(shots, `answer-countdown-${scheme}-${width}${large ? "-large" : ""}.png`), fullPage: true });
    if (!large) {
      await context.close();
      continue;
    }
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.locator(".cd-row", { hasText: "Beach trip" }).waitFor();
    check(new URL(page.url()).pathname === "/app/countdowns", "countdown answer: Add opens the Countdowns list");
    await page.locator(".cd-row", { hasText: "Beach trip" }).click();
    await page.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Delete" }).click();
    await context.close();
  }

  // An event told to it: its form goes on to the preview. A note, a poll and a changed countdown: their own forms.
  for (const [what, question, there] of [
    ["event", "Add soccer practice for Casey next week at 4:45", "[name=title]"],
    ["note", "Leave a note that dinner is at 6", "[name=text]"],
    ["poll", "Ask everyone pizza or tacos", "[name=question]"],
    ["task", "Add trash out on Thursday to the house guide", "textarea[name=title]"],
    ["change", "Move the first countdown", "[name=m1_name]"],
    ["meal", "Plan pancakes for breakfast", "[name=mealDate]"],
    ["dinner", "Change tonight’s dinner to tacos", "[name=mealDate], [name=scope][value=one]"],
    ["moved", "Reschedule the first event to 4", "[name=date2]"],
    ["gone", "Remove tonight’s dinner", "form[action*='/meal-plan/delete/']"],
    ["cancelled", "Cancel the first event", "form[action*='/calendar/delete/']"],
  ])
    // The last three are looked at twice, not three times: one person has 20 questions a day.
    for (const [scheme, width, large] of ["moved", "gone", "cancelled"].includes(what) ? [["light", 390, false], ["dark", 320, true]] : [["light", 390, false], ["dark", 390, false], ["light", 320, true]]) {
      const { context, page, errors } = await phone(width, scheme);
      if (["change", "task", "meal", "dinner", "moved", "gone", "cancelled"].includes(what)) {
        // Someone else asks: Avery's 20 questions for the day are used up above.
        await page.goto(`${SITE}/demo/signin?as=Blake`);
        await page.goto(`${SITE}/app/ask`);
        const go = page.getByRole("button", { name: "Continue", exact: true });
        if (await go.count()) await go.click();
      }
      if (what === "change") {
        await page.goto(`${SITE}/app/countdowns/add`);
        await page.locator("[name=name]").fill("Lake house");
        await page.locator("[name=date]").fill(new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10));
        await page.getByRole("button", { name: "Add", exact: true }).click();
        await page.locator(".cd-row", { hasText: "Lake house" }).waitFor();
      }
      await page.goto(`${SITE}/app/ask`);
      await page.locator("[name=q]").first().fill(question);
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      await page.locator(there).first().waitFor();
      if (large) await page.addStyleTag({ content: "html{font-size:200%!important}" });
      const found = [...(await page.evaluate(faults, width)), ...errors];
      check(found.length === 0, `${what} answer ${scheme} ${width}: ${found.slice(0, 4).join("; ")}`);
      if (shots) await page.screenshot({ path: path.join(shots, `answer-${what}-${scheme}-${width}${large ? "-large" : ""}.png`), fullPage: true });
      if (what === "event" && scheme === "light" && !large) {
        check(await page.locator("[name=people][value=Casey]").isChecked(), "event answer: the person is picked");
        await page.getByRole("button", { name: "Preview", exact: true }).last().click();
        await page.getByRole("heading", { name: "Add this event?" }).waitFor();
        check((await page.locator("dl").textContent())?.includes("Soccer practice") === true, "event answer: Preview shows the event");
      }
      if (what === "meal" && large) check(!(await page.locator("#until").isVisible()), "new meal answer: no end date while Every week is off");
      if (what === "dinner" && scheme === "light" && !large) {
        // Through to the preview and back, and nothing is saved: the checks after this one read tonight's dinner.
        if (await page.locator("[name=scope][value=one]").count()) await page.locator("label.chip", { has: page.locator("[name=scope][value=one]") }).click();
        await page.getByRole("button", { name: "Preview", exact: true }).click();
        await page.getByRole("heading", { name: "Save this change?" }).waitFor();
        check((await page.locator("dl").textContent())?.includes("Tacos with black beans") === true, "changed dinner: Preview shows the new dish");
        if (shots) await page.screenshot({ path: path.join(shots, "answer-dinner-preview.png"), fullPage: true });
        await page.getByRole("button", { name: "Edit" }).click();
        await page.getByRole("heading", { name: "Change the meal" }).waitFor();
        check((await page.locator("[name=title]").inputValue()) === "Tacos with black beans", "changed dinner: Edit keeps what was filled in");
      }
      if (["moved", "gone", "cancelled"].includes(what) && !large) {
        // Up to the last tap, and nothing is saved or removed.
        const some = page.locator("[name=scope][value=one]");
        const step = (await some.count()) > 0;
        if (step) await page.locator("label.chip", { has: some }).click();
        if (step || what === "moved") await page.getByRole("button", { name: "Preview", exact: true }).click();
        const [heading, button] = { moved: ["Save this change?", "Save"], gone: ["Delete this meal?", "Delete"], cancelled: ["Delete this event?", "Delete"] }[what];
        await page.getByRole("heading", { name: heading }).waitFor();
        check((await page.getByRole("button", { name: button, exact: true }).count()) === 1, `${what} answer: ends on one ${button} button`);
        if (what === "moved") check(/\b4 – (4:30|\d+(:\d\d)?) PM/.test((await page.locator("dl").textContent()) ?? ""), "moved answer: Preview shows the new time");
      }
      if (what === "change") {
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await page.locator(".done").waitFor();
        check((await page.locator(".cd-row", { hasText: "Lake house" }).count()) === 1, "changed countdown: Save changes it, and adds no second one");
        await page.locator(".cd-row", { hasText: "Lake house" }).click();
        await page.getByRole("button", { name: "Delete" }).click();
        await page.getByRole("button", { name: "Delete" }).click();
      }
      await context.close();
    }

  // An open meal, rated: a tap saves by itself, a second tap on the same thumb takes it back, and the list shows it.
  const dinner = async (page) => {
    await page.goto(`${SITE}/app/meal-plan`);
    await page.getByRole("button", { name: "View Meal" }).click();
  };
  for (const [scheme, width, large] of [["light", 390, false], ["dark", 390, false], ["light", 320, false], ["light", 320, true]]) {
    const { context, page, errors } = await phone(width, scheme);
    await dinner(page);
    if ((await page.locator(".thumb[aria-pressed=true]").count()) === 0) await page.getByRole("button", { name: /^Like/ }).click();
    await page.locator(".thumb[aria-pressed=true]").waitFor();
    if (large) await page.addStyleTag({ content: ":root{font-size:34px!important}" });
    const found = [...(await page.evaluate(faults, width)), ...errors.splice(0)];
    check(found.length === 0, `a rated meal ${scheme} ${width}${large ? " large" : ""}: ${found.slice(0, 4).join("; ")}`);
    if (shots) await page.screenshot({ path: path.join(shots, `meal-rated-${scheme}-${width}${large ? "-large" : ""}.png`), fullPage: true });
    await page.goto(`${SITE}/app/meal-plan`);
    check((await page.locator(".tonight .rated").count()) === 1, `a rated meal ${scheme} ${width}: the list shows it`);
    await context.close();
  }
  const undo = await phone(390);
  await dinner(undo.page);
  await undo.page.locator(".thumb[aria-pressed=true]").click();
  await undo.page.locator(".thumb[aria-pressed=true]").waitFor({ state: "detached" });
  check((await undo.page.locator(".thumb").count()) === 2, "the same thumb again takes the rating back");
  await dinner(undo.page);
  await undo.page.getByRole("button", { name: /^Like/ }).click();
  await undo.page.locator(".thumb[aria-pressed=true]").waitFor();
  await undo.context.close();

  // A countdown's milestones: Remove shows once a row has something in it, empties that row only, and Save keeps it so.
  const stops = await phone(390);
  const near = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const openStops = async () => { await stops.page.goto(`${SITE}/app/countdowns`); await stops.page.locator(".cd-row", { hasText: "Grandparents visit" }).click(); await stops.page.locator("[name=m1_name]").waitFor(); };
  await openStops();
  const removes = stops.page.locator(".ms-row .opt-del:visible");
  check((await removes.count()) === 0, "milestones: no Remove on empty rows");
  await stops.page.locator("[name=m1_name]").fill("Clean the guest bedroom");
  await stops.page.locator("[name=m1_date]").fill(near(3));
  await stops.page.locator("[name=m2_date]").fill(near(4));
  check((await removes.count()) === 2, "milestones: Remove on a row with only a day too");
  for (const [scheme, width, large] of [["light", 390, false], ["dark", 390, false], ["light", 320, false], ["light", 320, true]]) {
    await stops.page.emulateMedia({ colorScheme: scheme });
    await stops.page.setViewportSize({ width, height: 844 });
    if (large) await stops.page.addStyleTag({ content: ":root{font-size:34px!important}" });
    const found = await stops.page.evaluate(faults, width);
    check(found.length === 0, `milestones ${scheme} ${width}${large ? " large" : ""}: ${found.join("; ")}`);
    if (shots) await stops.page.screenshot({ path: path.join(shots, `milestones-${scheme}-${width}${large ? "-large" : ""}.png`), fullPage: true });
  }
  await stops.page.getByRole("button", { name: "Remove milestone 2" }).click();
  check((await stops.page.locator("[name=m2_date]").inputValue()) === "" && (await stops.page.locator("[name=m1_name]").inputValue()) !== "", "milestones: Remove empties its own row only");
  await stops.page.getByRole("button", { name: "Save" }).click();
  await stops.page.locator(".done").waitFor();
  await openStops();
  check((await removes.count()) === 1, "milestones: a saved one can be removed");
  await removes.first().click();
  await stops.page.locator(".cancel").first().click();
  check(await stops.page.getByRole("button", { name: "Discard" }).isVisible(), "milestones: Cancel after Remove asks first");
  await stops.page.getByRole("button", { name: "Keep Editing" }).click();
  await stops.page.getByRole("button", { name: "Save" }).click();
  await stops.page.locator(".done").waitFor();
  await openStops();
  check((await stops.page.locator("[name=m1_name]").inputValue()) === "" && (await removes.count()) === 0, "milestones: gone after Save");
  // One whose day has passed since it was saved: the browser lets the form go, and it stays; a new past day is stopped.
  const ymd = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-"); };
  const seeded = { name: "Ski weekend", date: ymd(30), look: "trip", unit: "days", milestones: [{ name: "Book it", date: ymd(-2) }] };
  await demo.mf.dispatchFetch("http://mantel.demo/__test", { method: "POST", body: JSON.stringify({ op: "room:addCountdown", args: [seeded, ymd(-5)] }) }).then((r) => r.arrayBuffer());
  const openSki = async () => { await stops.page.goto(`${SITE}/app/countdowns`); await stops.page.locator(".cd-row", { hasText: "Ski weekend" }).click(); await stops.page.locator("[name=m1_name]").waitFor(); };
  await openSki();
  await stops.page.locator("[name=time]").fill("08:00");
  if (shots) await stops.page.screenshot({ path: path.join(shots, "milestone-passed.png"), fullPage: true });
  await stops.page.getByRole("button", { name: "Save" }).click();
  const went = await stops.page.locator(".done").waitFor({ timeout: 5000 }).then(() => true, () => false);
  check(went, "milestones: a passed one does not stop Save");
  await openSki();
  check((await stops.page.locator("[name=time]").inputValue()) === "08:00" && (await stops.page.locator("[name=m1_date]").inputValue()) === ymd(-2), "milestones: a passed one stays, the change is kept");
  // The time, filled in above, comes off again with its own Remove; the milestone beside it is not touched.
  const faulty = async (width, what) => { await stops.page.setViewportSize({ width, height: 844 }); const found = await stops.page.evaluate(faults, width); check(found.length === 0, `${what} at ${width}: ${found.join("; ")}`); };
  for (const width of [390, 320]) await faulty(width, "a countdown's time with Remove");
  if (shots) await stops.page.screenshot({ path: path.join(shots, "countdown-time-320.png"), fullPage: true });
  await stops.page.setViewportSize({ width: 390, height: 844 });
  if (shots) await stops.page.screenshot({ path: path.join(shots, "countdown-time-390.png"), fullPage: true });
  await stops.page.getByRole("button", { name: "Remove time" }).click();
  check((await stops.page.locator("[name=time]").inputValue()) === "" && !(await stops.page.getByRole("button", { name: "Remove time" }).isVisible()), "a countdown's time: Remove empties it and goes");
  await stops.page.getByRole("button", { name: "Save" }).click();
  await stops.page.locator(".done").waitFor();
  await openSki();
  check((await stops.page.locator("[name=time]").inputValue()) === "" && (await stops.page.locator("[name=m1_date]").inputValue()) === ymd(-2), "a countdown's time: gone after Save, the milestone stays");
  await stops.page.locator("[name=m2_name]").fill("Too late");
  await stops.page.locator("[name=m2_date]").fill(ymd(-1));
  check(!(await stops.page.locator("[name=m2_date]").evaluate((e) => e.checkValidity())), "milestones: a new one cannot be on a past day");
  check(stops.errors.length === 0, `milestones: ${stops.errors.join("; ")}`);
  await stops.context.close();

  // Add Meal: Every week is a switch, and the end date is there only while it is on.
  const weekly = await phone(390);
  await weekly.page.goto(`${SITE}/app/meal-plan/add`);
  check(!(await weekly.page.locator("#until").isVisible()), "Every week off: no end date");
  await weekly.page.getByText("Every week").click();
  check((await weekly.page.getByRole("switch", { name: "Every week" }).isChecked()) && (await weekly.page.locator("#until").isVisible()), "Every week on: the end date shows");
  await weekly.context.close();

  // Three phones at a time: each has its own context, and the pages only read.
  const looks = ["light", "dark"].flatMap((scheme) => [320, 375, 390, 402, 430].map((width) => [scheme, width]));
  await Promise.all([0, 1, 2].map(async () => {
    for (let look; (look = looks.shift()); ) {
      const [scheme, width] = look;
      const { context, page, errors } = await phone(width, scheme);
      for (const name of PAGES) {
        await page.goto(`${SITE}/app/${name}`);
        const found = [...(await page.evaluate(faults, width)), ...errors.splice(0)];
        check(found.length === 0, `${scheme} ${width} /app/${name}: ${found.slice(0, 4).join("; ")}`);
        await shot(page, `${scheme}-${width}-${name.replace(/\W+/g, "-") || "home"}`);
      }
      await context.close();
    }
  }));

  // Large text. Chrome has no Text Size setting, so the root's size is set as an iPhone's largest would set it.
  await Promise.all([390, 320].map(async (width) => {
    const { context, page } = await phone(width);
    for (const name of PAGES) {
      await page.goto(`${SITE}/app/${name}`);
      await page.addStyleTag({ content: ":root{font-size:34px!important}" });
      const found = await page.evaluate((wide) => {
        const out = document.documentElement.scrollWidth > wide ? [`${document.documentElement.scrollWidth - wide} px wider than the screen`] : [];
        for (const e of document.querySelectorAll("main a,main button,main span,main label,main h1,main h2")) {
          const r = e.getBoundingClientRect();
          if (r.width <= 1 || e.closest(".sr,.st-sr,.bar-title")) continue;
          if (r.right > wide + 1 || (getComputedStyle(e).overflow !== "visible" && getComputedStyle(e).textOverflow !== "ellipsis" && e.scrollWidth > e.clientWidth + 2)) out.push(`"${e.textContent.trim().slice(0, 24)}" cut off`);
        }
        return out;
      }, width);
      check(found.length === 0, `large text ${width} /app/${name}: ${found.slice(0, 4).join("; ")}`);
      await shot(page, `large-${width}-${name.replace(/\W+/g, "-") || "home"}`);
    }
    await context.close();
  }));

  // A job, its question and the sheets.
  {
    const { context, page, errors } = await phone(390);
    page.setDefaultTimeout(6000);
    const touch = await context.newCDPSession(page);
    const swipe = async (locator, by) => {
      const box = await locator.boundingBox();
      const x = box.x + box.width / 2, y = box.y + 20;
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let i = 1; i <= 6; i++) await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (by * i) / 6 }] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(100);
    };
    const leave = async (l) => { await Promise.all([page.waitForNavigation(), l.tap()]); };
    const ask = page.locator("dialog.sheet");
    await page.goto(`${SITE}/app/add?from=home`);
    await leave(page.locator(".cancel"));
    check(page.url() === `${SITE}/app/`, "Cancel on an untouched form goes back to Home at once");
    await page.goto(`${SITE}/app/add?from=home`);
    await page.locator("[name=title]").fill("Typed");
    await page.locator(".cancel").tap();
    check((await ask.count()) === 1, "Cancel asks once words are typed");
    await shot(page, "discard");
    await swipe(ask, 40);
    check((await ask.count()) === 1, "a short swipe leaves the question up");
    await swipe(ask, 140);
    check((await ask.count()) === 0 && (await page.locator("[name=title]").inputValue()) === "Typed", "a swipe down puts the question away and keeps the words");
    await page.locator(".cancel").tap();
    await leave(page.getByRole("button", { name: "Discard" }));
    check(page.url() === `${SITE}/app/`, "Discard goes back to Home");
    await page.goto(`${SITE}/app/calendar?view=week`);
    await page.locator(".filter").tap();
    const whose = page.locator("#whose");
    check(await whose.isVisible(), "the filter opens");
    await shot(page, "filter");
    await swipe(whose, 140);
    check(!(await whose.isVisible()), "a swipe down puts the filter away");
    await page.locator(".filter").tap();
    await leave(whose.locator("a").nth(1));
    check(/view=week/.test(page.url()) && /who=1/.test(page.url()) && (await page.locator(".filter.on").count()) === 1, "picking a person keeps the week and the button says who");
    check(errors.length === 0, `sheets: ${errors.join("; ")}`);
    await context.close();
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

  // Skylight failing. The pages were opened above, so first forget what they kept (worker/kept-answers.ts).
  const keepFor = (ms) => demo.mf.dispatchFetch("http://mantel.test/__test", { method: "POST", body: JSON.stringify({ op: "keepFor", args: [ms] }) });
  {
    await keepFor(0);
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
      const found = await page.evaluate(faults, 390);
      check(found.length === 0, `Skylight failing: /app/${name}: ${found.join("; ")}`);
      await shot(page, `failing-${name || "home"}`);
    }
    demo.fake.failing.clear();
    await keepFor(60_000);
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

  // A tab whose page is slow to come: marked at once, a line at the top, one request however often it is tapped.
  for (const [scheme, wide] of [["light", 390], ["dark", 320]]) {
    const { context, page, errors } = await phone(wide, scheme);
    await page.goto(`${SITE}/app/calendar`);
    let asked = 0;
    // Answered with nothing (204), which leaves the page as it is while it waits: Playwright can't look at a page
    // whose next one is really on its way.
    await page.route("**/app/meal-plan", (route) => { asked++; return route.fulfill({ status: 204 }); });
    const tab = page.locator(".tab", { hasText: "Meals" });
    const box = await tab.boundingBox();
    const tap = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await tap();
    await page.waitForTimeout(100);
    const marked = () => page.locator(".tab[aria-current=page]").allTextContents();
    check((await marked()).join() === "Meals", `slow tab, ${scheme}: marked at once`);
    check((await page.locator(".loading").count()) === 0, `slow tab, ${scheme}: no line for a quick page`);
    await tap();
    await page.waitForTimeout(500);
    check((await page.locator(".loading").boundingBox())?.height === 4, `slow tab, ${scheme}: the line shows`);
    await shot(page, `slow-tab-${scheme}`);
    await tap();
    await page.waitForTimeout(100);
    check(asked === 1, `slow tab, ${scheme}: asked for ${asked} times`);
    await page.locator(".tab", { hasText: "Photos" }).tap();
    await page.waitForURL("**/app/photos");
    check((await marked()).join() === "Photos" && (await page.locator(".loading").count()) === 0, `slow tab, ${scheme}: another tab still opens, and the line goes`);
    check(errors.length === 0, `slow tab, ${scheme}: ${errors.join("; ")}`);
    await context.close();
  }

  // Following a note to the wall.
  {
    const { context, page, errors } = await phone(390);
    await context.request.get(`${SITE}/demo/wall?state=bad`);
    await page.goto(`${SITE}/app/notes`);
    await page.locator("textarea").fill("Bring towels");
    await page.locator("main button[type=submit]").click();
    await page.getByText("Waiting for it to be picked up").waitFor();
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
    await page.locator("main").getByText("It has arrived").first().waitFor({ timeout: 3000 });
    check(await page.evaluate(() => window.sameDocument === true), "following: the page caught up without reloading");
    check((await page.evaluate(() => document.activeElement.textContent)) === linkText, "following: the focus stayed on the same link");
    const found = [...(await page.evaluate(faults, 390)), ...errors];
    check(found.length === 0, `following: ${found.join("; ")}`);
    await page.goto(`${SITE}/app/trivia`);
    await context.clearCookies();
    await page.getByText("pick who you are").waitFor({ timeout: 14_000 });
    check(true, "following: a sign-in that ended opens the sign-in");
    await context.close();
  }

  // Home, Calendar and Meals left open, and come back to.
  for (const [name, at] of [["home", ""], ["calendar", "calendar"], ["meals", "meal-plan"]]) {
    const { context, page, errors } = await phone(390);
    let asked = 0;
    let fails = false;
    const fold = (words) => `<details class="earlier"><summary>Fold</summary><p>${words}</p></details></main>`;
    await page.route(`${SITE}/app/${at}`, async (route) => {
      const again = route.request().resourceType() === "fetch";
      if (again) asked++;
      if (again && fails) return route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad gateway</h1>" });
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace("</main>", fold(again ? `Answer ${asked}` : "First")) });
    });
    const back = (minutes, event = "visibilitychange") => page.evaluate(([m, e]) => {
      const now = Date.now.bind(Date);
      Date.now = () => now() + m * 60_000;
      (e === "focus" ? window : document).dispatchEvent(new Event(e));
    }, [minutes, event]);
    const says = (words) => page.locator("main").getByText(words, { exact: true });
    await page.goto(`${SITE}/app/${at}`);
    await page.evaluate(() => { window.sameDocument = true; document.querySelector("main details:last-of-type").open = true; });
    await back(0);
    await page.waitForTimeout(400);
    check(asked === 0, `left open, ${name}: coming back within a minute asks for nothing`);
    await back(2);
    await says("Answer 1").waitFor({ timeout: 3000 }).catch(() => {});
    check(await says("Answer 1").isVisible(), `left open, ${name}: coming back updates the page, and what was unfolded stays so`);
    await back(2, "focus");
    await says("Answer 2").waitFor({ timeout: 3000 }).catch(() => {});
    check(await says("Answer 2").isVisible(), `left open, ${name}: so does a computer's window that was behind another`);
    if (name === "calendar") {
      await page.locator("[popovertarget=whose]").first().click();
      await back(2);
      await page.waitForTimeout(600);
      check(asked === 2 && (await page.locator("#whose").isVisible()), "left open, calendar: an open sheet is left alone");
      await page.keyboard.press("Escape");
      await says("Answer 3").waitFor({ timeout: 4000 }).catch(() => {});
      check(await says("Answer 3").isVisible(), "left open, calendar: updated once the sheet is closed");
    }
    fails = true;
    const last = asked;
    await back(2);
    await page.getByText("This may be out of date.").waitFor({ timeout: 3000 }).catch(() => {});
    check((await says(`Answer ${last}`).count()) === 1 && (await page.getByText("This may be out of date.").count()) === 1, `left open, ${name}: a failing site leaves the page and says so`);
    fails = false;
    check(await page.evaluate(() => window.sameDocument === true), `left open, ${name}: never reloaded`);
    check(errors.length === 0, `left open, ${name}: ${errors.join("; ")}`);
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
      await page.setViewportSize({ width, height: size.height - 380 });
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
