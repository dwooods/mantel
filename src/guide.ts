/**
 * The house guide, the Pi's side (David, 2026-12-27: one page with "the contacts, things that need to get done and when they
 * need to get done"). This server asks Mantel's own Worker for it (GET /app/room?parts=guide) every minute, so a babysitter
 * turned on shows soon after the tap; keeps a cleaned copy; and hands it to the page, which works out what today holds, and
 * who is still here, in the household's own time zone (so a babysitter's part ends on time from a kept copy too).
 *
 * Rules, as for the countdowns (countdowns.ts):
 * - Fixed https host and headers; redirects are never followed; the token is never returned, logged or put in a URL.
 * - What comes back is rebuilt field by field: hidden characters dropped, lengths capped. The page escapes it.
 * - A failed read keeps the last good guide: a house-sitter still needs it when the internet is down. A copy is on disk,
 *   so it is there after a power cut too (David, 2026-12-27).
 * - A task ticked off goes to the Worker (POST /app/room/guide), which keeps it; nothing is kept here that it didn't take.
 * - The guest Wi-Fi (GET /app/room/wifi) is asked for only when someone opens the guide or the code. The answer holds the password, so
 *   it is turned into a picture here and dropped: never kept, logged, or sent to the page as text.
 */
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { qrSvg } from "./qr.js";

/** Where the copy is kept: beside the screen settings. */
export const guideFileFor = (settingsFile: string): string => path.join(path.dirname(settingsFile), "house-guide.json");

export interface GuideTask {
  id: string;
  title: string;
  when: "daily" | "weekly" | "once";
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
  contacts: string;
  notes: string;
  tasks: GuideTask[];
  /** The tasks ticked off, and the day they were: by tomorrow they count for nothing, even from an old copy. */
  day: string;
  done: string[];
}
export const NO_GUIDE = { babysitter: null, housesitter: null, guest: false, wifi: false, contacts: "", notes: "", tasks: [], day: "", done: [] };
export type WifiView = { state: "ok"; name: string; qr: string } | { state: "not_set" | "unavailable" };

export interface GuideOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Where the last good guide is kept, so a restart without internet still has it. Left out: in memory only. */
  file?: string;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const CLOCK = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/;
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;
export const MAX_TITLE = 80;
export const MAX_TEXT = 12_000;
export const MAX_LINES = 400;
export const MAX_TASKS = 40;

const line = (raw: string): string => raw.replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
const cap = (s: string, max: number): string => {
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : s;
};

const lines = (v: unknown): string => (typeof v === "string" ? cap(v.split("\n").slice(0, MAX_LINES).map(line).join("\n").trim(), MAX_TEXT) : "");

/** One task from the Worker, or null when what it is or when it is for can't be read. */
export function readTask(v: unknown): GuideTask | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  if (typeof t.id !== "string" || !ID.test(t.id) || typeof t.title !== "string") return null;
  const title = cap(line(t.title), MAX_TITLE);
  if (!title || (t.when !== "daily" && t.when !== "weekly" && t.when !== "once")) return null;
  const out: GuideTask = { id: t.id, title, when: t.when };
  if (t.when === "weekly") {
    out.days = Array.isArray(t.days) ? t.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6) : [];
    if (!out.days.length) return null;
  }
  if (t.when === "once") {
    if (typeof t.date !== "string" || !DATE.test(t.date)) return null;
    out.date = t.date;
  }
  if (typeof t.time === "string" && TIME.test(t.time)) out.time = t.time;
  return out;
}
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && ID.test(x)).slice(0, MAX_TASKS) : []);

const clock = (v: unknown): string | null => (typeof v === "string" && CLOCK.test(v) ? v : null);
function stay(v: unknown): { from: string; to: string } | null {
  const { from, to } = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return typeof from === "string" && typeof to === "string" && DATE.test(from) && DATE.test(to) ? { from, to } : null;
}

