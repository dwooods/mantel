/**
 * Family countdowns on the phone (David, 2026-12-17: "build the countdown"). One page: each countdown is a card edited
 * where it stands, with Save and Delete under it, and an "Add a countdown" card after the list (ux-standards section 12:
 * a small list Mantel keeps itself saves in one tap, no preview; a delete asks first). Nothing here touches Skylight.
 *
 * Routes, all behind Cloudflare Access (index.ts), pages only, no script (the CSP allows none):
 *   GET  /app/countdowns                  the list and the add card
 *   POST /app/countdowns/add              add one
 *   POST /app/countdowns/save             change one (every field is sent again)
 *   POST /app/countdowns/delete           delete: the question
 *   POST /app/countdowns/delete/commit
 *
 * Rules:
 * - A signed-in person only, never the display's service token (the wall reads them at GET /app/room).
 * - Every POST must carry this Worker's own Origin; bodies are capped. A done POST answers 303 to the list, so a reload
 *   does not add twice.
 * - The name is family text: cleaned in the room, escaped here.
 */
import { LOOK_EMOJI, LOOK_GROUPS, LOOK_TABLE, LOOKS, MAX_AHEAD_DAYS, MAX_MILESTONE_NAME, MAX_MILESTONES, MAX_COUNTDOWN_NAME, MAX_COUNTDOWNS, daysBetween, leftText, type Countdown, type Unit } from "./countdowns";
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { roomFor, todayIn } from "./family-room";
import { escape, renderPage } from "./page-shell";

const BASE = "/app/countdowns";
const MAX_BODY = 4096;

export const COUNTDOWNS_STYLE =
  `.cd h2{margin:.6rem 0 .1rem}.cd .meta{color:var(--soft);font-size:.95rem;margin:0 0 .4rem;font-weight:700}` +
  `.cd .left{color:var(--accent)}.row2{display:flex;gap:.5rem;margin-top:.6rem}.row2 .btn{flex:1 1 0;min-height:2.9rem}` +
  `.ms-row{display:flex;gap:.5rem;margin-bottom:.5rem}.ms-row input[type=text]{flex:1 1 60%}.ms-row input[type=date]{flex:1 1 40%}.ms-hint{margin:0 0 .5rem}.row-del{display:flex;justify-content:flex-end;margin-top:1.2rem}.row-del .btn{min-height:2.4rem;padding:0 1.2rem;font-size:.9rem}.hint{display:block;color:var(--soft);font-size:.85rem;margin-top:.2rem}input[type=time],` + `input[type=text],input[type=date],select{width:100%;box-sizing:border-box;min-height:3rem;padding:0 .8rem;border:1px solid var(--line);border-radius:.6em;font:inherit;background:var(--card);color:var(--ink)}`;

function page(status: number, body: string, heading = "Countdowns", title = "Countdowns"): Response {
  return renderPage(status, { title, heading, section: "countdowns", body, style: COUNTDOWNS_STYLE });
}

const MESSAGES: Record<string, string> = {
  person_required: "Only a signed-in person can change countdowns.",
  not_configured: "Countdowns are not set up yet.",
  store_failed: "Mantel could not reach the countdowns. Try again in a minute.",
  bad_origin: "Request refused. Open this page again and retry.",
  too_large: "That is too much text.",
  not_found: "That countdown is gone. Someone may have deleted it.",
  bad_name: `Type a name, up to ${MAX_COUNTDOWN_NAME} letters.`,
  bad_date: "Pick a date from today to two years ahead.",
  bad_input: "Pick an icon and Days or Sleeps.",
  bad_time: "Pick a time, or leave it blank for all day.",
  bad_milestone: "Each milestone needs a name and a day from today to the day before.",
  too_many: `There are already ${MAX_COUNTDOWNS} countdowns. Delete one first.`,
};
const STATUS: Record<string, number> = { person_required: 403, not_configured: 503, store_failed: 503, bad_origin: 403, too_large: 413, not_found: 404, bad_name: 400, bad_date: 400, bad_input: 400, bad_time: 400, bad_milestone: 400, too_many: 409 };
const DONE: Record<string, string> = { added: "Countdown added. It shows on the wall within 5 minutes.", saved: "Saved. The wall shows it within 5 minutes.", deleted: "Deleted." };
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

