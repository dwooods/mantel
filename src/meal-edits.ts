/**
 * Adding, changing or deleting a meal from the wall display: the Pi's server reads one day's meals from
 * Mantel's Worker and passes an edit or a delete on, as a preview (changes nothing) or a commit,
 * with the display's Access service token. The same rules as events (edits.ts):
 * - Fixed https host and headers; redirects are never followed; the token is never returned,
 *   logged or put in a URL.
 * - What goes out is a closed set of checked fields; what comes back is reduced to a closed set,
 *   or one of a fixed list of reasons. Text the Worker or the library wrote is never passed on.
 * - A meal is named by the ref the day's read returned ({id, date, version}). The page holds it only
 *   while its sheet is open; ids change after edits, so nothing here stores one.
 * - A scope is whatever the person chose. Nothing here supplies one.
 * - Titles, instructions and notes are family text, length-capped here and escaped by the page.
 */

import { isRealDate } from "./dates.js";
import { readRepeat, type WeekRepeat } from "./week.js";

export interface MealRef {
  id: string;
  date: string;
  version: string;
}

/** One meal on one day, as the page shows it, with what an edit must name. */
export interface MealItem extends MealRef {
  title: string;
  category: string | null;
  recurring: boolean;
  detached: boolean;
  description: string | null;
  note: string | null;
  profiles: string[];
  /** Who gave it a thumb up or down on their phone (worker/meal-ratings.ts); missing when nobody has. */
  rating?: { up: string[]; down: string[] };
  /** The newest photo of the dish, added on a phone (worker/meal-photos.ts); missing when there is none. */
  photo?: string;
}

export interface MealShape {
  title: string;
  category: string | null;
  profiles: string[];
  recurring: boolean;
  detached: boolean;
}

export interface MealChanges {
  title?: string;
  category?: string;
  /** The instructions; "" clears them (David, 2026-12-24). */
  description?: string;
  people?: string[];
}

export type MealScope = "one" | "future" | "all";

const REASONS = [
  "invalid_title", "text_too_long", "invalid_date", "invalid_repeat", "duplicate", "unknown_category", "unknown_person", "ambiguous_person", "stale", "not_found", "scope_required",
  "scope_not_allowed", "unsupported", "nothing_changed", "refused", "not_confirmed", "outcome_unknown", "rate_limited",
  "not_allowed", "signed_out", "not_configured", "unavailable",
] as const;
export type MealReason = (typeof REASONS)[number];

type Fail = { ok: false; reason: MealReason };
/** What an edit will write, by name; a null description means the instructions are cleared. */
export interface MealAfter { title?: string; category?: string; description?: string | null; profiles?: string[] }
export type MealDayResult = { ok: true; items: MealItem[] } | Fail;
export type MealEditPreviewResult = { ok: true; before: MealShape; after: MealAfter; scope: MealScope | null } | Fail;
export type MealRemovePreviewResult = { ok: true; before: MealShape; scope: MealScope | null } | Fail;
export type MealEditResult = { ok: true; meal: MealShape } | Fail;
export type MealRemoveResult = { ok: true; deleted: true } | Fail;

/** A meal to add, as the page may send it. */
/**
 * A repeat from the wall: Skylight's own form. The end (David, 2026-11-24): daily and weekly need an
 * end date, at most a year after the first day; monthly may have one or none; yearly has none. No
 * "weekly" shorthand from the wall, and no count.
 */
export interface MealAddRepeat {
  every: "day" | "week" | "month" | "year";
  interval: number;
  weekdays?: ("SU" | "MO" | "TU" | "WE" | "TH" | "FR" | "SA")[];
  monthlyOn?: "date" | "weekday";
  until?: string;
}
export interface MealAdd {
  title: string;
  date: string;
  category: string;
  people?: string[];
  repeat?: MealAddRepeat;
}
/** The library's first dates (up to five) and the last, and its notices, as the Worker passed them on. */
export interface MealOccurrences { first: string[]; last: string }
export interface MealNotice { code: "skips_months"; months: number[] }
export interface MealAddShape {
  title: string;
  date: string;
  category: string;
  profiles: string[];
  repeat: WeekRepeat | null;
  occurrences: MealOccurrences | null;
  notices: MealNotice[];
}
export type MealAddPreviewResult = { ok: true; meal: MealAddShape } | Fail;