/** The Worker's guide, or the copy kept here, rebuilt field by field. Null without a list of tasks. */
function cleanGuide(v: unknown): Omit<GuideView, "state"> | null {
  const g = v as Record<string, unknown> | null | undefined;
  if (!g || typeof g !== "object" || !Array.isArray(g.tasks)) return null;
  return {
    babysitter: clock(g.babysitter), housesitter: stay(g.housesitter), guest: g.guest === true, wifi: g.wifi === true,
    contacts: lines(g.contacts), notes: lines(g.notes),
    tasks: g.tasks.slice(0, MAX_TASKS).map(readTask).filter((t): t is GuideTask => t !== null),
    day: typeof g.day === "string" && DATE.test(g.day) ? g.day : "", done: ids(g.done),
  };
}

export class WallGuide {
  private view: GuideView = { state: "unavailable", ...NO_GUIDE };
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private polling: Promise<void> | null = null;
  /** Goes up with each tick, so a read that began before it doesn't bring the old ticks back. */
  private ticks = 0;
  private saved = "";

  constructor(private readonly opts: GuideOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  start(everyMs = 60_000): void {
    void this.load().then(() => this.poll());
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

  /** The copy from before a restart, read back as carefully as the Worker's answer. Never over a guide already read. */
  async load(): Promise<void> {
    if (!this.opts.file) return;
    try {
      const kept = cleanGuide(JSON.parse(await readFile(this.opts.file, "utf8")));
      if (kept && this.view.state !== "ok") {
        this.view = { state: "unavailable", ...kept };
        this.saved = JSON.stringify(kept);
      }
    } catch {
      /* no copy yet, or not one that can be read */
    }
  }

  /** Keep a copy when it changed. It holds the family's contacts, so only this service's user can read it. Never the Wi-Fi's name or password: they aren't in the guide. */
  private async save(): Promise<void> {
    const { state: _, ...kept } = this.view;
    const text = JSON.stringify(kept);
    if (!this.opts.file || text === this.saved) return;
    const temp = path.join(path.dirname(this.opts.file), `.house-guide-${randomBytes(6).toString("hex")}.tmp`);
    try {
      await writeFile(temp, text, { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, this.opts.file);
      this.saved = text;
    } catch {
      await unlink(temp).catch(() => undefined); // tried again at the next read
    }
  }

  private async read(): Promise<void> {
    const before = this.ticks;
    const { status, body } = await this.ask("/app/room?parts=guide");
    if (status === 200 && body.status === "not_configured") {
      this.view = { state: "not_configured", ...NO_GUIDE };
      await this.save();
      return;
    }
    const g = cleanGuide(body.guide);
    // An older Worker answers "ok" with no guide, or without tasks: nothing to show yet.
    if (status !== 200 || body.status !== "ok" || !g) {
      this.view = { ...this.view, state: (status >= 300 && status < 400) || status === 401 || status === 403 ? "not_allowed" : "unavailable" };
      return;
    }
    const ticked = before === this.ticks ? {} : { day: this.view.day, done: this.view.done };
    this.view = { state: "ok", ...g, ...ticked };
    await this.save();
  }

  /** Tick a task off for `date`, the day the page shows, or take the tick back. Refused here for a task Mantel doesn't have. */
  async tick(id: unknown, on: unknown, date: unknown): Promise<{ ok: boolean; day?: string; done?: string[] }> {
    if (!this.view.tasks.some((t) => t.id === id) || typeof on !== "boolean" || typeof date !== "string" || !DATE.test(date)) return { ok: false };
    const { status, body } = await this.ask("/app/room/guide", { id, on, date });
    if (status !== 200 || body.status !== "ok") return { ok: false };
    this.ticks++;
    this.view = { ...this.view, day: date, done: ids(body.done) };
    await this.save();
    return { ok: true, day: date, done: this.view.done };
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

  /** Ask the Worker, or send it `json`: its HTTP status (0 when it can't be reached) and its JSON object, or an empty one. */
  private async ask(path: string, json?: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
    let status = 0;
    try {
      const res = await this.fetchFn(new URL(path, this.opts.baseUrl).toString(), {
        method: json ? "POST" : "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: "application/json", ...(json ? { "Content-Type": "application/json" } : {}), "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret },
        ...(json ? { body: JSON.stringify(json) } : {}),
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
