/**
 * The family room, the Pi's side (polls, David 2026-12-12; trivia will join it): this server asks Mantel's own Worker
 * for the room (GET /app/room?parts=polls) every 30 seconds, and sooner when the page asks for a fresh read (a poll's
 * sheet is open), keeps a cleaned copy for the page, and remembers which polls were dismissed on this wall.
 *
 * Rules, as for texts (texts.ts):
 * - Fixed https host and headers; redirects are never followed; the token is never returned, logged or put in a URL.
 * - What comes back is rebuilt field by field. The question, choices and names are untrusted display text: control
 *   and direction-changing characters are dropped and lengths capped here; the page escapes them.
 * - A failed read keeps the last good list.
 * - Settings' Polls Off stops the reads and shows nothing, and refuses votes.
 * - Votes are cast here (David, 2026-12-13: "no vote on the phone, just on Mantel"): POST /app/room/vote with the
 *   display's token, a choice and a name from the poll's own list. The answer's poll replaces the kept copy.
 * - A fresh read is never asked for more than once every FRESH_MS, however often the page asks.
 */
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export interface WallChoice {
  text: string;
  votes: number;
  who: string[];
}
export interface WallPoll {
  id: string;
  question: string;
  by: string;
  at: number;
  open: boolean;
  closesAt: number | null;
  closedAt: number | null;
  choices: WallChoice[];
  voted: number;
  of: number;
  /** Who may vote: the people on the calendar when the poll was added (the wall's name step). */
  names: string[];
  winners: number[];
}

export type RoomState = "ok" | "not_configured" | "not_allowed" | "unavailable" | "off";

export interface RoomOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  dismissedFile: string | null;
  enabled: () => boolean;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;
export const MAX_QUESTION = 80;
export const MAX_CHOICE = 40;
export const MAX_NAME = 40;
/** The soonest a page-asked read follows the last one. */
export const FRESH_MS = 2000;
const DAY = 24 * 3600_000;

function clean(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(s);
  if (chars.length === 0) return null;
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : s;
}
const count = (v: unknown, max: number): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null);
const time = (v: unknown, now: number): number | null | undefined =>
  v === null ? null : typeof v === "number" && Number.isFinite(v) && v > now - 30 * DAY && v < now + 30 * DAY ? v : undefined;

/** One poll from the Worker, or null if any field is wrong. */
export function readPoll(v: unknown, now: number): WallPoll | null {
  if (!v || typeof v !== "object") return null;
  const p = v as Record<string, unknown>;
  if (typeof p.id !== "string" || !ID.test(p.id) || typeof p.open !== "boolean") return null;
  const question = clean(p.question, MAX_QUESTION);
  const by = clean(p.by, MAX_NAME);
  const at = time(p.at, now);
  const closesAt = time(p.closesAt, now);
  const closedAt = time(p.closedAt, now);
  if (!question || !by || typeof at !== "number" || closesAt === undefined || closedAt === undefined) return null;
  if (p.open !== (closedAt === null)) return null;
  if (!Array.isArray(p.choices) || p.choices.length < 2 || p.choices.length > 6) return null;
  const choices: WallChoice[] = [];
  for (const c of p.choices as unknown[]) {
    if (!c || typeof c !== "object") return null;
    const r = c as Record<string, unknown>;
    const text = clean(r.text, MAX_CHOICE);
    const votes = count(r.votes, 50);
    if (!text || votes === null || !Array.isArray(r.who) || r.who.length > 50) return null;
    const who = (r.who as unknown[]).map((n) => clean(n, MAX_NAME)).filter((n): n is string => n !== null);
    choices.push({ text, votes, who });
  }
  const voted = count(p.voted, 50);
  const of = count(p.of, 50);
  if (voted === null || of === null || !Array.isArray(p.winners)) return null;
  const winners = (p.winners as unknown[]).filter((i): i is number => count(i, choices.length - 1) !== null);
  // A name that does not come back clean is left out rather than shown changed: the Worker checks it exactly.
  const names = Array.isArray(p.names) ? (p.names as unknown[]).slice(0, 20).filter((n): n is string => typeof n === "string" && clean(n, MAX_NAME) === n) : [];
  return { id: p.id, question, by, at, open: p.open, closesAt, closedAt, choices, voted, of, names, winners: p.open ? [] : winners };
}

export class WallRoom {
  private list: WallPoll[] = [];
  private dismissed = new Set<string>();
  private state: RoomState = "unavailable";
  private readAt = 0;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private loaded: Promise<void> | null = null;
  private saving: Promise<unknown> = Promise.resolve();
  private polling: Promise<void> | null = null;

  constructor(private readonly opts: RoomOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.now = opts.now ?? Date.now;
  }

  /** The phones' Polls page on the Worker's own host (personal config, never in the repo), for the wall's code. */
  phoneUrl(): string | null {
    try {
      return new URL("/app/polls", this.opts.baseUrl).toString();
    } catch {
      return null;
    }
  }

