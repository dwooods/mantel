#!/usr/bin/env node
/**
 * npm run setup: the first step of a new install (David, 2026-12-28: "install scripts should ask").
 *
 * It asks whether the household has Skylight, then for the few settings that path needs, and writes them to
 * wrangler.local.jsonc (gitignored) from wrangler.example.jsonc. Then it lists what is left to do on that path.
 *
 * Rules:
 * - It never changes a wrangler.local.jsonc that is already there.
 * - It asks for no password, key or token, sends nothing anywhere, and writes that one file only.
 * - The first question has no default: a household with no Skylight must not end up on the Skylight path by pressing Return.
 */
import { readFileSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = "wrangler.local.jsonc";
// The same shapes the Worker accepts (worker/session.ts, worker/google.ts, worker/household.ts; a test compares results).
const FRAME_ID = /^\d+$/;
const CALENDAR_ID = /^[A-Za-z0-9._@#-]{3,254}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_PEOPLE = 10;
const MAX_NAME = 40;

export function readYesNo(raw) {
  const v = raw.trim().toLowerCase();
  return v === "y" || v === "yes" ? true : v === "n" || v === "no" ? false : undefined;
}
export function readTimezone(raw) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: raw.trim() }).resolvedOptions().timeZone && raw.trim();
  } catch {
    return undefined;
  }
}
export function readFrameId(raw) {
  return FRAME_ID.test(raw.trim()) ? raw.trim() : undefined;
}
export function readCalendarId(raw) {
  const v = raw.trim();
  return CALENDAR_ID.test(v) && !v.startsWith("your_") ? v : undefined;
}
export function readCalendarIds(raw) {
  const ids = raw.split(",").map((s) => s.trim()).filter(Boolean);
  return ids.length && ids.every((id) => readCalendarId(id) !== undefined) ? ids.join(",") : undefined;
}
export function readPeople(raw) {
  const names = raw.split(",").map((s) => s.trim()).filter(Boolean);
  const different = new Set(names.map((n) => n.toLowerCase())).size === names.length;
  return names.length && names.length <= MAX_PEOPLE && different && names.every((n) => n.length <= MAX_NAME && !CONTROL.test(n) && !n.includes(";")) ? names.join(";") : undefined;
}

/** The template with these settings filled in; its comments stay. A setting the template leaves commented out is turned on. */
export function fillIn(template, vars) {
  let out = template;
  for (const [key, value] of Object.entries(vars)) {
    const line = new RegExp(`^([ \\t]*)(?:// )?"${key}": "[^"\\n]*",?$`, "m");
    if (!line.test(out)) throw new Error(`wrangler.example.jsonc has no ${key} line.`);
    out = out.replace(line, (_all, indent) => `${indent}"${key}": ${JSON.stringify(value)},`);
  }
  return out;
}

/** The settings for the answers. */
export function varsFor(a) {
  const vars = { SKYLIGHT_TIMEZONE: a.timezone };
  if (a.skylight) return { ...vars, WRITE_BACKEND: "skylight", ...(a.frameId ? { SKYLIGHT_FRAME_ID: a.frameId } : {}) };
  return {
    ...vars, SKYLIGHT_FRAME_ID: "none", WRITE_BACKEND: "google", HOUSEHOLD_PEOPLE: a.people,
    ...(a.calendar ? { GOOGLE_CALENDAR_ID: a.calendar } : {}), ...(a.others ? { GOOGLE_READ_CALENDARS: a.others } : {}),
  };
}

/** What is left to do, in order. */
export function nextSteps(a) {
  const steps = [];
  if (a.skylight) {
    if (!a.frameId) steps.push(`Put your frame ID in SKYLIGHT_FRAME_ID in ${CONFIG} (docs/setup.md, step 5).`);
  } else {
    if (!a.calendar) steps.push(`Put your Calendar ID in GOOGLE_CALENDAR_ID in ${CONFIG} (docs/setup.md, step 5).`);
    steps.push("Make the Google service account and its key, and share each calendar with it (docs/setup.md, step 5).");
  }
  steps.push("Sign in to Cloudflare:  npx wrangler login", `Deploy:  npx wrangler deploy -c ${CONFIG}`);
  if (!a.skylight) steps.push(`Save the Google key:  npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY -c ${CONFIG} < your-key-file.json`);
  steps.push("Choose who can sign in, then deploy again (docs/setup.md, step 4).");
  steps.push(a.skylight ? "Sign in to Skylight: open /app/setup/skylight at your Worker's address." : "Check it: open /app/setup at your Worker's address. Google Calendar should be green.");
  return steps;
}

async function main(file) {
  const say = (text = "") => console.log(text);
  if (existsSync(file)) {
    say(`${CONFIG} is already there, so nothing was changed. To start over, rename it and run npm run setup again.`);
    return 1;
  }
  // Read line by line, so answers can also be piped in. The end of the input stops setup and writes nothing.
  const input = createInterface({ input: process.stdin });
  const lines = input[Symbol.asyncIterator]();
  const ask = async (question, read, { blank, help } = {}) => {
    for (;;) {
      process.stdout.write(`${question} `);
      const { value, done } = await lines.next();
      if (done) throw new Error("stopped");
      if (value.trim() === "" && blank !== undefined) return blank;
      const answer = read(value);
      if (answer !== undefined) return answer;
      say(help);
    }
  };
  try {
    const a = { skylight: await ask("Do you have Skylight? (y/n)", readYesNo, { help: "Type y or n." }) };
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Los_Angeles";
    a.timezone = await ask(`Time zone? Press Return for ${here}:`, readTimezone, { blank: here, help: "Type it like America/Chicago." });
    if (a.skylight) {
      say("\nYour frame ID is the number at the end of the address when you sign in at ourskylight.com.");
      a.frameId = await ask("Frame ID? Press Return to add it later:", readFrameId, { blank: null, help: "It is digits only." });
    } else {
      say("\nMantel will use Google Calendar for events and keep meals itself.");
      say("Repeating events are added in Google Calendar. Chores, lists and subscribed calendars need Skylight.\n");
      a.people = await ask("Who is in the family? First names, with commas between:", readPeople, { help: `Type 1 to ${MAX_PEOPLE} different names, with commas between.` });
      say("\nIn Google Calendar on a computer: the calendar's Settings and sharing, Integrate calendar, Calendar ID.");
      a.calendar = await ask("Calendar ID for new events? Press Return to add it later:", readCalendarId, { blank: null, help: "That doesn't look like a Calendar ID. Copy the whole of it, with the part after the @." });
      a.others = await ask("Other calendars to show? Calendar IDs with commas between, or Return for none:", readCalendarIds, { blank: null, help: "One of those doesn't look like a Calendar ID." });
    }
    const text = fillIn(readFileSync(join(ROOT, "wrangler.example.jsonc"), "utf8"), varsFor(a));
    writeFileSync(file, text, { flag: "wx", mode: 0o600 });
    say(`\nSaved ${CONFIG}. Keep it on this computer; git ignores it.\n\nNext:`);
    nextSteps(a).forEach((s, i) => say(`${i + 1}. ${s}`));
    return 0;
  } catch (error) {
    say(error.message === "stopped" ? "\nStopped. Nothing was saved." : `\nNothing was saved: ${error.message}`);
    return 1;
  } finally {
    input.close();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // A test names another file, so it never touches a real one.
  process.exitCode = await main(process.env.MANTEL_SETUP_FILE || join(ROOT, CONFIG));
}
