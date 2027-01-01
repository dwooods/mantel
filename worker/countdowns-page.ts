/**
 * Family countdowns on the phone (David, 2026-12-17: "build the countdown"). A list, nearest first, where each
 * row says how long is left and opens its own page to change or delete it; adding has a page of its own too, opened by
 * the round + (ux-standards section 12; David's brief, 2026-12-22). A small list Mantel keeps itself saves in one tap, no
 * preview; a delete asks first. Nothing here touches Skylight.
 *
 * Routes, all behind Cloudflare Access (index.ts), pages only, no script (the CSP allows none):
 *   GET  /app/countdowns                  the list
 *   GET  /app/countdowns/add              the add form
 *   GET  /app/countdowns/change?id=       one countdown's form
 *   POST /app/countdowns/add              add one
 *   POST /app/countdowns/save             change one (every field is sent again)
 *   POST /app/countdowns/delete           delete: the question
 *   POST /app/countdowns/delete/commit
 *   /app/countdowns/birthdays...          the birthdays that count down by themselves (birthdays-page.ts)
 *
 * Rules:
 * - A signed-in person only, never the display's service token (the wall reads them at GET /app/room).
 * - Every POST must carry this Worker's own Origin; bodies are capped. A done POST answers 303 to the list, so a reload
 *   does not add twice.
 * - The name is family text: cleaned in the room, escaped here.
 */
import { MAX_BIRTHDAYS } from "./birthdays";
import { BIRTHDAY_STYLE, BIRTHDAYS, handleBirthdays, isBirthdays, personHref } from "./birthdays-page";
import { LOOK_EMOJI, LOOK_GROUPS, LOOK_TABLE, LOOKS, MAX_AHEAD_DAYS, MAX_MILESTONE_NAME, MAX_MILESTONES, MAX_COUNTDOWN_NAME, MAX_COUNTDOWNS, checkCountdown, daysBetween, leftText, passedMilestone, type Countdown, type CountdownInput, type Milestone, type Unit } from "./countdowns";
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { roomFor, todayIn } from "./family-room";
import { cancelTo, escape, renderPage } from "./page-shell";

const BASE = "/app/countdowns";
const MAX_BODY = 4096;

export const COUNTDOWNS_STYLE =
  // How long is left is what the row is for, so it is the largest thing on it.
  `.cds{list-style:none;margin:0;padding:0}.cd-row{display:flex;gap:.9rem;align-items:center;min-height:5rem;padding:.7rem 1rem;margin:.6rem 0;background:var(--card);border:1px solid var(--line);border-radius:var(--r-m);color:var(--ink);text-decoration:none}.cd-row.now{border:2px solid var(--flame)}.cd-row:active{filter:brightness(.92)}.cd-row:focus-visible{outline:.1875rem solid var(--accent);outline-offset:.1rem}` +
  `.cd-row .em{flex:none;font-size:1.75rem;line-height:1}.cd-row .txt{flex:1;min-width:0}.cd-row .txt b{display:block;overflow-wrap:anywhere}.cd-row small{display:block;color:var(--soft);font-size:var(--t-small);overflow-wrap:anywhere}` +
  `.cd-row .n{flex:none;max-width:40%;text-align:center;font-weight:700;color:var(--accent)}.cd-row .n b{display:block;font-size:var(--t-title);line-height:1.1}.cd-row .n small{color:inherit}` +
  `.cd h2{margin:.6rem 0 .1rem}.cd .meta{color:var(--soft);font-size:var(--t-small);margin:0 0 .4rem;font-weight:700}` +
  `.cd .left{color:var(--accent)}.row2{display:flex;gap:.5rem;margin-top:.6rem}.row2 .btn{flex:1 1 0;min-height:2.9rem}` +
  `.ms-row{display:flex;flex-wrap:wrap;gap:.5rem;margin-bottom:1.2rem}.ms-row:focus{outline:none}.ms-row input[type=text]{flex:1 1 100%}.ms-row input[type=date]{flex:1 1 9.5rem;width:auto}.ms-del{flex:none;min-height:var(--tap);padding:0 .6rem;border:0;background:none;color:var(--bad);font:inherit;font-weight:700}.ms-del[hidden]{display:none}.ms-hint{margin:0 0 .5rem}.row-del{display:flex;justify-content:flex-end;margin-top:1.2rem}.row-del .btn{width:auto;min-height:var(--tap);padding:0 1.2rem;font-size:var(--t-small)}.hint{display:block;color:var(--soft);font-size:var(--t-small);margin-top:.2rem}` +
  BIRTHDAY_STYLE;

