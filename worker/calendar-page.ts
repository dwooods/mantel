/**
 * The phone's Calendar page: /app/calendar (David, 2026-12-04: "all the pages we can do actions on the wall"). The next
 * two weeks, and for each event the same changes the wall offers: change it, or delete it.
 *
 * Rules (project rules, ux-standards sections 6, 7 and 12):
 * - Skylight backend only, through runWrite: every change is a preview, then a commit that checks again, writes and
 *   reads back. outcome_unknown and not_confirmed say to look at the calendar before trying again.
 * - An event is named only by what the list returned (id, date, version), carried in POST bodies while its pages are
 *   open, never in an address and never stored. Each step reads the day again and finds the event by id; a changed
 *   or missing event says so and goes back to the list.
 * - A repeating event's scope is chosen by the person on its own step, never preselected: a change offers Only <day>
 *   and All repeats (what the library allows for an edit); a delete offers Only <day>, <day> and later repeats, and
 *   All repeats. A detached occurrence is its own event and takes no scope.
 * - The preview names which ones the person picked, in the scope step's words; Mantel does not work dates out.
 * - Only what was changed is sent. Titles, places and names are family-typed: escaped.
 * - The main action sits under the data, Back last. Add an event sits above the list (the one list exception,
 *   ux-standards section 12): under two weeks of events it would be far from the top.
 */
import type { EventDto } from "@davidwoods/skylight-mcp";
import type { Env } from "./env";
import { backendOf, localDate, message, NO_REPEAT, peopleOf, readBody, readForm, runWrite, sameOrigin, todayIn, toInput, when, WHERE_ATTRS, type FormValues } from "./events";
import { placesReady } from "./places";
import { storedRepeatWords } from "./repeat-words";
import { addDays, parseDate, toLocalIso } from "./google-events";
import { attentionStrip } from "./setup-status";
import { escape, renderPage } from "./page-shell";
import { sessionFor } from "./session";

const BASE = "/app/calendar";
const DAYS = 14;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const VERSION = /^[A-Za-z0-9_+/=:.-]{1,128}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const OWN_MESSAGES: Record<string, string> = {
  stale: "This event changed since the page opened. Here is the calendar as it is now.",
  not_found: "That event is no longer on the calendar.",
  not_editable: "This event comes from another calendar and can't be changed here.",
  scope_required: "Pick which ones first.",
  scope_not_allowed: "That choice isn't possible for this event.",
  nothing: "Nothing was changed.",
  person_required: "Sign in on your own phone to change the calendar.",
};
const say = (code: string): string => OWN_MESSAGES[code] ?? message(code);

const STYLE =
  `.day{margin:1.2rem 0 .3rem;color:var(--soft);font-weight:700;font-size:.9rem}` +
  `.ev-form{margin:0}` +
  `.ev{display:flex;gap:.8rem;align-items:center;width:100%;min-height:3.2rem;padding:.5rem .9rem;margin:.4rem 0;background:var(--card);border:1px solid var(--line);border-radius:.7em;color:var(--ink);font:inherit;text-align:left;cursor:pointer}` +
  `.ev:focus-visible{outline:.15rem solid var(--accent);outline-offset:.1rem}` +
  `.ev .t{flex:none;min-width:4.6rem;color:var(--soft);font-size:.9rem}.ev b{flex:1;min-width:0;overflow-wrap:anywhere;font-weight:400}.ev .src{display:block;color:var(--soft);font-size:.85rem}.ev.past{color:var(--soft);background:transparent}.ev .ended{display:block;font-size:.8rem;font-weight:700}.more{margin:.5rem 0 0}.ev::after{content:"\\203A";color:var(--soft);font-size:1.4rem}` +
  // A read-only row keeps the arrow's space, unseen, so its initials line up with the rows that open (David's screenshot, 2026-12-05).
  `.ev.fixed{cursor:default}.ev.fixed::after{visibility:hidden}` +
  // Empty days, the same as Meals (ux-standards section 12: show the empty day, with the way to fill it).
  `.ev.plan{text-decoration:none;border-style:dashed;background:transparent}.ev.plan .none{flex:1;color:var(--soft)}.ev.plan b{flex:none;color:var(--accent);font-weight:700}` +
  // Who an event is for: each person's initial on their own colour, as on the wall's cards (rubric criterion 3).
  `.who{flex:none;display:flex;gap:.2rem}.who i{display:inline-grid;place-items:center;width:1.6rem;height:1.6rem;border-radius:50%;background:var(--c);color:var(--t);font-style:normal;font-weight:700;font-size:.85rem}` +
  // Tonight's dinner on Today, as the wall pins it (rubric criterion 2).
  `.ev.meal{text-decoration:none}.ev.meal .t{font-weight:700}` +
  `.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}`;

