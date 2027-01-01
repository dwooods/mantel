/**
 * SkylightSession: the one place Mantel holds a Skylight sign-in and talks to Skylight.
 *
 * Why the client lives here and not in the Worker: refresh tokens rotate on use, and the
 * refresh is a network call made by the library's client. The client shares one in-flight
 * refresh, but only within one client object. One object, one client, one refresher.
 *
 * Rules this class keeps:
 * - No fetch handler. It is reachable only by RPC from Mantel's own Worker.
 * - No method returns a credential, a pending sign-in value, or any part of either.
 * - Errors cross RPC as a name and a code. Library messages stay inside the object.
 *
 * Sign-in (beginLogin, completeLogin) uses the library's /setup entry. The pending login
 * and the credential are written to this object's storage by the library and never leave it.
 */
import { EMPTY_VOLUME, stepFrom, withAsk, withReport, type WallVolume } from "./wall-volume";
import type { StoredHealth } from "./wall-health";
import { traceOn } from "./trace-window";
import { DurableObject } from "cloudflare:workers";
import { createSkylight } from "@davidwoods/skylight-mcp";
import type {
  CreateEventInput, CreateMealInput, CreatePreview, MealOccurrences, MealRepeat, MealRepeatInput, RepeatNotice, DeleteEventInput, DeleteMealInput, DeletePreview, EventDto, MealCategoryDto, MealSittingDto, ProfileDto, Skylight, UpdateEventInput, UpdateMealInput, UpdateMealPreview, UpdatePreview,
} from "@davidwoods/skylight-mcp";
import { beginLogin, completeLogin } from "@davidwoods/skylight-mcp/setup";
import type { Env } from "./env";
import { isSignedOut } from "./errors";
import { covers } from "./event-row";
import { googleFor } from "./google";
import { addDays, parseDate } from "./google-events";
import { householdPeople, noSkylight } from "./household";
import { KeptAnswers } from "./kept-answers";
import { ownCalendar } from "./own-calendar";
import { copyInfo, copyRange, keepCopy, takeCopy } from "./meal-copy";
import { newMealId, ownMeals } from "./own-meals";
import { refused } from "./refusal";
import { credentialStore, pendingStore, type StoredCredential } from "./stores";

export interface SessionError {
  name: string;
  code: string;
  /** For invalid_feed_address only (skylight-mcp 1.33.0 addressReason): why, as a plain name. Never any part of the link. */
  reason?: string;
}
export type Result<T> = { ok: true; data: T } | { ok: false; error: SessionError };

export interface SessionStatus {
  signedIn: boolean;
  expired: boolean;
  /** Epoch milliseconds, or null when signed out. */
  expiresAt: number | null;
}

const FRAME_ID = /^\d+$/;
const SAFE_CODE = /^[A-Za-z_]{1,40}$/;
/** Skylight's id for a source calendar. */
const CALENDAR_ID = /^\d+$/;
/** At most this many event commits in WRITE_WINDOW_MS, counted in storage so a restart does not reset it. */
const WRITE_LIMIT = 20;
const WRITE_WINDOW_MS = 10 * 60 * 1000;
const WRITE_TIMES_KEY = "write-times";
const PLACES_COUNT_KEY = "places-searches";
const PLACES_NEAR_KEY = "places-near";
/** When the display last called the Worker (epoch ms). A time only: nothing about the request is kept. */
const WALL_SEEN_KEY = "wall-seen";
const WALL_HEALTH_KEY = "wall-health";
/** The wall's volume and a phone's newest ask for it (wall-volume.ts). */
const WALL_VOLUME_KEY = "wall-volume";
/**
 * One-use tickets for commit pages that run no script (calendar links, 2026-12-11). The preview page carries a
 * ticket; the first commit with it runs, a second one (a double tap, a slow page tapped again) waits for the first
 * and gets the same answer instead of writing again. Kept for ONCE_TTL_MS. A ticket holds the kind, the time and
 * the outcome only: never the link.
 */
const ONCE_PREFIX = "once:";
const ONCE_TTL_MS = 30 * 60_000;
const ONCE_TICKET = /^[0-9a-f]{32}$/;
const ONCE_KINDS = new Set(["feed-add", "feed-remove"]);
export type OnceKind = "feed-add" | "feed-remove";
/** A commit's result; repeat is true when this was a second commit with the same ticket and nothing was written for it. */
export type Once<T> = Result<T> & { repeat?: true };
interface OnceTicket {
  kind: OnceKind;
  at: number;
  result?: Result<unknown>;
}
const MAX_PEOPLE = 10;
/** The fields an edit may carry besides people. Notes and labels are not offered. */
const EDITABLE = new Set(["title", "start", "end", "allDay", "location"]);

/** An event someone wants added. Times are wall-clock in the household's zone: YYYY-MM-DDTHH:MM, or a date for all day. */
export interface EventWish {
  title: string;
  start: string;
  end?: string;
  allDay?: boolean;
  location?: string;
  /** People by the name Skylight shows for them. Ids are never accepted. */
  people?: string[];
  /**
   * Which calendar, by an opaque key from calendarChoices (never an id). Required: there is no
   * fallback to a default. A key that matches no writable calendar now is refused unknown_calendar.
   */
  calendar?: string;
  /**
   * A repeating series (library 1.32.0): every day, week, month or year, every N; weekly on a set of weekdays that
   * includes the start's; monthly on the date or the nth weekday; an end date. No count from Mantel (David, 2026-11-24).
   */
  repeat?: EventRepeatInput;
}

export type EventRepeatInput = NonNullable<CreateEventInput["repeat"]>;

/** A series as a preview shows it: the library's first dates (up to five), its last date, and what it skips. Never its words. */
export interface EventSeriesShown {
  first: string[];
  last: string | null;
  skipped: string[];
}

/** An event as Mantel's screens show it: what it is, never an id. */
export interface WrittenEvent {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  profiles: string[];
}

export interface EventPreview extends WrittenEvent {
  /** The calendar's label, never its id. */
  calendar: string;
  warnings: string[];
  /** For a repeating event: its dates as the library worked them out. Null for a one-off. */
  repeat: EventSeriesShown | null;
}

export interface EventOutcome {
  /** A create also names the calendar it went to. */
  event: WrittenEvent & { calendar?: string };
  confirmed: true;
}

/** The key of "No calendar": Skylight's own calendar, not synced to Google. Fixed text, not derived from an id. */
export const NO_CALENDAR_KEY = "skylight";
const NO_CALENDAR_LABEL = "No calendar";
/** What a preview calls it: the library says "Skylight". */
const NO_CALENDAR_PREVIEW = "No calendar (Skylight only)";
const DEFAULT_CALENDAR_KEY = "default-calendar";
const KEY_SECRET_KEY = "calendar-key-secret";
/**
 * The Skylight fallback (David, 2026-12-26: "build now, keep off"). While FALLBACK_KEY holds true, nothing here asks
 * Skylight: the calendar is Google's (own-calendar.ts) and meals are Mantel's own (own-meals.ts). A person turns it on
 * and off on the phone (fallback-setup.ts); it never turns itself on. The names and colours of people, and the kinds of
 * meal, are kept from the last good Skylight read, because in an outage there is nowhere else to get them.
 */
const FALLBACK_KEY = "skylight-fallback";
/** How often Skylight's meals are copied for the fallback, and how soon after a good read the first copy is made. */
const COPY_EVERY_MS = 60 * 60_000;
const COPY_SOON_MS = 60_000;
const PEOPLE_KEY = "known-people";
const KINDS_KEY = "known-meal-kinds";
const MEAL_KINDS: MealCategoryDto[] = ["Breakfast", "Lunch", "Dinner", "Snack"].map((name, i) => ({ id: String(i + 1), name }));

/** One place an event may be added. `key` is opaque: stable across reads, reveals nothing about the id. */
export interface CalendarChoice {
  key: string;
  label: string;
  kind: "google" | "skylight";
}

