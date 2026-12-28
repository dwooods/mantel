/**
 * The phone's Calendar page: /app/calendar (David, 2026-12-04: "all the pages we can do actions on the wall"). The
 * calendar itself is calendar-view.ts; here is what happens to one event, the same changes the wall offers: change it, or delete it.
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
 * - The main action sits under the data, Back last.
 */
import type { EventDto } from "@davidwoods/skylight-mcp";
import type { Env } from "./env";
import { backendOf, localDate, message, NO_REPEAT, peopleOf, readBody, readForm, runWrite, sameOrigin, todayIn, toInput, when, WHERE_ATTRS, type FormValues } from "./events";
import { placesReady } from "./places";
import { storedRepeatWords } from "./repeat-words";
import { addDays, parseDate, toLocalIso } from "./google-events";
import { FROM_ASK } from "./came-from";
import { calendarView } from "./calendar-view";
import { canChange, EVENT_STYLE, ID, VERSION } from "./event-row";
import { dayWords } from "./home-words";
import { backTo, backWith, cancelWith, escape, renderPage, switchRow } from "./page-shell";
import { sessionFor } from "./session";

const BASE = "/app/calendar";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const OWN_MESSAGES: Record<string, string> = {
  stale: "This event changed since the page opened. Here is the calendar as it is now.",
  not_found: "That event is no longer on the calendar.",
  not_editable: "This event comes from another calendar and can't be changed here.",
  scope_required: "Pick which ones first.",
  scope_not_allowed: "That choice isn't possible for this event.",
  unsupported: "On a repeating event only the title, people and time of day can be changed here. Change the rest in the Skylight app.",
  nothing: "Nothing was changed.",
  person_required: "Sign in on your own phone to change the calendar.",
};
const say = (code: string): string => OWN_MESSAGES[code] ?? message(code);

