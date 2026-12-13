/**
 * Family trivia, the Pi's side (the games thread; David, 2026-12-12/13). The game lives in the Worker's family room;
 * this server reads it (GET /app/room?parts=trivia) only while the wall's Trivia screen is open, at most once every
 * FRESH_MS however often the page asks, and passes the wall's buttons on (POST /app/room/trivia) with the display's
 * token. Nothing is read in the background, so trivia costs nothing while nobody plays.
 *
 * Rules, as for the room's polls (room.ts):
 * - Fixed host and headers; redirects never followed; the token is never returned, logged or put in a URL.
 * - What comes back is rebuilt field by field: question, answers and names are untrusted display text, cleaned and
 *   capped here and escaped by the page.
 * - A failed read keeps the last good game for a short while (STALE_MS), then shows the trouble.
 */

export type TriviaPhase = "lobby" | "question" | "reveal" | "done";
export type TriviaState = "ok" | "not_configured" | "not_allowed" | "unavailable";

export interface TriviaPlayer {
  name: string;
  score: number;
  answered: boolean;
  picked: number | null;
  gained: number;
}

export interface TriviaGame {
  id: string;
  phase: TriviaPhase;
  cat: string;
  number: number;
  of: number;
  question: string | null;
  answers: string[];
  right: number | null;
  /** When this phase ends, on this server's clock (the Worker's ms-left added to when the read came back). */
  endsAt: number;
  players: TriviaPlayer[];
  winners: string[];
}

export interface TriviaRead {
  state: TriviaState;
  game: TriviaGame | null;
  wins: { name: string; wins: number }[];
  /** A credit line for extra questions the game in play uses, when the Worker sends one. */
  credit?: string;
}

export interface TriviaOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

export const FRESH_MS = 1000;
export const STALE_MS = 15_000;
export const MAX_Q = 200;
export const MAX_A = 60;
export const MAX_NAME = 40;
export const CATEGORY_KEYS = ["mix", "science", "geography", "history", "sports", "movies", "music", "games", "animals", "books"] as const;
const PHASES: readonly string[] = ["lobby", "question", "reveal", "done"];
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

function clean(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(s);
  if (chars.length === 0) return null;
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : s;
}
const int = (v: unknown, min: number, max: number): number | null => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null);

/** The game from the Worker, or null if any field is wrong. `now` is when the read came back. */
export function readGame(v: unknown, now: number): TriviaGame | null {
  if (!v || typeof v !== "object") return null;
  const g = v as Record<string, unknown>;
  if (typeof g.id !== "string" || !ID.test(g.id) || typeof g.phase !== "string" || !PHASES.includes(g.phase)) return null;
  const phase = g.phase as TriviaPhase;
  const cat = typeof g.cat === "string" && (CATEGORY_KEYS as readonly string[]).includes(g.cat) ? g.cat : null;
  const of = int(g.of, 1, 50);
  const number = of === null ? null : int(g.number, 0, of);
  const leftMs = int(g.leftMs, 0, 3_600_000);
  if (!cat || of === null || number === null || leftMs === null) return null;
  const question = g.question === null ? null : clean(g.question, MAX_Q);
  if (!Array.isArray(g.answers) || !Array.isArray(g.players) || !Array.isArray(g.winners)) return null;
  const answers = (g.answers as unknown[]).map((a) => clean(a, MAX_A));
  if (answers.some((a) => a === null)) return null;
  if (phase !== "lobby" && (question === null || answers.length !== 4)) return null;
  const right = g.right === null ? null : int(g.right, 0, 3);
  // The right answer is shown only once its question is over.
  if (right !== null && phase === "question") return null;
  const players: TriviaPlayer[] = [];
  for (const p of (g.players as unknown[]).slice(0, 12)) {
    if (!p || typeof p !== "object") return null;
    const r = p as Record<string, unknown>;
    const name = clean(r.name, MAX_NAME);
    const score = int(r.score, 0, 100_000);
    const gained = int(r.gained, 0, 100);
    const picked = r.picked === null ? null : int(r.picked, 0, 3);
    if (!name || score === null || gained === null || typeof r.answered !== "boolean" || (r.picked !== null && picked === null)) return null;
    players.push({ name, score, answered: r.answered, picked, gained });
  }
  const winners = (g.winners as unknown[]).slice(0, 12).map((n) => clean(n, MAX_NAME)).filter((n): n is string => n !== null);
  return { id: g.id, phase, cat, number, of, question, answers: answers as string[], right, endsAt: now + leftMs, players, winners };
}