export interface CalendarChoices {
  choices: CalendarChoice[];
  /** The key of the default, when it is a calendar that can be written to now. */
  defaultKey: string | null;
  /** set: defaultKey is usable; unset: none chosen yet; missing: one was chosen and is gone or no longer writable. */
  defaultState: "set" | "unset" | "missing";
  /** True when two choices show the same label, so rows cannot be told apart by name. */
  sameLabels: boolean;
  /** Set only while the Skylight fallback is on: repeating events can't be added. */
  noRepeats?: true;
}

/** Which event an edit or delete means: what a read returned for it. Held only while a sheet is open. */
export interface EventRef {
  id: string;
  /** The date the event was read on, YYYY-MM-DD. */
  date: string;
  version: string;
}

/** The fields an edit may change. People by name; absent means unchanged, an empty list means nobody. */
export interface EventChange {
  title?: string;
  start?: string;
  end?: string;
  allDay?: boolean;
  /** An empty string clears it. */
  location?: string;
  people?: string[];
}

/** An edit: the event, which occurrences of a repeating event (chosen by the person, never guessed), and the changes. */
export interface EditWish extends EventRef {
  scope?: "one" | "all";
  changes: EventChange;
}

export interface RemoveWish extends EventRef {
  scope?: "one" | "future" | "all";
}

export interface EditPreview {
  /** The event as it is now. */
  event: WrittenEvent;
  /** What will be written; people by name. */
  changes: { title?: string; start?: string; end?: string; allDay?: boolean; location?: string | null; profiles?: string[] };
  scope: "one" | "all" | null;
  /** What the change reaches, in words. */
  effect: string;
  warnings: string[];
  google: boolean;
}

export interface RemovePreview {
  event: WrittenEvent;
  scope: "one" | "future" | "all" | null;
  effect: string;
  google: boolean;
}

/** Which meal an edit or delete means: what a read returned for it. Held only while a sheet is open. */
export interface MealRef {
  id: string;
  /** The date the meal was read on, YYYY-MM-DD. */
  date: string;
  version: string;
}

/** A meal someone wants added. Category and people by name; ids are never accepted. */
export interface MealWish {
  title: string;
  /** YYYY-MM-DD. */
  date: string;
  category: string;
  /** The meal's "Instructions or ingredients", often a recipe link. Plain text. */
  description?: string;
  people?: string[];
  /**
   * "weekly", or Skylight's full options (library 1.28.0): every N day, week, month or year; weekdays;
   * the day of the month or the nth weekday; an end date. Ends are dates only, as in Skylight's own
   * form; Mantel never works out dates itself (David, 2026-11-20).
   */
  repeat?: MealRepeatInput;
}

export interface MealAddPreview {
  title: string;
  date: string;
  category: string;
  profiles: string[];
  /** The rule as Skylight will store it, or null for a one-off. */
  repeat: MealRepeat | null;
  occurrences: MealOccurrences | null;
  notices: RepeatNotice[];
}

const REPEAT_KEYS = new Set(["every", "interval", "weekdays", "monthlyOn", "until"]);
const UNITS = new Set(["day", "week", "month", "year"]);
const WEEKDAY_CODES = new Set(["SU", "MO", "TU", "WE", "TH", "FR", "SA"]);

/**
 * The repeat to give the library, as asked. Anything Mantel cannot read is
 * invalid_repeat; the library checks the rule itself (weekdays must include the start day, and so on).
 */
function repeatArg(raw: unknown): { repeat?: MealRepeatInput } {
  if (raw === undefined) return {};
  if (raw === "weekly") return { repeat: "weekly" };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw refused("invalid_repeat");
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).some((k) => !REPEAT_KEYS.has(k)) || !UNITS.has(r.every as string)) throw refused("invalid_repeat");
  if (r.weekdays !== undefined && (!Array.isArray(r.weekdays) || r.weekdays.some((w) => !WEEKDAY_CODES.has(w as string)))) throw refused("invalid_repeat");
  return { repeat: r as unknown as MealRepeatInput };
}

const EVENT_REPEAT_KEYS = new Set(["every", "interval", "weekdays", "monthlyOn", "until"]);
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * An event's repeat as asked, checked for shape only; anything else is invalid_repeat. The library checks the
 * rule itself (an end for daily and weekly, the end after the start) and works out every date.
 */
function eventRepeatArg(raw: unknown): { repeat?: EventRepeatInput } {
  if (raw === undefined) return {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw refused("invalid_repeat");
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).some((k) => !EVENT_REPEAT_KEYS.has(k)) || !UNITS.has(r.every as string)) throw refused("invalid_repeat");
  if (r.interval !== undefined && (typeof r.interval !== "number" || !Number.isInteger(r.interval) || r.interval < 1 || r.interval > 99)) throw refused("invalid_repeat");
  if (r.monthlyOn !== undefined && (r.every !== "month" || (r.monthlyOn !== "date" && r.monthlyOn !== "weekday"))) throw refused("invalid_repeat");
  // Weekly only, as day codes; the library checks the order, repeats and that the start's day is one of them (1.32.0).
  if (r.weekdays !== undefined && (r.every !== "week" || !Array.isArray(r.weekdays) || r.weekdays.length > 7 || r.weekdays.some((w) => !WEEKDAY_CODES.has(w as string)))) throw refused("invalid_repeat");
  if (r.until !== undefined && (typeof r.until !== "string" || !YMD.test(r.until))) throw refused("invalid_repeat");
  return { repeat: r as unknown as EventRepeatInput };
}

/** The library's series dates, as a screen may see them: dates only, a few, never the rule's words. */
function seriesShown(p: CreatePreview): EventSeriesShown | null {
  const r = p.repeat;
  if (!r) return null;
  const date = (d: unknown): d is string => typeof d === "string" && YMD.test(d);
  return {
    first: (Array.isArray(r.first) ? r.first : []).filter(date).slice(0, 5),
    last: date(r.last) ? r.last : null,
    skipped: (Array.isArray(r.skipped) ? r.skipped : []).filter((x): x is string => typeof x === "string" && /^\d{4}(-\d{2})?$/.test(x)).slice(0, 12),
  };
}

/** The fields a meal add may carry. Instructions and the note are not offered from Mantel's screens. */
const MEAL_ADD_KEYS = new Set(["title", "date", "category", "description", "people", "repeat"]);

/** What a meal edit from Mantel's screens may change. Category and people by name; absent means unchanged. */
export interface MealChange {
  title?: string;
  /** A meal category's name as Skylight shows it ("Dinner"). Ids are never accepted. */
  category?: string;
  /** The instructions; "" clears them. */
  description?: string;
  /** YYYY-MM-DD. Moves a one-off meal to another day; the library refuses it for a repeating one. */
  date?: string;
  /** People by name; an empty list means nobody. */
  people?: string[];
}

/** A repeating meal needs a scope the person chose; a one-off or detached meal takes none. */
export interface MealEditWish extends MealRef {
  scope?: "one" | "future" | "all";
  changes: MealChange;
}

export interface MealRemoveWish extends MealRef {
  scope?: "one" | "future" | "all";
}

/** A meal as Mantel's screens show it: no id, no version, no profile or category ids. */
export interface ShownMeal {
  title: string;
  category: string | null;
  recurring: boolean;
  detached: boolean;
  description: string | null;
  note: string | null;
  profiles: string[];
}

export interface MealEditPreview {
  meal: ShownMeal;
  /** What will be written, by name. */
  changes: { title?: string; category?: string; description?: string | null; date?: string; profiles?: string[] };
  scope: "one" | "future" | "all" | null;
}

export interface MealRemovePreview {
  meal: ShownMeal;
  scope: "one" | "future" | "all" | null;
}

/** The fields a meal edit may carry. The kitchen screen's JSON route (meals.ts) passes on all but the day. */
const MEAL_EDITABLE = new Set(["title", "category", "description", "date", "people"]);

function shownMeal(m: MealSittingDto): ShownMeal {
  return { title: m.title ?? "", category: m.category, recurring: m.recurring, detached: m.detached, description: m.description, note: m.note, profiles: m.profiles };
}