function page(status: number, body: string, heading = "Calendar", sub = ""): Response {
  // The change form loads Where's type-ahead (where-script.ts) when its Where can search; no other page does.
  return renderPage(status, { title: "Calendar", heading, section: "calendar", body, sub, style: EVENT_STYLE, script: body.includes(WHERE_ATTRS) });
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

const back = (to: string, name: string, ref?: Ref): string => (ref ? backWith(to, hiddenRef(ref), name) : backTo(to, name));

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

function editForm(e: EventDto, ref: Ref, v: FormValues, people: string[], error?: string, find = false, asked = false): string {
  const val = (x: string) => `value="${escape(x)}"`;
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
    `<form method="post" action="${BASE}/change/preview${asked ? `?${FROM_ASK}` : ""}">${hiddenRef(ref)}` +
    `<div class="card"><label class="field" for="title"><span class="field-label">Title</span></label><input type="text" id="title" name="title" maxlength="200" required ${val(v.title)}>${picker}</div>` +
    `<div class="card"><label class="field" for="date2"><span class="field-label">Date</span></label><input type="date" id="date2" name="date2" required ${val(v.date)}>` +
    switchRow("allDay", "All day", v.allDay) +
    `<div class="row times"><div><label class="field" for="startTime"><span class="field-label">Starts</span></label><input type="time" id="startTime" name="startTime" ${val(v.startTime)}></div>` +
    `<div><label class="field" for="endTime"><span class="field-label">Ends</span></label><input type="time" id="endTime" name="endTime" ${val(v.endTime)}></div></div></div>` +
    `<div class="card"><label class="field" for="location"><span class="field-label">Where (optional)</span></label><input type="text" id="location" name="location" maxlength="200" ${val(v.location)}${find ? WHERE_ATTRS : ""}></div>` +
    (scope ? `<div class="card">${scope}</div>` : "") +
    `<button type="submit" class="btn main">Preview</button></form>` +
    (asked ? "" : cancelWith(`${BASE}/event`, hiddenRef(ref)))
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

/** The question before a delete: the event as it is now, and the button. `asked`: under an answer of Ask Mantel. */
const deleteThis = (e: EventDto, ref: Ref, scope: "one" | "future" | "all" | null, asked = false): string =>
  facts(e, scopeWords(scope, ref.date)) +
  `<form method="post" action="${BASE}/delete/commit${asked ? `?${FROM_ASK}` : ""}">${hiddenRef(ref)}${scope ? `<input type="hidden" name="scope" value="${scope}">` : ""}<button type="submit" class="btn main danger">Delete</button></form>`;

/** The step before it for a repeating event: which ones, with nothing chosen. */
const deleteWhich = (e: EventDto, ref: Ref, error?: string, asked = false): string =>
  facts(e) +
  (error ? `<p class="error">${escape(error)}</p>` : "") +
  `<form method="post" action="${BASE}/delete/preview${asked ? `?${FROM_ASK}` : ""}">${hiddenRef(ref)}<div class="card"><fieldset><legend class="field-label">Which ones?</legend><div class="chips">` +
  `<label class="chip"><input type="radio" name="scope" value="one" required>Only ${escape(dayWords(ref.date))}</label>` +
  `<label class="chip"><input type="radio" name="scope" value="future" required>${escape(dayWords(ref.date))} and later repeats</label>` +
  `<label class="chip"><input type="radio" name="scope" value="all" required>All repeats</label></div></fieldset></div>` +
  `<button type="submit" class="btn main">Preview</button></form>`;

const wrong = (code: string): string => `<p class="error" role="alert">${escape(say(code))}</p>`;
const usable = (e: EventDto): boolean => canChange(e) && ID.test(e.id) && VERSION.test(e.version);

/** What someone asked Ask Mantel to change on an event. Only the parts it holds differ from the event as it is. */
export type EventEdit = Partial<Pick<FormValues, "title" | "date" | "startTime" | "endTime" | "allDay" | "location" | "people">>;

/** An event's change form with that in it (ask-page.ts), under the answer (David, 2026-12-28: "add,update, remove events as
 * well"). Preview and Save change it, as here. `day` is its first day. */
export async function askedEventChange(env: Env, e: EventDto, day: string, edit: EventEdit): Promise<string> {
  if (!usable(e)) return wrong("not_editable");
  const ref = { id: e.id, date: day, version: e.version };
  const now = e.start ? when({ start: e.start, end: e.end ?? e.start, allDay: e.allDay }) : dayWords(day);
  return (
    `<h2>Change the event</h2><p class="note">On the calendar now: ${escape([e.title, now].filter(Boolean).join(", "))}</p>` +
    editForm(e, ref, { ...valuesOf(e, ref, env.SKYLIGHT_TIMEZONE ?? ""), ...edit }, await peopleOf(env), undefined, false, true)
  );
}

/** An event to remove: the same question as here, checked by the same preview, so one tap on Delete removes it. A repeating
 * one asks which ones first. */
export async function askedEventDelete(env: Env, e: EventDto, day: string, user: string): Promise<string> {
  if (!usable(e)) return wrong("not_editable");
  const ref = { id: e.id, date: day, version: e.version };
  if (repeating(e)) return `<h2>Delete which ones?</h2>${deleteWhich(e, ref, undefined, true)}`;
  const result = await runWrite(env, "preview", "delete", { ref }, user);
  return result.body.ok ? `<h2>Delete this event?</h2>${deleteThis(e, ref, null, true)}` : wrong(result.body.error.code);
}

/** Only what differs from the event as read. Times as wall-clock, which the write path passes through. */
function changesOf(before: FormValues, after: FormValues): Record<string, unknown> | null {
  const changes: Record<string, unknown> = {};
  if (after.title !== before.title) changes.title = after.title;
  if (after.location.trim() !== before.location.trim()) changes.location = after.location.trim() ? after.location : null;
  const timeChanged = after.allDay !== before.allDay || after.date !== before.date || (!after.allDay && (after.startTime !== before.startTime || after.endTime !== before.endTime));
  if (timeChanged) {
    // All day only when it changes: the library refuses it on a repeating event, and then no new time could be saved (2026-12-28).
    if (after.allDay !== before.allDay) changes.allDay = after.allDay;
    if (after.allDay) Object.assign(changes, { start: after.date, end: after.date });
    else Object.assign(changes, { start: `${after.date}T${after.startTime}`, end: `${after.date}T${after.endTime}` });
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
  if (route === "") return calendarView(request, env);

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
    if (!canChange(e)) return page(200, `${facts(e)}<p class="note">${escape(say("not_editable"))}</p>${back(BASE, "Calendar")}`, "Event");
    return page(
      200,
      `${facts(e)}` +
        `<form method="post" action="${BASE}/change">${hiddenRef(ref)}<button type="submit" class="btn main">Change</button></form>` +
        `<form method="post" action="${BASE}/delete">${hiddenRef(ref)}<button type="submit" class="btn danger">Delete</button></form>` +
        back(BASE, "Calendar"),
      "Event",
    );
  }
  if (!canChange(e)) return problem(409, "not_editable");

  // Back from the preview brings what was typed with it.
  if (route === "/change") return page(200, editForm(e, ref, form.has("title") ? readValues(form) : valuesOf(e, ref, timezone), await peopleOf(env), undefined, placesReady(env)), "Change the event", dayWords(ref.date));

  if (route === "/change/preview" || route === "/change/commit") {
    const after = readValues(form);
    const scope = form.get("scope");
    const again = async (code: string, status: number) => page(status, editForm(e, ref, after, await peopleOf(env), say(code), placesReady(env)), "Change the event", dayWords(ref.date));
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
          backWith(`${BASE}/change`, carry, "Edit"),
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
      deleteWhich(e, ref, route === "/delete" ? undefined : say("scope_required")) + cancelWith(`${BASE}/event`, hiddenRef(ref)),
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
    deleteThis(e, ref, scope) +
      cancelWith(`${BASE}/event`, hiddenRef(ref)),
    "Delete this event?",
  );
}