function readWins(v: unknown): { name: string; wins: number }[] {
  if (!Array.isArray(v)) return [];
  return v
    .slice(0, 30)
    .map((w) => {
      const r = (w && typeof w === "object" ? w : {}) as Record<string, unknown>;
      const name = clean(r.name, MAX_NAME);
      const wins = int(r.wins, 1, 100_000);
      return name && wins !== null ? { name, wins } : null;
    })
    .filter((w): w is { name: string; wins: number } => w !== null);
}

export class WallTrivia {
  private last: TriviaRead = { state: "unavailable", game: null, wins: [] };
  private goodAt = 0;
  private readAt = 0;
  private reading: Promise<void> | null = null;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => number;

  constructor(private readonly opts: TriviaOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 8000;
    this.now = opts.now ?? Date.now;
  }

  private headers(json: boolean): Record<string, string> {
    return { Accept: "application/json", ...(json ? { "Content-Type": "application/json" } : {}), "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret };
  }

  /** One call to the Worker; the parsed body and status, or status 0 when it never answered. */
  private async call(path: string, body?: string): Promise<{ status: number; body: Record<string, unknown> }> {
    let status = 0;
    let out: Record<string, unknown> = {};
    try {
      const url = new URL(path, this.opts.baseUrl);
      const res = await this.fetchFn(url.toString(), {
        method: body === undefined ? "GET" : "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: this.headers(body !== undefined),
        ...(body === undefined ? {} : { body }),
      });
      status = res.status;
      const raw = await res.text();
      if (raw.length > 100_000) throw new Error("too large");
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) out = parsed as Record<string, unknown>;
    } catch {
      // status stays what the server said, or 0.
    }
    return { status, body: out };
  }

  /** Take in what the Worker said about the game (a read, or the answer to a button). */
  private take(status: number, body: Record<string, unknown>, part: unknown): void {
    if ((status >= 300 && status < 400) || status === 401 || status === 403) {
      this.last = { state: "not_allowed", game: null, wins: [] };
      return;
    }
    if (body.status === "not_configured") {
      this.last = { state: "not_configured", game: null, wins: [] };
      return;
    }
    const t = part && typeof part === "object" ? (part as Record<string, unknown>) : null;
    if (status !== 200 || !t) {
      // Keep the last good game a little while: one slow read should not blank the screen mid-question.
      if (this.now() - this.goodAt > STALE_MS) this.last = { ...this.last, state: "unavailable" };
      return;
    }
    const now = this.now();
    const game = t.game === null ? null : readGame(t.game, now);
    if (t.game !== null && game === null) {
      if (now - this.goodAt > STALE_MS) this.last = { ...this.last, state: "unavailable" };
      return;
    }
    const credit = typeof t.credit === "string" && t.credit.length > 0 && t.credit.length <= 100 && !HIDDEN.test(t.credit) ? t.credit : null;
    this.last = { state: "ok", game, wins: readWins(t.wins), ...(credit ? { credit } : {}) };
    this.goodAt = now;
  }

  private async read(): Promise<void> {
    this.readAt = this.now();
    const { status, body } = await this.call("/app/room?parts=trivia");
    this.take(status, body, body.status === "ok" ? body.trivia : null);
  }

  /** The game, read fresh if the last read is FRESH_MS old. Overlapping calls share one request. */
  async current(): Promise<TriviaRead> {
    if (!this.reading && this.now() - this.readAt >= FRESH_MS) {
      this.reading = this.read().finally(() => {
        this.reading = null;
      });
    }
    if (this.reading) await this.reading;
    return this.last;
  }

  /** A wall button: new (with a category and count), start or end. Answers the outcome and the game after it. */
  async act(fields: Record<string, unknown>): Promise<{ ok: boolean; reason?: string } & TriviaRead> {
    const action = fields.action;
    let payload: Record<string, unknown>;
    if (action === "new") {
      if (typeof fields.cat !== "string" || !(CATEGORY_KEYS as readonly string[]).includes(fields.cat) || (fields.count !== 10 && fields.count !== 20)) return { ok: false, reason: "bad_input", ...this.last };
      payload = { action, cat: fields.cat, count: fields.count };
    } else if (action === "start" || action === "end") payload = { action };
    else return { ok: false, reason: "bad_input", ...this.last };
    const { status, body } = await this.call("/app/room/trivia", JSON.stringify(payload));
    if (status === 0) return { ok: false, reason: "unavailable", ...this.last };
    this.take(status, body, body.trivia);
    this.readAt = this.now();
    const outcome = typeof body.status === "string" && /^[a-z_]{1,20}$/.test(body.status) ? body.status : "unavailable";
    return outcome === "ok" ? { ok: true, ...this.last } : { ok: false, reason: outcome, ...this.last };
  }
}