function page(status: number, body: string, heading = "Countdowns", title = "Countdowns", add = false): Response {
  return renderPage(status, { title, heading, section: "countdowns", body, style: COUNTDOWNS_STYLE, ...(add ? { add: { href: `${BASE}/add`, label: "Add Countdown" } } : {}) });
}

/** The birthday pages, in the same frame; `add` puts their own + at the top right. */
function birthdayPage(status: number, body: string, heading: string, title: string, add?: { href: string; label: string }): Response {
  return renderPage(status, { title, heading, section: "countdowns", body, style: COUNTDOWNS_STYLE, ...(add ? { add } : {}) });
}

const MESSAGES: Record<string, string> = {
  person_required: "Only a signed-in person can change countdowns.",
  not_configured: "Countdowns are not set up yet.",
  store_failed: "Couldn't reach the countdowns. Try again in a minute.",
  bad_origin: "Request refused. Open this page again and retry.",
  too_large: "That is too much text.",
  not_found: "That countdown is gone. Someone may have deleted it.",
  bad_name: `Type a name, up to ${MAX_COUNTDOWN_NAME} letters.`,
  bad_date: "Pick a date from today to two years ahead.",
  bad_input: "Pick an icon and Days or Sleeps.",
  bad_time: "Pick a time, or leave it blank for all day.",
  bad_milestone: "Each milestone needs a name and a day from today to the day before.",
  no_people: "Couldn't read who is on the calendar just now. Try again in a minute.",
  no_person: "That person isn't on the list any more.",
  same_person: "Someone with that name is already on the list.",
  bad_birthday: "Pick a month and a day that month has.",
  too_many_birthdays: `There are already ${MAX_BIRTHDAYS} birthdays. Remove one first.`,
  too_many: `There are already ${MAX_COUNTDOWNS} countdowns. Delete one first.`,
};
const STATUS: Record<string, number> = { person_required: 403, not_configured: 503, store_failed: 503, bad_origin: 403, too_large: 413, not_found: 404, bad_name: 400, bad_date: 400, bad_input: 400, bad_time: 400, bad_milestone: 400, too_many: 409 };
const DONE: Record<string, string> = { added: "Countdown added. It shows within 5 minutes.", saved: "Saved. It shows within 5 minutes.", deleted: "Deleted." };
const errorBox = (code: string): string => `<p class="error">${escape(MESSAGES[code] ?? MESSAGES.store_failed!)}</p>`;

/** "Fri, Dec 25" for a YYYY-MM-DD day (read as that calendar day, whatever the zone). */
export function dayText(date: string): string {
  const ms = Date.parse(`${date}T12:00:00Z`);
  if (!Number.isFinite(ms)) return date;
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(ms));
}

