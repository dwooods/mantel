/**
 * Today in history, the Pi's side (David, 2026-12-14: pulled live, kept in a store, nothing shown when nothing answers).
 * The page asks this server for a day (GET /api/history?day=MM-DD); this server asks Mantel's own Worker
 * (GET /app/history?day=MM-DD, the display's token), which pulls from Wikipedia and keeps every day it pulled
 * (worker/history.ts). The answer is kept here per day, so the Worker is asked at most once every ASK_MS for a day that
 * has lines, and once every RETRY_MS for one that has none.
 *
 * Rules, as for texts and polls: fixed host and headers, redirects never followed, the token never returned or logged.
 * The answer is rebuilt field by field; the text is untrusted display text (hidden characters dropped, lengths capped
 * here; the page escapes it). A failed ask keeps the last good answer for that day.
 */

export interface HistoryLine {
  y: number;
  t: string;
}
export interface HistoryDay {
  /** "ok": the Worker answered (lines may be empty); "not_configured" | "not_allowed" | "unavailable": it did not. */
  state: "ok" | "not_configured" | "not_allowed" | "unavailable";
  lines: HistoryLine[];
  credit: string | null;
}

export interface HistoryOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

/** A day with lines is asked for again after this long (the Worker keeps it a week; this only notices a newer pull). */
export const ASK_MS = 6 * 60 * 60 * 1000;
/** A day with no lines, or a failed ask, is tried again after this long. */
export const RETRY_MS = 15 * 60 * 1000;
export const MAX_LINES = 12;
export const MAX_TEXT = 200;
export const MAX_CREDIT = 80;
const DAY = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

function clean(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
  return s.length === 0 || s.length > max ? null : s;
}

/** The Worker's answer, rebuilt: only whole lines with an integer year and short text. */
export function readLines(v: unknown): HistoryLine[] {
  if (!Array.isArray(v)) return [];
  const out: HistoryLine[] = [];
  for (const l of v.slice(0, MAX_LINES)) {
    if (!l || typeof l !== "object") continue;
    const y = (l as Record<string, unknown>).y;
    const t = clean((l as Record<string, unknown>).t, MAX_TEXT);
    if (typeof y === "number" && Number.isInteger(y) && y !== 0 && t) out.push({ y, t });
  }
  return out;
}

export class WallHistory {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private readonly kept = new Map<string, { day: HistoryDay; at: number }>();
  private readonly asking = new Map<string, Promise<HistoryDay>>();

  constructor(private readonly opts: HistoryOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.now = opts.now ?? Date.now;
  }

  /** The day's lines: the kept answer while it is young enough, otherwise one ask of the Worker (shared by callers). */
  async day(key: unknown): Promise<HistoryDay> {
    if (typeof key !== "string" || !DAY.test(key)) return { state: "unavailable", lines: [], credit: null };
    const kept = this.kept.get(key);
    if (kept) {
      const age = this.now() - kept.at;
      if (age < (kept.day.lines.length > 0 ? ASK_MS : RETRY_MS)) return kept.day;
    }
    const running = this.asking.get(key);
    if (running) return running;
    const p = this.ask(key).finally(() => this.asking.delete(key));
    this.asking.set(key, p);
    return p;
  }

  private async ask(key: string): Promise<HistoryDay> {
    const before = this.kept.get(key);
    let status = 0;
    let body: Record<string, unknown> = {};
    try {
      const url = new URL("/app/history", this.opts.baseUrl);
      url.searchParams.set("day", key);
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
    let day: HistoryDay;
    if ((status >= 300 && status < 400) || status === 401 || status === 403) day = { state: "not_allowed", lines: [], credit: null };
    else if (body.status === "not_configured") day = { state: "not_configured", lines: [], credit: null };
    else if (status === 200 && body.status === "ok") {
      const lines = readLines(body.lines);
      day = { state: "ok", lines, credit: lines.length ? clean(body.credit, MAX_CREDIT) : null };
    } else day = { state: "unavailable", lines: [], credit: null };
    // A failed ask keeps the last good lines for the day, tried again after RETRY_MS.
    if (day.lines.length === 0 && before && before.day.lines.length > 0) {
      this.kept.set(key, { day: before.day, at: this.now() - ASK_MS + RETRY_MS });
      return before.day;
    }
    this.kept.set(key, { day, at: this.now() });
    // Only a few days are ever asked for; forget all but the latest few.
    while (this.kept.size > 4) this.kept.delete(this.kept.keys().next().value as string);
    return day;
  }
}
