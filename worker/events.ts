/**
 * Changing the shared Google calendar: the JSON routes under /app/events and the small
 * add-event page under /app/add.
 *
 * Every change is two requests with the same arguments: a preview that changes nothing and
 * returns what would happen, and a commit that GoogleSession checks again from scratch.
 * The JSON routes are for Mantel's own screens; /app/add is a plain page with no script.
 *
 * Rules:
 * - index.ts checks the Cloudflare Access token first. Writes also need a person: a service
 *   token (the Pi) may create; under WRITE_BACKEND=skylight it may also edit and delete (David's
 *   yes, 2026-11-17, no PIN). On the Google backend the display stays create-only.
 * - Every POST must carry an Origin equal to this Worker's own origin. The JSON routes also
 *   require a JSON content type, which a plain cross-site form cannot send.
 * - Bodies are capped at 4 KB. Only the known fields are passed on.
 * - Each commit writes one audit line: the action, the outcome and the Access user id.
 *   Never a title, a location, a time or an email.
 * - WRITE_BACKEND picks where a create goes: unset or "google" is the Google calendar, "skylight"
 *   is Skylight through the library's write API. Any other value refuses every write. The list
 *   (GET /app/events) reads the same backend the writes go to.
 * - A Skylight edit or delete names its event by what the list returned: ref {id, date, version}.
 *   A repeating event needs a scope the person chose; Mantel never supplies one.
 * - Titles and locations are whatever the family typed. The page escapes them; the JSON
 *   routes return them as JSON strings and the screen must escape them too.
 */
import { PAGE_STYLE } from "./page-style";
import { freshWhen } from "./fresh-when";
import type { Env } from "./env";
import { isSignedOut } from "./errors";
import { googleFor, type GoogleEventDto } from "./google";
import { addDays, parseDate, toLocalIso, wallTimeToIso } from "./google-events";
import type { EventDto } from "@davidwoods/skylight-mcp";
import { placesReady, placesQuery, searchPlaces } from "./places";
import { sessionFor, type CalendarChoices, type EditWish, type EventWish, type RemoveWish, type Result } from "./session";

const MAX_BODY = 4096;
const MAX_RANGE_DAYS = 31;
const DEFAULT_DAYS = 14;
const ACTIONS = ["create", "update", "delete"] as const;
type Action = (typeof ACTIONS)[number];
type Mode = "preview" | "commit";

const JSON_HEADERS: Record<string, string> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

/** HTTP status for each refusal code. Anything not listed is a 503. */
export const STATUS: Record<string, number> = {
  invalid_title: 400,
  invalid_location: 400,
  invalid_time: 400,
  end_before_start: 400,
  too_long: 400,
  invalid_event: 400,
  bad_request: 400,
  bad_range: 400,
  person_required: 403,
  unknown_person: 400,
  GOOGLE_NOT_FOUND: 404,
  stale: 409,
  duplicate: 409,
  ambiguous_person: 409,
  unsupported: 409,
  not_confirmed: 502,
  outcome_unknown: 502,
  recurring_not_supported: 409,
  rate_limited: 429,
  bad_input: 400,
  not_found: 404,
  not_editable: 409,
  scope_required: 409,
  scope_not_allowed: 409,
  skylight_refused: 502,
  // Calendars from a link (skylight-mcp 1.30.0; calendar-links.ts): refusals, nothing written.
  invalid_feed_address: 400,
  feed_rejected: 422,
  not_a_feed: 409,
  unknown_profile: 400,
  unknown_meal_category: 400,
  invalid_repeat: 400,
  repeat_unsupported: 400,
  ambiguous_category: 409,
  read_failed: 503,
  not_configured: 503,
  // The pinned calendar (2026-11-22): a refusal, never outcome_unknown, at commit too.
  unknown_calendar: 409,
  calendar_not_writable: 409,
  // No calendar chosen (2026-11-23): refused before anything is sent.
  calendar_required: 400,
};

/** The writer name used for the wall display. A person's Access user id never looks like this. */
export const DISPLAY = "display";
const CLIENT_ID = /^[0-9a-f]{32}\.access$/;

/** True when `service` is the service token configured as the display's. Unset or malformed config matches nothing. */
export function isDisplay(env: Env, service: string | null): boolean {
  const id = env.DISPLAY_CLIENT_ID;
  return typeof id === "string" && CLIENT_ID.test(id) && service === id;
}

export function sameOrigin(request: Request): boolean {
  return request.headers.get("Origin") === new URL(request.url).origin;
}

export async function readBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > MAX_BODY) return null;
  const text = await request.text();
  return text.length > MAX_BODY ? null : text;
}