/** The last day the date picker offers. */
function lastDay(today: string): string {
  const ms = Date.parse(`${today}T12:00:00Z`) + MAX_AHEAD_DAYS * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

interface Draft {
  name: string;
  date: string;
  look: string;
  unit: string;
  time?: string;
  milestones?: { name: string; date: string }[];
}

const hidden = (name: string, value: string): string => `<input type="hidden" name="${name}" value="${escape(value)}">`;

/** The fields every card has, in the add form's order: what, when, icon, count (ux-standards section 6). */
function fields(d: Draft, today: string): string {
  const look = (LOOKS as readonly string[]).includes(d.look) ? d.look : "plain";
  const unit = d.unit === "sleeps" ? "sleeps" : "days";
  return (
    `<label class="field"><span class="field-label">Name</span><input type="text" name="name" value="${escape(d.name)}" maxlength="${MAX_COUNTDOWN_NAME}" autocomplete="off" required></label>` +
    `<label class="field"><span class="field-label">Date</span><input type="date" name="date" value="${escape(d.date)}" min="${today}" max="${lastDay(today)}" required></label>` +
    `<label class="field"><span class="field-label">Icon</span><select name="look" required>` +
    LOOK_GROUPS.map((g) => `<optgroup label="${g}">` + LOOK_TABLE.filter((l) => l.group === g).map((l) => `<option value="${l.key}"${l.key === look ? " selected" : ""}>${l.emoji} ${escape(l.name)}</option>`).join("") + `</optgroup>`).join("") +
    `</select></label>` +
    `<fieldset class="field"><legend class="field-label">Count</legend><div class="seg">` +
    (["days", "sleeps"] as const).map((u) => `<label class="seg-btn"><input type="radio" name="unit" value="${u}"${u === unit ? " checked" : ""} required>${u === "days" ? "Days" : "Sleeps"}</label>`).join("") +
    `</div></fieldset>`
  );
}

/** Example milestones, one per row, matched to the countdown's kind (David 2026-12-17: "Packing day" three times read as filler). */
const MS_EXAMPLES: Record<string, [string, string, string]> = {
  christmas: ["Tree goes up", "Last day of school", "Wrap presents"],
  birthday: ["Send invites", "Order the cake", "Wrap the present"],
  Holidays: ["Plan the day", "Buy what we need", "Decorate"],
  Family: ["Make a plan", "Get ready", "Last check"],
  School: ["Buy supplies", "Pick an outfit", "Early night"],
  Outings: ["Book it", "Make a packing list", "Pack bags"],
  Other: ["First step", "Halfway", "Last check"],
};
function msExamples(look: string): [string, string, string] {
  const l = LOOK_TABLE.find((x) => x.key === look);
  return MS_EXAMPLES[look] ?? MS_EXAMPLES[l ? l.group : "Other"] ?? MS_EXAMPLES.Other!;
}

/**
 * The change page's extras: an optional time and up to three milestones (David's brief, 2026-12-17). Remove empties its
 * row on the page (shell-script.ts shows it once there is something to remove); Save keeps that. Without the script,
 * clearing the name does the same. A `saved` milestone whose day has gone by keeps that day: with today as the first day
 * allowed, the browser would refuse to send the form.
 */
function extraFields(d: Draft, today: string, date: string, saved: Milestone[] = []): string {
  const ms = d.milestones ?? [];
  const ex = msExamples(d.look);
  const rows = Array.from({ length: MAX_MILESTONES }, (_, i) => {
    const m = ms[i] ?? { name: "", date: "" };
    return `<div class="ms-row" role="group" aria-label="Milestone ${i + 1}" tabindex="-1"><input type="text" name="m${i + 1}_name" value="${escape(m.name)}" maxlength="${MAX_MILESTONE_NAME}" autocomplete="off" placeholder="${escape(ex[i]!)}" aria-label="Milestone ${i + 1} name">` +
      `<input type="date" name="m${i + 1}_date" value="${escape(m.date)}" min="${passedMilestone(m.date, today, saved) ? escape(m.date) : today}"${/^\d{4}-\d{2}-\d{2}$/.test(date) ? ` max="${escape(date)}"` : ""} aria-label="Milestone ${i + 1} day">` +
      `<button type="button" class="ms-del" aria-label="Remove milestone ${i + 1}" hidden>Remove</button></div>`;
  }).join("");
  return (
    `<label class="field"><span class="field-label">Time (optional)</span><input type="time" name="time" value="${escape(d.time ?? "")}"><span class="hint">Blank counts to the start of the day.</span></label>` +
    `<fieldset class="field"><legend class="field-label">Milestones (optional)</legend><span class="hint ms-hint">Up to 3 stops on the way, before the day.</span>${rows}</fieldset>`
  );
}

/** "Fri, Dec 25 · 8 days". */
export function metaLine(c: { date: string; unit: Unit }, today: string): string {
  const left = leftText(daysBetween(today, c.date) ?? -1, c.unit);
  return `${escape(dayText(c.date))}${left ? ` · <span class="left">${escape(left)}</span>` : ""}`;
}

/** A saved countdown on the list: what it is, when, the next stop on the way, and how long is left. The whole row opens it. */
function row(c: Countdown, today: string): string {
  const days = daysBetween(today, c.date) ?? -1;
  const left = leftText(days, c.unit) ?? "";
  const [n, unit] = /^\d+ /.test(left) ? left.split(" ") : ["", ""];
  const next = [...(c.milestones ?? [])].sort((a, b) => (a.date < b.date ? -1 : 1)).find((m) => m.date >= today);
  return (
    `<li><a class="cd-row${days === 0 ? " now" : ""}" href="${c.person === undefined ? `${BASE}/change?id=${encodeURIComponent(c.id)}` : personHref(c.person)}"><span class="em" aria-hidden="true">${LOOK_EMOJI[c.look]}</span>` +
    `<span class="txt"><b>${escape(c.name)}</b><small>${escape(dayText(c.date))}</small>${next ? `<small>Next: ${escape(next.name)}, ${escape(next.date === today ? "today" : dayText(next.date))}</small>` : ""}</span>` +
    `<span class="n">${n ? `<b>${n}</b> <small>${unit}</small>` : escape(left)}</span></a></li>`
  );
}

/** One countdown's change page: its fields, Save and Delete, then Back. */
function changeBody(c: Countdown, today: string, draft?: Draft, error?: string): string {
  const d: Draft = draft ?? { name: c.name, date: c.date, look: c.look, unit: c.unit, time: c.time ?? "", milestones: c.milestones ?? [] };
  return (
    `<form method="post" action="${BASE}/save" class="card cd"><h2>${LOOK_EMOJI[c.look]} ${escape(c.name)}</h2><p class="meta">${metaLine(c, today)}</p>` +
    (error ? errorBox(error) : "") +
    hidden("id", c.id) +
    fields(d, today) +
    extraFields(d, today, c.date, c.milestones) +
    // Save on its own; Delete smaller, below it (David 2026-12-17: side by side, a slip hits Delete). It still asks first.
    `<div class="row2"><button type="submit" class="btn main">Save</button></div>` +
    `<div class="row-del"><button type="submit" class="btn danger" formaction="${BASE}/delete" formnovalidate>Delete</button></div></form>` +
    cancelTo(BASE)
  );
}

function addBody(today: string, draft?: Draft, error?: string): string {
  const d: Draft = draft ?? { name: "", date: "", look: "plain", unit: "days" };
  return (
    `<form method="post" action="${BASE}/add">${error ? errorBox(error) : ""}<div class="card cd">${fields(d, today)}</div>` +
    `<p class="note">You can add a time and milestones once it is saved.</p>` +
    `<button type="submit" class="btn main">Add</button></form>${cancelTo(BASE)}`
  );
}
/** The add form with what someone asked Ask Mantel for in it (ask-page.ts), under its answer. Add saves it, as here. */
export const askedCountdown = (today: string, draft: Draft): string =>
  `<h2>New countdown</h2><form method="post" action="${BASE}/add"><div class="card cd">${fields(draft, today)}</div><button type="submit" class="btn main">Add</button></form>`;
/**
 * A saved countdown's change form with what someone asked Ask Mantel to change in it. Every field is there, since Save sends
 * them all: its time and milestones stay as they were. Delete is only on its own page.
 */
export function askedChange(c: Countdown, today: string, change: { name: string; date: string; look: string; unit: string }): string {
  const d: Draft = { ...change, time: c.time ?? "", milestones: c.milestones ?? [] };
  const checked = checkCountdown(d as CountdownInput, today, c.milestones);
  return (
    `<h2>Change countdown</h2><form method="post" action="${BASE}/save"><div class="card cd"><p class="meta">Saved now: ${LOOK_EMOJI[c.look]} ${escape(c.name)}, ${metaLine(c, today)}</p>` +
    (checked.ok ? "" : errorBox(checked.code)) +
    `${hidden("id", c.id)}${fields(d, today)}${extraFields(d, today, d.date, c.milestones)}</div><button type="submit" class="btn main">Save</button></form>`
  );
}
const addPage = (status: number, today: string, draft?: Draft, error?: string): Response => page(status, addBody(today, draft, error), "Add a countdown", "Add countdown");

type Room = NonNullable<ReturnType<typeof roomFor>>;

/** The family's own, without the birthdays: what can be changed and deleted here, and what counts against the most kept. */
const typed = (list: Countdown[]): Countdown[] => list.filter((c) => c.person === undefined);

/** The page: a done or error line, the countdowns, then the way to the birthdays. */
function listPage(list: Countdown[], today: string, m: string): Response {
  const top = DONE[m] ? `<p class="done" role="status">${escape(DONE[m]!)}</p>` : MESSAGES[m] ? errorBox(m) : "";
  const full = typed(list).length >= MAX_COUNTDOWNS;
  return page(
    200,
    top +
      (list.length
        ? `<ul class="cds">${list.map((c) => row(c, today)).join("")}</ul>`
        : `<p>Nothing to count down to yet.</p><p class="note">A birthday, a trip, the last day of school: add one and it counts down beside today's date.</p><a class="btn main" href="${BASE}/add">Add Countdown</a>`) +
      (full && m !== "too_many" ? `<p class="note">${escape(MESSAGES.too_many!)}</p>` : "") +
      `<ul class="list"><li><a class="item" href="${BIRTHDAYS}"><span class="item-text"><span class="item-name">Birthdays</span><span class="item-meta">They count down by themselves in their month</span></span></a></li></ul>`,
    undefined,
    undefined,
    list.length > 0 && !full,
  );
}

const seeList = (code: string): Response => new Response(null, { status: 303, headers: { Location: `${BASE}?m=${code}`, "Cache-Control": "no-store" } });

function audit(action: string, outcome: string, user: string | null): void {
  // Never the name or the date: family text stays out of the logs.
  console.log(JSON.stringify({ mantel: "countdowns-write", action, outcome, user }));
}

function draftOf(form: URLSearchParams): Draft {
  const d: Draft = { name: form.get("name") ?? "", date: form.get("date") ?? "", look: form.get("look") ?? "", unit: form.get("unit") ?? "" };
  if (form.has("time")) d.time = form.get("time") ?? "";
  if (form.has("m1_name") || form.has("m1_date")) d.milestones = Array.from({ length: MAX_MILESTONES }, (_, i) => ({ name: form.get(`m${i + 1}_name`) ?? "", date: form.get(`m${i + 1}_date`) ?? "" }));
  return d;
}

export async function handleCountdowns(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  const url = new URL(request.url);
  const room = user === null ? null : roomFor(env);
  const code = user === null ? "person_required" : room ? null : "not_configured";
  const today = todayIn(env);
  const frame = { page: birthdayPage, errorBox, audit: (action: string, outcome: string) => audit(action, outcome, user) };
  if (request.method === "GET") {
    if (!isBirthdays(pathname) && pathname !== BASE && pathname !== `${BASE}/change` && pathname !== `${BASE}/add`) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    if (code) return page(STATUS[code] ?? 503, errorBox(code));
    try {
      if (isBirthdays(pathname)) return await handleBirthdays(request, env, room!, today, frame, null);
      if (pathname === `${BASE}/change`) {
        const c = typed(await room!.countdowns(today)).find((x) => x.id === url.searchParams.get("id"));
        return c ? page(200, changeBody(c, today), "Change countdown", "Change countdown") : seeList("not_found");
      }
      const list = await room!.countdowns(today);
      if (pathname === `${BASE}/add`) return typed(list).length < MAX_COUNTDOWNS ? addPage(200, today) : seeList("too_many");
      return listPage(list, today, url.searchParams.get("m") ?? "");
    } catch {
      return page(503, errorBox("store_failed"));
    }
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET, POST" } });
  if (!sameOrigin(request)) return page(403, errorBox("bad_origin"));
  const text = await readBody(request);
  if (text === null || text.length > MAX_BODY) return page(413, errorBox("too_large"));
  if (code) return page(STATUS[code] ?? 503, errorBox(code));
  const r: Room = room!;
  const form = new URLSearchParams(text);
  const id = form.get("id") ?? "";
  try {
    if (isBirthdays(pathname)) return await handleBirthdays(request, env, r, today, frame, form);
    switch (pathname) {
      case `${BASE}/add`: {
        const draft = draftOf(form);
        const { outcome } = await r.addCountdown(draft, today);
        audit("add", outcome, user);
        if (outcome === "ok") return seeList("added");
        if (outcome === "too_many") return seeList(outcome);
        return addPage(STATUS[outcome] ?? 400, today, draft, outcome);
      }
      case `${BASE}/save`: {
        const draft = draftOf(form);
        const outcome = await r.editCountdown(id, draft, today);
        audit("save", outcome, user);
        if (outcome === "ok") return seeList("saved");
        if (outcome === "not_found") return seeList(outcome);
        const c = typed(await r.countdowns(today)).find((x) => x.id === id);
        if (!c) return seeList("not_found");
        return page(STATUS[outcome] ?? 400, changeBody(c, today, draft, outcome), "Change countdown", "Change countdown");
      }
      case `${BASE}/delete`: {
        const c = typed(await r.countdowns(today)).find((x) => x.id === id);
        if (!c) return seeList("not_found");
        return page(
          200,
          `<div class="card cd"><h2>${LOOK_EMOJI[c.look]} ${escape(c.name)}</h2><p class="meta">${metaLine(c, today)}</p></div>` +
            `<p>It goes from every phone and from Mantel. This can't be undone.</p>` +
            `<form method="post" action="${BASE}/delete/commit">${hidden("id", c.id)}<button type="submit" class="btn main danger">Delete</button></form>` +
            cancelTo(BASE),
          "Delete this countdown?",
          "Delete countdown",
        );
      }
      case `${BASE}/delete/commit`: {
        const outcome = await r.deleteCountdown(id, today);
        audit("delete", outcome, user);
        return seeList(outcome === "ok" ? "deleted" : outcome);
      }
    }
  } catch {
    audit(pathname.slice(BASE.length + 1), "store_failed", user);
    return seeList("store_failed");
  }
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

