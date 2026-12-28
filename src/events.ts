/**
 * Adding an event from the wall display: the Pi's server passes the request to Mantel's
 * Worker with the display's Access service token, as a preview (changes nothing) or a commit.
 *
 * Rules kept here:
 * - Same fixed https host and headers as the week reader; redirects are never followed.
 * - The token is never returned, logged or put in a URL.
 * - What goes out is a closed set of fields. What comes back is reduced to a closed set too:
 *   the event as the Worker will write it, or one of a fixed list of reasons. Text the Worker
 *   or Google wrote is never passed on.
 * - The display can only add. There is no edit or delete here.
 * - People go out and come back as short plain names, never ids. At most ten.
 */

import { isRealDate } from "./dates.js";

export interface NewEvent {
  title: string;
  /** YYYY-MM-DD, as read on the wall. */
  date: string;
  /** HH:MM, 24-hour, wall-clock in the household's timezone. Ignored for an all-day event. */
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string;
  /** People by the name Skylight shows for them. Present only when there are some. */
  people?: string[];
  /** Which calendar, by the opaque key GET /api/calendars gave (never an id). Absent only where there is no picker. */
  calendarKey?: string;
  /** How it repeats, as the wall's Repeats step set it. Present only for a repeating event. */
  repeat?: EventRepeat;
}

/**
 * A repeat from the wall (library 1.32.0): Skylight's units, every N. Weekly may name several weekdays,
 * Sunday first, the first day's among them (the library checks that). The end (David, 2026-11-24): daily and weekly end on a date at
 * most a year after the first day; monthly may have an end or none; yearly has none. Never a count.
 */
export interface EventRepeat {
  every: "day" | "week" | "month" | "year";
  interval: number;
  weekdays?: EventWeekday[];
  monthlyOn?: "date" | "weekday";
  until?: string;
}

const EVENT_WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
export type EventWeekday = (typeof EVENT_WEEKDAYS)[number];

/** A series as a preview shows it: the library's first dates, its last date (null: no end), and the months or years it skips. */
export interface EventSeries {
  first: string[];
  last: string | null;
  skipped: string[];
}

/** One calendar an add may go to. The key is the Worker's opaque key; the label is whatever Skylight shows. */
export interface CalendarChoice {
  key: string;
  label: string;
  kind: "google" | "skylight";
}

export type CalendarsResult =
  // `speak`: the form may offer Speak (it still needs a mic). Left out when it may not.
  | { ok: true; picker: false; speak?: true }
  | { ok: true; picker: true; choices: CalendarChoice[]; defaultKey: string | null; defaultState: "set" | "unset" | "missing"; sameLabels: boolean; speak?: true }
  | { ok: false; reason: Reason };

export interface EventView {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  /** The people the Worker will write (or wrote) on the event. Present only when there are some. */
  profiles?: string[];
  /** The calendar a preview will add to: the pinned one, by the name Skylight shows. Required on a preview. */
  calendar?: string;
  /** A preview of a repeating event: the library's dates. */
  repeat?: EventSeries;
}

/** Reasons the panel knows how to explain. Anything else becomes "unavailable". */
const REASONS = [
  "invalid_title", "invalid_location", "invalid_time", "end_before_start", "too_long", "duplicate",
  "unknown_person", "ambiguous_person", "not_confirmed", "outcome_unknown",
  "rate_limited", "not_allowed", "signed_out", "not_configured", "unavailable", "wrong_calendar",
  "invalid_repeat", "repeat_unsupported",
] as const;
export type Reason = (typeof REASONS)[number];

export type EventResult =
  | { ok: true; event: EventView; confirmed: boolean }
  | { ok: false; reason: Reason };

export interface EventWriter {
  preview(input: unknown): Promise<EventResult>;
  commit(input: unknown): Promise<EventResult>;
  /** The calendars an add form offers, read fresh. Optional so older fakes still fit; absent means no picker. */
  calendars?(): Promise<CalendarsResult>;
  places?(input: string, near?: { lat: number; lon: number } | null): Promise<PlacesResult>;
  /** What was said in the kitchen (a WAV), as an event for the add form. */
  speak?(sound: Buffer): Promise<SpeakResult>;
}