  start(everyMs = 30_000): void {
    void this.poll();
    setInterval(() => void this.poll(), everyMs).unref();
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      if (!this.opts.dismissedFile) return;
      try {
        const ids: unknown = JSON.parse(await readFile(this.opts.dismissedFile, "utf8"));
        if (Array.isArray(ids)) for (const id of ids.slice(0, 100)) if (typeof id === "string" && ID.test(id)) this.dismissed.add(id);
      } catch {
        // Missing or unreadable: nothing dismissed.
      }
    })();
    return this.loaded;
  }

  /** One read. Never throws; overlapping calls share one request. */
  poll(): Promise<void> {
    this.polling ??= this.read().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  /** A read now if the last one started at least FRESH_MS ago (a poll's sheet is open), else the one in flight or nothing. */
  async fresh(): Promise<void> {
    if (this.polling) return this.polling;
    if (this.now() - this.readAt < FRESH_MS) return;
    return this.poll();
  }

  private async read(): Promise<void> {
    this.readAt = this.now();
    await this.load();
    if (!this.opts.enabled()) {
      this.state = "off";
      return;
    }
    let status = 0;
    let body: Record<string, unknown> = {};
    try {
      const url = new URL("/app/room", this.opts.baseUrl);
      url.searchParams.set("parts", "polls");
      const res = await this.fetchFn(url.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: "application/json", "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret },
      });
      status = res.status;
      const raw = await res.text();
      if (raw.length > 200_000) throw new Error("too large");
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      if (status === 0) {
        this.state = "unavailable";
        return;
      }
    }
    if ((status >= 300 && status < 400) || status === 401 || status === 403) {
      this.state = "not_allowed";
      return;
    }
    if (body.status === "not_configured") {
      this.state = "not_configured";
      this.list = [];
      return;
    }
    if (status !== 200 || body.status !== "ok" || !Array.isArray(body.polls)) {
      this.state = "unavailable";
      return;
    }
    const now = this.now();
    this.list = (body.polls as unknown[])
      .slice(0, 20)
      .map((p) => readPoll(p, now))
      .filter((p): p is WallPoll => p !== null);
    this.state = "ok";
    const live = new Set(this.list.map((p) => p.id));
    const before = this.dismissed.size;
    for (const id of this.dismissed) if (!live.has(id)) this.dismissed.delete(id);
    if (this.dismissed.size !== before) await this.save();
  }

  /**
   * Cast one vote at the Worker. Refused here, without a request, for a poll or name this wall does not have, or while
   * Polls is off. On success the poll in the answer replaces the kept one.
   */
  async vote(id: unknown, choice: unknown, name: unknown): Promise<{ ok: boolean; reason?: string; poll?: WallPoll }> {
    if (!this.opts.enabled()) return { ok: false, reason: "off" };
    const poll = this.list.find((p) => p.id === id);
    if (!poll || typeof name !== "string" || !poll.names.includes(name)) return { ok: false, reason: "bad_input" };
    if (typeof choice !== "number" || !Number.isInteger(choice) || choice < 0 || choice >= poll.choices.length) return { ok: false, reason: "bad_input" };
    let status = 0;
    let body: Record<string, unknown> = {};
    try {
      const res = await this.fetchFn(new URL("/app/room/vote", this.opts.baseUrl).toString(), {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: "application/json", "Content-Type": "application/json", "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret },
        body: JSON.stringify({ id: poll.id, choice, name }),
      });
      status = res.status;
      const raw = await res.text();
      if (raw.length > 20_000) throw new Error("too large");
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      if (status === 0) return { ok: false, reason: "unavailable" };
    }
    if ((status >= 300 && status < 400) || status === 401 || status === 403) return { ok: false, reason: "not_allowed" };
    const fresh = body.poll === undefined ? null : readPoll(body.poll, this.now());
    if (fresh && fresh.id === poll.id) this.list = this.list.map((p) => (p.id === fresh.id ? fresh : p));
    if (body.status === "ok" && fresh) return { ok: true, poll: fresh };
    return { ok: false, reason: typeof body.status === "string" && /^[a-z_]{1,20}$/.test(body.status) ? body.status : "unavailable" };
  }

  /** What the page shows: the polls not dismissed here. Nothing while Polls is off. */
  current(): { state: RoomState; polls: WallPoll[]; hidden: number } {
    if (!this.opts.enabled()) return { state: "off", polls: [], hidden: 0 };
    return {
      state: this.state,
      polls: this.list.filter((p) => !this.dismissed.has(p.id)),
      // Open polls closed with x on this wall: the Calendar's Polls button brings them back (David, 2026-12-13).
      hidden: this.list.filter((p) => p.open && this.dismissed.has(p.id)).length,
    };
  }

  /** Bring back every poll hidden on this wall. Returns the newest open one's id, for its sheet, or null. */
  async restore(): Promise<string | null> {
    await this.load();
    const back = this.list.filter((p) => p.open && this.dismissed.has(p.id)).sort((a, b) => b.at - a.at);
    if (back.length === 0) return null;
    for (const p of back) this.dismissed.delete(p.id);
    await this.save();
    return back[0]!.id;
  }

  /** Hide one poll on this wall (phones still see it). False for an id this wall does not have. */
  async dismiss(id: unknown): Promise<boolean> {
    await this.load();
    if (typeof id !== "string" || !this.list.some((p) => p.id === id)) return false;
    this.dismissed.add(id);
    await this.save();
    return true;
  }

  private save(): Promise<unknown> {
    const file = this.opts.dismissedFile;
    if (!file) return Promise.resolve();
    const run = this.saving.then(async () => {
      const temp = path.join(path.dirname(file), `.room-${randomBytes(6).toString("hex")}.tmp`);
      try {
        await writeFile(temp, JSON.stringify([...this.dismissed]) + "\n", { mode: 0o600 });
        await chmod(temp, 0o600);
        await rename(temp, file);
      } catch {
        await unlink(temp).catch(() => {});
      }
    });
    this.saving = run.catch(() => undefined);
    return run;
  }
}

/** The dismissed-polls file beside the settings file, or null when settings are in memory only. */
export function roomDismissedFileFor(settingsFile: string | null): string | null {
  return settingsFile ? path.join(path.dirname(settingsFile), "room-dismissed.json") : null;
}