const HEX = /^#[0-9a-fA-F]{6}$/;
const NO_COLOR = "#8a8f98";
const MAX_FACES = 4;

/** Dark or white text on a person's colour, whichever has more contrast (the wall's inkOn, panel-render.mjs). */
export function inkOn(hex: string): string {
  const ch = (n: number) => {
    const c = n / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * ch(parseInt(hex.slice(1, 3), 16)) + 0.7152 * ch(parseInt(hex.slice(3, 5), 16)) + 0.0722 * ch(parseInt(hex.slice(5, 7), 16));
  return (l + 0.05) / 0.0655 > 1.05 / (l + 0.05) ? "#1d2129" : "#ffffff";
}

/**
 * The people on an event as initials in their colours, matched by profile id to the colour Skylight gives it.
 * Names are family-typed (escaped); a colour that isn't six-digit hex is never put in a style. Labels (a team, a
 * feed) are not people and are left out. The names are also there in words for a screen reader.
 */
export function faces(e: EventDto, colours: Map<string, string>): string {
  const names = e.profiles.filter((n) => typeof n === "string" && n.trim() !== "");
  if (!names.length) return "";
  const dots = names
    .slice(0, MAX_FACES)
    .map((name, i) => {
      const id = e.profileIds[e.profiles.indexOf(name)] ?? e.profileIds[i];
      const own = id !== undefined ? colours.get(id) : undefined;
      const c = own && HEX.test(own) ? own.toLowerCase() : NO_COLOR;
      return `<i style="--c:${c};--t:${inkOn(c)}" aria-hidden="true">${escape((Array.from(name.trim())[0] ?? "?").toUpperCase())}</i>`;
    })
    .join("");
  return `<span class="who">${dots}<span class="sr">For ${escape(names.join(", "))}</span></span>`;
}

function page(status: number, body: string, heading = "Calendar", actions?: string): Response {
  // The change form loads Where's type-ahead (where-script.ts) when its Where can search; no other page does.
  return renderPage(status, { title: "Calendar", heading, section: "calendar", body, style: STYLE, actions, script: body.includes(WHERE_ATTRS) });
}

interface Ref {
  id: string;
  date: string;
  version: string;
}

function readRef(form: URLSearchParams): Ref | null {
  const id = form.get("id") ?? "";
  const date = form.get("date") ?? "";
  const version = form.get("version") ?? "";
  return ID.test(id) && DATE.test(date) && parseDate(date) !== null && VERSION.test(version) ? { id, date, version } : null;
}

const hiddenRef = (r: Ref): string =>
  `<input type="hidden" name="id" value="${escape(r.id)}"><input type="hidden" name="date" value="${escape(r.date)}"><input type="hidden" name="version" value="${escape(r.version)}">`;

const hiddenValues = (v: FormValues): string =>
  [["title", v.title], ["date2", v.date], ["startTime", v.startTime], ["endTime", v.endTime], ["location", v.location]]
    .map(([k, x]) => `<input type="hidden" name="${k}" value="${escape(x as string)}">`)
    .join("") +
  (v.allDay ? `<input type="hidden" name="allDay" value="on">` : "") +
  v.people.map((p) => `<input type="hidden" name="people" value="${escape(p)}">`).join("");

/** The edit form's values: the event's own day is "date2", so "date" stays the event's reference date. */
function readValues(form: URLSearchParams): FormValues {
  const copy = new URLSearchParams(form);
  copy.set("date", form.get("date2") ?? "");
  return readForm(copy.toString());
}

const back = (to: string, ref?: Ref, label = "Back"): string =>
  ref
    ? `<form method="post" action="${to}">${hiddenRef(ref)}<button type="submit" class="btn">${label}</button></form>`
    : `<a class="btn" href="${to}">${label}</a>`;

/** "Sat, Dec 5" from YYYY-MM-DD. */
function dayWords(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]}, ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function clock(iso: string | null): string {
  const t = iso === null ? null : /T(\d{2}):(\d{2})/.exec(iso);
  if (!t) return "";
  const h = Number(t[1]);
  return `${h % 12 || 12}${t[2] === "00" ? "" : `:${t[2]}`} ${h < 12 ? "AM" : "PM"}`;
}

