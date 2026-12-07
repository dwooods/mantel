/**
 * Changing or deleting an event from the wall display: the Pi's server reads one day's events
 * from Mantel's Worker and passes an edit or a delete on, as a preview (changes nothing) or a
 * commit, with the display's Access service token.
 *
 * Rules kept here, as for adding (events.ts):
 * - Same fixed https host and headers; redirects are never followed; the token is never returned,
 *   logged or put in a URL.
 * - What goes out is a closed set of checked fields; what comes back is reduced to a closed set,
 *   or one of a fixed list of reasons. Text the Worker or Skylight wrote is never passed on: the
 *   page says what a scope reaches in its own words.
 * - An event is named by the ref the day's read returned ({id, date, version}). The page holds it
 *   only while its sheet is open; ids change after edits, so nothing here stores one.
 * - A scope is whatever the person chose. Nothing here supplies one.
 * - The Worker allows the display to edit and delete only on the Skylight backend. A day read from
 *   the Google backend lists every event as not editable.
 */

import { isRealDate } from "./dates.js";

export interface EventRef {
  id: string;
  date: string;
  version: string;
}

/** One event of a day, as the page shows it, with what an edit must name. */
export interface DayItem {
  id: string;
  date: string;
  version: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  profiles: string[];
  recurring: boolean;
  /** The series' rule as the library reads it, for the sheet's words; absent when there is none Mantel can read. */
  repeat?: StoredRepeat;
  editable: boolean;
}

/** A stored event rule, checked closed (library 1.32.0 `EventDto.repeat`): only what the sheet's words use. */
export interface StoredRepeat {
  every: "day" | "week" | "month" | "year";
  interval: number;
  weekdays?: string[];
  monthlyOn?: "date" | "weekday";
  until?: string;
}

const STORED_UNITS = new Set(["day", "week", "month", "year"]);
const STORED_DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** The rule's parts Mantel reads, or undefined: a one-off, { every: "other" } or anything malformed. */
function storedRepeat(value: unknown): StoredRepeat | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const o = value as Record<string, unknown>;
  if (typeof o.every !== "string" || !STORED_UNITS.has(o.every)) return undefined;
  const interval = typeof o.interval === "number" && Number.isInteger(o.interval) && o.interval >= 1 && o.interval <= 99 ? o.interval : 1;
  const out: StoredRepeat = { every: o.every as StoredRepeat["every"], interval };
  if (o.every === "week") {
    const days = Array.isArray(o.weekdays) ? STORED_DAYS.filter((d) => (o.weekdays as unknown[]).includes(d)) : [];
    if (!days.length) return undefined;
    out.weekdays = days;
  }
  if (o.every === "month" && (o.monthlyOn === "date" || o.monthlyOn === "weekday")) out.monthlyOn = o.monthlyOn;
  if (typeof o.until === "string" && DATE_RE.test(o.until)) out.until = o.until;
  return out;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** An event with no ref: for the Google backend's items, which the display cannot change. */
export type ShownItem = DayItem | (Omit<DayItem, "id" | "date" | "version"> & { editable: false });

export interface EventShape {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  profiles?: string[];
}

/** The Worker's changes, as the page may send them: times are wall-clock in the household's zone. */
export interface Changes {
  title?: string;
  start?: string;
  end?: string;
  allDay?: boolean;
  location?: string;
  people?: string[];
}

export interface Edit {
  ref: EventRef;
  scope?: "one" | "all";
  changes: Changes;
}

export interface Remove {
  ref: EventRef;
  scope?: "one" | "future" | "all";
}

const REASONS = [
  "invalid_title", "invalid_location", "invalid_time", "end_before_start", "unknown_person", "ambiguous_person",
  "stale", "not_found", "not_editable", "scope_required", "scope_not_allowed", "unsupported", "nothing_changed",
  "refused", "not_confirmed", "outcome_unknown", "rate_limited", "not_allowed", "signed_out", "not_configured", "unavailable",
] as const;
export type EditReason = (typeof REASONS)[number];