export function todayIn(timezone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return null;
  }
}

/** Only the fields a write may carry, each only if it has the right type. */
function pick(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ["title", "start", "end", "location", "eventId", "version"]) if (typeof raw[key] === "string") out[key] = raw[key];
  if (typeof raw.allDay === "boolean") out.allDay = raw.allDay;
  // People by name, for the Skylight backend. Ten at most; a non-string anywhere drops the field.
  if (Array.isArray(raw.people) && raw.people.length <= 10 && raw.people.every((p) => typeof p === "string")) out.people = raw.people;
  // A Skylight edit or delete: the event as listed, a scope, and the changes, each only if well formed.
  const ref = raw.ref as Record<string, unknown> | null | undefined;
  if (typeof ref === "object" && ref !== null && ["id", "date", "version"].every((k) => typeof ref[k] === "string")) {
    out.ref = { id: ref.id, date: ref.date, version: ref.version };
  }
  if (typeof raw.scope === "string") out.scope = raw.scope;
  // Which calendar a create goes to: an opaque key from GET /app/calendars, never an id.
  if (typeof raw.calendarKey === "string") out.calendar = raw.calendarKey;
  if (typeof raw.changes === "object" && raw.changes !== null && !Array.isArray(raw.changes)) out.changes = raw.changes;
  // A create's repeat passes as sent, whatever it is: the session refuses a shape it cannot read, so a
  // malformed repeat never becomes a one-off by being dropped here.
  if (raw.repeat !== undefined) out.repeat = raw.repeat;
  return out;
}

export type WriteResult = { status: number; body: Result<unknown> };

const fail = (status: number, code: string): WriteResult => ({ status, body: { ok: false, error: { name: "MantelWriteError", code } } });

type Backend = "google" | "skylight";

/** Where creates go. Unset is Google; a value Mantel does not know is null, and every write is refused. */
export function backendOf(env: Env): Backend | null {
  const value = env.WRITE_BACKEND;
  if (value === undefined || value === "google") return "google";
  return value === "skylight" ? "skylight" : null;
}

/** A wall-clock time in the household's timezone, as the library takes it: YYYY-MM-DDTHH:MM. */
function wallClock(value: unknown, timezone: string): unknown {
  if (typeof value !== "string") return value;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? value : toLocalIso(ms, timezone).slice(0, 16);
}

function wishFrom(input: Record<string, unknown>, timezone: string): EventWish {
  const allDay = input.allDay === true;
  const out: Record<string, unknown> = { title: input.title, start: allDay ? input.start : wallClock(input.start, timezone) };
  if (input.end !== undefined) out.end = allDay ? input.end : wallClock(input.end, timezone);
  if (input.allDay !== undefined) out.allDay = input.allDay;
  if (input.location !== undefined) out.location = input.location;
  if (input.people !== undefined) out.people = input.people;
  if (input.calendar !== undefined) out.calendar = input.calendar;
  if (input.repeat !== undefined) out.repeat = input.repeat;
  return out as unknown as EventWish;
}

/**
 * An edit's time as the library takes it. A bare date (all day) and a wall-clock time with no offset
 * pass through as they are: parsing "13:00" with no offset would read it as UTC, an hour that is
 * wrong by the zone's offset. Only a time that carries an offset is converted.
 */
function wallClockOrDate(value: unknown, timezone: string): unknown {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(value)) return value;
  return wallClock(value, timezone);
}

/** The changes an edit carries, times as wall-clock. Other keys pass through for the session to refuse. */
function changesFrom(raw: Record<string, unknown>, timezone: string): EditWish["changes"] {
  const out: Record<string, unknown> = { ...raw };
  if (raw.start !== undefined) out.start = wallClockOrDate(raw.start, timezone);
  if (raw.end !== undefined) out.end = wallClockOrDate(raw.end, timezone);
  return out as EditWish["changes"];
}