/** Speak on the add form (David, 2026-12-28), answered by the Worker (worker/speak.ts). `said` is untrusted text. */
export interface SpokenEvent {
  title: string;
  date: string;
  /** HH:MM, or both empty when no time was said or it is all day. */
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string;
  people: string[];
  repeat: { every: "day" | "week" | "month" | "year"; interval: number; weekdays: string[]; until: string } | null;
}
const SPEAK_REASONS = ["off", "nothing_heard", "no_event", "no_day", "over_limit", "not_allowed"] as const;
export type SpeakResult = { ok: true; said: string; event: SpokenEvent } | { ok: false; reason: (typeof SPEAK_REASONS)[number] | "unavailable"; said?: string };
/** A little over 15 seconds of the page's sound (public/speak.mjs). */
export const MAX_SPEAK_BYTES = 500_000;
const MAX_SAID = 300;
/** The Worker gives itself 10 seconds for the sound and 10 for each of two tries at the form. */
const SPEAK_MS = 35_000;
const SPOKEN_DAY = /^\d{4}-\d{2}-\d{2}$/;
const SPOKEN_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The Worker's event, field by field; null when any is not what the form takes. */
function spokenEvent(raw: unknown): SpokenEvent | null {
  const o = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const line = (v: unknown): v is string => typeof v === "string" && v.length <= 200 && !PLACE_CONTROL.test(v);
  if (!line(o.title) || o.title.trim() === "" || !line(o.location) || typeof o.allDay !== "boolean") return null;
  if (typeof o.date !== "string" || !SPOKEN_DAY.test(o.date)) return null;
  const { startTime, endTime } = o;
  if (typeof startTime !== "string" || typeof endTime !== "string") return null;
  if (startTime === "" ? endTime !== "" : o.allDay || !SPOKEN_TIME.test(startTime) || !SPOKEN_TIME.test(endTime) || endTime <= startTime) return null;
  if (!Array.isArray(o.people) || o.people.length > 10 || !o.people.every(line)) return null;
  let repeat: SpokenEvent["repeat"] = null;
  if (o.repeats === true) {
    const every = (["day", "week", "month", "year"] as const).find((u) => u === o.every);
    if (!every || typeof o.interval !== "number" || !Number.isInteger(o.interval) || o.interval < 1 || o.interval > 99) return null;
    if (!Array.isArray(o.weekdays) || !o.weekdays.every((d) => ["SU", "MO", "TU", "WE", "TH", "FR", "SA"].includes(d as string))) return null;
    if (typeof o.until !== "string" || (o.until !== "" && !SPOKEN_DAY.test(o.until))) return null;
    repeat = { every, interval: o.interval, weekdays: o.weekdays as string[], until: o.until };
  }
  return { title: o.title, date: o.date, startTime, endTime, allDay: o.allDay, location: o.location, people: o.people as string[], repeat };
}

/** Address search for "Where" (David, 2026-11-28), answered by the Worker. */
export type PlacesResult = { ok: true; suggestions: string[] } | { ok: false; reason: "not_configured" | "invalid_query" | "over_limit" | "unavailable" | "not_allowed" };
export const MAX_PLACES = 5;
export const MAX_PLACE_TEXT = 200;
const PLACE_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export interface EventWriterOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Called after an event was added, so the calendar can be read again at once. */
  /** Awaited before a commit replies, so the wall reads the week after it is current. Never fails a commit. */
  onAdded?: () => void | Promise<void>;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