type Fail = { ok: false; reason: EditReason };
export type DayResult = { ok: true; items: ShownItem[] } | Fail;
export type EditPreviewResult = { ok: true; before: EventShape; after: Partial<EventShape>; scope: "one" | "all" | null; google: boolean } | Fail;
export type RemovePreviewResult = { ok: true; before: EventShape; scope: "one" | "future" | "all" | null; google: boolean } | Fail;
export type EditResult = { ok: true; event: EventShape; confirmed: boolean } | Fail;
export type RemoveResult = { ok: true; deleted: true } | Fail;

export interface EventEditor {
  day(date: string): Promise<DayResult>;
  previewEdit(input: unknown): Promise<EditPreviewResult>;
  commitEdit(input: unknown): Promise<EditResult>;
  previewRemove(input: unknown): Promise<RemovePreviewResult>;
  commitRemove(input: unknown): Promise<RemoveResult>;
}

export interface EventEditorOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Called after an event was changed or deleted, so the calendar can be read again at once. */
  /** Awaited before a commit replies, so the wall reads the week after it is current. Never fails a commit. */
  onChanged?: () => void | Promise<void>;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const EVENT_ID = /^\d{1,20}(-\d{1,20})?$/;
const VERSION = /^[0-9a-f]{8,64}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_PEOPLE = 10;
const MAX_NAME = 80;

function checkRef(value: unknown): EventRef | null {
  if (typeof value !== "object" || value === null) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.id !== "string" || !EVENT_ID.test(r.id)) return null;
  if (typeof r.date !== "string" || !DATE.test(r.date)) return null;
  if (typeof r.version !== "string" || !VERSION.test(r.version)) return null;
  return { id: r.id, date: r.date, version: r.version };
}

function checkPeople(value: unknown): string[] | null {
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

/**
 * The page's edit as the Worker's: the ref, the person's scope, and only the fields given. A date,
 * start time and end time travel together; an all-day change carries the date alone.
 */
export function checkEdit(input: unknown): { ok: true; edit: Edit } | Fail {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, reason: "stale" };
  const raw = input as Record<string, unknown>;
  const ref = checkRef(raw.ref);
  if (!ref) return { ok: false, reason: "stale" };
  if (raw.scope !== undefined && raw.scope !== "one" && raw.scope !== "all") return { ok: false, reason: "scope_not_allowed" };
  const c = (typeof raw.changes === "object" && raw.changes !== null ? raw.changes : {}) as Record<string, unknown>;
  const changes: Changes = {};
  if (c.title !== undefined) {
    const title = typeof c.title === "string" ? c.title.trim() : "";
    if (title.length === 0 || title.length > 200 || CONTROL.test(title)) return { ok: false, reason: "invalid_title" };
    changes.title = title;
  }
  if (c.location !== undefined) {
    const location = typeof c.location === "string" ? c.location.trim() : null;
    if (location === null || location.length > 200 || CONTROL.test(location)) return { ok: false, reason: "invalid_location" };
    changes.location = location;
  }
  if (c.allDay !== undefined && typeof c.allDay !== "boolean") return { ok: false, reason: "invalid_time" };
  const timed = c.startTime !== undefined || c.endTime !== undefined;
  if (c.date !== undefined || timed || c.allDay !== undefined) {
    if (!isRealDate(c.date)) return { ok: false, reason: "invalid_time" };
    if (c.allDay === true) {
      changes.allDay = true;
      changes.start = c.date;
    } else {
      if (typeof c.startTime !== "string" || !TIME.test(c.startTime) || typeof c.endTime !== "string" || !TIME.test(c.endTime)) return { ok: false, reason: "invalid_time" };
      if (c.endTime <= c.startTime) return { ok: false, reason: "end_before_start" };
      if (c.allDay === false) changes.allDay = false;
      changes.start = `${c.date}T${c.startTime}`;
      changes.end = `${c.date}T${c.endTime}`;
    }
  }
  if (c.people !== undefined) {
    const people = checkPeople(c.people);
    if (people === null) return { ok: false, reason: "unknown_person" };
    changes.people = people;
  }
  if (Object.keys(changes).length === 0) return { ok: false, reason: "nothing_changed" };
  return { ok: true, edit: { ref, ...(raw.scope !== undefined ? { scope: raw.scope as "one" | "all" } : {}), changes } };
}