/** One preview or commit through SkylightSession. */
async function runSkylight(env: Env, mode: Mode, action: Action, input: Record<string, unknown>): Promise<WriteResult> {
  const session = sessionFor(env);
  if (!session) return fail(503, "not_configured");
  const timezone = env.SKYLIGHT_TIMEZONE ?? "";
  const ref = input.ref as { id: string; date: string; version: string } | undefined;
  if (action !== "create" && !ref) return fail(400, "bad_request");
  if (action === "update" && input.changes === undefined) return fail(400, "bad_request");
  const scope = input.scope === undefined ? {} : { scope: input.scope };
  let body: Result<unknown>;
  try {
    if (action === "create") {
      const wish = wishFrom(input, timezone);
      body = mode === "preview" ? await session.previewCreateEvent(wish) : await session.createEvent(wish);
    } else if (action === "update") {
      const wish = { ...ref!, ...scope, changes: changesFrom(input.changes as Record<string, unknown>, timezone) } as EditWish;
      body = mode === "preview" ? await session.previewUpdateEvent(wish) : await session.updateEvent(wish);
    } else {
      const wish = { ...ref!, ...scope } as RemoveWish;
      body = mode === "preview" ? await session.previewDeleteEvent(wish) : await session.deleteEvent(wish);
    }
  } catch {
    if (mode === "commit") return UNCERTAIN;
    return { status: 503, body: { ok: false, error: { name: "Error", code: "SKYLIGHT_UNAVAILABLE" } } };
  }
  if (!body.ok && isSignedOut(body.error)) return { status: 503, body: { ok: false, error: { name: "AuthenticationError", code: "SKYLIGHT_SIGNED_OUT" } } };
  if (mode === "commit" && !body.ok && STATUS[body.error.code] === undefined) return UNCERTAIN;
  return { status: body.ok ? 200 : (STATUS[body.error.code] ?? 503), body };
}

/**
 * A commit that failed without a code we know may still have written (for example the library's read-back
 * failed after the write landed). Never report that as "nothing changed": say the outcome is unknown, so the
 * caller reads the calendar before trying again. Nothing from the error passes on.
 */
export const UNCERTAIN = { status: 502, body: { ok: false as const, error: { name: "Error", code: "outcome_unknown" } } };

/** Runs one preview or commit through the configured backend and maps the outcome to an HTTP status. */
export async function runWrite(env: Env, mode: Mode, action: Action, input: Record<string, unknown>, user: string | null): Promise<WriteResult> {
  let result: WriteResult;
  // The display may add; on Skylight it may also edit and delete. On Google it may only add.
  const backend = backendOf(env);
  if (user === null || (user === DISPLAY && action !== "create" && backend !== "skylight")) {
    result = fail(403, "person_required");
  } else if (backend === null) {
    result = fail(503, "not_configured");
  } else if (backend === "skylight") {
    result = await runSkylight(env, mode, action, input);
  } else {
    const google = googleFor(env);
    if (!google) {
      result = fail(503, "not_configured");
    } else if (input.repeat !== undefined) {
      // Repeats are written through the Skylight library only; the Google path never makes a series,
      // and never drops the repeat to make a one-off instead.
      result = fail(400, "repeat_unsupported");
    } else {
      let body: Result<unknown>;
      try {
        // People are a Skylight idea; the Google path never carries them.
        const { people: _people, ...forGoogle } = input;
        body = await call(google, mode, action, forGoogle);
      } catch {
        body = { ok: false, error: { name: "Error", code: "GOOGLE_UNAVAILABLE" } };
      }
      result = { status: body.ok ? 200 : (STATUS[body.error.code] ?? 503), body };
    }
  }
  if (mode === "commit") {
    const outcome = result.body.ok ? ((result.body.data as { confirmed?: boolean }).confirmed === false ? "unconfirmed" : "ok") : result.body.error.code;
    console.log(JSON.stringify({ mantel: "calendar-write", action, backend: backend ?? "invalid", outcome, user }));
  }
  return result;
}

function call(google: NonNullable<ReturnType<typeof googleFor>>, mode: Mode, action: Action, input: Record<string, unknown>): Promise<Result<unknown>> {
  const arg = input as never;
  if (action === "create") return mode === "preview" ? google.previewCreateEvent(arg) : google.createEvent(arg);
  if (action === "update") return mode === "preview" ? google.previewUpdateEvent(arg) : google.updateEvent(arg);
  return mode === "preview" ? google.previewDeleteEvent(arg) : google.deleteEvent(arg);
}

// ----- JSON routes -----

/** An event as the edit screens need it: what to show, and what an edit or delete must name. */
function editable(e: GoogleEventDto) {
  return { googleEventId: e.googleEventId, version: e.version, title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location, editable: !e.recurring };
}

/** The date an event falls on in the household's zone, YYYY-MM-DD: what the library re-reads it by. */
export function localDate(iso: string | null, timezone: string): string | null {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  } catch {
    return null;
  }
}

/**
 * A Skylight event as the edit screens need it. id, date and version are what an edit or delete
 * names; a screen holds them only while its sheet is open, because ids change after edits.
 */
function editableSkylight(e: EventDto, timezone: string) {
  return {
    id: e.id,
    date: localDate(e.start, timezone),
    version: e.version,
    title: e.title,
    start: e.start,
    end: e.end,
    allDay: e.allDay,
    location: e.location,
    profiles: e.profiles,
    recurring: e.recurring,
    editable: e.editable && (e.source === "skylight" || e.source === "google"),
  };
}