// Control characters (anything below a space, and DEL) are never allowed in typed text.
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The request as a closed set of checked fields, or the reason it cannot be sent. */
export function checkNewEvent(input: unknown): { ok: true; event: NewEvent } | { ok: false; reason: Reason } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, reason: "invalid_title" };
  const raw = input as Record<string, unknown>;
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (title.length === 0 || title.length > 200 || CONTROL.test(title)) return { ok: false, reason: "invalid_title" };
  const location = typeof raw.location === "string" ? raw.location.trim() : "";
  if (location.length > 200 || CONTROL.test(location)) return { ok: false, reason: "invalid_location" };
  if (!isRealDate(raw.date)) return { ok: false, reason: "invalid_time" };
  const allDay = raw.allDay === true;
  const startTime = typeof raw.startTime === "string" ? raw.startTime : "";
  const endTime = typeof raw.endTime === "string" ? raw.endTime : "";
  if (!allDay) {
    if (!TIME.test(startTime) || !TIME.test(endTime)) return { ok: false, reason: "invalid_time" };
    if (endTime <= startTime) return { ok: false, reason: "end_before_start" };
  }
  const people = checkPeople(raw.people);
  if (people === null) return { ok: false, reason: "unknown_person" };
  // A calendar key is 24 hex characters, or "skylight" for No calendar. Anything else is refused here.
  if (raw.calendarKey !== undefined && (typeof raw.calendarKey !== "string" || !CALENDAR_KEY.test(raw.calendarKey))) return { ok: false, reason: "wrong_calendar" };
  let repeat: EventRepeat | undefined;
  if (raw.repeat !== undefined) {
    const r = checkEventRepeat(raw.repeat, raw.date);
    if (!r) return { ok: false, reason: "invalid_repeat" };
    repeat = r;
  }
  return { ok: true, event: { title, date: raw.date, startTime: allDay ? "" : startTime, endTime: allDay ? "" : endTime, allDay, location, ...(people.length ? { people } : {}), ...(typeof raw.calendarKey === "string" ? { calendarKey: raw.calendarKey } : {}), ...(repeat ? { repeat } : {}) } };
}

const REPEAT_UNITS = new Set(["day", "week", "month", "year"]);

/** The last day a repeat may end: a year after the first day (David, 2026-11-21). */
function aYearAfter(date: string): string {
  return new Date(Date.UTC(Number(date.slice(0, 4)) + 1, Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))).toISOString().slice(0, 10);
}

/** A closed check of the wall's repeat; null for anything else. The library checks the rule again and works out the dates. */
export function checkEventRepeat(value: unknown, date: string): EventRepeat | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const every = o.every;
  if (typeof every !== "string" || !REPEAT_UNITS.has(every)) return null;
  const allowed = new Set(["every", "interval", "until", ...(every === "week" ? ["weekdays"] : []), ...(every === "month" ? ["monthlyOn"] : [])]);
  if (Object.keys(o).some((k) => !allowed.has(k))) return null;
  const interval = o.interval;
  if (typeof interval !== "number" || !Number.isInteger(interval) || interval < 1 || interval > 99) return null;
  // Yearly takes no end; monthly may leave it out; daily and weekly must have one.
  if (every === "year" ? "until" in o : !("until" in o) && every !== "month") return null;
  const out: EventRepeat = { every: every as EventRepeat["every"], interval };
  if (o.weekdays !== undefined) {
    const w = o.weekdays;
    if (!Array.isArray(w) || w.length === 0 || w.length > 7 || new Set(w).size !== w.length) return null;
    if (w.some((d) => !(EVENT_WEEKDAYS as readonly unknown[]).includes(d))) return null;
    out.weekdays = w as EventWeekday[];
  }
  if ("until" in o) {
    const until = o.until;
    // A real day: Date.parse would roll Nov 31 into Dec 1, so the day must read back as itself.
    if (!isRealDate(until)) return null;
    if (until <= date || until > aYearAfter(date)) return null;
    out.until = until;
  }
  if (o.monthlyOn !== undefined) {
    if (o.monthlyOn !== "date" && o.monthlyOn !== "weekday") return null;
    out.monthlyOn = o.monthlyOn;
  }
  return out;
}

