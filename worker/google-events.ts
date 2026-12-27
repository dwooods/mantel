/**
 * Pure rules for Google Calendar events: what Mantel accepts as a new event, how a day
 * in the household's timezone maps to instants, and when two events are the same event.
 *
 * Nothing here touches the network or storage, so it can be tested on its own.
 */

/** What a caller may ask to create. The calendar is never an argument: it is configured. */
export interface CreateEventInput {
  title: string;
  /** Timed: ISO with an offset. All-day: YYYY-MM-DD. */
  start: string;
  /** Timed: ISO with an offset. All-day: YYYY-MM-DD, the last day, inclusive. */
  end: string;
  allDay?: boolean;
  location?: string;
  /** Who it is for, as Mantel's ids for the family's people. Set only by the Skylight fallback; no route passes it on. */
  profileIds?: string[];
}

export interface NormalizedEvent {
  title: string;
  location: string | null;
  allDay: boolean;
  /** Timed: epoch milliseconds. All-day: null. */
  startMs: number | null;
  endMs: number | null;
  /** All-day: first and last day, both inclusive. Timed: null. */
  startDate: string | null;
  endDate: string | null;
}

export type ValidationCode = "invalid_title" | "invalid_location" | "invalid_time" | "end_before_start" | "too_long";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;
// Control characters, including newlines: a title is one line of display text.
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_TEXT = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TIMED_DAYS = 14;
const MAX_ALL_DAY_DAYS = 31;
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

/** Parse YYYY-MM-DD as a real calendar date (UTC midnight); null for 2026-02-30 and the like. */
export function parseDate(value: unknown): number | null {
  if (typeof value !== "string" || !DATE.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value) return null;
  return time;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function yearOk(ms: number): boolean {
  const year = new Date(ms).getUTCFullYear();
  return year >= MIN_YEAR && year <= MAX_YEAR;
}

export function validateCreate(input: unknown): { ok: true; event: NormalizedEvent } | { ok: false; code: ValidationCode } {
  const raw = (input ?? {}) as Record<string, unknown>;
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (title.length === 0 || title.length > MAX_TEXT || CONTROL.test(title)) return { ok: false, code: "invalid_title" };

  let location: string | null = null;
  if (raw.location !== undefined && raw.location !== null) {
    if (typeof raw.location !== "string") return { ok: false, code: "invalid_location" };
    const trimmed = raw.location.trim();
    if (trimmed.length > MAX_TEXT || CONTROL.test(trimmed)) return { ok: false, code: "invalid_location" };
    location = trimmed.length > 0 ? trimmed : null;
  }

  if (raw.allDay !== undefined && typeof raw.allDay !== "boolean") return { ok: false, code: "invalid_time" };

  if (raw.allDay === true) {
    const start = parseDate(raw.start);
    const end = parseDate(raw.end);
    if (start === null || end === null || !yearOk(start)) return { ok: false, code: "invalid_time" };
    if (end < start) return { ok: false, code: "end_before_start" };
    if ((end - start) / DAY_MS >= MAX_ALL_DAY_DAYS) return { ok: false, code: "too_long" };
    return {
      ok: true,
      event: { title, location, allDay: true, startMs: null, endMs: null, startDate: raw.start as string, endDate: raw.end as string },
    };
  }

  if (typeof raw.start !== "string" || typeof raw.end !== "string") return { ok: false, code: "invalid_time" };
  if (!DATE_TIME.test(raw.start) || !DATE_TIME.test(raw.end)) return { ok: false, code: "invalid_time" };
  const startMs = Date.parse(raw.start);
  const endMs = Date.parse(raw.end);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || !yearOk(startMs)) return { ok: false, code: "invalid_time" };
  if (endMs <= startMs) return { ok: false, code: "end_before_start" };
  if (endMs - startMs > MAX_TIMED_DAYS * DAY_MS) return { ok: false, code: "too_long" };
  return { ok: true, event: { title, location, allDay: false, startMs, endMs, startDate: null, endDate: null } };
}

/** The local calendar date of an instant in a timezone, as YYYY-MM-DD. */
export function localDate(ms: number, timezone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

/** Minutes a timezone is ahead of UTC at an instant. */
function offsetMinutes(ms: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/** The instant at which a calendar date begins in a timezone. */
export function startOfDay(date: string, timezone: string): number {
  const naive = Date.parse(`${date}T00:00:00Z`);
  // Two passes settle the offset on days when the clocks change.
  let ms = naive - offsetMinutes(naive, timezone) * 60000;
  ms = naive - offsetMinutes(ms, timezone) * 60000;
  return ms;
}

/** An instant as local ISO with its offset in a timezone, for example 2026-11-09T18:00:00-08:00. */
export function toLocalIso(ms: number, timezone: string): string {
  const offset = offsetMinutes(ms, timezone);
  const local = new Date(ms + offset * 60000).toISOString().slice(0, 19);
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${local}${sign}${hh}:${mm}`;
}

/**
 * A key that is equal for two events with the same title and the same time.
 * Timed events compare by instant. All-day events compare by their first local day.
 * Returns null when the times cannot be read, so an unreadable event never matches.
 */
export function sameEventKey(event: { title: string; start: string; end: string; allDay: boolean }, timezone: string): string | null {
  const title = event.title.trim();
  if (event.allDay) {
    const day = DATE.test(event.start) ? event.start : Number.isNaN(Date.parse(event.start)) ? null : localDate(Date.parse(event.start), timezone);
    return day === null ? null : `all-day|${day}|${title}`;
  }
  const start = Date.parse(event.start);
  const end = Date.parse(event.end);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return `timed|${start}|${end}|${title}`;
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * A wall-clock date and time in a timezone, as local ISO with its offset. Null when either
 * part is not a real date or a HH:MM time. On the night the clocks go back, an hour that
 * happens twice resolves to the first; on the night they go forward, a missing hour moves on.
 */
export function wallTimeToIso(date: string, time: string, timezone: string): string | null {
  if (parseDate(date) === null) return null;
  const match = TIME.exec(time);
  if (!match) return null;
  const naive = Date.parse(`${date}T${time}:00Z`);
  let ms = naive - offsetMinutes(naive, timezone) * 60000;
  ms = naive - offsetMinutes(ms, timezone) * 60000;
  return toLocalIso(ms, timezone);
}