async function listSkylight(env: Env, from: string, to: string): Promise<Response> {
  const session = sessionFor(env);
  if (!session) return json({ status: "not_configured" });
  let result: Result<EventDto[]>;
  try {
    result = await session.events({ from, to });
  } catch {
    return json({ status: "unavailable" }, 503);
  }
  const timezone = env.SKYLIGHT_TIMEZONE ?? "";
  if (result.ok) return json({ status: "ok", backend: "skylight", from, to, items: result.data.map((e) => editableSkylight(e, timezone)) });
  if (isSignedOut(result.error)) return json({ status: "signed_out" }, 503);
  return json({ status: "unavailable" }, 503);
}

async function listEvents(request: Request, env: Env): Promise<Response> {
  const backend = backendOf(env);
  if (backend === null) return json({ status: "not_configured" });
  const google = backend === "google" ? googleFor(env) : null;
  if (backend === "google" && !google) return json({ status: "not_configured" });
  const params = new URL(request.url).searchParams;
  const today = todayIn(env.SKYLIGHT_TIMEZONE ?? "");
  const from = params.get("from") ?? today;
  if (from === null || parseDate(from) === null) return json({ status: "bad_range" }, 400);
  const to = params.get("to") ?? addDays(from, DEFAULT_DAYS - 1);
  const fromMs = parseDate(from)!;
  const toMs = parseDate(to);
  if (toMs === null || toMs < fromMs || (toMs - fromMs) / 86_400_000 >= MAX_RANGE_DAYS) return json({ status: "bad_range" }, 400);
  if (backend === "skylight") return listSkylight(env, from, to);
  let result: Result<GoogleEventDto[]>;
  try {
    result = await google!.events({ from, to });
  } catch {
    return json({ status: "unavailable" }, 503);
  }
  if (result.ok) return json({ status: "ok", from, to, items: result.data.map(editable) });
  if (result.error.code === "GOOGLE_SIGNED_OUT") return json({ status: "signed_out" }, 503);
  return json({ status: "unavailable" }, 503);
}

async function jsonWrite(request: Request, env: Env, mode: Mode, user: string | null): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "POST" } });
  if (!sameOrigin(request)) return json(fail(403, "bad_origin").body, 403);
  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) return json(fail(415, "json_required").body, 415);
  const text = await readBody(request);
  if (text === null) return json(fail(413, "too_large").body, 413);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return json(fail(400, "bad_request").body, 400);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return json(fail(400, "bad_request").body, 400);
  const action = (raw as { action?: unknown }).action;
  if (!ACTIONS.includes(action as Action)) return json(fail(400, "bad_request").body, 400);
  let input = pick(raw as Record<string, unknown>);
  // A create may give the day and clock times as a person reads them ("date", "startTime",
  // "endTime"); they are wall-clock in the household's timezone, converted here the same way
  // the add page's form is.
  const wall = raw as Record<string, unknown>;
  if (action === "create" && typeof wall.date === "string") {
    const text = (k: string): string => (typeof wall[k] === "string" ? (wall[k] as string) : "");
    const converted = toInput(
      { title: text("title"), date: text("date"), startTime: text("startTime"), endTime: text("endTime"), allDay: wall.allDay === true, location: text("location"), people: [], calendar: "" },
      env.SKYLIGHT_TIMEZONE ?? "",
    );
    if (converted === null) return json(fail(400, "invalid_time").body, 400);
    // Every field the conversion does not make is carried over (lesson 109): the repeat too, so a series is never a one-off.
    input = { ...converted, ...(input.people !== undefined ? { people: input.people } : {}), ...(input.calendar !== undefined ? { calendar: input.calendar } : {}), ...(input.repeat !== undefined ? { repeat: input.repeat } : {}) };
  }
  const result = await runWrite(env, mode, action as Action, input, user);
  return json(result.body, result.status);
}

/**
 * GET /app/calendars: the calendars an add form offers, read fresh from Skylight, and which one is
 * the default. Keys are opaque (never an id). Only on the Skylight backend; on Google there is no picker.
 * Fails closed: if Skylight cannot be read there is no list, and so no add.
 */
export async function handleCalendars(request: Request, env: Env, user: string | null): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  if (user === null) return json({ status: "person_required" }, 403);
  const backend = backendOf(env);
  if (backend === null) return json({ status: "not_configured" }, 503);
  if (backend !== "skylight") return json({ status: "no_picker" });
  const session = sessionFor(env);
  if (!session) return json({ status: "not_configured" }, 503);
  let result: Result<CalendarChoices>;
  try {
    result = await session.calendarChoices();
  } catch {
    return json({ status: "unavailable" }, 503);
  }
  if (result.ok) return json({ status: "ok", choices: result.data.choices, defaultKey: result.data.defaultKey, defaultState: result.data.defaultState, sameLabels: result.data.sameLabels });
  if (isSignedOut(result.error)) return json({ status: "signed_out" }, 503);
  return json({ status: "unavailable" }, 503);
}