/** The library's series dates as the Worker passed them on; null when they are not there or not dates. */
function series(value: unknown): EventSeries | null {
  if (typeof value !== "object" || value === null) return null;
  const o = value as Record<string, unknown>;
  const real = (d: unknown): d is string => typeof d === "string" && DATE.test(d);
  if (!Array.isArray(o.first) || !(o.last === null || real(o.last))) return null;
  const first = o.first.slice(0, 5);
  if (first.length === 0 || !first.every(real)) return null;
  const skipped = Array.isArray(o.skipped) ? o.skipped.filter((x): x is string => typeof x === "string" && /^\d{4}(-\d{2})?$/.test(x)).slice(0, 12) : [];
  return { first, last: o.last as string | null, skipped };
}

const MAX_PEOPLE = 10;
const MAX_NAME = 80;
const MAX_CALENDARS = 12;
const CALENDAR_KEY = /^(?:[0-9a-f]{24}|skylight)$/;

/** Up to ten short names of one line each, trimmed. Null when anything else was sent. */
function checkPeople(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_PEOPLE) return null;
  const names: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const name = item.trim();
    if (name.length === 0 || name.length > MAX_NAME || CONTROL.test(name)) return null;
    names.push(name);
  }
  return names;
}

const text = (v: unknown, max: number): string | null => (typeof v === "string" ? v.slice(0, max) : null);

function view(value: unknown): EventView | null {
  if (typeof value !== "object" || value === null) return null;
  const o = value as Record<string, unknown>;
  const title = text(o.title, 200);
  const start = text(o.start, 40);
  const end = text(o.end, 40);
  if (title === null || start === null || end === null) return null;
  const profiles = Array.isArray(o.profiles) ? o.profiles.filter((p): p is string => typeof p === "string").slice(0, MAX_PEOPLE).map((p) => p.slice(0, MAX_NAME)) : [];
  const calendar = text(o.calendar, MAX_NAME);
  return {
    title, start, end, allDay: o.allDay === true, location: text(o.location, 200),
    ...(profiles.length ? { profiles } : {}),
    ...(calendar !== null && calendar.trim() !== "" && !CONTROL.test(calendar) ? { calendar } : {}),
  };
}

/** The Worker's refusal codes, as the reasons the panel explains. */
const FROM_WORKER = new Map<string, Reason>([
  ["invalid_title", "invalid_title"],
  ["invalid_location", "invalid_location"],
  ["invalid_time", "invalid_time"],
  ["invalid_event", "invalid_time"],
  ["end_before_start", "end_before_start"],
  ["too_long", "too_long"],
  ["duplicate", "duplicate"],
  ["unknown_person", "unknown_person"],
  ["unknown_profile", "unknown_person"],
  ["read_failed", "unavailable"],
  ["unknown_calendar", "wrong_calendar"],
  ["calendar_required", "wrong_calendar"],
  ["calendar_not_writable", "wrong_calendar"],
  ["ambiguous_person", "ambiguous_person"],
  ["not_confirmed", "not_confirmed"],
  ["outcome_unknown", "outcome_unknown"],
  ["rate_limited", "rate_limited"],
  ["person_required", "not_allowed"],
  ["bad_origin", "not_allowed"],
  ["GOOGLE_SIGNED_OUT", "signed_out"],
  ["SKYLIGHT_SIGNED_OUT", "signed_out"],
  ["not_configured", "not_configured"],
  ["invalid_repeat", "invalid_repeat"],
  ["repeat_unsupported", "repeat_unsupported"],
]);

export class WorkerEventWriter implements EventWriter {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: EventWriterOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  preview(input: unknown): Promise<EventResult> {
    return this.send("preview", input);
  }