export interface MealEditor {
  day(date: string): Promise<MealDayResult>;
  previewEdit(input: unknown): Promise<MealEditPreviewResult>;
  commitEdit(input: unknown): Promise<MealEditResult>;
  previewRemove(input: unknown): Promise<MealRemovePreviewResult>;
  commitRemove(input: unknown): Promise<MealRemoveResult>;
  previewAdd(input: unknown): Promise<MealAddPreviewResult>;
  commitAdd(input: unknown): Promise<MealEditResult>;
  /** A photo of a dish, as `photo` names it; null when it can't be read. */
  photo?(name: string): Promise<Buffer | null>;
}

export interface MealEditorOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Called after a meal was changed or deleted, so the week can be read again at once. */
  /** Awaited before a commit replies, so the wall reads the week after it is current. Never fails a commit. */
  onChanged?: () => void | Promise<void>;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MEAL_ID = /^\d{1,20}$/;
const VERSION = /^[0-9a-f]{8,64}$/;
const PHOTO = /^[0-9a-f]{32}\.jpg$/;
/** The Worker keeps nothing larger (meal-photos.ts). */
const MAX_PHOTO = 1024 * 1024;
const CONTROL = /[\u0000-\u001f\u007f]/;
/** Instructions keep their line breaks and tabs; no other control character. */
const TEXT_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const MAX_PEOPLE = 10;
const MAX_NAME = 80;
const MAX_TEXT = 5000;
const SCOPES = new Set(["one", "future", "all"]);

function checkRef(value: unknown): MealRef | null {
  if (typeof value !== "object" || value === null) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.id !== "string" || !MEAL_ID.test(r.id)) return null;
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

/** The page's meal edit as the Worker's: the ref, the person's scope, and only the fields given. */
export function checkMealEdit(input: unknown): { ok: true; edit: { ref: MealRef; scope?: MealScope; changes: MealChanges } } | Fail {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, reason: "stale" };
  const raw = input as Record<string, unknown>;
  const ref = checkRef(raw.ref);
  if (!ref) return { ok: false, reason: "stale" };
  if (raw.scope !== undefined && !SCOPES.has(raw.scope as string)) return { ok: false, reason: "scope_not_allowed" };
  const c = (typeof raw.changes === "object" && raw.changes !== null ? raw.changes : {}) as Record<string, unknown>;
  const changes: MealChanges = {};
  if (c.title !== undefined) {
    const title = typeof c.title === "string" ? c.title.trim() : "";
    if (title.length === 0 || title.length > 200 || CONTROL.test(title)) return { ok: false, reason: "invalid_title" };
    changes.title = title;
  }
  if (c.category !== undefined) {
    const category = typeof c.category === "string" ? c.category.trim() : "";
    if (category.length === 0 || category.length > 60 || CONTROL.test(category)) return { ok: false, reason: "unknown_category" };
    changes.category = category;
  }
  if (c.description !== undefined) {
    if (typeof c.description !== "string" || TEXT_CONTROL.test(c.description)) return { ok: false, reason: "unsupported" };
    const description = c.description.trim();
    if (description.length > MAX_TEXT) return { ok: false, reason: "text_too_long" };
    changes.description = description;
  }
  if (c.people !== undefined) {
    const people = checkPeople(c.people);
    if (people === null) return { ok: false, reason: "unknown_person" };
    changes.people = people;
  }
  if (Object.keys(changes).length === 0) return { ok: false, reason: "nothing_changed" };
  return { ok: true, edit: { ref, ...(raw.scope !== undefined ? { scope: raw.scope as MealScope } : {}), changes } };
}

/** The page's meal to add, as the Worker's: a name, a day, a kind by name, people by name, a weekly repeat. Nothing else. */
export function checkMealAdd(input: unknown): { ok: true; add: MealAdd } | Fail {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, reason: "invalid_title" };
  const raw = input as Record<string, unknown>;
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (title.length === 0 || title.length > 200 || CONTROL.test(title)) return { ok: false, reason: "invalid_title" };
  if (!isRealDate(raw.date)) return { ok: false, reason: "invalid_date" };
  const category = typeof raw.category === "string" ? raw.category.trim() : "";
  if (category.length === 0 || category.length > 60 || CONTROL.test(category)) return { ok: false, reason: "unknown_category" };
  let repeat: MealAddRepeat | undefined;
  if (raw.repeat !== undefined) {
    const r = checkRepeat(raw.repeat, raw.date);
    if (!r) return { ok: false, reason: "invalid_repeat" };
    repeat = r;
  }
  const add: MealAdd = { title, date: raw.date, category };
  if (raw.people !== undefined) {
    const people = checkPeople(raw.people);
    if (people === null) return { ok: false, reason: "unknown_person" };
    add.people = people;
  }
  if (repeat) add.repeat = repeat;
  return { ok: true, add };
}