/** The scope step's own words for the choice made, for the preview. */
function scopeWords(scope: string | null, date: string): string | null {
  if (scope === "one") return `Only ${dayWords(date)}`;
  if (scope === "future") return `${dayWords(date)} and later repeats`;
  if (scope === "all") return "All repeats";
  return null;
}

/** The words for the "Changed" mark a change preview puts on each line that differs. */
const CHANGED = `<span class="tag">Changed</span>`;

/**
 * An event's lines. A change preview passes the lines that changed, and each gets a mark. A repeating event says its
 * rule as the library reads it (1.32.0), e.g. "Every Monday, Wednesday and Friday"; a rule the library does not model
 * says only that it is part of a series.
 */
function facts(e: EventDto, which: string | null = null, changed: ReadonlySet<string> = new Set()): string {
  const whenText = e.start ? when({ start: e.start, end: e.end ?? e.start, allDay: e.allDay }) : "";
  const mark = (k: string) => (changed.has(k) ? CHANGED : "");
  return (
    `<div class="card"><dl><dt>Title</dt><dd>${escape(e.title)}${mark("title")}</dd>` +
    (whenText ? `<dt>When</dt><dd>${escape(whenText)}${mark("when")}</dd>` : "") +
    (e.location ? `<dt>Where</dt><dd>${escape(e.location)}${mark("location")}</dd>` : changed.has("location") ? `<dt>Where</dt><dd>None${CHANGED}</dd>` : "") +
    (e.profiles.length ? `<dt>For</dt><dd>${escape(e.profiles.join(", "))}${mark("people")}</dd>` : changed.has("people") ? `<dt>For</dt><dd>No one${CHANGED}</dd>` : "") +
    (which ? `<dt>Which ones</dt><dd>${escape(which)}</dd>` : e.recurring && !e.detached ? `<dt>Repeats</dt><dd>${escape(storedRepeatWords(e.repeat, (e.start ?? "").slice(0, 10)) ?? "Part of a repeating series")}</dd>` : "") +
    `</dl></div>`
  );
}

/** A done page that names what happened, and ends the same way on every event page: the list first, then Add. */
function done(verb: string, title: string, what: string, heading: string): Response {
  return page(
    200,
    `<p class="done">${escape(verb)} ${escape(title || "the event")}</p><p>${escape(what)}</p>` +
      `<a class="btn main" href="${BASE}">View Calendar</a><a class="btn" href="/app/add">Add Event</a>`,
    heading,
  );
}

/** What a delete covered, in the scope step's words. */
function deletedWhat(scope: "one" | "future" | "all" | null, date: string): string {
  if (scope === "future") return `${dayWords(date)} and later repeats.`;
  if (scope === "all") return "All repeats.";
  return `${dayWords(date)}.`;
}

/** Local wall time YYYY-MM-DDTHH:MM of an instant, or null. */
function localIso(iso: string | null, timezone: string): string | null {
  const ms = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(ms) ? null : toLocalIso(ms, timezone).slice(0, 16);
}

const canChange = (e: EventDto): boolean => e.editable && (e.source === "skylight" || e.source === "google");
const repeating = (e: EventDto): boolean => e.recurring && !e.detached;

