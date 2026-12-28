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
import { backWith, cancelTo, escape, renderPage, switchRow } from "./page-shell";
import { speakReady } from "./ask-field";
import { dayWords } from "./home-words";
import { freshWhen } from "./fresh-when";
import type { Env } from "./env";
import { noSkylight } from "./household";
import { isSignedOut } from "./errors";
import { googleFor, type GoogleEventDto } from "./google";
import { addDays, parseDate, toLocalIso, wallTimeToIso } from "./google-events";
import type { EventDto } from "@davidwoods/skylight-mcp";
import { placesReady, placesQuery, searchPlaces } from "./places";
import { REPEAT_UNITS, WEEKDAY_CODES, aYearAfter, defaultUntil, eventRepeatWords, seriesOf, skipsWords, type EventRule, type RepeatUnit, type Weekday } from "./repeat-words";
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
  // Something only Skylight has, while the Skylight fallback is on.
  skylight_off: 409,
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

export async function readBody(request: Request, max = MAX_BODY): Promise<string | null> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > max) return null;
  const text = await request.text();
  return text.length > max ? null : text;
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

/** Where creates go: "skylight" is the session object, "google" the shared calendar alone. Unset is Google; a value Mantel does not know is null, and every write is refused. */
export function backendOf(env: Env): Backend | null {
  const value = env.WRITE_BACKEND;
  // No Skylight: the session object answers in its place, with events in Google and meals of its own.
  if (noSkylight(env)) return value === undefined || value === "google" ? "skylight" : null;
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
    // The rule as the library reads it (1.32.0), so the event sheet can say which days; null for a one-off.
    repeat: e.repeat ?? null,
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
      { title: text("title"), date: text("date"), startTime: text("startTime"), endTime: text("endTime"), allDay: wall.allDay === true, location: text("location"), people: [], calendar: "", ...NO_REPEAT },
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
  // The kitchen's form may offer Speak. Left out when it may not, and for a phone, which has no use for it.
  const speak = user === DISPLAY && (await speakReady(env)) ? { speak: true } : {};
  if (backend !== "skylight") return json({ status: "no_picker", ...speak });
  const session = sessionFor(env);
  if (!session) return json({ status: "not_configured" }, 503);
  let result: Result<CalendarChoices>;
  try {
    result = await session.calendarChoices();
  } catch {
    return json({ status: "unavailable" }, 503);
  }
  if (result.ok) return json({ status: "ok", choices: result.data.choices, defaultKey: result.data.defaultKey, defaultState: result.data.defaultState, sameLabels: result.data.sameLabels, ...speak });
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

function page(status: number, body: string, heading = "Add an event"): Response {
  // The form's pages carry Where's type-ahead script (where-script.ts) when it has a Where to search; others none.
  // WHERE_ATTRS has quotes, which escaped family text never does, so a title cannot turn the script on.
  return renderPage(status, { title: "Add an event", heading, section: "calendar", body, style: REPEAT_STYLE, script: body.includes(WHERE_ATTRS) });
}

const MESSAGES: Record<string, string> = {
  invalid_title: "Give the event a title (one line, up to 200 characters).",
  invalid_location: "The location is too long or has a line break.",
  invalid_time: "Check the date and times.",
  end_before_start: "The end is before the start.",
  too_long: "That is too long for one event.",
  duplicate: "That event is already on the calendar.",
  rate_limited: "Too many changes in the last ten minutes. Wait a few minutes and try again.",
  person_required: "Only a signed-in person can add events.",
  not_configured: "The family calendar is not set up yet.",
  unknown_person: "No one has that name. Pick people from the list.",
  ambiguous_person: "Two people in Skylight share a name, so it isn't clear which you mean.",
  SKYLIGHT_SIGNED_OUT: "Can't reach Skylight right now (signed out).",
  not_confirmed: "Sent, but it didn't show afterwards. Check the calendar before adding it again.",
  outcome_unknown: "No clear answer came back. Check the calendar before adding it again.",
  skylight_refused: "Skylight refused the change.",
  calendar_not_writable: "Skylight doesn't let that calendar be changed here. Pick another.",
  unknown_calendar: "That calendar is gone. Pick another.",
  calendar_required: "Pick a calendar for this event.",
  repeat_end_required: "Pick the day the repeats end.",
  invalid_interval: "Every needs a whole number from 1 to 99.",
  invalid_repeat: "That repeat can't be used. The end must be after the first day and no more than a year later.",
  repeat_unsupported: "Repeating events can't be added here. Turn Repeats off to add it once.",
  GOOGLE_SIGNED_OUT: "Can't reach the family calendar right now (signed out).",
  GOOGLE_FORBIDDEN: "Google refused the change. The calendar may no longer be shared.",
  bad_origin: "Request refused. Open this page again and retry.",
  too_large: "That is too much text.",
};
export const message = (code: string): string => MESSAGES[code] ?? "Couldn't reach the family calendar. Try again in a minute.";

export interface FormValues {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string;
  people: string[];
  /** The calendar's opaque key. Empty until one is picked (or the default fills it in). */
  calendar: string;
  /** Repeats On or Off, and the rule's parts as picked (Skylight only). Only read when `repeats` is true. */
  repeats: boolean;
  every: RepeatUnit;
  interval: number;
  /** Weekly: the days ticked besides the first day's, which is always one of them. Ignored for any other unit. */
  weekdays: Weekday[];
  monthlyOn: "date" | "weekday";
  until: string;
  /** A monthly repeat with no end. Ignored for any other unit. */
  noEnd: boolean;
}

export const NO_REPEAT = { repeats: false, every: "week", interval: 1, weekdays: [] as Weekday[], monthlyOn: "date", until: "", noEnd: false } as const;
const EMPTY: FormValues = { title: "", date: "", startTime: "", endTime: "", allDay: false, location: "", people: [], calendar: "", ...NO_REPEAT };
const MAX_INTERVAL = 99;


/** What the page needs to show a calendar picker: null on the Google backend (no picker), "unreadable" when Skylight cannot be asked. */
type Picker = CalendarChoices | "unreadable" | null;

export function readForm(text: string): FormValues {
  const form = new URLSearchParams(text);
  const get = (k: string) => form.get(k) ?? "";
  const every = (REPEAT_UNITS as readonly string[]).includes(get("every")) ? (get("every") as RepeatUnit) : "week";
  const raw = (form.get("interval") ?? "1").trim();
  const n = /^\d{1,2}$/.test(raw) ? Number(raw) : 0;
  return {
    title: get("title"),
    date: get("date"),
    startTime: get("startTime"),
    endTime: get("endTime"),
    allDay: form.get("allDay") === "on",
    location: get("location"),
    people: form.getAll("people").slice(0, 10),
    calendar: get("calendar").slice(0, 64),
    repeats: form.get("repeat") === "on",
    every,
    // Anything that is not a whole number from 1 to 99 is kept as 0, which the repeat check refuses (never quietly 1).
    interval: Number.isInteger(n) && n >= 1 && n <= MAX_INTERVAL ? n : 0,
    // Day codes only, Sunday first, each once; anything else is dropped (the first day's is added when the rule is made).
    weekdays: WEEKDAY_CODES.filter((d) => form.getAll("weekday").includes(d)),
    monthlyOn: get("monthlyOn") === "weekday" ? "weekday" : "date",
    until: get("until").slice(0, 10),
    noEnd: form.get("noEnd") === "on",
  };
}

/**
 * The repeat as the library takes it, from what was picked: null for no repeat, or the problem's code. Mantel checks
 * only what it can say plainly (an end that is a real day after the first one and at most a year after it; a monthly
 * repeat may have no end, a yearly one never has one); the library checks the rule again and works out every date.
 */
export function repeatOf(v: FormValues): EventRule | null | "repeat_end_required" | "invalid_repeat" | "invalid_interval" {
  if (!v.repeats) return null;
  if (!Number.isInteger(v.interval) || v.interval < 1 || v.interval > MAX_INTERVAL) return "invalid_interval";
  if (!(REPEAT_UNITS as readonly string[]).includes(v.every)) return "invalid_repeat";
  // Weekly: the ticked days and always the first day's (the library refuses a set without it), Sunday first.
  const first = DATE_ONLY.test(v.date) && parseDate(v.date) !== null ? WEEKDAY_CODES[weekdayIndex(v.date)]! : null;
  const weekdays = v.every === "week" && first ? WEEKDAY_CODES.filter((d) => d === first || v.weekdays.includes(d)) : [];
  const rule: EventRule = {
    every: v.every,
    interval: v.interval,
    // One day (the first day's) is sent as before: the rule is the same, and the request stays the 1.29.0 shape.
    ...(weekdays.length > 1 ? { weekdays } : {}),
    ...(v.every === "month" ? { monthlyOn: v.monthlyOn } : {}),
  };
  if (v.every === "year" || (v.every === "month" && v.noEnd)) return rule;
  if (v.until === "") return "repeat_end_required";
  if (!DATE_ONLY.test(v.until) || parseDate(v.until) === null || !DATE_ONLY.test(v.date) || v.until <= v.date || v.until > aYearAfter(v.date)) return "invalid_repeat";
  return { ...rule, until: v.until };
}
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** Day of the week of a YYYY-MM-DD, Sunday 0 (calendar days, no clock or time zone). */
const weekdayIndex = (ymd: string): number => new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)))).getUTCDay();

