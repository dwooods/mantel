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
import { backendOf, localDate, message, peopleOf, readBody, readForm, runWrite, sameOrigin, todayIn, toInput, when, type FormValues } from "./events";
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
  `.ev .t{flex:none;min-width:4.6rem;color:var(--soft);font-size:.9rem}.ev b{flex:1;min-width:0;overflow-wrap:anywhere;font-weight:400}.ev .src{display:block;color:var(--soft);font-size:.85rem}.ev.past{color:var(--soft)}.more{margin:.5rem 0 0}.ev::after{content:"\\203A";color:var(--soft);font-size:1.4rem}` +
  `.ev.fixed{cursor:default}.ev.fixed::after{content:none}` +
  ``;

function page(status: number, body: string, heading = "Calendar", actions?: string): Response {
  return renderPage(status, { title: "Calendar", heading, section: "calendar", body, style: STYLE, actions });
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

function facts(e: EventDto, which: string | null = null): string {
  const whenText = e.start ? when({ start: e.start, end: e.end ?? e.start, allDay: e.allDay }) : "";
  return (
    `<div class="card"><dl><dt>Title</dt><dd>${escape(e.title)}</dd>` +
    (whenText ? `<dt>When</dt><dd>${escape(whenText)}</dd>` : "") +
    (e.location ? `<dt>Where</dt><dd>${escape(e.location)}</dd>` : "") +
    (e.profiles.length ? `<dt>For</dt><dd>${escape(e.profiles.join(", "))}</dd>` : "") +
    (which ? `<dt>Which ones</dt><dd>${escape(which)}</dd>` : e.recurring && !e.detached ? `<dt>Repeats</dt><dd>Yes</dd>` : "") +
    `</dl></div>`
  );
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
  return page(status, `<p class="error">${escape(say(code))}</p><a class="btn main" href="${BASE}">See the calendar</a>`, "Calendar");
}

async function list(env: Env): Promise<Response> {
  const strip = await attentionStrip(env);
  // The list's main actions sit beside the heading (redesign 2026-12-05), above the list as before on a phone.
  const acts = `<a class="btn main" href="/app/add">Add an event</a><a class="btn" href="/app/calendar-links">Subscribe to a calendar</a>`;
  const session = sessionFor(env);
  const today = todayIn(env.SKYLIGHT_TIMEZONE ?? "");
  if (!session || !today) return page(200, `${strip}<p>The calendar isn't set up yet.</p>`, undefined, acts);
  let events: EventDto[];
  try {
    const result = await session.events({ from: today, to: addDays(today, DAYS - 1) });
    if (!result.ok) return page(503, `${strip}<p class="error">The calendar couldn't be read right now.</p><a class="btn" href="${BASE}">Try again</a>`, undefined, acts);
    events = result.data;
  } catch {
    return page(503, `${strip}<p class="error">The calendar couldn't be read right now.</p><a class="btn" href="${BASE}">Try again</a>`, undefined, acts);
  }
  const timezone = env.SKYLIGHT_TIMEZONE ?? "";
  const byDay = new Map<string, EventDto[]>();
  for (const e of events) {
    const d = localDate(e.start, timezone);
    if (!d || d < today) continue;
    byDay.set(d, [...(byDay.get(d) ?? []), e]);
  }
  const days = [...byDay.keys()].sort();
  const nowLocal = toLocalIso(Date.now(), timezone).slice(0, 16);
  const body = days.length
    ? days
        .map((d) => {
          const rows = (byDay.get(d) ?? [])
            .map((e) => {
              // Rows that have ended are dimmed (design review finding 13). A row Mantel can't change has no chevron
              // and says where it comes from, instead of opening a page that only says no (finding 4).
              const end = e.allDay ? null : localIso(e.end ?? e.start, timezone);
              const past = end !== null && end <= nowLocal ? " past" : "";
              const fixed = !canChange(e);
              const from = fixed ? `<span class="src">${e.source === "feed" ? "From a subscribed calendar" : "From another calendar"}, read only</span>` : "";
              const t = `<span class="t">${e.allDay ? "All day" : escape(clock(e.start))}</span><b>${escape(e.title)}${from}</b>`;
              const ref = { id: e.id, date: d, version: e.version };
              return !fixed && ID.test(e.id) && VERSION.test(e.version)
                ? `<form method="post" action="${BASE}/event" class="ev-form">${hiddenRef(ref)}<button type="submit" class="ev${past}">${t}</button></form>`
                : `<div class="ev fixed${past}">${t}</div>`;
            })
            .join("");
          return `<p class="day">${d === today ? `Today, ${dayWords(d)}` : dayWords(d)}</p>${rows}`;
        })
        .join("")
    : `<p>Nothing planned in the next two weeks.</p>`;
  return page(200, `${strip}${body}`, undefined, acts);
}

function editForm(e: EventDto, ref: Ref, v: FormValues, people: string[], error?: string): string {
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
    `<label class="field" for="location"><span class="field-label">Where (optional)</span></label><input type="text" id="location" name="location" maxlength="200" ${val(v.location)}></div>` +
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
  if (backendOf(env) !== "skylight") return page(200, `<a class="btn main" href="/app/add">Add an event</a><p class="note">Changing events from the phone works with the Skylight calendar only.</p>`);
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

  if (route === "/change") return page(200, editForm(e, ref, valuesOf(e, ref, timezone), await peopleOf(env)), "Change the event");

  if (route === "/change/preview" || route === "/change/commit") {
    const after = readValues(form);
    const scope = form.get("scope");
    const again = async (code: string, status: number) => page(status, editForm(e, ref, after, await peopleOf(env), say(code)), "Change the event");
    if (repeating(e) && scope !== "one" && scope !== "all") return again("scope_required", 400);
    if (toInput(after, timezone) === null) return again("invalid_time", 400);
    const changes = changesOf(valuesOf(e, ref, timezone), after);
    if (!changes) return page(200, `${facts(e)}<p class="note">${escape(say("nothing"))}</p><a class="btn main" href="${BASE}">See the calendar</a>`, "No change");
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
      return page(
        200,
        `${facts(next, scopeWords(scope, ref.date))}` +
          `<form method="post" action="${BASE}/change/commit">${carry}<button type="submit" class="btn main">Save</button></form>` +
          `<form method="post" action="${BASE}/change">${hiddenRef(ref)}<button type="submit" class="btn">Back</button></form>`,
        "Save this change?",
      );
    }
    const result = await runWrite(env, "commit", "update", input, user);
    if (!result.body.ok) {
      const code = result.body.error.code;
      if (code === "outcome_unknown" || code === "not_confirmed") return page(502, `<p class="error">${escape(say(code).replace("adding it again", "changing it again"))}</p><a class="btn main" href="${BASE}">See the calendar</a>`, "Not sure it saved");
      return again(code, result.status);
    }
    return page(200, `<p class="done">Changed.</p><a class="btn main" href="${BASE}">See the calendar</a>`, "Changed");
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
    if (code === "outcome_unknown" || code === "not_confirmed") return page(502, `<p class="error">${escape(say(code).replace("adding it again", "deleting it again"))}</p><a class="btn main" href="${BASE}">See the calendar</a>`, "Not sure it was deleted");
    return problem(result.status, code);
  }
  return page(200, `<p class="done">Deleted.</p><a class="btn main" href="${BASE}">See the calendar</a>`, "Deleted");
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