/**
 * POST /app/places: address suggestions for "Where" (David, 2026-11-28), for a signed-in person or the
 * display. What was typed comes in the JSON body; only the suggestions' texts go back. See places.ts.
 */
export async function handlePlaces(request: Request, env: Env, user: string | null): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "POST" } });
  if (user === null) return json({ status: "not_allowed" }, 403);
  if (!sameOrigin(request)) return json({ status: "not_allowed" }, 403);
  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) return json({ status: "invalid_query" }, 415);
  const text = await readBody(request);
  if (text === null) return json({ status: "invalid_query" }, 413);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return json({ status: "invalid_query" }, 400);
  }
  const o = typeof raw === "object" && raw !== null ? (raw as { input?: unknown; near?: unknown }) : {};
  // Only the wall may say where home is; a person's own request leans on what the wall last said.
  const result = await searchPlaces(env, o.input, fetch, user === DISPLAY ? (o.near ?? null) : null);
  if (result.ok) return json({ status: "ok", suggestions: result.suggestions });
  return json({ status: result.code }, result.code === "invalid_query" ? 400 : result.code === "over_limit" ? 429 : 503);
}

export async function handleEvents(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  if (pathname === "/app/events") {
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
    return listEvents(request, env);
  }
  if (pathname === "/app/events/preview") return jsonWrite(request, env, "preview", user);
  if (pathname === "/app/events/commit") return jsonWrite(request, env, "commit", user);
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

// ----- /app/add: a plain page to add one event -----

const PAGE_HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  // Not no-referrer: with it, browsers send "Origin: null" on form POSTs and the Origin check refuses them.
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};