export function checkRemove(input: unknown): { ok: true; remove: Remove } | Fail {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, reason: "stale" };
  const raw = input as Record<string, unknown>;
  const ref = checkRef(raw.ref);
  if (!ref) return { ok: false, reason: "stale" };
  if (raw.scope !== undefined && raw.scope !== "one" && raw.scope !== "future" && raw.scope !== "all") return { ok: false, reason: "scope_not_allowed" };
  return { ok: true, remove: { ref, ...(raw.scope !== undefined ? { scope: raw.scope as Remove["scope"] } : {}) } };
}

const text = (v: unknown, max: number): string | null => (typeof v === "string" ? v.slice(0, max) : null);
const names = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((p): p is string => typeof p === "string").slice(0, MAX_PEOPLE).map((p) => p.slice(0, MAX_NAME)) : [];

function shape(value: unknown): EventShape | null {
  if (typeof value !== "object" || value === null) return null;
  const o = value as Record<string, unknown>;
  const title = text(o.title, 200);
  const start = text(o.start, 40);
  const end = text(o.end, 40);
  if (title === null || start === null || end === null) return null;
  const profiles = names(o.profiles);
  return { title, start, end, allDay: o.allDay === true, location: text(o.location, 200), ...(profiles.length ? { profiles } : {}) };
}

/** What an edit will write, by field. People stay present when empty: an empty list means "nobody". */
function after(value: unknown): Partial<EventShape> {
  if (typeof value !== "object" || value === null) return {};
  const o = value as Record<string, unknown>;
  const out: Partial<EventShape> = {};
  if (typeof o.title === "string") out.title = o.title.slice(0, 200);
  if (typeof o.start === "string") out.start = o.start.slice(0, 40);
  if (typeof o.end === "string") out.end = o.end.slice(0, 40);
  if (typeof o.allDay === "boolean") out.allDay = o.allDay;
  if (typeof o.location === "string" || o.location === null) out.location = o.location === null ? null : (o.location as string).slice(0, 200);
  if (Array.isArray(o.profiles)) out.profiles = names(o.profiles);
  return out;
}

function item(value: unknown): ShownItem | null {
  const s = shape(value);
  if (!s) return null;
  const o = value as Record<string, unknown>;
  const repeat = o.recurring === true ? storedRepeat(o.repeat) : undefined;
  const base = { ...s, profiles: s.profiles ?? [], recurring: o.recurring === true, ...(repeat ? { repeat } : {}) };
  const ref = checkRef(o);
  // Without a Skylight ref (the Google backend) the display cannot change it.
  if (!ref) return { ...base, editable: false };
  return { ...ref, ...base, editable: o.editable === true };
}

const FROM_WORKER = new Map<string, EditReason>([
  ["invalid_title", "invalid_title"], ["invalid_location", "invalid_location"], ["invalid_time", "invalid_time"],
  ["end_before_start", "end_before_start"], ["unknown_person", "unknown_person"], ["unknown_profile", "unknown_person"], ["read_failed", "unavailable"], ["ambiguous_person", "ambiguous_person"],
  ["stale", "stale"], ["not_found", "not_found"], ["not_editable", "not_editable"], ["scope_required", "scope_required"],
  ["scope_not_allowed", "scope_not_allowed"], ["unsupported", "unsupported"], ["skylight_refused", "refused"],
  ["not_confirmed", "not_confirmed"], ["outcome_unknown", "outcome_unknown"], ["rate_limited", "rate_limited"],
  ["person_required", "not_allowed"], ["bad_origin", "not_allowed"], ["SKYLIGHT_SIGNED_OUT", "signed_out"],
  ["GOOGLE_SIGNED_OUT", "signed_out"], ["not_configured", "not_configured"],
]);

type Answer = { ok: true; data: Record<string, unknown> } | Fail;

export class WorkerEventEditor implements EventEditor {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: EventEditorOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  private headers(origin: string): Record<string, string> {
    return {
      Accept: "application/json",
      "Content-Type": "application/json",
      // The Worker refuses a write whose Origin is not its own; this call comes from our server, not a browser.
      Origin: origin,
      "CF-Access-Client-Id": this.opts.clientId,
      "CF-Access-Client-Secret": this.opts.clientSecret,
    };
  }

