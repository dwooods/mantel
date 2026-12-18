/**
 * Family countdowns, the Pi's side (David, 2026-12-17: "build the countdown"). This server asks Mantel's own Worker for
 * them (GET /app/room?parts=countdowns) every five minutes, and at once when Settings turns them on; keeps a cleaned
 * copy; and hands it to the page, which works out the days left in the wall's own time zone.
 *
 * Rules, as for the polls (room.ts):
 * - Fixed https host and headers; redirects are never followed; the token is never returned, logged or put in a URL.
 * - What comes back is rebuilt field by field. The name is untrusted display text: control and direction-changing
 *   characters are dropped and its length capped here; the page escapes it. A look or unit the wall does not know drops
 *   that countdown rather than guessing.
 * - A failed read keeps the last good list.
 * - Settings' Countdowns Off stops the reads and shows nothing.
 */
import { qrSvg } from "./qr.js";

export const LOOKS = ["christmas", "newyear", "july4", "halloween", "thanksgiving", "easter", "valentines", "stpatricks", "hanukkah", "lunarnewyear", "diwali", "birthday", "graduation", "baby", "wedding", "anniversary", "retirement", "pet", "moving", "visitors", "schoolstart", "summer", "trip", "vacation", "camping", "ski", "themepark", "show", "gameday", "party", "celebration", "plain"] as const;
export type Look = (typeof LOOKS)[number];
export type Unit = "days" | "sleeps";

export interface WallCountdown {
  id: string;
  name: string;
  date: string;
  look: Look;
  unit: Unit;
  /** "HH:MM" on the day, or missing for all day. */
  time?: string;
  /** Checkpoints before the day, at most three. */
  milestones?: { name: string; date: string }[];
  /** The day it was added (where the wall's path starts); missing from an older Worker. */
  added?: string;
}

export type CountdownsState = "ok" | "not_configured" | "not_allowed" | "unavailable" | "off";

export interface CountdownsOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  enabled: () => boolean;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;
export const MAX_NAME = 30;
export const MAX_MILESTONE = 24;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MAX_KEPT = 12;

/** One countdown from the Worker, or null if any field is wrong. */
export function readCountdown(v: unknown): WallCountdown | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  if (typeof c.id !== "string" || !ID.test(c.id)) return null;
  if (typeof c.name !== "string") return null;
  const chars = Array.from(c.name.replace(HIDDEN, " ").replace(/\s+/g, " ").trim());
  if (chars.length === 0) return null;
  const name = chars.length > MAX_NAME ? `${chars.slice(0, MAX_NAME - 1).join("").trimEnd()}…` : chars.join("");
  if (typeof c.date !== "string" || !DATE.test(c.date)) return null;
  if (!LOOKS.includes(c.look as Look) || (c.unit !== "days" && c.unit !== "sleeps")) return null;
  const out: WallCountdown = { id: c.id, name, date: c.date, look: c.look as Look, unit: c.unit };
  // The extras are optional: a wrong one is dropped on its own, the countdown stays.
  if (typeof c.time === "string" && TIME.test(c.time)) out.time = c.time;
  if (typeof c.added === "string" && DATE.test(c.added) && c.added <= c.date) out.added = c.added;
  if (Array.isArray(c.milestones)) {
    const ms = c.milestones.slice(0, 3).map((m) => {
      if (!m || typeof m !== "object") return null;
      const r = m as Record<string, unknown>;
      if (typeof r.date !== "string" || !DATE.test(r.date) || r.date >= (c.date as string) || typeof r.name !== "string") return null;
      const n = cleanName(r.name, MAX_MILESTONE);
      return n ? { name: n, date: r.date } : null;
    }).filter((m): m is { name: string; date: string } => m !== null);
    if (ms.length) out.milestones = ms;
  }
  return out;
}

function cleanName(raw: string, max: number): string | null {
  const chars = Array.from(raw.replace(HIDDEN, " ").replace(/\s+/g, " ").trim());
  if (chars.length === 0) return null;
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : chars.join("");
}

export class WallCountdowns {
  private list: WallCountdown[] = [];
  private state: CountdownsState = "unavailable";
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private polling: Promise<void> | null = null;

  constructor(private readonly opts: CountdownsOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  start(everyMs = 5 * 60_000): void {
    void this.poll();
    setInterval(() => void this.poll(), everyMs).unref();
  }

  /** A code to the phones' Countdowns page on the Worker's own host (personal config, never in the repo), or null. */
  phoneQr(): string | null {
    try {
      return qrSvg(new URL("/app/countdowns", this.opts.baseUrl).toString());
    } catch {
      return null;
    }
  }

  /** One read. Never throws; overlapping calls share one request. */
  poll(): Promise<void> {
    this.polling ??= this.read().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async read(): Promise<void> {
    if (!this.opts.enabled()) {
      this.state = "off";
      return;
    }
    let status = 0;
    let body: Record<string, unknown> = {};
    try {
      const url = new URL("/app/room", this.opts.baseUrl);
      url.searchParams.set("parts", "countdowns");
      const res = await this.fetchFn(url.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: "application/json", "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret },
      });
      status = res.status;
      const raw = await res.text();
      if (raw.length > 50_000) throw new Error("too large");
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
    // An older Worker without countdowns answers "ok" with no list: keep nothing, say unavailable.
    if (status !== 200 || body.status !== "ok" || !Array.isArray(body.countdowns)) {
      this.state = "unavailable";
      return;
    }
    this.list = (body.countdowns as unknown[])
      .slice(0, MAX_KEPT)
      .map(readCountdown)
      .filter((c): c is WallCountdown => c !== null)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    this.state = "ok";
  }

  /** What the page shows. Nothing while Countdowns is off. */
  current(): { state: CountdownsState; countdowns: WallCountdown[] } {
    if (!this.opts.enabled()) return { state: "off", countdowns: [] };
    return { state: this.state, countdowns: this.list };
  }
}