const escape = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function page(status: number, body: string, heading = "Add event"): Response {
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Add an event</title>` +
    `<style>${PAGE_STYLE}</style>` +
    `</head><body><main><h1>${heading}</h1>${body}</main></body></html>`;
  return new Response(html, { status, headers: PAGE_HEADERS });
}

const MESSAGES: Record<string, string> = {
  invalid_title: "Give the event a title (one line, up to 200 characters).",
  invalid_location: "The location is too long or has a line break.",
  invalid_time: "Check the date and times.",
  end_before_start: "The end is before the start.",
  too_long: "That is longer than Mantel allows for one event.",
  duplicate: "That event is already on the calendar.",
  rate_limited: "Too many changes in the last ten minutes. Wait a few minutes and try again.",
  person_required: "Only a signed-in person can add events.",
  not_configured: "The family calendar is not set up yet.",
  unknown_person: "Skylight has no one by that name. Pick people from the list.",
  ambiguous_person: "Two people in Skylight share a name, so Mantel cannot tell which you mean.",
  SKYLIGHT_SIGNED_OUT: "Mantel cannot reach Skylight right now (signed out).",
  not_confirmed: "Sent to Skylight, but Mantel could not see it there afterwards. Check the calendar before adding it again.",
  outcome_unknown: "Skylight did not answer clearly. Check the calendar before adding it again.",
  skylight_refused: "Skylight refused the change.",
  calendar_not_writable: "That calendar is not one Skylight lets Mantel change. Pick another.",
  unknown_calendar: "That calendar is no longer in Skylight. Pick another.",
  calendar_required: "Pick a calendar for this event.",
  GOOGLE_SIGNED_OUT: "Mantel cannot reach the family calendar right now (signed out).",
  GOOGLE_FORBIDDEN: "Google refused the change. The calendar may no longer be shared with Mantel.",
  bad_origin: "Request refused. Open this page again and retry.",
  too_large: "That is too much text.",
};
const message = (code: string): string => MESSAGES[code] ?? "Mantel could not reach the family calendar. Try again in a minute.";

interface FormValues {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string;
  people: string[];
  /** The calendar's opaque key. Empty until one is picked (or the default fills it in). */
  calendar: string;
}

const EMPTY: FormValues = { title: "", date: "", startTime: "", endTime: "", allDay: false, location: "", people: [], calendar: "" };


/** What the page needs to show a calendar picker: null on the Google backend (no picker), "unreadable" when Skylight cannot be asked. */
type Picker = CalendarChoices | "unreadable" | null;

function readForm(text: string): FormValues {
  const form = new URLSearchParams(text);
  const get = (k: string) => form.get(k) ?? "";
  return { title: get("title"), date: get("date"), startTime: get("startTime"), endTime: get("endTime"), allDay: form.get("allDay") === "on", location: get("location"), people: form.getAll("people").slice(0, 10), calendar: get("calendar").slice(0, 64) };
}

/** The form as a create input. Times are wall-clock in the household's timezone. */
function toInput(v: FormValues, timezone: string): Record<string, unknown> | null {
  const location = v.location.trim() ? { location: v.location } : {};
  const people = v.people.length ? { people: v.people } : {};
  const calendar = v.calendar ? { calendar: v.calendar } : {};
  if (v.allDay) return { title: v.title, start: v.date, end: v.date, allDay: true, ...location, ...people, ...calendar };
  const start = wallTimeToIso(v.date, v.startTime, timezone);
  const end = wallTimeToIso(v.date, v.endTime, timezone);
  if (start === null || end === null) return null;
  return { title: v.title, start, end, allDay: false, ...location, ...people, ...calendar };
}

/** The names Skylight shows for people, for the picker. Empty when Skylight cannot be asked. */
async function peopleOf(env: Env): Promise<string[]> {
  if (backendOf(env) !== "skylight") return [];
  const session = sessionFor(env);
  if (!session) return [];
  try {
    const result = await session.profiles();
    return result.ok ? result.data.map((p) => p.label).filter((label) => typeof label === "string" && label.trim() !== "") : [];
  } catch {
    return [];
  }
}

/** The calendars this household can add to, fresh from Skylight. Null on the Google backend, "unreadable" when Skylight cannot be asked. */
async function pickerOf(env: Env): Promise<Picker> {
  if (backendOf(env) !== "skylight") return null;
  const session = sessionFor(env);
  if (!session) return "unreadable";
  try {
    const result = await session.calendarChoices();
    return result.ok ? result.data : "unreadable";
  } catch {
    return "unreadable";
  }
}

const NO_CALENDAR_NOTE = "Stays in Skylight only. It does not reach Google.";

/**
 * The Calendar choice. Opens on the default; with none, nothing is chosen and the note says why. No calendar's
 * note shows only while No calendar is picked (2026-11-28: under another choice it read as describing that one);
 * a browser without `:has()` shows it always, which is the old behaviour.
 */
function calendarPicker(v: FormValues, picker: Picker, fresh: boolean): string {
  if (picker === null) return "";
  if (picker === "unreadable") return `<p class="error">Mantel cannot read your calendar list right now, so nothing can be added. Try again in a minute.</p>`;
  const chosen = picker.choices.some((c) => c.key === v.calendar) ? v.calendar : fresh && picker.defaultKey !== null ? picker.defaultKey : "";
  const notes =
    (picker.defaultState === "missing" ? `<p class="note">The default calendar is gone. Pick one for this event, and set a new default on the setup page.</p>` : "") +
    (picker.defaultState === "unset" ? `<p class="note">No default calendar is set. Pick one for this event; set a default on the setup page.</p>` : "") +
    (picker.sameLabels ? `<p class="note">Two calendars have the same name, so they look alike here. Rename one in the Skylight app.</p>` : "");
  const sky = picker.choices.some((c) => c.kind === "skylight");
  return (
    `<fieldset><legend class="field-label">Calendar</legend>${notes}<div class="chips">` +
    picker.choices
      .map((c) => `<label class="chip"><input type="radio" name="calendar" value="${escape(c.key)}"${c.kind === "skylight" ? ` data-kind="skylight"` : ""}${c.key === chosen ? " checked" : ""} required>${escape(c.label)}</label>`)
      .join("") +
    `</div>${sky ? `<p class="note cal-note">${NO_CALENDAR_NOTE}</p>` : ""}</fieldset>`
  );
}

function form(v: FormValues, error?: string, people: string[] = [], backend: Backend = "google", calendars: Picker = null, fresh = false, find = false): string {
  const val = (s: string) => `value="${escape(s)}"`;
  // The same words and order as the wall's add form (ux-standards section 6): Title and Where, then the
  // day and times, then who, then which calendar, then Preview.
  const picker = people.length
    ? `<fieldset><legend class="field-label">For (optional)</legend><div class="chips">` +
      people.map((name) => `<label class="chip"><input type="checkbox" name="people" value="${escape(name)}"${v.people.includes(name) ? " checked" : ""}>${escape(name)}</label>`).join("") +
      `</div></fieldset>`
    : "";
  const allDay = (value: "off" | "on", word: string, on: boolean) => `<label class="seg-btn"><input type="radio" name="allDay" value="${value}"${on ? " checked" : ""}>${word}</label>`;
  return (
    (error ? `<p class="error">${escape(error)}</p>` : "") +
    `<p class="note">You will see the event before it is added.</p>` +
    `<form method="post" action="/app/add/preview">` +
    // Enter in a field means Preview: the first submit button is the default, so a Preview sits first,
    // off screen, ahead of Find address (which only searches).
    (find ? `<button type="submit" class="offscreen" tabindex="-1" aria-hidden="true">Preview</button>` : "") +
    `<div class="card">` +
    `<label class="field" for="title"><span class="field-label">Title</span></label><input type="text" id="title" name="title" maxlength="200" required ${val(v.title)}>` +
    `<label class="field" for="location"><span class="field-label">Where (optional)</span></label><input type="text" id="location" name="location" maxlength="200" ${val(v.location)}>` +
    (find ? `<button type="submit" formaction="/app/add/find" formnovalidate class="btn find">Find address</button>` : "") +
    `</div><div class="card">` +
    `<label class="field" for="date"><span class="field-label">Date</span></label><input type="date" id="date" name="date" required ${val(v.date)}>` +
    `<fieldset><legend class="field-label">All day</legend><div class="seg">${allDay("off", "Off", !v.allDay)}${allDay("on", "On", v.allDay)}</div></fieldset>` +
    `<div class="row times"><div><label class="field" for="startTime"><span class="field-label">Starts</span></label><input type="time" id="startTime" name="startTime" ${val(v.startTime)}></div>` +
    `<div><label class="field" for="endTime"><span class="field-label">Ends</span></label><input type="time" id="endTime" name="endTime" ${val(v.endTime)}></div></div>` +
    `</div>` +
    (picker || calendars !== null ? `<div class="card">${picker}${calendarPicker(v, calendars, fresh)}</div>` : "") +
    (calendars === "unreadable" ? `</form>` : `<div class="bar"><button type="submit" class="btn main">Preview</button></div></form>`)
  );
}

function hidden(v: FormValues): string {
  const field = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escape(value)}">`;
  return field("calendar", v.calendar) + field("title", v.title) + field("date", v.date) + field("startTime", v.startTime) + field("endTime", v.endTime) + field("location", v.location) + (v.allDay ? field("allDay", "on") : "") + v.people.map((name) => field("people", name)).join("");
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The preview's times are local ISO in the household's timezone; read them as written, in the wall's words
 * ("Fri, Nov 20, 3 – 4 PM", "Fri, Nov 20, all day"). Anything unreadable is shown as it came.
 */
function when(p: { start: string; end: string; allDay: boolean }): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(p.start);
  if (!m) return p.start;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const day = `${DAYS[dt.getUTCDay()]}, ${MONTHS[dt.getUTCMonth()]} ${dt.getUTCDate()}`;
  if (p.allDay) return `${day}, all day`;
  const clock = (iso: string) => {
    const t = /T(\d{2}):(\d{2})/.exec(iso);
    if (!t) return null;
    const h = Number(t[1]);
    return { text: `${h % 12 || 12}${t[2] === "00" ? "" : `:${t[2]}`}`, period: h < 12 ? "AM" : "PM" };
  };
  const a = clock(p.start);
  const b = clock(p.end);
  if (!a || !b) return `${p.start} to ${p.end}`;
  return a.period === b.period ? `${day}, ${a.text} \u2013 ${b.text} ${b.period}` : `${day}, ${a.text} ${a.period} \u2013 ${b.text} ${b.period}`;
}