const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
const REPEAT_UNITS = new Set(["day", "week", "month", "year"]);

/** The last day a repeat may end: a year after the first day (David, 2026-11-21). */
function aYearAfter(date: string): string {
  const t = new Date(Date.UTC(Number(date.slice(0, 4)) + 1, Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))));
  return t.toISOString().slice(0, 10);
}

/** A closed check of the wall's repeat; null for anything else. The library checks the rest (weekdays include the first day, and so on). */
function checkRepeat(value: unknown, date: string): MealAddRepeat | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const every = o.every;
  if (typeof every !== "string" || !REPEAT_UNITS.has(every)) return null;
  const allowed = new Set(["every", "interval", "until", ...(every === "week" ? ["weekdays"] : []), ...(every === "month" ? ["monthlyOn"] : [])]);
  if (Object.keys(o).some((k) => !allowed.has(k))) return null;
  const interval = o.interval;
  if (typeof interval !== "number" || !Number.isInteger(interval) || interval < 1 || interval > 99) return null;
  const until = o.until;
  // Yearly takes no end; monthly may leave it out; daily and weekly must have one.
  if (every === "year" ? "until" in o : !("until" in o) && every !== "month") return null;
  const out: MealAddRepeat = { every: every as MealAddRepeat["every"], interval };
  if ("until" in o) {
    if (!isRealDate(until)) return null;
    if (until <= date || until > aYearAfter(date)) return null;
    out.until = until;
  }
  if (o.weekdays !== undefined) {
    const w = o.weekdays;
    if (!Array.isArray(w) || w.length === 0 || w.length > 7 || new Set(w).size !== w.length) return null;
    if (w.some((d) => !(WEEKDAY_CODES as readonly unknown[]).includes(d))) return null;
    out.weekdays = w as MealAddRepeat["weekdays"];
  }
  if (o.monthlyOn !== undefined) {
    if (o.monthlyOn !== "date" && o.monthlyOn !== "weekday") return null;
    out.monthlyOn = o.monthlyOn;
  }
  return out;
}

/** The library's dates as the Worker passed them on: up to five real first dates and a real last one, or null. */
function readOccurrences(value: unknown): MealOccurrences | null {
  if (typeof value !== "object" || value === null) return null;
  const o = value as Record<string, unknown>;
  const real = (d: unknown): d is string => typeof d === "string" && DATE.test(d);
  if (!Array.isArray(o.first) || !real(o.last)) return null;
  const first = o.first.slice(0, 5);
  if (first.length === 0 || !first.every(real)) return null;
  return { first, last: o.last };
}

/** Only notices the wall knows how to word; month numbers 1 to 12 only. */
function readNotices(value: unknown): MealNotice[] {
  if (!Array.isArray(value)) return [];
  const out: MealNotice[] = [];
  for (const n of value.slice(0, 4)) {
    if (typeof n !== "object" || n === null || (n as { code?: unknown }).code !== "skips_months") continue;
    const months = (n as { months?: unknown }).months;
    if (!Array.isArray(months)) continue;
    out.push({ code: "skips_months", months: months.filter((m): m is number => Number.isInteger(m) && m >= 1 && m <= 12).slice(0, 12) });
  }
  return out;
}

export function checkMealRemove(input: unknown): { ok: true; remove: { ref: MealRef; scope?: MealScope } } | Fail {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, reason: "stale" };
  const raw = input as Record<string, unknown>;
  const ref = checkRef(raw.ref);
  if (!ref) return { ok: false, reason: "stale" };
  if (raw.scope !== undefined && !SCOPES.has(raw.scope as string)) return { ok: false, reason: "scope_not_allowed" };
  return { ok: true, remove: { ref, ...(raw.scope !== undefined ? { scope: raw.scope as MealScope } : {}) } };
}

const text = (v: unknown, max: number): string | null => (typeof v === "string" ? v.slice(0, max) : null);
const names = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((p): p is string => typeof p === "string").slice(0, MAX_PEOPLE).map((p) => p.slice(0, MAX_NAME)) : [];
const scopeOf = (v: unknown): MealScope | null => (v === "one" || v === "future" || v === "all" ? v : null);