/**
 * A read Mantel makes before a write (its duplicate check). If it fails, nothing was sent, so the
 * answer is read_failed, like the library's own read; never outcome_unknown. A signed-out error
 * stays as it is so the wall shows signed out.
 */
async function readBeforeWrite<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (isSignedOut(safeError(error))) throw error;
    throw refused("read_failed");
  }
}

/** The name a preview shows for the calendar: the library's label, or ours for Skylight's own. */
function calendarShown(args: CreateEventInput, preview: CreatePreview): string {
  return args.calendar === "skylight" ? NO_CALENDAR_PREVIEW : preview.calendar.label;
}

/** What a screen may see of a preview: no calendar id, no profile ids. */
function shape(p: CreatePreview): WrittenEvent {
  return { title: p.title, start: p.start, end: p.end, allDay: p.allDay, location: p.location, profiles: p.profiles };
}

/** An event as read, shaped for a screen: no id, no version. */
function shown(e: EventDto): WrittenEvent {
  return { title: e.title, start: e.start ?? "", end: e.end ?? "", allDay: e.allDay, location: e.location, profiles: e.profiles };
}

/** The same event, for comparing two events as "the same title at the same time". */
function sameKey(e: { title: string; allDay: boolean; start: string }): string {
  const title = e.title.trim().toLowerCase();
  return e.allDay ? `${title}|day|${e.start.slice(0, 10)}` : `${title}|at|${Date.parse(e.start)}`;
}

/** A calendar added from a link, as a screen may see it: no address, scheme and host only. */
export interface FeedShown {
  id: string;
  name: string;
  host: string;
  people: string[];
}
/** A row of the calendar list: a link calendar (its host and people), or an account calendar (name only). */
export interface ListedCalendar extends FeedShown {
  kind: "link" | "account";
}
export interface AddFeedShown {
  host: string;
  people: string[];
  alreadySynced: boolean;
  /** The calendar already there when alreadySynced (its own stored host, which can differ in scheme). */
  existing: FeedShown | null;
}
export interface AddFeedOutcome {
  status: "added" | "already_synced" | "people_not_linked";
  id: string | null;
  name: string | null;
  host: string;
  people: string[];
}
const FEED_ID = /^\d{1,20}$/;
const MAX_FEED_LINK = 2048;
const MAX_FEED_PEOPLE = 10;
function feedAddress(address: unknown): string {
  if (typeof address !== "string" || address.length > MAX_FEED_LINK) throw refused("invalid_feed_address");
  return address;
}
function feedId(id: unknown): string {
  if (typeof id !== "string" || !FEED_ID.test(id)) throw refused("bad_input");
  return id;
}
/** People by name. On add, none is allowed (the calendar shows under its own name); on a change, at least one. */
function feedPeople(people: unknown, mayBeEmpty: boolean): { people?: string[] } {
  if (people === undefined && mayBeEmpty) return {};
  if (!Array.isArray(people) || people.length > MAX_FEED_PEOPLE || !people.every((p) => typeof p === "string" && p.trim() !== "" && p.length <= 100)) throw refused("bad_input");
  if (people.length === 0) {
    if (!mayBeEmpty) throw refused("bad_input");
    return {};
  }
  return { people: people as string[] };
}
function shownFeed(f: { id: string; name: string; host: string; people: string[] }): FeedShown {
  return { id: f.id, name: f.name, host: f.host, people: f.people };
}

function safeError(error: unknown): SessionError {
  const e = error as { name?: unknown; code?: unknown };
  const name = typeof e?.name === "string" && SAFE_CODE.test(e.name) ? e.name : "Error";
  const code = typeof e?.code === "string" && SAFE_CODE.test(e.code) ? e.code : "ERROR";
  // The library names why a link was refused before anything was sent (1.33.0). Kept only for that code and only
  // as a plain name; the library's message is still dropped, as for every error.
  const reason = (e as { addressReason?: unknown }).addressReason;
  if (code === "invalid_feed_address" && typeof reason === "string" && SAFE_CODE.test(reason)) return { name, code, reason };
  return { name, code };
}

/**
 * The write trace (2026-11-24, for live tests): while LOG_WRITE_RESULTS holds an end time still ahead (see
 * trace-window.ts), each event write call to the library logs one line with what was sent and what came back
 * (or the error code), so a live test has the raw returns (`npx wrangler tail`). Off by default; it switches
 * itself off at the end time. Calendar ids and
 * address-shaped strings are replaced; nothing here can hold a token (the library's returns carry none).
 */
const TRACE_MAX = 6000;
const ADDRESS = /^[^\s@]+@[^\s@]+$/;
function traced(value: unknown, key = ""): unknown {
  if (key === "calendar" && typeof value === "string") return value === "skylight" ? value : "<calendar id>";
  if (typeof value === "string") return ADDRESS.test(value) ? "<address>" : value;
  if (Array.isArray(value)) return value.map((v) => traced(v));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = key === "calendar" && k === "id" ? "<calendar id>" : traced(v, k);
    return out;
  }
  return value;
}
export function traceLine(op: string, args: unknown, outcome: { result: unknown } | { error: string }): string {
  const line = JSON.stringify({ mantel: "write-trace", op, args: traced(args), ...("result" in outcome ? { result: traced(outcome.result) } : outcome) });
  return line.length > TRACE_MAX ? `${line.slice(0, TRACE_MAX)}...(cut)` : line;
}

/** The household's session object, keyed by frame id, or by "none" with no Skylight. Null when the Worker is not configured. */
export function sessionFor(env: Env): DurableObjectStub<SkylightSession> | null {
  const frameId = env.SKYLIGHT_FRAME_ID;
  if (typeof frameId !== "string" || !(FRAME_ID.test(frameId) || noSkylight(env))) return null;
  return env.SESSION.get(env.SESSION.idFromName(frameId));
}

function todayFor(timezone: string | undefined): string | null {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone ?? "", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return null;
  }
}

export class SkylightSession extends DurableObject<Env> {
  #client: Skylight | null = null;
  /** What answers in Skylight's place while the fallback is on. */
  #own: Skylight | null = null;
  /** Commits wait for the one before, so each one's duplicate check sees the last one's event. */
  #writes: Promise<unknown> = Promise.resolve();
  /** Commits running under a one-use ticket, so a second commit with the same ticket waits for the first. */
  #running = new Map<string, Promise<Result<unknown>>>();
  /** What Home, Calendar and Meals were last told, for up to keepMs (kept-answers.ts). Every change clears it. */
  protected kept = new KeptAnswers();
  protected keepMs = 60 * 1000;