function describe(p: { title: string; start: string; end: string; allDay: boolean; location: string | null; profiles?: string[]; calendar?: string }): string {
  return (
    `<dl><dt>Title</dt><dd>${escape(p.title)}</dd><dt>When</dt><dd>${escape(when(p))}</dd>` +
    // The wall's preview order: Title, When, Where, For, Calendar.
    (p.location ? `<dt>Where</dt><dd>${escape(p.location)}</dd>` : "") +
    (p.profiles?.length ? `<dt>For</dt><dd>${escape(p.profiles.join(", "))}</dd>` : "") +
    (typeof p.calendar === "string" ? `<dt>Calendar</dt><dd>${escape(p.calendar)}</dd>` : "") +
    `</dl>`
  );
}

export async function handleAdd(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  if (pathname === "/app/add") {
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
    if (user === null) return page(403, `<p class="error">${message("person_required")}</p>`);
    return page(200, form({ ...EMPTY, ...freshWhen(env.SKYLIGHT_TIMEZONE ?? "") }, undefined, await peopleOf(env), backendOf(env) ?? "google", await pickerOf(env), true, placesReady(env)));
  }
  if (pathname !== "/app/add/preview" && pathname !== "/app/add/commit" && pathname !== "/app/add/find") return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "POST" } });
  if (!sameOrigin(request)) return page(403, `<p class="error">${message("bad_origin")}</p>`);
  const text = await readBody(request);
  if (text === null) return page(413, `<p class="error">${message("too_large")}</p>`);
  const values = readForm(text);
  const backend = backendOf(env) ?? "google";
  if (pathname === "/app/add/find") return findAddress(env, values, new URLSearchParams(text).get("pick"));
  const input = toInput(values, env.SKYLIGHT_TIMEZONE ?? "");
  if (input === null) return page(400, form(values, message("invalid_time"), await peopleOf(env), backend, await pickerOf(env), false, placesReady(env)));
  const again = async (code: string) => form(values, message(code), await peopleOf(env), backend, await pickerOf(env), false, placesReady(env));

  if (pathname === "/app/add/preview") {
    const result = await runWrite(env, "preview", "create", input, user);
    if (!result.body.ok) return page(result.status, await again(result.body.error.code));
    const preview = result.body.data as { title: string; start: string; end: string; allDay: boolean; location: string | null; profiles?: string[]; calendar?: string };
    return page(
      200,
      `<div class="card">${describe(preview)}</div>` +
        `<form method="post" action="/app/add/edit">${hidden(values)}<button type="submit" class="btn">Back</button></form>` +
        `<form method="post" action="/app/add/commit">${hidden(values)}<div class="bar"><button type="submit" class="btn main">Add it</button></div></form>`,
      "Add this event?",
    );
  }

  const result = await runWrite(env, "commit", "create", input, user);
  if (!result.body.ok) return page(result.status, await again(result.body.error.code));
  const outcome = result.body.data as { event: { title: string; start: string; end: string; allDay: boolean; location: string | null; profiles?: string[] }; confirmed: boolean };
  return page(
    200,
    `<p class="done">${outcome.confirmed ? "Added." : "Sent, but Mantel could not read it back. Check the calendar before adding it again."}</p><div class="card">${describe(outcome.event)}</div>` +
      `<div class="bar"><a class="btn main" href="/app/add">Add another</a></div>`,
  );
}