function shape(value: unknown): MealShape | null {
  if (typeof value !== "object" || value === null) return null;
  const o = value as Record<string, unknown>;
  const title = text(o.title, 200);
  if (title === null) return null;
  return { title, category: text(o.category, 60), profiles: names(o.profiles), recurring: o.recurring === true, detached: o.detached === true };
}

function item(value: unknown): MealItem | null {
  const s = shape(value);
  const ref = checkRef(value);
  if (!s || !ref) return null;
  const o = value as Record<string, unknown>;
  const r = (typeof o.rating === "object" && o.rating !== null ? o.rating : {}) as Record<string, unknown>;
  const rating = { up: names(r.up), down: names(r.down) };
  return { ...ref, ...s, description: text(o.description, MAX_TEXT), note: text(o.note, MAX_TEXT), ...(rating.up.length + rating.down.length ? { rating } : {}), ...(typeof o.photo === "string" && PHOTO.test(o.photo) ? { photo: o.photo } : {}) };
}

function after(value: unknown): MealAfter {
  if (typeof value !== "object" || value === null) return {};
  const o = value as Record<string, unknown>;
  const out: MealAfter = {};
  if (typeof o.title === "string") out.title = o.title.slice(0, 200);
  if (typeof o.category === "string") out.category = o.category.slice(0, 60);
  if (o.description === null || typeof o.description === "string") out.description = text(o.description, MAX_TEXT);
  if (Array.isArray(o.profiles)) out.profiles = names(o.profiles);
  return out;
}

const FROM_WORKER = new Map<string, MealReason>([
  ["invalid_title", "invalid_title"], ["unknown_meal_category", "unknown_category"], ["ambiguous_category", "unknown_category"],
  ["unknown_person", "unknown_person"], ["unknown_profile", "unknown_person"], ["read_failed", "unavailable"], ["ambiguous_person", "ambiguous_person"], ["stale", "stale"], ["not_found", "not_found"],
  ["scope_required", "scope_required"], ["scope_not_allowed", "scope_not_allowed"], ["unsupported", "unsupported"],
  ["skylight_refused", "refused"], ["not_confirmed", "not_confirmed"], ["outcome_unknown", "outcome_unknown"],
  ["rate_limited", "rate_limited"], ["duplicate", "duplicate"], ["invalid_repeat", "invalid_repeat"], ["invalid_time", "invalid_date"], ["bad_input", "unavailable"],
  ["person_required", "not_allowed"], ["bad_origin", "not_allowed"],
  ["SKYLIGHT_SIGNED_OUT", "signed_out"], ["not_configured", "not_configured"],
]);

type Answer = { ok: true; data: Record<string, unknown> } | Fail;