/** Reads the event's day again and finds it by id. A changed version is "stale". */
async function find(env: Env, ref: Ref): Promise<{ ok: true; event: EventDto } | { ok: false; code: string }> {
  const session = sessionFor(env);
  if (!session) return { ok: false, code: "not_configured" };
  try {
    const result = await session.events({ from: ref.date, to: ref.date });
    if (!result.ok) return { ok: false, code: "read_failed" };
    const event = result.data.find((e) => e.id === ref.id);
    if (!event) return { ok: false, code: "not_found" };
    if (event.version !== ref.version) return { ok: false, code: "stale" };
    return { ok: true, event };
  } catch {
    return { ok: false, code: "read_failed" };
  }
}

function problem(status: number, code: string): Response {
  return page(status, `<p class="error">${escape(say(code))}</p><a class="btn main" href="${BASE}">View Calendar</a>`, "Calendar");
}

async function list(env: Env): Promise<Response> {
  const strip = await attentionStrip(env);
  // The list's main actions sit beside the heading (redesign 2026-12-05), above the list as before on a phone.
  const acts = `<a class="btn main" href="/app/add">Add Event</a><a class="btn" href="/app/setup?tab=calendars">Subscribe Calendar</a>`;
  const session = sessionFor(env);
  const today = todayIn(env.SKYLIGHT_TIMEZONE ?? "");
  if (!session || !today) return page(200, `${strip}<p>The calendar isn't set up yet.</p>`, undefined, acts);
  let events: EventDto[];
  // Colours are a nicety: if the people can't be read, the initials fall back to grey and the list still shows.
  const colours = new Map<string, string>();
  const people = (async () => {
    try {
      const r = await session.profiles();
      if (r.ok) for (const p of r.data) if (typeof p.color === "string") colours.set(p.id, p.color);
    } catch {
      // Grey initials.
    }
  })();
  // Tonight's dinner, read alongside: null when it can't be read (then the row is left out), "" when none is planned.
  const dinner = (async (): Promise<string | null> => {
    try {
      const r = await session.mealSittings({ from: today, to: today });
      if (!r.ok) return null;
      return r.data
        .filter((m) => m.dates.includes(today) && (m.category ?? "").toLowerCase() === "dinner")
        .map((m) => m.title || "Untitled")
        .join(", ");
    } catch {
      return null;
    }
  })();
  try {
    const result = await session.events({ from: today, to: addDays(today, DAYS - 1) });
    if (!result.ok) return page(503, `${strip}<p class="error">The calendar couldn't be read right now.</p><a class="btn" href="${BASE}">Try Again</a>`, undefined, acts);
    events = result.data;
  } catch {
    return page(503, `${strip}<p class="error">The calendar couldn't be read right now.</p><a class="btn" href="${BASE}">Try Again</a>`, undefined, acts);
  }
  const timezone = env.SKYLIGHT_TIMEZONE ?? "";
  const byDay = new Map<string, EventDto[]>();
  for (const e of events) {
    const d = localDate(e.start, timezone);
    if (!d || d < today) continue;
    byDay.set(d, [...(byDay.get(d) ?? []), e]);
  }
  await people;
  const tonight = await dinner;
  const dinnerRow =
    tonight === null
      ? ""
      : tonight
        ? `<a class="ev meal" href="/app/meal-plan"><span class="t">Dinner</span><b>${escape(tonight)}</b></a>`
        : `<a class="ev plan dinner" href="/app/meal-plan/add?date=${today}&amp;kind=Dinner"><span class="t">Dinner</span><span class="none">Nothing planned</span><b>Plan</b></a>`;
  // Every day of the two weeks, empty ones too, each with the way to fill it (ux-standards section 12).
  const days = Array.from({ length: DAYS }, (_v, i) => addDays(today, i));
  const nowLocal = toLocalIso(Date.now(), timezone).slice(0, 16);
  const body = days
    .map((d) => {
      const rows = (byDay.get(d) ?? [])
        .map((e) => {
          // Rows that have ended are dimmed (design review finding 13). A row Mantel can't change has no chevron
          // and says where it comes from, instead of opening a page that only says no (finding 4).
          const end = e.allDay ? null : localIso(e.end ?? e.start, timezone);
          const past = end !== null && end <= nowLocal ? " past" : "";
          const fixed = !canChange(e);
          const from = fixed ? `<span class="src">${e.source === "feed" ? "From a subscribed calendar" : "From another calendar"}, read only</span>` : "";
          const ended = past ? `<span class="ended">Ended</span>` : "";
          const t = `<span class="t">${e.allDay ? "All day" : escape(clock(e.start))}${ended}</span><b>${escape(e.title)}${from}</b>${faces(e, colours)}`;
          const ref = { id: e.id, date: d, version: e.version };
          return !fixed && ID.test(e.id) && VERSION.test(e.version)
            ? `<form method="post" action="${BASE}/event" class="ev-form">${hiddenRef(ref)}<button type="submit" class="ev${past}">${t}</button></form>`
            : `<div class="ev fixed${past}">${t}</div>`;
        })
        .join("");
      const empty = rows ? "" : `<a class="ev plan" href="/app/add?date=${d}"><span class="none">Nothing planned</span><b>Add</b></a>`;
      return `<p class="day">${d === today ? `Today, ${dayWords(d)}` : dayWords(d)}</p>${rows}${empty}${d === today ? dinnerRow : ""}`;
    })
    .join("");
  return page(200, `${strip}${body}`, undefined, acts);
}