  /**
   * The calendars the add form offers, read fresh from the Worker each time. Reduced to a closed set: keys that
   * match the key shape, short one-line labels, a default that is one of the choices. A reply that does not fit
   * is "unavailable", never a partial list: no list means no add.
   */
  async calendars(): Promise<CalendarsResult> {
    try {
      const url = new URL("/app/calendars", this.opts.baseUrl);
      const res = await this.fetchFn(url.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: "application/json", "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret },
      });
      if ((res.status >= 300 && res.status < 400) || res.status === 401) return { ok: false, reason: "not_allowed" };
      const raw = await res.text();
      if (raw.length > 100_000) return { ok: false, reason: "unavailable" };
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
      const speak = b.speak === true ? { speak: true as const } : {};
      if (b.status === "no_picker" && res.ok) return { ok: true, picker: false, ...speak };
      if (b.status === "signed_out") return { ok: false, reason: "signed_out" };
      if (b.status === "not_configured") return { ok: false, reason: "not_configured" };
      if (!res.ok || b.status !== "ok" || !Array.isArray(b.choices) || b.choices.length > MAX_CALENDARS) return { ok: false, reason: "unavailable" };
      const choices: CalendarChoice[] = [];
      for (const item of b.choices) {
        const o = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
        const label = text(o.label, MAX_NAME);
        if (typeof o.key !== "string" || !CALENDAR_KEY.test(o.key) || label === null || label.trim() === "" || CONTROL.test(label) || (o.kind !== "google" && o.kind !== "skylight")) return { ok: false, reason: "unavailable" };
        choices.push({ key: o.key, label, kind: o.kind });
      }
      const state = b.defaultState === "set" || b.defaultState === "unset" || b.defaultState === "missing" ? b.defaultState : null;
      const defaultKey = typeof b.defaultKey === "string" && choices.some((c) => c.key === b.defaultKey) ? b.defaultKey : null;
      if (state === null || (state === "set") !== (defaultKey !== null)) return { ok: false, reason: "unavailable" };
      return { ok: true, picker: true, choices, defaultKey, defaultState: state, sameLabels: b.sameLabels === true, ...speak };
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  }