export class WorkerMealEditor implements MealEditor {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: MealEditorOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  /**
   * Never throws. A commit whose answer is lost, unreadable or carries a code we do not know may have
   * landed, so it is outcome_unknown, never "unavailable" (which says nothing changed). A preview writes
   * nothing, so the same failures there are "unavailable".
   */
  private async ask(path: string, body?: unknown): Promise<Answer> {
    const unsure: MealReason = body !== undefined && path.endsWith("/commit") ? "outcome_unknown" : "unavailable";
    try {
      const url = new URL(path, this.opts.baseUrl);
      const res = await this.fetchFn(url.toString(), {
        method: body === undefined ? "GET" : "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          // The Worker refuses a write whose Origin is not its own; this call comes from our server, not a browser.
          Origin: url.origin,
          "CF-Access-Client-Id": this.opts.clientId,
          "CF-Access-Client-Secret": this.opts.clientSecret,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if ((res.status >= 300 && res.status < 400) || res.status === 401) return { ok: false, reason: "not_allowed" };
      const raw = await res.text();
      if (raw.length > 400_000) return { ok: false, reason: unsure };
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
      // Reading the week again is a nicety; the change is already made.
    }
  }

  async day(date: string): Promise<MealDayResult> {
    if (typeof date !== "string" || !DATE.test(date)) return { ok: false, reason: "unavailable" };
    const r = await this.ask(`/app/meals?from=${date}&to=${date}`);
    if (!r.ok) return r;
    const items = Array.isArray(r.data.items) ? r.data.items.slice(0, 50).map(item).filter((i): i is MealItem => i !== null && i.date === date) : [];
    return { ok: true, items };
  }

  async photo(name: string): Promise<Buffer | null> {
    if (!PHOTO.test(name)) return null;
    try {
      const res = await this.fetchFn(new URL(`/app/meal-photo/${name}`, this.opts.baseUrl).toString(), {
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: "image/jpeg", "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret },
      });
      if (res.status !== 200 || Number(res.headers.get("Content-Length") ?? 0) > MAX_PHOTO) return null;
      const bytes = Buffer.from(await res.arrayBuffer());
      return bytes.length <= MAX_PHOTO && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? bytes : null;
    } catch {
      return null;
    }
  }

  async previewEdit(input: unknown): Promise<MealEditPreviewResult> {
    const c = checkMealEdit(input);
    if (!c.ok) return c;
    const r = await this.ask("/app/meals/preview", { action: "update", ...c.edit });
    if (!r.ok) return r;
    const before = shape(r.data.meal);
    if (!before) return { ok: false, reason: "unavailable" };
    const next = after(r.data.changes);
    // A Worker from before 2026-12-24 drops the instructions without a word: never offer to save what it would lose.
    if (c.edit.changes.description !== undefined && next.description === undefined) return { ok: false, reason: "unsupported" };
    return { ok: true, before, after: next, scope: scopeOf(r.data.scope) };
  }

  async commitEdit(input: unknown): Promise<MealEditResult> {
    const c = checkMealEdit(input);
    if (!c.ok) return c;
    const r = await this.ask("/app/meals/commit", { action: "update", ...c.edit });
    if (!r.ok) return r;
    const meal = shape(r.data.meal);
    // The Worker said ok but the answer is unreadable: the write may stand.
    if (!meal) return { ok: false, reason: "outcome_unknown" };
    await this.changed();
    return { ok: true, meal };
  }

  async previewRemove(input: unknown): Promise<MealRemovePreviewResult> {
    const c = checkMealRemove(input);
    if (!c.ok) return c;
    const r = await this.ask("/app/meals/preview", { action: "delete", ...c.remove });
    if (!r.ok) return r;
    const before = shape(r.data.meal);
    if (!before) return { ok: false, reason: "unavailable" };
    return { ok: true, before, scope: scopeOf(r.data.scope) };
  }

  async previewAdd(input: unknown): Promise<MealAddPreviewResult> {
    const c = checkMealAdd(input);
    if (!c.ok) return c;
    const r = await this.ask("/app/meals/preview", { action: "create", ...c.add });
    if (!r.ok) return r;
    const d = r.data;
    const title = text(d.title, 200);
    const date = typeof d.date === "string" && DATE.test(d.date) ? d.date : null;
    const category = text(d.category, 60);
    if (title === null || date === null || category === null) return { ok: false, reason: "unavailable" };
    const meal: MealAddShape = { title, date, category, profiles: names(d.profiles), repeat: null, occurrences: null, notices: [] };
    if (c.add.repeat) {
      // A repeat is shown whole or not at all: the rule as it will be stored and the library's dates.
      const repeat = readRepeat(d.repeat);
      const occurrences = readOccurrences(d.occurrences);
      if (!repeat || repeat.every === "other" || !occurrences) return { ok: false, reason: "unavailable" };
      meal.repeat = repeat;
      meal.occurrences = occurrences;
      meal.notices = readNotices(d.notices);
    }
    return { ok: true, meal };
  }

  async commitAdd(input: unknown): Promise<MealEditResult> {
    const c = checkMealAdd(input);
    if (!c.ok) return c;
    const r = await this.ask("/app/meals/commit", { action: "create", ...c.add });
    if (!r.ok) return r;
    const meal = shape(r.data.meal);
    // The Worker said ok but the answer is unreadable: the write may stand.
    if (!meal) return { ok: false, reason: "outcome_unknown" };
    await this.changed();
    return { ok: true, meal };
  }

  async commitRemove(input: unknown): Promise<MealRemoveResult> {
    const c = checkMealRemove(input);
    if (!c.ok) return c;
    const r = await this.ask("/app/meals/commit", { action: "delete", ...c.remove });
    if (!r.ok) return r;
    if (r.data.deleted !== true) return { ok: false, reason: "outcome_unknown" };
    await this.changed();
    return { ok: true, deleted: true };
  }
}