function editForm(e: EventDto, ref: Ref, v: FormValues, people: string[], error?: string, find = false): string {
  const val = (x: string) => `value="${escape(x)}"`;
  const seg = (value: "off" | "on", word: string, on: boolean) => `<label class="seg-btn"><input type="radio" name="allDay" value="${value}"${on ? " checked" : ""}>${word}</label>`;
  const picker = people.length
    ? `<fieldset><legend class="field-label">For (optional)</legend><div class="chips">${people.map((n) => `<label class="chip"><input type="checkbox" name="people" value="${escape(n)}"${v.people.includes(n) ? " checked" : ""}>${escape(n)}</label>`).join("")}</div></fieldset>`
    : "";
  const scope = repeating(e)
    ? `<fieldset><legend class="field-label">Which ones?</legend><div class="chips">` +
      `<label class="chip"><input type="radio" name="scope" value="one" required>Only ${escape(dayWords(ref.date))}</label>` +
      `<label class="chip"><input type="radio" name="scope" value="all" required>All repeats</label></div></fieldset>`
    : "";
  return (
    (error ? `<p class="error">${escape(error)}</p>` : "") +
    `<p class="note">You will see the change before it is saved.</p>` +
    `<form method="post" action="${BASE}/change/preview">${hiddenRef(ref)}` +
    `<div class="card"><label class="field" for="title"><span class="field-label">Title</span></label><input type="text" id="title" name="title" maxlength="200" required ${val(v.title)}>` +
    `<label class="field" for="location"><span class="field-label">Where (optional)</span></label><input type="text" id="location" name="location" maxlength="200" ${val(v.location)}${find ? WHERE_ATTRS : ""}></div>` +
    `<div class="card"><label class="field" for="date2"><span class="field-label">Date</span></label><input type="date" id="date2" name="date2" required ${val(v.date)}>` +
    `<fieldset><legend class="field-label">All day</legend><div class="seg">${seg("off", "Off", !v.allDay)}${seg("on", "On", v.allDay)}</div></fieldset>` +
    `<div class="row times"><div><label class="field" for="startTime"><span class="field-label">Starts</span></label><input type="time" id="startTime" name="startTime" ${val(v.startTime)}></div>` +
    `<div><label class="field" for="endTime"><span class="field-label">Ends</span></label><input type="time" id="endTime" name="endTime" ${val(v.endTime)}></div></div></div>` +
    (picker || scope ? `<div class="card">${picker}${scope}</div>` : "") +
    `<button type="submit" class="btn main">Preview</button></form>` +
    back(`${BASE}/event`, ref)
  );
}

function valuesOf(e: EventDto, ref: Ref, timezone: string): FormValues {
  const local = (iso: string | null) => {
    const ms = iso === null ? Number.NaN : Date.parse(iso);
    return Number.isNaN(ms) ? "" : toLocalIso(ms, timezone).slice(11, 16);
  };
  return {
    ...NO_REPEAT,
    title: e.title,
    date: localDate(e.start, timezone) ?? ref.date,
    startTime: e.allDay ? "" : local(e.start),
    endTime: e.allDay ? "" : local(e.end),
    allDay: e.allDay,
    location: e.location ?? "",
    people: [...e.profiles],
    calendar: "",
  };
}