  /**
   * Never throws. A commit whose answer is lost, unreadable or carries a code we do not know may have
   * landed, so it is outcome_unknown, never "unavailable" (which says nothing changed). A preview writes
   * nothing, so the same failures there are "unavailable".
   */
  private async ask(path: string, body?: unknown): Promise<Answer> {
    const unsure: EditReason = body !== undefined && path.endsWith("/commit") ? "outcome_unknown" : "unavailable";
    try {
      const url = new URL(path, this.opts.baseUrl);
      const res = await this.fetchFn(url.toString(), {
        method: body === undefined ? "GET" : "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: this.headers(url.origin),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if ((res.status >= 300 && res.status < 400) || res.status === 401) return { ok: false, reason: "not_allowed" };
      const raw = await res.text();
      if (raw.length > 200_000) return { ok: false, reason: unsure };
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { ok: false, reason: unsure };
      }
      const b = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<string, unknown>;
      if (body === undefined) {
        if (res.ok && b.status === "ok") return { ok: true, data: b };
        return { ok: false, reason: b.status === "signed_out" ? "signed_out" : b.status === "not_configured" ? "not_configured" : "unavailable" };
      }
      if (res.ok && b.ok === true && typeof b.data === "object" && b.data !== null) return { ok: true, data: b.data as Record<string, unknown> };
      const error = (typeof b.error === "object" && b.error !== null ? b.error : {}) as Record<string, unknown>;
      return { ok: false, reason: FROM_WORKER.get(typeof error.code === "string" ? error.code : "") ?? unsure };
    } catch {
      return { ok: false, reason: unsure };
    }
  }

  private async changed(): Promise<void> {
    try {
      await this.opts.onChanged?.();
    } catch {
      // Reading the calendar again is a nicety; the change is already made.
    }
  }

  async day(date: string): Promise<DayResult> {
    if (typeof date !== "string" || !DATE.test(date)) return { ok: false, reason: "invalid_time" };
    const r = await this.ask(`/app/events?from=${date}&to=${date}`);
    if (!r.ok) return r;
    const items = Array.isArray(r.data.items) ? r.data.items.slice(0, 100).map(item).filter((i): i is ShownItem => i !== null) : [];
    return { ok: true, items };
  }

  async previewEdit(input: unknown): Promise<EditPreviewResult> {
    const c = checkEdit(input);
    if (!c.ok) return c;
    const r = await this.ask("/app/events/preview", { action: "update", ...c.edit });
    if (!r.ok) return r;
    const before = shape(r.data.event);
    if (!before) return { ok: false, reason: "unavailable" };
    const scope = r.data.scope === "one" || r.data.scope === "all" ? r.data.scope : null;
    return { ok: true, before, after: after(r.data.changes), scope, google: r.data.google === true };
  }

  async commitEdit(input: unknown): Promise<EditResult> {
    const c = checkEdit(input);
    if (!c.ok) return c;
    const r = await this.ask("/app/events/commit", { action: "update", ...c.edit });
    if (!r.ok) return r;
    const event = shape(r.data.event);
    // The Worker said ok but the answer is unreadable: the write may stand.
    if (!event) return { ok: false, reason: "outcome_unknown" };
    await this.changed();
    return { ok: true, event, confirmed: r.data.confirmed === true };
  }

  async previewRemove(input: unknown): Promise<RemovePreviewResult> {
    const c = checkRemove(input);
    if (!c.ok) return c;
    const r = await this.ask("/app/events/preview", { action: "delete", ...c.remove });
    if (!r.ok) return r;
    const before = shape(r.data.event);
    if (!before) return { ok: false, reason: "unavailable" };
    const scope = r.data.scope === "one" || r.data.scope === "future" || r.data.scope === "all" ? r.data.scope : null;
    return { ok: true, before, scope, google: r.data.google === true };
  }

  async commitRemove(input: unknown): Promise<RemoveResult> {
    const c = checkRemove(input);
    if (!c.ok) return c;
    const r = await this.ask("/app/events/commit", { action: "delete", ...c.remove });
    if (!r.ok) return r;
    if (r.data.deleted !== true) return { ok: false, reason: "outcome_unknown" };
    await this.changed();
    return { ok: true, deleted: true };
  }
}
