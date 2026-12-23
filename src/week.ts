/**
 * The week for the panel, read from Mantel's own Worker with a Cloudflare Access service token.
 *
 * Rules kept here:
 * - One fixed https host, set by the owner. Redirects are never followed: a 3xx means Access
 *   rejected the token and is sending us to a login page, so it counts as "access denied".
 * - The token only ever goes out in two request headers. It is never put in a URL, a log line,
 *   an error or anything this file returns.
 * - The reply is untrusted: only a closed set of fields leaves this file, text is length-capped,
 *   colours must be six-digit hex. Event and meal text is family-typed and the page must escape it.
 * - A failed read never replaces a good one. The last good week is kept (marked with why the
 *   newest read failed) until it is too old to trust, then dropped. It never falls back to any
 *   other credential.
 * - A week with only Skylight's events missing ("partial") is shown at once, with Skylight's events
 *   from the last full read of those days (`heldAt` says when), and read again soon like a failure.
 * - Until the first read finishes the state is "starting", not a failure.
 * - A failed read is logged as one line: which week, the state, and the HTTP status or the error
 *   name. Never the host, the token, an error message or anything from the reply. The same failure
 *   is logged once, not on every retry; the recovery is logged once, with how many reads failed.
 */

import { readdirSync, readFileSync } from "node:fs";
import { zone } from "./weather.js";

export type WeekState = "starting" | "ok" | "unavailable" | "signed_out" | "access_denied";
/** How far the wall may move from this week: four back (David, 2026-11-18), 52 forward (David, 2026-11-21). */
export const WEEKS_BACK = 4;
export const WEEKS_FORWARD = 52; // a year ahead (David, 2026-11-21); was 8
/** A week read on demand is kept this long. */
const AT_TTL_MS = 5 * 60_000;
/** A week read on demand that came back partial is kept only this long. */
const AT_PARTIAL_TTL_MS = 60_000;
/** A wake reads only if the last read began more than this long ago (longer than the two minutes the timer resumes before the screen wakes, so the morning wake never reads twice). */
const WAKE_MIN_GAP_MS = 3 * 60_000;
/** "Read now" may be tapped again and again; Skylight is asked at most once in this long. */
export const READ_NOW_MIN_GAP_MS = 30_000;

export interface WeekProfile {
  label: string;
  color: string | null;
}

export interface WeekTag {
  label: string;
  color: string | null;
  person: boolean;
}

export interface WeekEvent {
  title: string;
  start: string;
  end: string | null;
  allDay: boolean;
  location: string | null;
  profiles: string[];
  labels: string[];
  /** The event's people then labels, each with its colour. Null when the Worker did not send any (an older Worker). */
  tags: WeekTag[] | null;
  recurring: boolean;
  seriesId: string | null;
  source: string;
  editable: boolean;
}

export interface WeekMeal {
  dates: string[];
  title: string;
  category: string | null;
  recurring: boolean;
  /** "Instructions or ingredients" as typed in Skylight; untrusted text, line breaks kept. */
  description: string | null;
  /** The meal's note; untrusted text, line breaks kept. */
  note: string | null;
  /** Names of the people the meal is for; empty when unassigned. */
  profiles: string[];
  /** How the meal repeats (library 1.28.0): null for a one-off or anything unreadable; `{ every: "other" }` for a rule the library cannot describe. */
  repeat: WeekRepeat | null;
}

export type WeekWeekday = "SU" | "MO" | "TU" | "WE" | "TH" | "FR" | "SA";
export type WeekRepeat =
  | { every: "other" }
  | { every: "day" | "week" | "month" | "year"; interval: number; weekdays?: WeekWeekday[]; monthlyOn?: "date" | "weekday"; until: string | null };

export interface WeekData {
  generatedAt: string;
  timezone: string | null;
  today: string;
  range: { from: string; to: string };
  sources: { skylight: string; google: string };
  profiles: { status: string; items: WeekProfile[] };
  /** `heldAt`: when Skylight's events were last read, set only when they are kept from that read. */
  events: { status: string; items: WeekEvent[]; heldAt?: string };
  meals: { status: string; items: WeekMeal[] };
}