/** "Back" on the preview: the form again with what was typed. Changes nothing. */
export async function handleAddEdit(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "POST" } });
  if (!sameOrigin(request)) return page(403, `<p class="error">${message("bad_origin")}</p>`);
  const text = await readBody(request);
  if (text === null) return page(413, `<p class="error">${message("too_large")}</p>`);
  return page(200, form(readForm(text), undefined, await peopleOf(env), backendOf(env) ?? "google", await pickerOf(env), false, placesReady(env)));
}

const PLACE_PROBLEMS: Record<string, string> = {
  invalid_query: "Type at least 3 letters of the place in Where first.",
  over_limit: "Address search has been used a lot today. Type the address instead.",
  not_configured: "Address search isn't set up.",
  unavailable: "Address search isn't answering right now. Type the address instead.",
};
const PICKED = /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]{1,200}$/;

/**
 * "Find address" on the add page (David, 2026-11-28), with no script: the form posts here with what was
 * typed; the answer is a page of addresses, each a button that posts back with its text as "pick", which
 * fills Where and shows the form again. Back shows the form as it was. Nothing is written.
 */
async function findAddress(env: Env, values: FormValues, pick: string | null): Promise<Response> {
  const again = async (v: FormValues, error?: string) => form(v, error, await peopleOf(env), backendOf(env) ?? "google", await pickerOf(env), false, placesReady(env));
  if (pick !== null) return page(200, await again(PICKED.test(pick) ? { ...values, location: pick } : values));
  const query = placesQuery(values.location);
  if (query === null) return page(400, await again(values, PLACE_PROBLEMS.invalid_query));
  const result = await searchPlaces(env, query);
  if (!result.ok) return page(result.code === "over_limit" ? 429 : 503, await again(values, PLACE_PROBLEMS[result.code] ?? PLACE_PROBLEMS.unavailable));
  const back = `<form method="post" action="/app/add/edit">${hidden(values)}<div class="bar"><button type="submit" class="btn">Back</button></div></form>`;
  if (result.suggestions.length === 0) return page(200, `<p>No addresses found for \u201c${escape(query)}\u201d. Go back and type more of it.</p>${back}`, "Pick the address");
  return page(
    200,
    `<p class="note">Matches for \u201c${escape(query)}\u201d:</p>` +
      result.suggestions.map((t) => `<form method="post" action="/app/add/find">${hidden(values)}<button type="submit" class="btn pick" name="pick" value="${escape(t)}">${escape(t)}</button></form>`).join("") +
      back,
    "Pick the address",
  );
}
