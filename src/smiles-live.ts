/**
 * Jokes and quotes for the corner card, the Pi's side (David, 2026-12-14: "swap between the daily facts, with jokes
 * and quotes"). The page asks this server for its day (GET /api/smiles?date=YYYY-MM-DD); this server asks Mantel's own
 * Worker (GET /app/smiles, the display's token), which pulls them from API Ninjas once a day and keeps the newest day
 * (worker/smiles.ts). The answer is kept here, so the Worker is asked at most once every ASK_MS for a day that has
 * something, and once every RETRY_MS for one that has nothing.
 *
 * Rules, as for history: fixed host and headers, redirects never followed, the token never returned or logged. The
 * answer is rebuilt field by field; the text is untrusted display text (hidden characters dropped, lengths capped here;
 * the page escapes it). A failed ask keeps the last good answer.
 */
import type { HistoryOptions } from "./history-live.js";

export interface SmileQuote {
  q: string;
  a: string;
}
export interface SmilesDay {
  /** "ok": the Worker answered (lists may be empty); otherwise it did not, or it has no key ("not_configured"). */
  state: "ok" | "not_configured" | "not_allowed" | "unavailable";
  jokes: string[];
  quotes: SmileQuote[];
}

export const ASK_MS = 6 * 60 * 60 * 1000;
export const RETRY_MS = 15 * 60 * 1000;
export const MAX_ITEMS = 8;
export const MAX_TEXT = 200;
export const MAX_AUTHOR = 60;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

function clean(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
  return s.length === 0 || s.length > max ? null : s;
}

/** The Worker's jokes, rebuilt: short strings only. */
export function readJokes(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const j of v.slice(0, MAX_ITEMS)) {
    const t = clean(j, MAX_TEXT);
    if (t) out.push(t);
  }
  return out;
}

/** The Worker's quotes, rebuilt: a short quote, and an author or "". */
export function readQuotes(v: unknown): SmileQuote[] {
  if (!Array.isArray(v)) return [];
  const out: SmileQuote[] = [];
  for (const x of v.slice(0, MAX_ITEMS)) {
    if (!x || typeof x !== "object") continue;
    const q = clean((x as Record<string, unknown>).q, MAX_TEXT);
    const a = clean((x as Record<string, unknown>).a, MAX_AUTHOR) ?? "";
    if (q) out.push({ q, a });
  }
  return out;
}

/** What the page gets: the switched-off kind emptied (Settings > Display > Slideshow: Jokes, Quotes). */
export function forSettings(day: SmilesDay, s: { jokes: boolean; quotes: boolean }): SmilesDay {
  return { ...day, jokes: s.jokes ? day.jokes : [], quotes: s.quotes ? day.quotes : [] };
}

const empty = (state: SmilesDay["state"]): SmilesDay => ({ state, jokes: [], quotes: [] });
const has = (d: SmilesDay): boolean => d.jokes.length + d.quotes.length > 0;

export class WallSmiles {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private kept: { date: string; day: SmilesDay; at: number } | null = null;
  private readonly asking = new Map<string, Promise<SmilesDay>>();

  constructor(private readonly opts: HistoryOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.now = opts.now ?? Date.now;
  }

  /** The day's jokes and quotes: the kept answer while it is young enough, otherwise one ask (shared by callers). */
  async day(date: unknown): Promise<SmilesDay> {
    if (typeof date !== "string" || !DATE.test(date)) return empty("unavailable");
    const k = this.kept;
    if (k && k.date === date && this.now() - k.at < (has(k.day) ? ASK_MS : RETRY_MS)) return k.day;
    const running = this.asking.get(date);
    if (running) return running;
    const p = this.ask(date).finally(() => this.asking.delete(date));
    this.asking.set(date, p);
    return p;
  }

  private async ask(date: string): Promise<SmilesDay> {
    const before = this.kept;
    let status = 0;
    let body: Record<string, unknown> = {};
    try {
      const url = new URL("/app/smiles", this.opts.baseUrl);
      url.searchParams.set("date", date);
      const res = await this.fetchFn(url.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: "application/json", "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret },
      });
      status = res.status;
      const raw = await res.text();
      if (raw.length > 100_000) throw new Error("too large");
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      // Judged below by status.
    }
    let day: SmilesDay;
    if ((status >= 300 && status < 400) || status === 401 || status === 403) day = empty("not_allowed");
    else if (body.status === "not_configured") day = empty("not_configured");
    else if (status === 200 && body.status === "ok") day = { state: "ok", jokes: readJokes(body.jokes), quotes: readQuotes(body.quotes) };
    else day = empty("unavailable");
    // A failed ask keeps the last good answer (even yesterday's), asked again after RETRY_MS.
    if (!has(day) && before && has(before.day)) {
      this.kept = { date, day: before.day, at: this.now() - ASK_MS + RETRY_MS };
      return before.day;
    }
    this.kept = { date, day, at: this.now() };
    return day;
  }
}