export interface WeekReading {
  state: WeekState;
  /** When the data below was fetched, or null when there is none. */
  fetchedAt: string | null;
  data: WeekData | null;
}

export interface WeekSource {
  current(): WeekReading;
  /** The two weeks starting `offset` weeks from this one, read on demand. Never throws. */
  weekAt?(offset: number): Promise<WeekReading | { state: "bad_range"; fetchedAt: null; data: null }>;
  /** A touch woke the wall: read now if the last read is more than three minutes old. Never throws. */
  wake?(): Promise<void>;
  /** "Read now" in Settings: read unless one began in the last 30 s, then give the reading. Never throws. */
  readNow?(): Promise<WeekReading>;
}

export interface WeekOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** A week older than this is not shown. */
  maxAgeMs?: number;
  timeoutMs?: number;
  /** Which day the family's week starts on. Sunday when not given. */
  weekStart?: () => "sunday" | "monday" | "today";
  /** Where the one-line read failures go. The console when not given. */
  log?: (line: string) => void;
  /**
   * True while nobody can see the wall (its sleep hours): the timer then makes no Skylight read at
   * all, retries included, and checks again every minute. Reads that follow a change made from the
   * wall and weeks opened on demand are not paused: only a person at the wall causes them.
   */
  paused?: () => boolean;
  /** Called with every reading that arrives, this week's and weeks opened on demand (the family's own places). */
  onData?: (data: WeekData) => void;
  /** The Pi's network links that are up (`wlan0`, `eth0`), for the "could not connect" log line. Read from /sys when not given. */
  links?: () => string[];
}

/**
 * Which network links are up, by name only (never an address): tells a failed connection where the Pi itself was
 * off the network ("links up: none") from one where it was on Wi-Fi and the router or internet did not answer
 * (2026-12-01: a DNS timeout, then a connect timeout, about 20 s with no network at all).
 */
export function linksUp(dir = "/sys/class/net"): string[] {
  return readdirSync(dir)
    .filter((n) => n !== "lo" && /^[a-z0-9]{1,15}$/.test(n))
    .filter((n) => {
      try {
        return readFileSync(`${dir}/${n}/operstate`, "utf8").trim() === "up";
      } catch {
        return false;
      }
    })
    .sort();
}

/** A read's result, with a short reason for the log (an HTTP status or an error name). */
interface Read {
  state: WeekState;
  data: WeekData | null;
  detail: string;
}

/** The first retry waits 10 seconds; each one after waits twice as long, up to `cap`. */
export function retryDelay(failures: number, cap: number): number {
  return Math.min(cap, 10_000 * 2 ** Math.max(0, failures - 1));
}

/** An error's name only, from a fixed set: its message can carry the host. */
function errorName(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  const base = /^[A-Za-z]{1,40}$/.test(name) ? name : "Error";
  // Node's fetch throws a bare "TypeError: fetch failed"; the reason (ECONNRESET, ENOTFOUND, UND_ERR_SOCKET…) is on
  // `cause.code`. Only that code is logged, never a message (which can name the host).
  const code = err instanceof Error ? (err.cause as { code?: unknown } | undefined)?.code : undefined;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,39}$/.test(code) ? `${base} ${code}` : base;
}

/** The connection itself failed (fetch threw a TypeError), as opposed to a timeout or an HTTP answer. */
const connectionFailed = (err: unknown): boolean => err instanceof TypeError;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const MAX_BYTES = 2_000_000;

function text(value: unknown, max = 200): string | null {
  return typeof value === "string" ? value.slice(0, max) : null;
}

function list<T>(value: unknown, max: number, pick: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (const item of value.slice(0, max)) {
    const p = pick(item);
    if (p !== null) out.push(p);
  }
  return out;
}

function strings(value: unknown, max: number, each = 60): string[] {
  return list(value, max, (s) => text(s, each));
}