  /** Runs one library write call, and logs it when the write trace is on (see traceLine). */
  async #trace<T>(op: string, args: unknown, run: () => Promise<T>): Promise<T> {
    if (!traceOn(this.env.LOG_WRITE_RESULTS, Date.now())) return run();
    try {
      const result = await run();
      console.log(traceLine(op, args, { result }));
      return result;
    } catch (error) {
      console.log(traceLine(op, args, { error: safeError(error).code }));
      throw error;
    }
  }

  #skylight(): Skylight {
    if (this.fallback()) return this.#ownSkylight();
    if (!this.#client) {
      this.#client = createSkylight({
        frameId: this.env.SKYLIGHT_FRAME_ID ?? "",
        timezone: this.env.SKYLIGHT_TIMEZONE ?? "",
        credential: credentialStore(this.ctx.storage),
        // Calendars are named as Skylight names them, an address included (David, 2026-11-24: "just do what
        // Skylight does"). Only sources() and the create preview's label; event and profile labels stay masked.
        labels: "as-is",
      });
    }
    return this.#client;
  }

  #ownSkylight(): Skylight {
    if (!this.#own) {
      const google = googleFor(this.env);
      if (!google) throw refused("not_configured");
      const kv = this.ctx.storage.kv;
      const people = noSkylight(this.env) ? () => householdPeople(this.env.HOUSEHOLD_PEOPLE) : () => kv.get<ProfileDto[]>(PEOPLE_KEY) ?? [];
      const categories = () => kv.get<MealCategoryDto[]>(KINDS_KEY) ?? MEAL_KINDS;
      const none = async () => [];
      this.#own = {
        calendar: ownCalendar(google, people, this.env.SKYLIGHT_TIMEZONE ?? ""),
        profiles: { list: async () => people() },
        meals: ownMeals({ kv, people, categories }),
        labels: { list: none },
        chores: { list: none },
        lists: { list: none, items: none },
      };
    }
    return this.#own;
  }

  /** Whether Mantel is running without Skylight: the switch is on, or the household has none. */
  fallback(): boolean {
    return noSkylight(this.env) || this.ctx.storage.kv.get<boolean>(FALLBACK_KEY) === true;
  }

  /** Turns the fallback on or off. Waits for a write that is running, so no write starts in one place and ends in the other. */
  setFallback(on: boolean): Promise<void> {
    const flip = this.#writes.then(() => {
      const { kv } = this.ctx.storage;
      if (on !== true) {
        kv.delete(FALLBACK_KEY);
        return this.#scheduleCopy();
      }
      if (this.fallback()) return;
      kv.put(FALLBACK_KEY, true);
      try {
        this.ctx.storage.transactionSync(() => takeCopy(kv, () => newMealId(kv)));
      } catch {
        // The copy is a help, not a condition: the calendar must still come back when meals can't.
        console.error(JSON.stringify({ mantel: "meal-copy", outcome: "not_taken" }));
      }
    }).finally(() => this.kept.clear());
    this.#writes = flip.catch(() => undefined);
    return flip;
  }

  /** When Skylight's meals were last copied for the fallback. */
  mealCopy(): { at: number; meals: number } | null {
    return copyInfo(this.ctx.storage.kv);
  }

  /** Copies wait for an alarm, never for a screen. Only a household whose switch could be used has them made. */
  async #scheduleCopy(): Promise<void> {
    if (this.env.WRITE_BACKEND !== "skylight" || !googleFor(this.env)) return;
    try {
      if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + COPY_SOON_MS);
    } catch {
      // A read must not fail because the copy could not be planned; the next read plans it.
    }
  }

  /** The hourly copy of Skylight's meals (meal-copy.ts). This object's alarm is only for that. */
  override async alarm(): Promise<void> {
    // While the fallback is on there is nothing to copy. The next good read after it plans the next copy.
    if (this.fallback()) return;
    try {
      const today = todayFor(this.env.SKYLIGHT_TIMEZONE);
      if (today) {
        const range = copyRange(today);
        const read = await this.#read((s) => s.meals.sittings(range));
        if (read.ok && !this.fallback()) keepCopy(this.ctx.storage.kv, read.data, range, Date.now());
      }
    } catch {
      console.error(JSON.stringify({ mantel: "meal-copy", outcome: "not_kept" }));
    }
    await this.ctx.storage.setAlarm(Date.now() + COPY_EVERY_MS);
  }

  /** Keeps a good read for the fallback, written only when it changed. */
  #remember<T>(key: string, result: Result<T[]>): Result<T[]> {
    if (result.ok && result.data.length > 0 && JSON.stringify(this.ctx.storage.kv.get(key)) !== JSON.stringify(result.data)) this.ctx.storage.kv.put(key, result.data);
    return result;
  }

  async #read<T>(fn: (skylight: Skylight) => Promise<T>): Promise<Result<T>> {
    try {
      return { ok: true, data: await fn(this.#skylight()) };
    } catch (error) {
      const safe = safeError(error);
      // The client caches what it read from storage, including "nothing stored".
      // After any signed-out error, start clean so a later sign-in is picked up.
      if (isSignedOut(safe)) {
        this.#client = null;
        this.kept.clear();
      }
      return { ok: false, error: safe };
    }
  }

  async profiles() {
    return this.#remember(PEOPLE_KEY, await this.#read((s) => s.profiles.list()));
  }
  labels() {
    return this.#read((s) => s.labels.list());
  }
  sources() {
    return this.#read((s) => s.calendar.sources());
  }
  /**
   * The events in these days. Skylight is asked from the day before: it takes the last day of an all-day series as over
   * and leaves it out when asked from that day on (New Year's Day 2027 was missing all that day). What had ended by then
   * is dropped again here, so every screen gets only the days it asked for.
   */
  events(range: { from: string; to: string }) {
    const tz = this.env.SKYLIGHT_TIMEZONE;
    // Anything odd goes to the library as it came, which refuses it.
    if (!tz || parseDate(range?.from) === null || !(range.to >= range.from)) return this.#read((s) => s.calendar.events(range));
    return this.#read(async (s) => (await s.calendar.events({ from: addDays(range.from, -1), to: range.to })).filter((e) => (covers(e, tz)?.to ?? range.from) >= range.from));
  }
  chores(options: { date: string; profile?: string }) {
    return this.#read((s) => s.chores.list(options));
  }
  async mealSittings(range: { from: string; to: string }) {
    const read = await this.#read((s) => s.meals.sittings(range));
    if (read.ok && !this.fallback()) await this.#scheduleCopy();
    return read;
  }
  /** events(), for drawing a page of the phone app and nothing else: up to a minute old. */
  pageEvents(range: { from: string; to: string }) {
    return this.#forPage(`events ${range.from} ${range.to}`, () => this.events(range));
  }
  /** mealSittings(), for drawing a page of the phone app and nothing else: up to a minute old. */
  pageMeals(range: { from: string; to: string }) {
    return this.#forPage(`meals ${range.from} ${range.to}`, () => this.mealSittings(range));
  }
  /** Keeps an answer only where every change goes through this object; with changes going to Google it would not hear of them. */
  #forPage<T extends { ok: boolean }>(key: string, live: () => Promise<T>): Promise<T> {
    return this.env.WRITE_BACKEND === "skylight" || noSkylight(this.env) ? this.kept.read(key, this.keepMs, live) : live();
  }
  recipes() {
    return this.#read((s) => s.meals.recipes());
  }
  async mealCategories() {
    return this.#remember(KINDS_KEY, await this.#read((s) => s.meals.categories()));
  }
  lists() {
    return this.#read((s) => s.lists.list());
  }
  listItems(listId: string) {
    return this.#read((s) => s.lists.items(listId));
  }

  // ----- event writes: preview, then commit, same arguments -----

  /** Names to profile ids. An unknown name, a name two people share, or anything but text is refused. */
  async #peopleIds(skylight: Skylight, people: unknown): Promise<string[]> {
    return (await this.#people(skylight, people)).ids;
  }

  /** The same, with the names Skylight shows, for a preview. */
  async #people(skylight: Skylight, people: unknown): Promise<{ ids: string[]; names: string[] }> {
    if (people === undefined) return { ids: [], names: [] };
    if (!Array.isArray(people) || people.length > MAX_PEOPLE || !people.every((p) => typeof p === "string")) throw refused("bad_input");
    const wanted = [...new Set((people as string[]).map((p) => p.trim().toLowerCase()))];
    if (wanted.length === 0) return { ids: [], names: [] };
    const profiles = await skylight.profiles.list();
    const found = wanted.map((name) => {
      const matches = profiles.filter((p) => p.label.trim().toLowerCase() === name);
      if (matches.length === 0) throw refused("unknown_person");
      if (matches.length > 1) throw refused("ambiguous_person");
      return matches[0]!;
    });
    return { ids: found.map((p) => p.id), names: found.map((p) => p.label) };
  }

  /**
   * The one check behind previewCreateEvent and createEvent: the calendar is configured, the
   * people are known, the library accepts the event, and the calendar has no event with the same
   * title and start. The library does not de-duplicate; this does.
   */
  async #planCreate(skylight: Skylight, wish: EventWish): Promise<{ args: CreateEventInput; preview: CreatePreview }> {
    if (typeof wish !== "object" || wish === null) throw refused("bad_input");
    // The calendar is chosen per event, by key, and resolved here against a fresh read of Skylight:
    // a key that matches no writable calendar now (removed, forged, missing) is refused, never re-mapped.
    const calendar = await this.#resolve(skylight, wish.calendar);
    const text = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
    if (text(wish.title) === undefined || text(wish.start) === undefined) throw refused("bad_input");
    if (wish.end !== undefined && text(wish.end) === undefined) throw refused("bad_input");
    if (wish.location !== undefined && text(wish.location) === undefined) throw refused("bad_input");
    if (wish.allDay !== undefined && typeof wish.allDay !== "boolean") throw refused("bad_input");
    const profileIds = await this.#peopleIds(skylight, wish.people);
    const rep = eventRepeatArg(wish.repeat);
    const args: CreateEventInput = {
      title: wish.title,
      start: wish.start,
      ...(wish.end !== undefined ? { end: wish.end } : {}),
      ...(wish.allDay !== undefined ? { allDay: wish.allDay } : {}),
      ...(wish.location !== undefined ? { location: wish.location } : {}),
      ...(profileIds.length ? { profileIds } : {}),
      calendar,
      ...(rep.repeat !== undefined ? { repeat: rep.repeat } : {}),
    };
    const preview = await this.#trace("previewCreate", args, () => skylight.calendar.previewCreate(args));
    const day = preview.start.slice(0, 10);
    const wanted = sameKey(preview);
    // From the day before: asked from that very day, Skylight leaves out the last day of an all-day series (see events()).
    // sameKey holds the date, so the same title on the day before is not a duplicate.
    const existing = await readBeforeWrite(() => skylight.calendar.events({ from: addDays(day, -1), to: day }));
    if (existing.some((e) => e.start !== null && sameKey({ title: e.title, allDay: e.allDay, start: e.start }) === wanted)) throw refused("duplicate");
    return { args, preview };
  }

  /** The calendars an event may go to, with their ids, read fresh. Ids never leave this class. */
  async #writable(skylight: Skylight): Promise<{ id: string | null; key: string; label: string; kind: "google" | "skylight" }[]> {
    const sources = await skylight.calendar.sources();
    const rows: { id: string | null; key: string; label: string; kind: "google" | "skylight" }[] = [];
    for (const s of sources) if (s.writable) rows.push({ id: s.id, key: await this.#keyFor(s.id), label: s.label, kind: "google" });
    // "No calendar" is Skylight's own, so there is none without Skylight.
    if (skylight !== this.#own) rows.push({ id: null, key: NO_CALENDAR_KEY, label: NO_CALENDAR_LABEL, kind: "skylight" });
    return rows;
  }

  /** An id's key: an HMAC with a secret that never leaves this object, so it is stable and reveals nothing. */
  async #keyFor(id: string): Promise<string> {
    let secret = this.ctx.storage.kv.get<string>(KEY_SECRET_KEY);
    if (typeof secret !== "string" || secret.length < 32) {
      secret = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
      this.ctx.storage.kv.put(KEY_SECRET_KEY, secret);
    }
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(id)));
    return [...mac.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  /** A key to what the library takes: "skylight" or a writable id. Anything else is refused. */
  async #resolve(skylight: Skylight, key: unknown): Promise<string> {
    // No key at all is its own refusal: an empty choice can never write.
    if (key === undefined || key === "") throw refused("calendar_required");
    if (typeof key !== "string") throw refused("unknown_calendar");
    const rows = await readBeforeWrite(() => this.#writable(skylight));
    const row = rows.find((r) => r.key === key);
    if (!row) throw refused("unknown_calendar");
    return row.id ?? "skylight";
  }

  /**
   * The choices for an add form, and which one is the default. Read fresh every time, so a new
   * synced calendar appears by itself and a removed one is gone. On the first read with no stored
   * default, the old SKYLIGHT_WRITE_CALENDAR setting is adopted once if it is still writable.
   */
  calendarChoices(): Promise<Result<CalendarChoices>> {
    return this.#read(async (s) => {
      const rows = await this.#writable(s);
      // One calendar, so it is the default. The saved one is Skylight's: left as it is for when Skylight is back.
      if (s === this.#own) return { choices: rows.map(({ key, label, kind }) => ({ key, label, kind })), defaultKey: rows[0]!.key, defaultState: "set", sameLabels: false, noRepeats: true };
      let stored = this.ctx.storage.kv.get<string>(DEFAULT_CALENDAR_KEY);
      if (stored === undefined) {
        const configured = this.env.SKYLIGHT_WRITE_CALENDAR;
        if (typeof configured === "string" && CALENDAR_ID.test(configured) && rows.some((r) => r.id === configured)) {
          this.ctx.storage.kv.put(DEFAULT_CALENDAR_KEY, configured);
          stored = configured;
        }
      }
      const found = stored === undefined ? undefined : rows.find((r) => (stored === NO_CALENDAR_KEY ? r.id === null : r.id === stored));
      const labels = rows.map((r) => r.label.trim().toLowerCase());
      return {
        choices: rows.map(({ key, label, kind }) => ({ key, label, kind })),
        defaultKey: found ? found.key : null,
        defaultState: stored === undefined ? "unset" : found ? "set" : "missing",
        sameLabels: new Set(labels).size !== labels.length,
      };
    });
  }

  /** Stores the default, chosen by key from the setup page. A key matching no writable calendar now is refused. */
  setDefaultCalendar(key: string): Promise<Result<{ saved: true }>> {
    return this.#read(async (s) => {
      if (s === this.#own) throw refused("skylight_off");
      const id = await this.#resolve(s, key);
      this.ctx.storage.kv.put(DEFAULT_CALENDAR_KEY, id);
      return { saved: true as const };
    });
  }

  /**
   * Counts one address search against the day's limit (David, 2026-11-28), or says no. `day` is the
   * household's date; a new day starts the count again. Nothing about the search itself is stored.
   */
  /**
   * Where address searches lean (Home on the wall, 2026-11-28): the wall sends its town with each search and
   * it is kept here, so searches from the phone page lean the same way. Given a valid point it is stored;
   * either way the stored point (or null) comes back. Two decimals only (about 1 km).
   */
  placesNear(near: { lat: number; lon: number } | null): { lat: number; lon: number } | null {
    const ok = (p: unknown): p is { lat: number; lon: number } => {
      if (typeof p !== "object" || p === null) return false;
      const { lat, lon } = p as { lat?: unknown; lon?: unknown };
      return typeof lat === "number" && typeof lon === "number" && Number.isFinite(lat) && Number.isFinite(lon) &&
        Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && Math.round(lat * 100) / 100 === lat && Math.round(lon * 100) / 100 === lon;
    };
    if (ok(near)) {
      const stored = this.ctx.storage.kv.get<{ lat: number; lon: number }>(PLACES_NEAR_KEY);
      if (!stored || stored.lat !== near.lat || stored.lon !== near.lon) this.ctx.storage.kv.put(PLACES_NEAR_KEY, { lat: near.lat, lon: near.lon });
      return { lat: near.lat, lon: near.lon };
    }
    const stored = this.ctx.storage.kv.get<unknown>(PLACES_NEAR_KEY);
    return ok(stored) ? { lat: stored.lat, lon: stored.lon } : null;
  }

  spendPlacesSearch(day: string, limit: number): boolean {
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isInteger(limit) || limit < 0) return false;
    const stored = this.ctx.storage.kv.get<{ day: string; count: number }>(PLACES_COUNT_KEY);
    const count = stored && stored.day === day && Number.isInteger(stored.count) ? stored.count : 0;
    if (count >= limit) return false;
    this.ctx.storage.kv.put(PLACES_COUNT_KEY, { day, count: count + 1 });
    return true;
  }

  /** Counts one commit against the limit, or refuses it. Called after the checks pass, just before the write. */
  #spend(): void {
    const now = Date.now();
    const recent = (this.ctx.storage.kv.get<number[]>(WRITE_TIMES_KEY) ?? []).filter((t) => typeof t === "number" && t > now - WRITE_WINDOW_MS && t <= now);
    if (recent.length >= WRITE_LIMIT) throw refused("rate_limited");
    recent.push(now);
    this.ctx.storage.kv.put(WRITE_TIMES_KEY, recent);
  }

  /** Changes nothing. Returns what createEvent would write, or why it would be refused. */
  previewCreateEvent(wish: EventWish): Promise<Result<EventPreview>> {
    return this.#read(async (s) => {
      const { args, preview } = await this.#planCreate(s, wish);
      return { ...shape(preview), calendar: calendarShown(args, preview), warnings: preview.warnings, repeat: seriesShown(preview) };
    });
  }

  /**
   * Runs every check again, writes one event to the configured calendar, and reads it back. The
   * library resolves only when the read-back shows the event as asked; otherwise it throws
   * not_confirmed or outcome_unknown, and the caller must look at the calendar before trying again.
   */
  createEvent(wish: EventWish): Promise<Result<EventOutcome>> {
    return this.#commit(async (s) => {
      const { args, preview } = await this.#planCreate(s, wish);
      this.#spend();
      await this.#trace("create", args, () => s.calendar.create(args));
      return { event: { ...shape(preview), calendar: calendarShown(args, preview) }, confirmed: true as const };
    });
  }

  /** Every commit waits for the one before, so each one's checks see the last one's effect. */
  #commit<T>(run: (skylight: Skylight) => Promise<T>): Promise<Result<T>> {
    const commit = this.#writes.then(async () => {
      const result = await this.#read(run);
      // Whatever the outcome. After one with no clear answer the change may still land, so pages read live for a while.
      const unsure = !result.ok && (result.error.code === "outcome_unknown" || result.error.code === "not_confirmed");
      this.kept.clear(unsure ? this.keepMs : 0);
      return result;
    });
    this.#writes = commit.then(
      () => undefined,
      () => undefined,
    );
    return commit;
  }

  // ----- edit and delete: the same two steps, on an event a read returned -----

  /** The one check behind previewUpdateEvent and updateEvent. The library re-reads the event and refuses a stale or unchangeable one. */
  async #planUpdate(skylight: Skylight, wish: EditWish): Promise<{ args: UpdateEventInput; names: string[] | undefined; preview: UpdatePreview<EventDto> }> {
    if (typeof wish !== "object" || wish === null || typeof wish.changes !== "object" || wish.changes === null || Array.isArray(wish.changes)) throw refused("bad_input");
    const { people, ...rest } = wish.changes;
    for (const key of Object.keys(rest)) if (!EDITABLE.has(key)) throw refused("bad_input");
    const resolved = people === undefined ? undefined : await this.#people(skylight, people);
    const args: UpdateEventInput = {
      id: wish.id,
      date: wish.date,
      version: wish.version,
      ...(wish.scope !== undefined ? { scope: wish.scope } : {}),
      changes: { ...rest, ...(resolved ? { profileIds: resolved.ids } : {}) },
    };
    return { args, names: resolved?.names, preview: await this.#trace("previewUpdate", args, () => skylight.calendar.previewUpdate(args)) };
  }

  /** Changes nothing. Returns the event as it is, what would change and what it reaches, or why it would be refused. */
  previewUpdateEvent(wish: EditWish): Promise<Result<EditPreview>> {
    return this.#read(async (s) => {
      const { names, preview } = await this.#planUpdate(s, wish);
      const { profileIds: _ids, labelIds: _labels, notes: _notes, ...changes } = preview.changes;
      return { event: shown(preview.event), changes: { ...changes, ...(names ? { profiles: names } : {}) }, scope: preview.scope, effect: preview.effect, warnings: preview.warnings, google: preview.google };
    });
  }

  /**
   * Checks again, writes the change, and reads it back. The library resolves only when the read-back
   * shows the change; otherwise it throws not_confirmed or outcome_unknown, and the caller must look at
   * the calendar before trying again. Queued behind other commits and counted against the same limit.
   */
  updateEvent(wish: EditWish): Promise<Result<EventOutcome>> {
    return this.#commit(async (s) => {
      const { args } = await this.#planUpdate(s, wish);
      this.#spend();
      return { event: shown(await this.#trace("update", args, () => s.calendar.update(args))), confirmed: true as const };
    });
  }

  async #planRemove(skylight: Skylight, wish: RemoveWish): Promise<{ args: DeleteEventInput; preview: DeletePreview<EventDto> }> {
    if (typeof wish !== "object" || wish === null) throw refused("bad_input");
    const args: DeleteEventInput = { id: wish.id, date: wish.date, version: wish.version, ...(wish.scope !== undefined ? { scope: wish.scope } : {}) };
    return { args, preview: await this.#trace("previewDelete", args, () => skylight.calendar.previewDelete(args)) };
  }

  previewDeleteEvent(wish: RemoveWish): Promise<Result<RemovePreview>> {
    return this.#read(async (s) => {
      const { preview } = await this.#planRemove(s, wish);
      return { event: shown(preview.event), scope: preview.scope, effect: preview.effect, google: preview.google };
    });
  }

  /** Checks again, deletes, and reads the day back until the event is gone. */
  deleteEvent(wish: RemoveWish): Promise<Result<{ deleted: true; scope: RemovePreview["scope"] }>> {
    return this.#commit(async (s) => {
      const { args } = await this.#planRemove(s, wish);
      this.#spend();
      const done = await this.#trace("delete", args, () => s.calendar.delete(args));
      return { deleted: true as const, scope: done.scope };
    });
  }

  // ----- meal add, edit and delete: the same two steps as events -----

  /**
   * The one check behind previewCreateMeal and createMeal: known fields only, the category and people
   * known by name, the library accepts the meal, and that day has no meal with the same name and kind.
   * The library does not de-duplicate; this does.
   */
  async #planMealCreate(skylight: Skylight, wish: MealWish): Promise<{ args: CreateMealInput; names: string[] }> {
    if (typeof wish !== "object" || wish === null || Array.isArray(wish)) throw refused("bad_input");
    for (const key of Object.keys(wish)) if (!MEAL_ADD_KEYS.has(key)) throw refused("bad_input");
    if (typeof wish.title !== "string" || typeof wish.date !== "string") throw refused("bad_input");
    if (wish.description !== undefined && typeof wish.description !== "string") throw refused("bad_input");
    const rep = repeatArg(wish.repeat);
    const category = await this.#categoryId(skylight, wish.category);
    const people = await this.#people(skylight, wish.people);
    const args: CreateMealInput = {
      title: wish.title,
      date: wish.date,
      category,
      ...(wish.description ? { description: wish.description } : {}),
      ...(people.ids.length ? { profileIds: people.ids } : {}),
      ...(rep.repeat !== undefined ? { repeat: rep.repeat } : {}),
    };
    const preview = await skylight.meals.previewCreate(args);
    await this.#noSameMeal(skylight, preview.date, preview.title, preview.category.name);
    return { args, names: people.names };
  }

  /** Refuses when that day already has a meal with the same name and kind. */
  async #noSameMeal(skylight: Skylight, date: string, title: string, category: string): Promise<void> {
    const plain = (t: string | null) => String(t ?? "").trim().toLowerCase();
    const that = await readBeforeWrite(() => skylight.meals.sittings({ from: date, to: date }));
    if (that.some((m) => m.dates.includes(date) && plain(m.title) === plain(title) && plain(m.category) === plain(category))) throw refused("duplicate");
  }

  /** Changes nothing. What createMeal would add, by name, or why it would be refused. */
  previewCreateMeal(wish: MealWish): Promise<Result<MealAddPreview>> {
    return this.#read(async (s) => {
      const { args, names } = await this.#planMealCreate(s, wish);
      const p = await s.meals.previewCreate(args);
      return {
        title: p.title, date: p.date, category: p.category.name, profiles: names,
        repeat: p.repeat, occurrences: p.occurrences, notices: p.notices,
      };
    });
  }

  /**
   * Runs every check again (the duplicate check too, queued behind other commits so two taps cannot both
   * pass it), adds the meal, and reads it back. not_confirmed or outcome_unknown mean read the meals first.
   */
  createMeal(wish: MealWish): Promise<Result<{ meal: ShownMeal; confirmed: true }>> {
    return this.#commit(async (s) => {
      const { args } = await this.#planMealCreate(s, wish);
      this.#spend();
      return { meal: shownMeal(await s.meals.create(args)), confirmed: true as const };
    });
  }

  /** A category name to its id. Unknown or shared by two categories is refused; an id is never accepted. */
  async #categoryId(skylight: Skylight, name: unknown): Promise<string> {
    if (typeof name !== "string" || name.trim() === "" || name.length > 60) throw refused("bad_input");
    const wanted = name.trim().toLowerCase();
    const matches = (await skylight.meals.categories()).filter((c) => c.name.trim().toLowerCase() === wanted);
    if (matches.length === 0) throw refused("unknown_meal_category");
    if (matches.length > 1) throw refused("ambiguous_category");
    return matches[0]!.id;
  }

  /** The one check behind previewUpdateMeal and updateMeal. The library re-reads the meal and refuses a stale one. */
  async #planMealUpdate(skylight: Skylight, wish: MealEditWish): Promise<{ args: UpdateMealInput; names: string[] | undefined }> {
    if (typeof wish !== "object" || wish === null || typeof wish.changes !== "object" || wish.changes === null || Array.isArray(wish.changes)) throw refused("bad_input");
    const changes = wish.changes as Record<string, unknown>;
    for (const key of Object.keys(changes)) if (!MEAL_EDITABLE.has(key)) throw refused("bad_input");
    for (const key of ["title", "description", "date"]) if (changes[key] !== undefined && typeof changes[key] !== "string") throw refused("bad_input");
    const resolved = changes.people === undefined ? undefined : await this.#people(skylight, changes.people);
    const category = changes.category === undefined ? undefined : await this.#categoryId(skylight, changes.category);
    const out: UpdateMealInput["changes"] = {};
    if (changes.title !== undefined) out.title = changes.title as string;
    if (category !== undefined) out.category = category;
    if (changes.description !== undefined) out.description = changes.description as string;
    if (changes.date !== undefined) out.date = changes.date as string;
    if (resolved) out.profileIds = resolved.ids;
    if (Object.keys(out).length === 0) throw refused("bad_input");
    const args: UpdateMealInput = { id: wish.id, date: wish.date, version: wish.version, ...(wish.scope !== undefined ? { scope: wish.scope } : {}), changes: out };
    return { args, names: resolved?.names };
  }

  /** A meal moved to another day must not land on its twin there. An edit that stays on its day is not checked, as before. */
  async #noSameMealAfter(skylight: Skylight, p: UpdateMealPreview<MealSittingDto>): Promise<void> {
    if (p.changes.date !== undefined) await this.#noSameMeal(skylight, p.changes.date, p.changes.title ?? p.meal.title ?? "", p.changes.category?.name ?? p.meal.category ?? "");
  }

  /** Changes nothing. The meal as it is and what would change, by name, or why it would be refused. */
  previewUpdateMeal(wish: MealEditWish): Promise<Result<MealEditPreview>> {
    return this.#read(async (s) => {
      const { args, names } = await this.#planMealUpdate(s, wish);
      const preview = await s.meals.previewUpdate(args);
      await this.#noSameMealAfter(s, preview);
      const c = preview.changes;
      const changes: MealEditPreview["changes"] = {};
      if (c.title !== undefined) changes.title = c.title;
      if (c.category !== undefined) changes.category = c.category.name;
      if (c.description !== undefined) changes.description = c.description;
      if (c.date !== undefined) changes.date = c.date;
      if (c.profiles !== undefined) changes.profiles = names ?? c.profiles;
      return { meal: shownMeal(preview.meal), changes, scope: preview.scope };
    });
  }

  /**
   * Checks again, writes, and reads back. The library resolves only when the read-back shows the
   * change; otherwise not_confirmed or outcome_unknown, and the meals must be read before trying again.
   * Queued behind other commits and counted against the same limit as event writes.
   */
  updateMeal(wish: MealEditWish): Promise<Result<{ meal: ShownMeal; confirmed: true }>> {
    return this.#commit(async (s) => {
      const { args } = await this.#planMealUpdate(s, wish);
      // The library's own check first, so a stale or refused edit does not count against the limit.
      await this.#noSameMealAfter(s, await s.meals.previewUpdate(args));
      this.#spend();
      return { meal: shownMeal(await s.meals.update(args)), confirmed: true as const };
    });
  }

  #mealRemoveArgs(wish: MealRemoveWish): DeleteMealInput {
    if (typeof wish !== "object" || wish === null) throw refused("bad_input");
    return { id: wish.id, date: wish.date, version: wish.version, ...(wish.scope !== undefined ? { scope: wish.scope } : {}) };
  }

  previewDeleteMeal(wish: MealRemoveWish): Promise<Result<MealRemovePreview>> {
    return this.#read(async (s) => {
      const preview = await s.meals.previewDelete(this.#mealRemoveArgs(wish));
      return { meal: shownMeal(preview.meal), scope: preview.scope };
    });
  }

  /** Checks again, deletes, and reads the day back until the meal is gone. */
  deleteMeal(wish: MealRemoveWish): Promise<Result<{ deleted: true; scope: MealRemovePreview["scope"] }>> {
    return this.#commit(async (s) => {
      const args = this.#mealRemoveArgs(wish);
      await s.meals.previewDelete(args);
      this.#spend();
      const done = await s.meals.delete(args);
      return { deleted: true as const, scope: done.scope };
    });
  }

  // ----- calendars from a link (subscribed feeds, skylight-mcp 1.30.0): the same two steps -----
  // The link is a secret. It arrives as an argument of previewAddFeed and addFeed only, goes straight to the
  // library, and is never stored, returned, traced or logged here (no #trace on these calls: it logs arguments).

  /** The calendars added from a link: name, scheme and host, and whose they are. No address. */
  feeds(): Promise<Result<FeedShown[]>> {
    return this.#read(async (s) => (await s.calendar.sources()).filter((c) => c.kind === "feed").map((c) => ({ id: c.id, name: c.label, host: c.host ?? "", people: c.people })));
  }

  /** Every calendar Skylight shows, in Skylight's order. Only link calendars carry a host and people (1.31.0 reads no people for an account calendar). */
  calendarList(): Promise<Result<ListedCalendar[]>> {
    return this.#read(async (s) =>
      (await s.calendar.sources()).map((c) =>
        c.kind === "feed" ? { id: c.id, name: c.label, host: c.host ?? "", people: c.people, kind: "link" as const } : { id: c.id, name: c.label, host: "", people: [], kind: "account" as const },
      ),
    );
  }

  /** Changes nothing and sends the link nowhere. What adding it would do: its host, the people, and whether it is already there. */
  previewAddFeed(address: unknown, people: unknown): Promise<Result<AddFeedShown>> {
    return this.#read(async (s) => {
      const p = await s.calendar.previewAddFeed(feedAddress(address), feedPeople(people, true));
      return { host: p.host, people: p.people, alreadySynced: p.alreadySynced, existing: p.existing ? shownFeed(p.existing) : null };
    });
  }

  /**
   * Checks again, adds the calendar (Skylight reads it and names it), links the people, reads back. A link already
   * there, in any of its forms, adds nothing. If the calendar landed but the people did not link, the library throws
   * not_confirmed with the new calendar's id in feedId (1.31.0); that is returned as "people_not_linked" so the page offers a change of
   * people, never a second add.
   */
  addFeed(address: unknown, people: unknown): Promise<Result<AddFeedOutcome>> {
    return this.#commit(async (s) => {
      const link = feedAddress(address);
      const options = feedPeople(people, true);
      await s.calendar.previewAddFeed(link, options);
      this.#spend();
      try {
        const r = await s.calendar.addFeed(link, options);
        return { status: r.status, id: r.id, name: r.name, host: r.host, people: r.people };
      } catch (error) {
        const e = error as { code?: unknown; feedId?: unknown };
        if (e?.code === "not_confirmed" && typeof e.feedId === "string" && FEED_ID.test(e.feedId)) {
          return { status: "people_not_linked" as const, id: e.feedId, name: null, host: "", people: [] };
        }
        throw error;
      }
    });
  }

  /** addFeed under a one-use ticket from issueOnce("feed-add"): a second commit of the same page adds nothing. */
  addFeedOnce(ticket: unknown, address: unknown, people: unknown): Promise<Once<AddFeedOutcome>> {
    return this.#once("feed-add", ticket, () => this.addFeed(address, people));
  }

  /** removeFeed under a one-use ticket from issueOnce("feed-remove"). */
  removeFeedOnce(ticket: unknown, id: unknown): Promise<Once<{ removed: true }>> {
    return this.#once("feed-remove", ticket, () => this.removeFeed(id));
  }

  /** A new one-use ticket for a commit page of this kind. Clears tickets past their time. */
  issueOnce(kind: unknown, now = Date.now()): string {
    if (typeof kind !== "string" || !ONCE_KINDS.has(kind)) throw refused("bad_input");
    for (const [key, t] of this.ctx.storage.kv.list<OnceTicket>({ prefix: ONCE_PREFIX })) {
      if (typeof t?.at !== "number" || now - t.at > ONCE_TTL_MS) this.ctx.storage.kv.delete(key);
    }
    const ticket = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    this.ctx.storage.kv.put(ONCE_PREFIX + ticket, { kind: kind as OnceKind, at: now } satisfies OnceTicket);
    return ticket;
  }

  /**
   * Runs a commit once per ticket. A ticket that is unknown, of another kind or past its time is refused
   * (stale_page) and nothing runs. The first commit runs; one arriving while it runs waits for it; one arriving after
   * gets the stored outcome. Both later ones are marked repeat. Lookup and claim happen with no await between them,
   * so two commits can never both run.
   */
  async #once<T>(kind: OnceKind, ticket: unknown, run: () => Promise<Result<T>>): Promise<Once<T>> {
    const stale: Once<T> = { ok: false, error: { name: "MantelWriteError", code: "stale_page" } };
    if (typeof ticket !== "string" || !ONCE_TICKET.test(ticket)) return stale;
    const running = this.#running.get(ticket);
    if (running) return { ...((await running) as Result<T>), repeat: true };
    const key = ONCE_PREFIX + ticket;
    const held = this.ctx.storage.kv.get<OnceTicket>(key);
    if (!held || held.kind !== kind || typeof held.at !== "number" || Date.now() - held.at > ONCE_TTL_MS) return stale;
    if (held.result) return { ...(held.result as Result<T>), repeat: true };
    const p = run();
    this.#running.set(ticket, p);
    try {
      const result = await p;
      this.ctx.storage.kv.put(key, { ...held, result } satisfies OnceTicket);
      return result;
    } finally {
      this.#running.delete(ticket);
    }
  }

  /** Changes nothing. Which calendar would stop showing. Account calendars are refused (not_a_feed). */
  previewRemoveFeed(id: unknown): Promise<Result<FeedShown>> {
    return this.#read(async (s) => shownFeed((await s.calendar.previewRemoveFeed(feedId(id))).feed));
  }

  /** Checks again, removes the calendar and its events from the wall, reads back until it is gone. */
  removeFeed(id: unknown): Promise<Result<{ removed: true }>> {
    return this.#commit(async (s) => {
      const which = feedId(id);
      await s.calendar.previewRemoveFeed(which);
      this.#spend();
      await s.calendar.removeFeed(which);
      return { removed: true as const };
    });
  }

  /** Changes nothing. The calendar, the people it would be for, and whether that is a change. */
  previewSetFeedPeople(id: unknown, people: unknown): Promise<Result<{ feed: FeedShown; people: string[]; changes: boolean }>> {
    return this.#read(async (s) => {
      const p = await s.calendar.previewSetFeedPeople(feedId(id), feedPeople(people, false).people ?? []);
      return { feed: shownFeed(p.feed), people: p.people, changes: p.changes };
    });
  }

  /** Checks again, replaces whose the calendar is (its own label kept), reads back. No change writes nothing. */
  setFeedPeople(id: unknown, people: unknown): Promise<Result<FeedShown>> {
    return this.#commit(async (s) => {
      const which = feedId(id);
      const names = feedPeople(people, false).people ?? [];
      const p = await s.calendar.previewSetFeedPeople(which, names);
      if (!p.changes) return shownFeed(p.feed);
      this.#spend();
      return shownFeed(await s.calendar.setFeedPeople(which, names));
    });
  }

  /** The display called the Worker. Stored at most once a minute. */
  noteWallSeen(now = Date.now()): void {
    const last = this.ctx.storage.kv.get<number>(WALL_SEEN_KEY);
    if (last === undefined || now - last >= 60_000) this.ctx.storage.kv.put(WALL_SEEN_KEY, now);
  }

  /** When the display last called the Worker, or null if never since this was added. */
  wallSeen(): number | null {
    return this.ctx.storage.kv.get<number>(WALL_SEEN_KEY) ?? null;
  }

  /** The wall's own health report (wall-health.ts), already checked field by field. Replaces the last one. */
  noteWallHealth(report: StoredHealth): void {
    this.ctx.storage.kv.put(WALL_HEALTH_KEY, report);
  }

  /** The wall's last health report, or null if it has never sent one. */
  wallHealth(): StoredHealth | null {
    return this.ctx.storage.kv.get<StoredHealth>(WALL_HEALTH_KEY) ?? null;
  }

  /** The wall's volume as last reported, and a phone's newest ask (wall-volume.ts). */
  wallVolume(): WallVolume {
    return this.ctx.storage.kv.get<WallVolume>(WALL_VOLUME_KEY) ?? EMPTY_VOLUME;
  }

  /** A phone's − or + (the House page): one step from what the phone shows. Returns the new state. */
  stepWallVolume(by: number, now = Date.now()): WallVolume {
    const v = this.wallVolume();
    const next = withAsk(v, stepFrom(v, by), now);
    this.ctx.storage.kv.put(WALL_VOLUME_KEY, next);
    return next;
  }

  /** The wall's report of its level and the newest ask it has seen. */
  reportWallVolume(level: number, seen: number, now = Date.now()): void {
    this.ctx.storage.kv.put(WALL_VOLUME_KEY, withReport(this.wallVolume(), level, seen, now));
  }

  /** Whether a sign-in is stored and when it expires. Never any token material. */
  status(): SessionStatus {
    const stored = this.ctx.storage.kv.get<StoredCredential>("credential");
    if (!stored) return { signedIn: false, expired: false, expiresAt: null };
    return { signedIn: true, expired: stored.expiresAt <= Date.now(), expiresAt: stored.expiresAt };
  }

  /**
   * Start a sign-in. Returns the Skylight address to open in a browser; that address
   * carries a one-way challenge, not the pending value, which stays in this object.
   */
  async beginLogin(): Promise<Result<{ loginUrl: string; expiresInMinutes: number }>> {
    try {
      return { ok: true, data: await beginLogin({ pending: pendingStore<string>(this.ctx.storage) }) };
    } catch (error) {
      return { ok: false, error: safeError(error) };
    }
  }

  /**
   * Finish a sign-in from the address the person pasted. The library takes the pending
   * login first, so a second attempt needs a new beginLogin whatever happens here.
   */
  async completeLogin(redirectUrl: string): Promise<Result<{ expiresAt: number }>> {
    try {
      const done = await completeLogin({
        pending: pendingStore<string>(this.ctx.storage),
        credential: credentialStore(this.ctx.storage),
        redirectUrl,
      });
      // The old client cached the previous credential; start clean so the new one is used.
      this.#client = null;
      this.kept.clear();
      return { ok: true, data: { expiresAt: done.expiresAt } };
    } catch (error) {
      return { ok: false, error: safeError(error) };
    }
  }

  /** Remove the stored sign-in. Returns whether there was one. */
  async signOut(): Promise<boolean> {
    this.#client = null;
    this.kept.clear();
    return credentialStore(this.ctx.storage).delete();
  }
}