/** Only what differs from the event as read. Times as wall-clock, which the write path passes through. */
function changesOf(before: FormValues, after: FormValues): Record<string, unknown> | null {
  const changes: Record<string, unknown> = {};
  if (after.title !== before.title) changes.title = after.title;
  if (after.location.trim() !== before.location.trim()) changes.location = after.location.trim() ? after.location : null;
  const timeChanged = after.allDay !== before.allDay || after.date !== before.date || (!after.allDay && (after.startTime !== before.startTime || after.endTime !== before.endTime));
  if (timeChanged) {
    if (after.allDay) Object.assign(changes, { allDay: true, start: after.date, end: after.date });
    else Object.assign(changes, { allDay: false, start: `${after.date}T${after.startTime}`, end: `${after.date}T${after.endTime}` });
  }
  const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
  if (!same(after.people, before.people)) changes.people = after.people;
  return Object.keys(changes).length ? changes : null;
}

export async function handleCalendarPage(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  const route = pathname.slice(BASE.length);
  const routes = ["", "/event", "/change", "/change/preview", "/change/commit", "/delete", "/delete/preview", "/delete/commit"];
  if (!routes.includes(route)) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const allowed = route === "" ? "GET" : "POST";
  if (request.method !== allowed) return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: allowed } });
  if (user === null) return problem(403, "person_required");
  if (backendOf(env) !== "skylight") return page(200, `<a class="btn main" href="/app/add">Add Event</a><p class="note">Changing events from the phone works with the Skylight calendar only.</p>`);
  if (route === "") return list(env);

  if (!sameOrigin(request)) return problem(403, "bad_origin");
  const text = await readBody(request);
  if (text === null) return problem(413, "too_large");
  const form = new URLSearchParams(text);
  const ref = readRef(form);
  if (!ref) return problem(400, "bad_request");
  const found = await find(env, ref);
  if (!found.ok) return problem(found.code === "not_found" ? 404 : found.code === "stale" ? 409 : 503, found.code);
  const e = found.event;
  const timezone = env.SKYLIGHT_TIMEZONE ?? "";

  if (route === "/event") {
    if (!canChange(e)) return page(200, `${facts(e)}<p class="note">${escape(say("not_editable"))}</p>${back(BASE)}`, "Event");
    return page(
      200,
      `${facts(e)}` +
        `<form method="post" action="${BASE}/change">${hiddenRef(ref)}<button type="submit" class="btn main">Change</button></form>` +
        `<form method="post" action="${BASE}/delete">${hiddenRef(ref)}<button type="submit" class="btn danger">Delete</button></form>` +
        back(BASE),
      "Event",
    );
  }
  if (!canChange(e)) return problem(409, "not_editable");

  if (route === "/change") return page(200, editForm(e, ref, valuesOf(e, ref, timezone), await peopleOf(env), undefined, placesReady(env)), "Change the event");

  if (route === "/change/preview" || route === "/change/commit") {
    const after = readValues(form);
    const scope = form.get("scope");
    const again = async (code: string, status: number) => page(status, editForm(e, ref, after, await peopleOf(env), say(code), placesReady(env)), "Change the event");
    if (repeating(e) && scope !== "one" && scope !== "all") return again("scope_required", 400);
    if (toInput(after, timezone) === null) return again("invalid_time", 400);
    const changes = changesOf(valuesOf(e, ref, timezone), after);
    if (!changes) return page(200, `${facts(e)}<p class="note">${escape(say("nothing"))}</p><a class="btn main" href="${BASE}">View Calendar</a>`, "No change");
    const input = { ref, changes, ...(repeating(e) ? { scope } : {}) };
    const carry = `${hiddenRef(ref)}${hiddenValues(after)}${repeating(e) ? `<input type="hidden" name="scope" value="${escape(scope ?? "")}">` : ""}`;
    if (route === "/change/preview") {
      const result = await runWrite(env, "preview", "update", input, user);
      if (!result.body.ok) return again(result.body.error.code, result.status);
      const next: EventDto = {
        ...e,
        title: after.title,
        location: after.location.trim() ? after.location : null,
        allDay: after.allDay,
        start: after.allDay ? `${after.date}T00:00` : `${after.date}T${after.startTime}`,
        end: after.allDay ? `${after.date}T00:00` : `${after.date}T${after.endTime}`,
        profiles: after.people,
      };
      // Only what is sent is marked: changesOf already left out what stayed the same.
      const changed = new Set<string>(Object.keys(changes).map((k) => (k === "start" || k === "end" || k === "allDay" ? "when" : k)));
      return page(
        200,
        `${facts(next, scopeWords(scope, ref.date), changed)}` +
          `<form method="post" action="${BASE}/change/commit">${carry}<button type="submit" class="btn main">Save</button></form>` +
          `<form method="post" action="${BASE}/change">${hiddenRef(ref)}<button type="submit" class="btn">Back</button></form>`,
        "Save this change?",
      );
    }
    const result = await runWrite(env, "commit", "update", input, user);
    if (!result.body.ok) {
      const code = result.body.error.code;
      if (code === "outcome_unknown" || code === "not_confirmed") return page(502, `<p class="error">${escape(say(code).replace("adding it again", "changing it again"))}</p><a class="btn main" href="${BASE}">View Calendar</a>`, "Not sure it saved");
      return again(code, result.status);
    }
    return done("Changed", after.title, `${dayWords(after.date)}${scope === "all" ? ", all repeats" : ""}.`, "Changed");
  }

  // Delete: a repeating event asks which ones first, as its own step, with nothing chosen.
  const scope = form.get("scope");
  if (route === "/delete" || (repeating(e) && scope !== "one" && scope !== "future" && scope !== "all")) {
    if (!repeating(e)) {
      // A one-off goes straight to the question.
      return deletePreview(env, e, ref, null, user);
    }
    return page(
      route === "/delete" ? 200 : 400,
      `${facts(e)}${route === "/delete" ? "" : `<p class="error">${escape(say("scope_required"))}</p>`}` +
        `<form method="post" action="${BASE}/delete/preview">${hiddenRef(ref)}<div class="card"><fieldset><legend class="field-label">Which ones?</legend><div class="chips">` +
        `<label class="chip"><input type="radio" name="scope" value="one" required>Only ${escape(dayWords(ref.date))}</label>` +
        `<label class="chip"><input type="radio" name="scope" value="future" required>${escape(dayWords(ref.date))} and later repeats</label>` +
        `<label class="chip"><input type="radio" name="scope" value="all" required>All repeats</label></div></fieldset></div>` +
        `<button type="submit" class="btn main">Preview</button></form>` +
        back(`${BASE}/event`, ref),
      "Delete which ones?",
    );
  }
  const chosen = repeating(e) ? (scope as "one" | "future" | "all") : null;
  if (route === "/delete/preview") return deletePreview(env, e, ref, chosen, user);
  const result = await runWrite(env, "commit", "delete", { ref, ...(chosen ? { scope: chosen } : {}) }, user);
  if (!result.body.ok) {
    const code = result.body.error.code;
    if (code === "outcome_unknown" || code === "not_confirmed") return page(502, `<p class="error">${escape(say(code).replace("adding it again", "deleting it again"))}</p><a class="btn main" href="${BASE}">View Calendar</a>`, "Not sure it was deleted");
    return problem(result.status, code);
  }
  return done("Deleted", e.title, deletedWhat(chosen, ref.date), "Deleted");
}

async function deletePreview(env: Env, e: EventDto, ref: Ref, scope: "one" | "future" | "all" | null, user: string): Promise<Response> {
  const result = await runWrite(env, "preview", "delete", { ref, ...(scope ? { scope } : {}) }, user);
  if (!result.body.ok) return problem(result.status, result.body.error.code);
  return page(
    200,
    `${facts(e, scopeWords(scope, ref.date))}` +
      `<form method="post" action="${BASE}/delete/commit">${hiddenRef(ref)}${scope ? `<input type="hidden" name="scope" value="${scope}">` : ""}<button type="submit" class="btn main danger">Delete</button></form>` +
      back(`${BASE}/event`, ref),
    "Delete this event?",
  );
}