/** The form as a create input. Times are wall-clock in the household's timezone. */
export function toInput(v: FormValues, timezone: string, rule: EventRule | null = null): Record<string, unknown> | null {
  const location = v.location.trim() ? { location: v.location } : {};
  const people = v.people.length ? { people: v.people } : {};
  const calendar = v.calendar ? { calendar: v.calendar } : {};
  const repeat = rule ? { repeat: rule } : {};
  if (v.allDay) return { title: v.title, start: v.date, end: v.date, allDay: true, ...location, ...people, ...calendar, ...repeat };
  const start = wallTimeToIso(v.date, v.startTime, timezone);
  const end = wallTimeToIso(v.date, v.endTime, timezone);
  if (start === null || end === null) return null;
  return { title: v.title, start, end, allDay: false, ...location, ...people, ...calendar, ...repeat };
}

/** The names Skylight shows for people, for the picker. Empty when Skylight cannot be asked. */
export async function peopleOf(env: Env): Promise<string[]> {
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
  if (picker === "unreadable") return `<p class="error">Can't read your calendar list right now, so nothing can be added. Try again in a minute.</p>`;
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

/** What someone asked Ask Mantel to put in the form, checked in ask.ts. A blank start is a time it was not told. */
export type EventDraft = Pick<FormValues, "title" | "date" | "startTime" | "endTime" | "allDay" | "location" | "people" | "repeats" | "every" | "interval" | "weekdays" | "until">;
/**
 * The add form with that in it, under Ask Mantel's answer (ask-page.ts). It goes the same way as here: Preview, which
 * checks it all again, then Add. What the form can't show is said above it, never dropped quietly.
 */
export async function askedEvent(env: Env, d: EventDraft): Promise<string> {
  const backend = backendOf(env) ?? "google";
  const [people, calendars] = await Promise.all([peopleOf(env), pickerOf(env)]);
  const v: FormValues = { ...EMPTY, ...d, people: d.people.filter((p) => people.includes(p)), until: d.until || defaultUntil(d.date) };
  const repeats = backend === "skylight" && !(typeof calendars === "object" && calendars?.noRepeats);
  const notes = [
    d.repeats && !repeats ? message("repeat_unsupported") : "",
    d.people.length && !people.length ? "Couldn't read who is on the calendar, so no one is picked." : "",
    !d.allDay && !d.startTime ? "Pick when it starts and ends." : "",
  ].filter(Boolean);
  return `<h2>New event</h2>${notes.map((n) => `<p class="error">${escape(n)}</p>`).join("")}${form(v, undefined, people, backend, calendars, true, placesReady(env), false)}`;
}

function form(v: FormValues, error?: string, people: string[] = [], backend: Backend = "google", calendars: Picker = null, fresh = false, find = false, leave = true): string {
  const val = (s: string) => `value="${escape(s)}"`;
  // The wall's words, in the phone's own order (David's review, 2026-12-23): what and who, when, then the parts most
  // events leave alone. The wall shows its whole form at once; on a phone, who was below the fold.
  const picker = people.length
    ? `<fieldset><legend class="field-label">For (optional)</legend><div class="chips">` +
      people.map((name) => `<label class="chip"><input type="checkbox" name="people" value="${escape(name)}"${v.people.includes(name) ? " checked" : ""}>${escape(name)}</label>`).join("") +
      `</div></fieldset>`
    : "";
  return (
    (error ? `<p class="error">${escape(error)}</p>` : "") +
    (leave ? cancelTo("/app/calendar") : "") +
    `<p class="note">You will see the event before it is added.</p>` +
    `<form method="post" action="/app/add/preview">` +
    // Enter in a field means Preview: the first submit button is the default, so a Preview sits first,
    // off screen, ahead of Find address (which only searches).
    (find ? `<button type="submit" class="offscreen" tabindex="-1" aria-hidden="true">Preview</button>` : "") +
    `<div class="card">` +
    `<label class="field" for="title"><span class="field-label">Title</span></label><input type="text" id="title" name="title" maxlength="200" required ${val(v.title)}>` +
    picker +
    `</div><div class="card">` +
    `<label class="field" for="date"><span class="field-label">Date</span></label><input type="date" id="date" name="date" required ${val(v.date)}>` +
    switchRow("allDay", "All day", v.allDay) +
    `<div class="row times"><div><label class="field" for="startTime"><span class="field-label">Starts</span></label><input type="time" id="startTime" name="startTime" ${val(v.startTime)}></div>` +
    `<div><label class="field" for="endTime"><span class="field-label">Ends</span></label><input type="time" id="endTime" name="endTime" ${val(v.endTime)}></div></div>` +
    `</div><div class="card">` +
    `<label class="field" for="location"><span class="field-label">Where (optional)</span></label><input type="text" id="location" name="location" maxlength="200" ${val(v.location)}${find ? WHERE_ATTRS : ""}>` +
    (find ? `<button type="submit" formaction="/app/add/find" formnovalidate class="btn find">Find Address</button>` : "") +
    `</div>` +
    (calendars !== null ? `<div class="card">${calendarPicker(v, calendars, fresh)}</div>` : "") +
    // Repeats are written through the Skylight library only (the Google path refuses them), so only there.
    // Nor while the Skylight fallback is on.
    (backend === "skylight" && !(typeof calendars === "object" && calendars?.noRepeats) ? repeatCard(v) : "") +
    (calendars === "unreadable" ? `</form>` : `<div class="bar"><button type="submit" class="btn main">Preview</button></div></form>`)
  );
}

/** What makes Where search as you type, where the page carries the script (where-script.ts). */
export const WHERE_ATTRS = ` data-places autocomplete="off" aria-autocomplete="list"`;

/**
 * Repeats, in the wall's order and words (ux-standards section 6; the wall's Repeats step): Off or On; then Every
 * (Day, Week, Month, Year) and how often; Month asks on the same date or the same weekday; Repeats until, except
 * yearly (no end) and a monthly repeat set to No end. No script: CSS shows only what applies to the choice, and the
 * hidden parts are ignored when the form is read. Opens Off; On starts every week, as on the wall and in Skylight.
 */
function repeatCard(v: FormValues): string {
  const radio = (name: string, value: string, word: string, on: boolean) => `<label class="seg-btn"><input type="radio" name="${name}" value="${value}"${on ? " checked" : ""}>${word}</label>`;
  const unitWord: Record<RepeatUnit, string> = { day: "Day", week: "Week", month: "Month", year: "Year" };
  return (
    `<div class="card repeat">` +
    switchRow("repeat", "Repeats", v.repeats) +
    `<div class="if-repeat">` +
    // The wall's "Every [n] [Day|Week|Month|Year]": how many, then the unit (1 to 99, as the wall's stepper).
    `<fieldset><legend class="field-label">Every</legend><div class="every"><input type="number" id="interval" name="interval" min="1" max="${MAX_INTERVAL}" step="1" inputmode="numeric" aria-label="How many" value="${v.interval >= 1 ? v.interval : ""}">` +
    `<div class="seg">${REPEAT_UNITS.map((u) => radio("every", u, unitWord[u], v.every === u)).join("")}</div></div></fieldset>` +
    // Weekly on several days (library 1.32.0). No script, so the first day can't be locked as it is on the wall:
    // it is always added when the form is read, and the note says so.
    `<fieldset class="if-week"><legend class="field-label">On</legend><div class="chips days">${WEEKDAY_CODES.map((d, i) => `<label class="chip"><input type="checkbox" name="weekday" value="${d}"${v.weekdays.includes(d) ? " checked" : ""}>${DAYS[i]}</label>`).join("")}</div>` +
    `<p class="note">The day it starts is always one of them.</p></fieldset>` +
    `<fieldset class="if-month"><legend class="field-label">On</legend><div class="seg">${radio("monthlyOn", "date", "Same Date", v.monthlyOn !== "weekday")}${radio("monthlyOn", "weekday", "Same Weekday", v.monthlyOn === "weekday")}</div></fieldset>` +
    `<p class="note if-year">No end: every year on the same day.</p>` +
    `<div class="if-end"><div class="if-until"><label class="field" for="until"><span class="field-label">Repeats until</span></label><input type="date" id="until" name="until" value="${escape(v.until)}"></div>` +
    `<div class="if-month">${switchRow("noEnd", "No end date", v.noEnd)}</div></div>` +
    `</div></div>`
  );
}

/** What only applies to some repeat choices hides for the others (no script; without :has() everything shows). */
export const REPEAT_STYLE =
  `dd .line{display:block}` +
  `.repeat .every{display:flex;gap:.5rem;align-items:stretch}.repeat input[type=number]{flex:none;width:4.2rem;min-height:2.75rem;padding:.4rem .5rem;font:inherit;text-align:center;color:inherit;background:var(--card);border:1px solid var(--edge);border-radius:var(--r-s)}` +
  `.repeat .seg{display:flex;flex:1;min-width:0}.repeat .seg-btn{flex:1;min-width:0;padding:0 .3rem}` +
  `.repeat:not(:has(input[name=repeat]:checked)) .if-repeat{display:none}` +
  REPEAT_UNITS.map((u) => `.repeat:not(:has(input[name=every][value=${u}]:checked)) .if-${u}{display:none}`).join("") +
  `.repeat:has(input[name=every][value=year]:checked) .if-end{display:none}` +
  `.repeat:has(input[name=every][value=month]:checked):has(input[name=noEnd]:checked) .if-until{display:none}`;

function hidden(v: FormValues): string {
  const field = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escape(value)}">`;
  const repeat = v.repeats
    ? field("repeat", "on") + field("every", v.every) + field("interval", String(v.interval)) + v.weekdays.map((d) => field("weekday", d)).join("") + field("monthlyOn", v.monthlyOn) + field("until", v.until) + (v.noEnd ? field("noEnd", "on") : "")
    : field("repeat", "off") + field("until", v.until);
  return field("calendar", v.calendar) + field("title", v.title) + field("date", v.date) + field("startTime", v.startTime) + field("endTime", v.endTime) + field("location", v.location) + (v.allDay ? field("allDay", "on") : "") + v.people.map((name) => field("people", name)).join("") + repeat;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The preview's times are local ISO in the household's timezone; read them as written, in the wall's words
 * ("Fri, Nov 20, 3 – 4 PM", "Fri, Nov 20, all day"). Anything unreadable is shown as it came.
 */
export function when(p: { start: string; end: string; allDay: boolean }): string {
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

/**
 * The wall's preview rows for a series: the rule in words, then the library's own first days (one to a line, David
 * 2026-11-22) and last day, or No end. Never a date Mantel worked out. What it skips goes under the list, as on the wall.
 */
function seriesRows(words: string, s: { first: string[]; last: string | null }): string {
  const line = (text: string) => `<span class="line">${escape(text)}</span>`;
  return (
    `<dt>Repeats</dt><dd>${escape(words)}</dd>` +
    `<dt>First</dt><dd>${s.first.slice(0, 5).map((d) => line(dayWords(d))).join("")}</dd>` +
    `<dt>Last</dt><dd>${s.last ? line(`${dayWords(s.last)}, ${s.last.slice(0, 4)}`) : "No end"}</dd>`
  );
}

function describe(p: { title: string; start: string; end: string; allDay: boolean; location: string | null; profiles?: string[]; calendar?: string }, repeat = ""): string {
  return (
    `<dl><dt>Title</dt><dd>${escape(p.title)}</dd><dt>When</dt><dd>${escape(when(p))}</dd>` +
    // The wall's preview order: Title, When, Where, For, Calendar, then the repeat.
    (p.location ? `<dt>Where</dt><dd>${escape(p.location)}</dd>` : "") +
    // Nobody picked is said out loud: leaving someone out is the slip this check is for. Google events have no people.
    (p.profiles?.length ? `<dt>For</dt><dd>${escape(p.profiles.join(", "))}</dd>` : p.calendar !== undefined ? `<dt>For</dt><dd>No one picked</dd>` : "") +
    (typeof p.calendar === "string" ? `<dt>Calendar</dt><dd>${escape(p.calendar)}</dd>` : "") +
    repeat +
    `</dl>`
  );
}

export async function handleAdd(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  if (pathname === "/app/add") {
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
    if (user === null) return page(403, `<p class="error">${message("person_required")}</p>`);
    // An empty day on Calendar links here with its date (ux-standards section 12); any other date is ignored.
    const asked = new URL(request.url).searchParams.get("date");
    const today = todayIn(env.SKYLIGHT_TIMEZONE ?? "");
    const day = asked && today && /^\d{4}-\d{2}-\d{2}$/.test(asked) && parseDate(asked) !== null && asked >= today && asked <= addDays(today, 365) ? { date: asked } : {};
    const start = { ...EMPTY, ...freshWhen(env.SKYLIGHT_TIMEZONE ?? ""), ...day };
    return page(200, form({ ...start, until: defaultUntil(start.date) }, undefined, await peopleOf(env), backendOf(env) ?? "google", await pickerOf(env), true, placesReady(env)));
  }
  if (pathname !== "/app/add/preview" && pathname !== "/app/add/commit" && pathname !== "/app/add/find") return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "POST" } });
  if (!sameOrigin(request)) return page(403, `<p class="error">${message("bad_origin")}</p>`);
  const text = await readBody(request);
  if (text === null) return page(413, `<p class="error">${message("too_large")}</p>`);
  const values = readForm(text);
  const backend = backendOf(env) ?? "google";
  if (pathname === "/app/add/find") return findAddress(env, values, new URLSearchParams(text).get("pick"));
  const again = async (code: string) => form(values, message(code), await peopleOf(env), backend, await pickerOf(env), false, placesReady(env));
  const rule = repeatOf(values);
  if (typeof rule === "string") return page(400, await again(rule));
  const input = toInput(values, env.SKYLIGHT_TIMEZONE ?? "", rule);
  if (input === null) return page(400, await again("invalid_time"));
  const ruleWords = rule ? eventRepeatWords(rule, values.date) : "";

  if (pathname === "/app/add/preview") {
    const result = await runWrite(env, "preview", "create", input, user);
    if (!result.body.ok) return page(result.status, await again(result.body.error.code));
    const preview = result.body.data as { title: string; start: string; end: string; allDay: boolean; location: string | null; profiles?: string[]; calendar?: string; repeat?: unknown };
    let series = "";
    let skips = "";
    if (rule) {
      // A repeating event's preview shows the library's dates; without them there is no Add (as on the wall).
      const dates = seriesOf(preview.repeat);
      if (dates === null) return page(502, await again("unavailable"));
      series = seriesRows(ruleWords, dates);
      skips = skipsWords(dates.skipped);
    }
    return page(
      200,
      `<div class="card">${describe(preview, series)}${skips ? `<p class="note">${escape(skips)}</p>` : ""}</div>` +
        `<form method="post" action="/app/add/commit">${hidden(values)}<button type="submit" class="btn main">Add</button></form>` +
        backWith("/app/add/edit", hidden(values), "Edit"),
      "Add this event?",
    );
  }

  const result = await runWrite(env, "commit", "create", input, user);
  const seeCalendar = `<a class="btn main" href="/app/calendar">View Calendar</a>`;
  if (!result.body.ok) {
    const code = result.body.error.code;
    // It may have been added: the way on is to look, not the filled form with Preview again (design review fix 4).
    if (code === "outcome_unknown" || code === "not_confirmed") return page(result.status, `<p class="error">${escape(message(code))}</p>${seeCalendar}`, "Not sure it was added");
    return page(result.status, await again(code));
  }
  const outcome = result.body.data as { event: { title: string; start: string; end: string; allDay: boolean; location: string | null; profiles?: string[] }; confirmed: boolean };
  // Every done page names what happened and ends the same way: the list first, then Add another.
  return page(
    200,
    (outcome.confirmed
      ? `<p class="done">Added ${escape(outcome.event.title)}</p>`
      : `<p class="done">Sent, but not seen yet</p><p>It couldn't be read back. Check the calendar before adding it again.</p>`) +
      `<div class="card">${describe(outcome.event, rule ? `<dt>Repeats</dt><dd>${escape(ruleWords)}</dd>` : "")}</div>` +
      seeCalendar +
      (outcome.confirmed ? `<a class="btn" href="/app/add">Add Another</a>` : ""),
    outcome.confirmed ? "Added" : "Not sure it was added",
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
  const back = backWith("/app/add/edit", hidden(values), "Edit");
  if (result.suggestions.length === 0) return page(200, `<p>No addresses found for \u201c${escape(query)}\u201d. Go back and type more of it.</p>${back}`, "Pick the address");
  return page(
    200,
    `<p class="note">Matches for \u201c${escape(query)}\u201d:</p>` +
      result.suggestions.map((t) => `<form method="post" action="/app/add/find">${hidden(values)}<button type="submit" class="btn pick" name="pick" value="${escape(t)}">${escape(t)}</button></form>`).join("") +
      back,
    "Pick the address",
  );
}