/** The change page's extras: an optional time and up to three milestones (David's brief, 2026-12-17). */
function extraFields(d: Draft, today: string, date: string): string {
  const ms = d.milestones ?? [];
  const ex = msExamples(d.look);
  const rows = Array.from({ length: MAX_MILESTONES }, (_, i) => {
    const m = ms[i] ?? { name: "", date: "" };
    return `<div class="ms-row"><input type="text" name="m${i + 1}_name" value="${escape(m.name)}" maxlength="${MAX_MILESTONE_NAME}" autocomplete="off" placeholder="${escape(ex[i]!)}" aria-label="Milestone ${i + 1} name">` +
      `<input type="date" name="m${i + 1}_date" value="${escape(m.date)}" min="${today}"${/^\d{4}-\d{2}-\d{2}$/.test(date) ? ` max="${escape(date)}"` : ""} aria-label="Milestone ${i + 1} day"></div>`;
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

/** A saved countdown on the list: what it is and how long is left, and Change (David, 2026-12-17: an open form with Save read as unsaved). */
function row(c: Countdown, today: string): string {
  return (
    `<div class="card cd"><h2>${LOOK_EMOJI[c.look]} ${escape(c.name)}</h2><p class="meta">${metaLine(c, today)}</p>` +
    `<div class="row2"><a class="btn main" href="${BASE}/change?id=${encodeURIComponent(c.id)}">Change</a></div></div>`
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
    extraFields(d, today, c.date) +
    // Save on its own; Delete smaller, below it (David 2026-12-17: side by side, a slip hits Delete). It still asks first.
    `<div class="row2"><button type="submit" class="btn main">Save</button></div>` +
    `<div class="row-del"><button type="submit" class="btn main danger" formaction="${BASE}/delete" formnovalidate>Delete</button></div></form>` +
    `<a class="btn" href="${BASE}">Back</a>`
  );
}

function addCard(today: string, draft?: Draft, error?: string): string {
  const d: Draft = draft ?? { name: "", date: "", look: "plain", unit: "days" };
  return `<form method="post" action="${BASE}/add" class="card cd"><h2>Add a countdown</h2>${error ? errorBox(error) : ""}${fields(d, today)}<div class="row2"><button type="submit" class="btn main">Add Countdown</button></div></form>`;
}

type Room = NonNullable<ReturnType<typeof roomFor>>;

/** The page: a done or error line, the countdowns as rows, then the add card. */
function listBody(list: Countdown[], today: string, opts: { m?: string; add?: { draft: Draft; error: string } } = {}): string {
  const m = opts.m ?? "";
  const top = DONE[m] ? `<p class="done" role="status">${escape(DONE[m]!)}</p>` : MESSAGES[m] ? errorBox(m) : "";
  const cards = list.map((c) => row(c, today)).join("");
  const add = list.length < MAX_COUNTDOWNS ? addCard(today, opts.add?.draft, opts.add?.error) : `<p class="note">${escape(MESSAGES.too_many!)}</p>`;
  return (
    top +
    (list.length ? "" : `<p class="note">No countdowns yet. Add one and the wall counts down to it beside today's date.</p>`) +
    cards +
    add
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
  if (request.method === "GET") {
    if (pathname !== BASE && pathname !== `${BASE}/change`) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    if (code) return page(STATUS[code] ?? 503, errorBox(code));
    try {
      if (pathname === `${BASE}/change`) {
        const c = (await room!.countdowns(today)).find((x) => x.id === url.searchParams.get("id"));
        return c ? page(200, changeBody(c, today), "Change countdown", "Change countdown") : seeList("not_found");
      }
      return page(200, listBody(await room!.countdowns(today), today, { m: url.searchParams.get("m") ?? "" }));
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
    switch (pathname) {
      case `${BASE}/add`: {
        const draft = draftOf(form);
        const { outcome } = await r.addCountdown(draft, today);
        audit("add", outcome, user);
        if (outcome === "ok") return seeList("added");
        if (outcome === "too_many") return seeList(outcome);
        return page(STATUS[outcome] ?? 400, listBody(await r.countdowns(today), today, { add: { draft, error: outcome } }));
      }
      case `${BASE}/save`: {
        const draft = draftOf(form);
        const outcome = await r.editCountdown(id, draft, today);
        audit("save", outcome, user);
        if (outcome === "ok") return seeList("saved");
        if (outcome === "not_found") return seeList(outcome);
        const c = (await r.countdowns(today)).find((x) => x.id === id);
        if (!c) return seeList("not_found");
        return page(STATUS[outcome] ?? 400, changeBody(c, today, draft, outcome), "Change countdown", "Change countdown");
      }
      case `${BASE}/delete`: {
        const c = (await r.countdowns(today)).find((x) => x.id === id);
        if (!c) return seeList("not_found");
        return page(
          200,
          `<div class="card cd"><h2>${LOOK_EMOJI[c.look]} ${escape(c.name)}</h2><p class="meta">${metaLine(c, today)}</p></div>` +
            `<p>It goes from every phone and from the wall. This can't be undone.</p>` +
            `<form method="post" action="${BASE}/delete/commit">${hidden("id", c.id)}<button type="submit" class="btn main danger">Delete</button></form>` +
            `<a class="btn" href="${BASE}">Keep It</a>`,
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