function obj(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function date(value: unknown): string | null {
  return typeof value === "string" && DATE.test(value) ? value : null;
}

function profile(item: unknown): WeekProfile | null {
  const o = obj(item);
  const label = o ? text(o.label, 60) : null;
  if (!o || label === null) return null;
  return { label, color: typeof o.color === "string" && HEX.test(o.color) ? o.color : null };
}

function tag(item: unknown): WeekTag | null {
  const o = obj(item);
  const label = o ? text(o.label, 60) : null;
  if (!o || label === null) return null;
  return { label, color: typeof o.color === "string" && HEX.test(o.color) ? o.color : null, person: o.person === true };
}

function event(item: unknown): WeekEvent | null {
  const o = obj(item);
  if (!o) return null;
  const title = text(o.title);
  const start = text(o.start, 40);
  if (title === null || start === null) return null;
  return {
    title,
    start,
    end: text(o.end, 40),
    allDay: o.allDay === true,
    location: text(o.location),
    profiles: strings(o.profiles, 20),
    labels: strings(o.labels, 20),
    tags: Array.isArray(o.tags) ? list(o.tags, 8, tag) : null,
    recurring: o.recurring === true,
    seriesId: text(o.seriesId, 80),
    source: text(o.source, 20) ?? "unknown",
    editable: o.editable === true,
  };
}

/** Long enough for a pasted recipe; anything longer is cut, not refused. */
const MEAL_TEXT = 5000;

const WEEKDAYS: readonly WeekWeekday[] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const UNITS = new Set(["day", "week", "month", "year"]);

/** A closed reading of the Worker's repeat: the whole rule or null, never part of one. */
export function readRepeat(value: unknown): WeekRepeat | null {
  return repeat(value);
}

function repeat(value: unknown): WeekRepeat | null {
  const o = obj(value);
  if (!o) return null;
  const keys = Object.keys(o);
  if (o.every === "other") return keys.length === 1 ? { every: "other" } : null;
  if (!UNITS.has(o.every as string)) return null;
  const every = o.every as "day" | "week" | "month" | "year";
  const interval = o.interval;
  if (typeof interval !== "number" || !Number.isInteger(interval) || interval < 1 || interval > 99) return null;
  if (!("until" in o) || (o.until !== null && date(o.until) === null)) return null;
  const allowed = new Set(["every", "interval", "until", ...(every === "week" ? ["weekdays"] : []), ...(every === "month" ? ["monthlyOn"] : [])]);
  if (keys.some((k) => !allowed.has(k))) return null;
  const out: WeekRepeat = { every, interval, until: o.until as string | null };
  if (o.weekdays !== undefined) {
    if (!Array.isArray(o.weekdays) || o.weekdays.length === 0 || o.weekdays.length > 7 || o.weekdays.some((d) => !WEEKDAYS.includes(d as WeekWeekday))) return null;
    out.weekdays = o.weekdays as WeekWeekday[];
  }
  if (o.monthlyOn !== undefined) {
    if (o.monthlyOn !== "date" && o.monthlyOn !== "weekday") return null;
    out.monthlyOn = o.monthlyOn;
  }
  return out;
}

function meal(item: unknown): WeekMeal | null {
  const o = obj(item);
  if (!o) return null;
  const title = text(o.title);
  if (title === null) return null;
  return {
    title,
    dates: list(o.dates, 14, date),
    category: text(o.category, 60),
    recurring: o.recurring === true,
    description: text(o.description, MEAL_TEXT),
    note: text(o.note, MEAL_TEXT),
    profiles: list(o.profiles, 12, (p) => text(p, 60)),
    repeat: repeat(o.repeat),
  };
}

/** Null means the reply is not a week we can show. */
export function parseWeek(body: unknown): WeekData | null {
  const b = obj(body);
  if (!b) return null;
  const today = date(b.today);
  const range = obj(b.range);
  const events = obj(b.events);
  if (!today || !range || !events || !Array.isArray(events.items)) return null;
  const from = date(range.from);
  const to = date(range.to);
  if (!from || !to) return null;
  const sources = obj(b.sources) ?? {};
  const profiles = obj(b.profiles) ?? {};
  const meals = obj(b.meals) ?? {};
  return {
    generatedAt: text(b.generatedAt, 40) ?? "",
    timezone: zone(b.timezone),
    today,
    range: { from, to },
    sources: { skylight: text(sources.skylight, 20) ?? "unknown", google: text(sources.google, 20) ?? "unknown" },
    profiles: { status: text(profiles.status, 20) ?? "unavailable", items: list(profiles.items, 50, profile) },
    events: { status: text(events.status, 20) ?? "unavailable", items: list(events.items, 500, event) },
    meals: { status: text(meals.status, 20) ?? "unavailable", items: list(meals.items, 100, meal) },
  };
}

/**
 * Skylight's events failed but Google's were read. Signed out is not this: another try soon cannot fix
 * it, and the wall says that only Mantel's own calendar is shown.
 */
export function isPartial(data: WeekData): boolean {
  return data.events.status === "partial" && data.sources.skylight !== "signed_out";
}

/** Same title and time, however the time is written: the Worker's rule for one event in both calendars. */
function sameEventKey(e: WeekEvent): string {
  const title = e.title.trim();
  return e.allDay ? `day|${e.start.slice(0, 10)}|${title}` : `at|${Date.parse(e.start)}|${Date.parse(e.end ?? "")}|${title}`;
}

/**
 * A partial week with Skylight's events from an earlier full read put back. Google's events are always
 * the new ones (`editable` marks them: the Worker sets it on Google's list only), so one deleted there
 * does not come back. Both reads must cover the same days.
 */
export function holdEvents(data: WeekData, good: WeekData, goodAt: number): WeekData {
  const have = new Set(data.events.items.map(sameEventKey));
  const held = good.events.items.filter((e) => !e.editable && !have.has(sameEventKey(e)));
  const items = [...data.events.items, ...held].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return { ...data, events: { ...data.events, items, heldAt: new Date(goodAt).toISOString() } };
}

function ymd(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export class WeekService implements WeekSource {
  private data: WeekData | null = null;
  private readAt = 0;
  private state: WeekState = "starting";
  private failed = 0;
  private lastLogged = "";
  private readonly log: (line: string) => void;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly maxAgeMs: number;
  private readonly timeoutMs: number;
  /** Each read is numbered when it starts; a read older than the last one kept is dropped. */
  private started = 0;
  private kept = 0;
  /** When the last read began (success or not), so a wake cannot start a read every few seconds. */
  private lastStartedAt = 0;
  /** The read under way, if any, so "Read now" can wait for it rather than start another. */
  private running: Promise<void> | null = null;

  constructor(private readonly opts: WeekOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.now = opts.now ?? Date.now;
    this.maxAgeMs = opts.maxAgeMs ?? 6 * 3600_000;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.log = opts.log ?? ((line) => console.warn(line));
  }

  /** The links that are up, for the log: names only, from a fixed pattern; "unknown" if they cannot be read. */
  private linksNote(): string {
    try {
      const up = (this.opts.links ?? linksUp)().filter((n) => /^[a-z0-9]{1,15}$/.test(n));
      return up.length ? up.join(" ") : "none";
    } catch {
      return "unknown";
    }
  }

  /** The last full read of each two weeks, by first day, for a later read that comes back partial. */
  private readonly good = new Map<string, { readAt: number; data: WeekData }>();

  /** Remembers a full read; gives a partial one Skylight's last known events, while they are recent enough to show. */
  private hold(from: Date, data: WeekData): WeekData {
    const key = ymd(from);
    const now = this.now();
    for (const [k, g] of this.good) if (now - g.readAt > this.maxAgeMs) this.good.delete(k);
    if (data.events.status === "ok") {
      this.good.set(key, { readAt: now, data });
      return data;
    }
    const good = isPartial(data) ? this.good.get(key) : undefined;
    return good ? holdEvents(data, good.data, good.readAt) : data;
  }

  /** Hands a reading to `onData`; a failure there never touches the reading. */
  private seen(data: WeekData): void {
    try {
      this.opts.onData?.(data);
    } catch {
      // Ignored: the places list is a convenience.
    }
  }

  current(): WeekReading {
    if (!this.data || this.now() - this.readAt > this.maxAgeMs) {
      return { state: this.state, fetchedAt: null, data: null };
    }
    return { state: this.state, fetchedAt: new Date(this.readAt).toISOString(), data: this.data };
  }

  /** The first day of the week `offset` weeks from this one, by the Pi's own date. */
  private weekStartDate(offset: number): Date {
    const base = new Date(this.now());
    const start = this.opts.weekStart?.();
    // A rolling week starts on today itself.
    const back = start === "today" ? 0 : (base.getDay() - (start === "monday" ? 1 : 0) + 7) % 7;
    return new Date(base.getFullYear(), base.getMonth(), base.getDate() - back + offset * 7);
  }

  /** One read of fourteen days from `from`. Never throws. */
  private async read(from: Date): Promise<Read> {
    try {
      const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 13);
      const url = new URL("/app/week", this.opts.baseUrl);
      url.searchParams.set("from", ymd(from));
      url.searchParams.set("to", ymd(to));
      const ask = () =>
        this.fetchFn(url.toString(), {
          redirect: "manual",
          signal: AbortSignal.timeout(this.timeoutMs),
          headers: {
            Accept: "application/json",
            "CF-Access-Client-Id": this.opts.clientId,
            "CF-Access-Client-Secret": this.opts.clientSecret,
          },
        });
      let res: Response;
      try {
        res = await ask();
      } catch (err) {
        // A read changes nothing, so a connection that failed outright is tried once more at once (seen 2026-12-01:
        // reads failing with a bare TypeError for 20 s after a restart, and one every 15 to 60 minutes). A timeout or
        // an HTTP error is not retried: the first already waited, and the second is an answer.
        if (!connectionFailed(err)) throw err;
        this.log(`week: a read could not connect (${errorName(err)}; links up: ${this.linksNote()}); trying once more`);
        res = await ask();
      }
      const http = `http ${res.status}`;
      if (res.status >= 300 && res.status < 400) return { state: "access_denied", data: null, detail: http };
      if (res.status === 401 || res.status === 403) return { state: "access_denied", data: null, detail: http };
      const raw = await res.text();
      if (raw.length > MAX_BYTES) return { state: "unavailable", data: null, detail: "too large" };
      let body: unknown = null;
      try {
        body = JSON.parse(raw);
      } catch {
        // Not JSON, for example a login page: treated below as unavailable.
      }
      if (!res.ok) {
        const code = obj(body)?.error;
        return { state: res.status === 503 && code === "signed_out" ? "signed_out" : "unavailable", data: null, detail: http };
      }
      const parsed = parseWeek(body);
      return parsed ? { state: "ok", data: parsed, detail: http } : { state: "unavailable", data: null, detail: "not a week" };
    } catch (err) {
      return { state: "unavailable", data: null, detail: errorName(err) };
    }
  }

  /** Never throws. A failure leaves the last good week as it was and records why. */
  async refresh(): Promise<void> {
    const p = this.readThisWeek();
    this.running = p;
    try {
      await p;
    } finally {
      if (this.running === p) this.running = null;
    }
  }

  private async readThisWeek(): Promise<void> {
    // This week and next, by the Pi's own date: fourteen days from the week's first day
    // (Sunday or Monday, as set on the screen). Fourteen is the most the Worker gives.
    const n = ++this.started;
    this.lastStartedAt = this.now();
    const from = this.weekStartDate(0);
    const r = await this.read(from);
    // A newer read already landed: this one may be from before a change, so it must not replace it.
    if (n < this.kept) return;
    this.kept = n;
    // Weeks read on demand go too: a refresh follows every change made from the wall.
    this.at.clear();
    this.note("this week", r);
    this.state = r.state;
    if (r.data) {
      this.data = this.hold(from, r.data);
      this.readAt = this.now();
      this.seen(r.data);
    }
  }

  /** The regular reading's log: a failure once per kind, then the recovery once. */
  private note(which: string, r: Read): void {
    if (r.data && !isPartial(r.data)) {
      if (this.failed > 0) this.log(`week: ${which} read ok again after ${this.failed} failed`);
      this.failed = 0;
      this.lastLogged = "";
      return;
    }
    this.failed++;
    const line = r.data ? `week: ${which} read without Skylight's events` : `week: ${which} read failed (${r.state}, ${r.detail})`;
    if (line !== this.lastLogged) this.log(line);
    this.lastLogged = line;
  }

  private readonly at = new Map<string, { readAt: number; ttl: number; reading: Promise<WeekReading> }>();

  /**
   * The two weeks starting `offset` weeks from this one: 0 is the regular reading; -4 to 52 are read
   * on demand and kept five minutes (one minute when partial). A failure is returned, not kept, and never touches the
   * regular reading. Two asks at once share one read.
   */
  async weekAt(offset: number): Promise<WeekReading | { state: "bad_range"; fetchedAt: null; data: null }> {
    if (!Number.isInteger(offset) || offset < -WEEKS_BACK || offset > WEEKS_FORWARD) return { state: "bad_range", fetchedAt: null, data: null };
    if (offset === 0) return this.current();
    const from = this.weekStartDate(offset);
    const key = ymd(from);
    const kept = this.at.get(key);
    if (kept && this.now() - kept.readAt <= kept.ttl) return kept.reading;
    const readAt = this.now();
    const reading = this.read(from).then((r): WeekReading => {
      if (!r.data) {
        this.at.delete(key);
        this.log(`week: ${offset > 0 ? "+" : ""}${offset} read failed (${r.state}, ${r.detail})`);
        return { state: r.state, fetchedAt: null, data: null };
      }
      this.seen(r.data);
      if (isPartial(r.data)) {
        entry.ttl = AT_PARTIAL_TTL_MS;
        this.log(`week: ${offset > 0 ? "+" : ""}${offset} read without Skylight's events`);
      }
      return { state: "ok", fetchedAt: new Date(readAt).toISOString(), data: this.hold(from, r.data) };
    });
    const entry = { readAt, ttl: AT_TTL_MS, reading };
    this.at.set(key, entry);
    // Old entries go, so the map never holds more than the weeks the wall can reach.
    for (const [k, v] of this.at) if (this.now() - v.readAt > AT_TTL_MS) this.at.delete(k);
    return reading;
  }


  /** A touch woke the wall in its sleep hours: the week on screen may be hours old, so read once. */
  async wake(): Promise<void> {
    if (this.now() - this.lastStartedAt < WAKE_MIN_GAP_MS) return;
    await this.refresh();
  }

  /**
   * Someone tapped "Read now" in Settings. A read already under way is waited for; otherwise a new
   * one starts unless one began in the last 30 s. Either way the answer is the reading as it then is.
   */
  async readNow(): Promise<WeekReading> {
    if (this.running) await this.running;
    else if (this.now() - this.lastStartedAt >= READ_NOW_MIN_GAP_MS) await this.refresh();
    return this.current();
  }

  /**
   * Reads now, then every `everyMs`. After a failed or partial read, with or without a week already shown, it
   * tries again sooner: 10 s, 20 s, 40 s, then every `retryMs`, until a read works (2026-11-22: two
   * overnight failures each took the full five minutes to clear). The last good week stays shown.
   * The timer does not keep the process alive.
   */
  start(everyMs: number, retryMs = 60_000, pausedCheckMs = 60_000): void {
    const tick = async (): Promise<void> => {
      // While the wall is dark nothing is read; the first read comes at the first check after it ends.
      if (this.opts.paused?.()) {
        setTimeout(() => void tick(), pausedCheckMs).unref();
        return;
      }
      await this.refresh();
      setTimeout(() => void tick(), this.failed > 0 || !this.current().data ? retryDelay(this.failed, retryMs) : everyMs).unref();
    };
    void tick();
  }
}
