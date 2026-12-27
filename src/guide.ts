/**
 * The house guide, the Pi's side (David, 2026-12-26). This server asks Mantel's own Worker for it (GET
 * /app/room?parts=guide) every minute, so a babysitter turned on shows soon after the tap; keeps a cleaned copy; and hands it to the
 * page, which works out what today holds, and who is still here, in the household's own time zone (so a babysitter's part
 * ends on time from a kept copy too).
 *
 * Rules, as for the countdowns (countdowns.ts):
 * - Fixed https host and headers; redirects are never followed; the token is never returned, logged or put in a URL.
 * - What comes back is rebuilt field by field: hidden characters dropped, lengths capped. The page escapes it.
 * - A failed read keeps the last good guide: a house-sitter still needs it when the internet is down.
 * - The guest Wi-Fi (GET /app/room/wifi) is asked for only when someone opens its code. The answer holds the password, so
 *   it is turned into a picture here and dropped: never kept, logged, or sent to the page as text.
 */
import { qrSvg } from "./qr.js";

export const GUIDE_ICONS = ["note", "dog", "cat", "fish", "food", "medicine", "trash", "recycling", "package", "mail", "plants", "keys", "phone", "bed", "car", "house"] as const;
export type GuideIcon = (typeof GUIDE_ICONS)[number];

export type Sitter = "babysitter" | "housesitter";
export const SITTERS: readonly Sitter[] = ["babysitter", "housesitter"];

export interface GuideItem {
  id: string;
  title: string;
  icon: GuideIcon;
  text: string;
  who: Sitter[];
  when: "any" | "daily" | "weekly" | "once";
  days?: number[];
  date?: string;
  time?: string;
}
export type GuideState = "ok" | "not_configured" | "not_allowed" | "unavailable";
export interface GuideView {
  state: GuideState;
  /** When the babysitter's part ends, "YYYY-MM-DDTHH:MM" on the household's clock. */
  babysitter: string | null;
  /** The house-sitter's first and last day. */
  housesitter: { from: string; to: string } | null;
  guest: boolean;
  /** A guest network is set, so the code can be asked for. */
  wifi: boolean;
  items: GuideItem[];
}
export const NO_GUIDE = { babysitter: null, housesitter: null, guest: false, wifi: false, items: [] };
export type WifiView = { state: "ok"; name: string; qr: string } | { state: "not_set" | "unavailable" };

export interface GuideOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const CLOCK = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/;
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;
export const MAX_TITLE = 40;
export const MAX_TEXT = 500;
export const MAX_LINES = 12;
export const MAX_ITEMS = 20;

const line = (raw: string): string => raw.replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
const cap = (s: string, max: number): string => {
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : s;
};

/** One item from the Worker, or null when what it is or when it is for can't be read. An icon Mantel doesn't know is a note. */
export function readItem(v: unknown): GuideItem | null {
  if (!v || typeof v !== "object") return null;
  const i = v as Record<string, unknown>;
  if (typeof i.id !== "string" || !ID.test(i.id) || typeof i.title !== "string") return null;
  const title = cap(line(i.title), MAX_TITLE);
  if (!title) return null;
  const text = typeof i.text === "string" ? cap(i.text.split("\n").slice(0, MAX_LINES).map(line).join("\n").trim(), MAX_TEXT) : "";
  // Whom it is for: both when that can't be read, so nothing a sitter needs is hidden.
  const who = SITTERS.filter((w) => Array.isArray(i.who) && i.who.includes(w));
  const out: GuideItem = { id: i.id, title, icon: GUIDE_ICONS.includes(i.icon as GuideIcon) ? (i.icon as GuideIcon) : "note", text, who: who.length ? who : [...SITTERS], when: "any" };
  if (i.when === "weekly") {
    const days = Array.isArray(i.days) ? i.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6) : [];
    if (!days.length) return null;
    out.days = days;
  } else if (i.when === "once") {
    if (typeof i.date !== "string" || !DATE.test(i.date)) return null;
    out.date = i.date;
  } else if (i.when !== "any" && i.when !== "daily") return null;
  out.when = i.when;
  if (out.when !== "any" && typeof i.time === "string" && TIME.test(i.time)) out.time = i.time;
  return out;
}

const clock = (v: unknown): string | null => (typeof v === "string" && CLOCK.test(v) ? v : null);
function stay(v: unknown): { from: string; to: string } | null {
  const { from, to } = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return typeof from === "string" && typeof to === "string" && DATE.test(from) && DATE.test(to) ? { from, to } : null;
}

export class WallGuide {
  private view: GuideView = { state: "unavailable", ...NO_GUIDE };
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private polling: Promise<void> | null = null;

  constructor(private readonly opts: GuideOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  start(everyMs = 60_000): void {
    void this.poll();
    setInterval(() => void this.poll(), everyMs).unref();
  }

  current(): GuideView {
    return this.view;
  }

  /** One read. Never throws; overlapping calls share one request. */
  poll(): Promise<void> {
    this.polling ??= this.read().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async read(): Promise<void> {
    const { status, body } = await this.ask("/app/room?parts=guide");
    if (status === 200 && body.status === "not_configured") {
      this.view = { state: "not_configured", ...NO_GUIDE };
      return;
    }
    const g = body.guide as Record<string, unknown> | undefined;
    // An older Worker without the guide answers "ok" and no guide: nothing to show yet.
    if (status !== 200 || body.status !== "ok" || !g || !Array.isArray(g.items)) {
      this.view = { ...this.view, state: (status >= 300 && status < 400) || status === 401 || status === 403 ? "not_allowed" : "unavailable" };
      return;
    }
    const items = (g.items as unknown[]).slice(0, MAX_ITEMS).map(readItem).filter((i): i is GuideItem => i !== null);
    this.view = { state: "ok", babysitter: clock(g.babysitter), housesitter: stay(g.housesitter), guest: g.guest === true, wifi: g.wifi === true, items };
  }

  /** The guest network's name and its code as a picture. */
  async wifi(): Promise<WifiView> {
    const { status, body } = await this.ask("/app/room/wifi");
    if (status === 200 && body.status === "not_set") return { state: "not_set" };
    if (status !== 200 || body.status !== "ok" || typeof body.name !== "string" || typeof body.text !== "string" || !body.text.startsWith("WIFI:")) return { state: "unavailable" };
    try {
      return { state: "ok", name: cap(line(body.name), 32), qr: qrSvg(body.text) };
    } catch {
      return { state: "unavailable" };
    }
  }

  /** A read of the Worker: its HTTP status (0 when it can't be reached) and its JSON object, or an empty one. */
  private async ask(path: string): Promise<{ status: number; body: Record<string, unknown> }> {
    let status = 0;
    try {
      const res = await this.fetchFn(new URL(path, this.opts.baseUrl).toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: "application/json", "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret },
      });
      status = res.status;
      const raw = await res.text();
      const parsed: unknown = raw.length > 100_000 ? null : JSON.parse(raw);
      return { status, body: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {} };
    } catch {
      return { status, body: {} };
    }
  }
}