  /** What was said, as an event for the form. The sound goes in the body and is kept nowhere here; the reply is a closed set. */
  async speak(sound: Buffer): Promise<SpeakResult> {
    try {
      const url = new URL("/app/speak", this.opts.baseUrl);
      const res = await this.fetchFn(url.toString(), {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(SPEAK_MS),
        headers: { Accept: "application/json", "Content-Type": "audio/wav", Origin: url.origin, "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret },
        body: new Uint8Array(sound),
      });
      if ((res.status >= 300 && res.status < 400) || res.status === 401) return { ok: false, reason: "not_allowed" };
      const raw = await res.text();
      if (raw.length > 20_000) return { ok: false, reason: "unavailable" };
      const b = JSON.parse(raw) as Record<string, unknown> | null;
      const said = typeof b?.said === "string" && b.said.length <= MAX_SAID && !PLACE_CONTROL.test(b.said) ? b.said : "";
      const reason = SPEAK_REASONS.find((r) => r === b?.status);
      if (reason) return { ok: false, reason, ...(said ? { said } : {}) };
      const event = res.ok && b?.status === "ok" && said ? spokenEvent(b.event) : null;
      return event ? { ok: true, said, event } : { ok: false, reason: "unavailable" };
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  }

  /**
   * Address suggestions for what was typed, from the Worker (which alone holds the Places key). What was typed
   * goes in the body, never the address. The reply is cut to at most 5 one-line texts; anything else is
   * "unavailable", never a partial list.
   */
  async places(input: string, near: { lat: number; lon: number } | null = null): Promise<PlacesResult> {
    if (typeof input !== "string" || input.trim().length < 3 || input.length > 100 || PLACE_CONTROL.test(input)) return { ok: false, reason: "invalid_query" };
    try {
      const url = new URL("/app/places", this.opts.baseUrl);
      const res = await this.fetchFn(url.toString(), {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Origin: url.origin,
          "CF-Access-Client-Id": this.opts.clientId,
          "CF-Access-Client-Secret": this.opts.clientSecret,
        },
        // Where the wall is (Home, to 2 decimals), so results lean toward home; the Worker remembers it for the phone.
        body: JSON.stringify(near ? { input: input.trim(), near: { lat: near.lat, lon: near.lon } } : { input: input.trim() }),
      });
      if ((res.status >= 300 && res.status < 400) || res.status === 401) return { ok: false, reason: "not_allowed" };
      const raw = await res.text();
      if (raw.length > 20_000) return { ok: false, reason: "unavailable" };
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
      if (b.status === "not_configured" || b.status === "invalid_query" || b.status === "over_limit" || b.status === "not_allowed") return { ok: false, reason: b.status };
      if (!res.ok || b.status !== "ok" || !Array.isArray(b.suggestions) || b.suggestions.length > MAX_PLACES) return { ok: false, reason: "unavailable" };
      const out: string[] = [];
      for (const t of b.suggestions) {
        if (typeof t !== "string" || t.trim() === "" || t.length > MAX_PLACE_TEXT || PLACE_CONTROL.test(t)) return { ok: false, reason: "unavailable" };
        out.push(t);
      }
      return { ok: true, suggestions: out };
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  }

  async commit(input: unknown): Promise<EventResult> {
    const result = await this.send("commit", input);
    if (result.ok) {
      try {
        await this.opts.onAdded?.();
      } catch {
        // Reading the calendar again is a nicety; the event is already added.
      }
    }
    return result;
  }

  /**
   * A commit whose answer is lost, unreadable or carries a code we do not know may have landed, so it is
   * outcome_unknown, never "unavailable" (which says nothing was added). A preview writes nothing.
   */
  private async send(mode: "preview" | "commit", input: unknown): Promise<EventResult> {
    const unsure: Reason = mode === "commit" ? "outcome_unknown" : "unavailable";
    const checked = checkNewEvent(input);
    if (!checked.ok) return checked;
    const e = checked.event;
    try {
      const url = new URL(`/app/events/${mode}`, this.opts.baseUrl);
      const res = await this.fetchFn(url.toString(), {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          // The Worker refuses a write whose Origin is not its own (its guard against other
          // sites using a signed-in browser). This call comes from our server, not a browser.
          Origin: url.origin,
          "CF-Access-Client-Id": this.opts.clientId,
          "CF-Access-Client-Secret": this.opts.clientSecret,
        },
        body: JSON.stringify({
          action: "create",
          title: e.title,
          date: e.date,
          allDay: e.allDay,
          ...(e.allDay ? {} : { startTime: e.startTime, endTime: e.endTime }),
          ...(e.location ? { location: e.location } : {}),
          ...(e.people ? { people: e.people } : {}),
          ...(e.calendarKey ? { calendarKey: e.calendarKey } : {}),
          ...(e.repeat ? { repeat: e.repeat } : {}),
        }),
      });
      if ((res.status >= 300 && res.status < 400) || res.status === 401) return { ok: false, reason: "not_allowed" };
      const raw = await res.text();
      if (raw.length > 100_000) return { ok: false, reason: unsure };
      let body: unknown = null;
      try {
        body = JSON.parse(raw);
      } catch {
        return { ok: false, reason: unsure };
      }
      const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
      if (res.ok && b.ok === true) {
        // A preview's data is the event itself; a commit's is {event, confirmed}.
        const data = (typeof b.data === "object" && b.data !== null ? b.data : {}) as Record<string, unknown>;
        const shown = mode === "commit" ? view(data.event) : view(b.data);
        if (!shown) return { ok: false, reason: unsure };
        // A preview must say which calendar it adds to (the pinned one); without it there is no Add it.
        if (mode === "preview" && shown.calendar === undefined) return { ok: false, reason: "wrong_calendar" };
        // A repeating event's preview must carry the library's dates; without them there is no Add it.
        if (mode === "preview" && e.repeat) {
          const dates = series((b.data as Record<string, unknown>).repeat);
          if (!dates) return { ok: false, reason: "unavailable" };
          shown.repeat = dates;
        }
        return { ok: true, event: shown, confirmed: mode === "commit" && data.confirmed === true };
      }
      const error = (typeof b.error === "object" && b.error !== null ? b.error : {}) as Record<string, unknown>;
      const code = typeof error.code === "string" ? error.code : "";
      return { ok: false, reason: FROM_WORKER.get(code) ?? unsure };
    } catch {
      return { ok: false, reason: unsure };
    }
  }
}
