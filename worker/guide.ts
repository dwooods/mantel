/**
 * The house guide (David, 2026-12-26: "Can these be instructions. Key events, what to do feeding dogs, packages coming,
 * trash day"): what a babysitter or a house-sitter needs to know. The family types it on a phone (guide-page.ts);
 * Mantel shows all of it behind a tile, and, while someone is here, their part of today on the calendar. It lives in the
 * family room (family-room.ts). Nothing here touches Skylight, and nothing is looked up: a package is an item someone typed.
 *
 * Rules kept here, so the room and the page agree:
 * - An item is a title, an icon, instructions, and when it is for: any time, every day, some days of the week, or one
 *   day. All but "any time" may have a time. An item for one day is gone the day after.
 * - An item is for the babysitter, the house-sitter, or both.
 * - Who is here (David, 2026-12-26: "a babysitter watching the kids for the night or house-sitter watching house for a
 *   couple of days or a guest is over for WiFi"): three switches of their own, so tonight's babysitter does not undo next
 *   week's house-sitter. A babysitter ends by itself at 6 the next morning, a house-sitter after their last day; a guest
 *   stays until someone turns it off. Times are the household's own wall clock, compared as text ("2026-12-27T06:00").
 * - Title and instructions are family text: cleaned here, escaped by every screen.
 * - The guest Wi-Fi's password is written, never read back to a phone. Only the display's token may fetch the text that
 *   Mantel turns into a code (GET /app/room/wifi). It is never logged.
 */
import { daysBetween } from "./countdowns";
import { cleanLine } from "./family-room";
import { GUIDE_ICONS, type GuideIcon } from "./guide-icons";

export { GUIDE_ICONS, type GuideIcon } from "./guide-icons";

export const MAX_GUIDE_TITLE = 40;
export const MAX_GUIDE_TEXT = 500;
export const MAX_GUIDE_LINES = 12;
export const MAX_GUIDE_ITEMS = 20;
/** How far ahead an item for one day may be: a year. */
export const MAX_GUIDE_AHEAD = 366;

export const SITTERS = ["babysitter", "housesitter"] as const;
export type Sitter = (typeof SITTERS)[number];

export const WHENS = ["any", "daily", "weekly", "once"] as const;
export type When = (typeof WHENS)[number];

export interface GuideItem {
  id: string;
  title: string;
  icon: GuideIcon;
  /** The instructions, lines kept. May be empty: "Trash out" says it all. */
  text: string;
  /** Who needs it: one or both. */
  who: Sitter[];
  when: When;
  /** weekly: days of the week, 0 Sunday to 6 Saturday, in order. */
  days?: number[];
  /** once: YYYY-MM-DD in the household's zone. */
  date?: string;
  /** "HH:MM", never on "any". */
  time?: string;
  /** When it was added: a steady order between two alike. */
  at: number;
}

export interface GuideInput {
  title: unknown;
  icon: unknown;
  text: unknown;
  who: unknown[];
  when: unknown;
  days: unknown[];
  date: unknown;
  time: unknown;
}
export type GuideCode = "bad_title" | "bad_text" | "bad_who" | "bad_days" | "bad_date" | "bad_time" | "bad_input";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Several lines of family text, each cleaned; runs of blank lines become one. Null when too long. */
export function cleanLines(v: unknown): string | null {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") return null;
  const text = v
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => cleanLine(l, Infinity) ?? "")
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return Array.from(text).length > MAX_GUIDE_TEXT || text.split("\n").length > MAX_GUIDE_LINES ? null : text;
}

/** An item's fields checked against `today`, or why they can't be saved. Fields that don't belong to its "when" are dropped. */
export function checkGuide(input: GuideInput, today: string): { ok: true; value: Omit<GuideItem, "id" | "at"> } | { ok: false; code: GuideCode } {
  const title = cleanLine(input.title, MAX_GUIDE_TITLE);
  if (!title) return { ok: false, code: "bad_title" };
  const text = cleanLines(input.text);
  if (text === null) return { ok: false, code: "bad_text" };
  const icon = GUIDE_ICONS.find((i) => i.key === input.icon)?.key;
  const when = WHENS.find((w) => w === input.when);
  if (!icon || !when) return { ok: false, code: "bad_input" };
  const who = SITTERS.filter((w) => input.who.includes(w));
  if (!who.length) return { ok: false, code: "bad_who" };
  const value: Omit<GuideItem, "id" | "at"> = { title, icon, text, who, when };
  if (when === "weekly") {
    const days = [...new Set(input.days.map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    if (!days.length) return { ok: false, code: "bad_days" };
    value.days = days;
  }
  if (when === "once") {
    const ahead = typeof input.date === "string" ? daysBetween(today, input.date) : null;
    if (ahead === null || ahead < 0 || ahead > MAX_GUIDE_AHEAD) return { ok: false, code: "bad_date" };
    value.date = input.date as string;
  }
  if (when !== "any" && input.time !== undefined && input.time !== "") {
    if (typeof input.time !== "string" || !TIME.test(input.time)) return { ok: false, code: "bad_time" };
    value.time = input.time;
  }
  return { ok: true, value };
}

/** Every day, then days of the week, then single days by date, then any time; by time inside each, then as added. */
export function guideOrder(a: GuideItem, b: GuideItem): number {
  const rank: Record<When, number> = { daily: 0, weekly: 1, once: 2, any: 3 };
  return rank[a.when] - rank[b.when] || (a.date ?? "").localeCompare(b.date ?? "") || (a.time ?? "").localeCompare(b.time ?? "") || a.at - b.at;
}

// ----- who is here -----

export interface GuideHere {
  /** When the babysitter's part ends, "YYYY-MM-DDTHH:MM" on the household's clock; null when none is here. */
  babysitter: string | null;
  /** The house-sitter's first and last day. It may be days ahead. */
  housesitter: { from: string; to: string } | null;
  guest: boolean;
}
export const NOBODY: GuideHere = { babysitter: null, housesitter: null, guest: false };

/** The household's clock as text, so two times compare as they read. */
export function clockIn(tz: string, now: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** 6 the next morning. Turned on after midnight, that is this same morning; from 4 on it is tomorrow's. */
export function babysitterEnds(clock: string): string {
  const day = clock.slice(0, 10);
  if (clock.slice(11) < "04:00") return `${day}T06:00`;
  return `${new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)}T06:00`;
}

/** What still holds at `clock`: a babysitter or a house-sitter whose time is over is gone. */
export function stillHere(here: GuideHere, clock: string): GuideHere {
  return {
    babysitter: here.babysitter !== null && here.babysitter > clock ? here.babysitter : null,
    housesitter: here.housesitter !== null && here.housesitter.to >= clock.slice(0, 10) ? here.housesitter : null,
    guest: here.guest,
  };
}

/** A house-sitter's days: from today on, in order, a year ahead at most. */
export function checkStay(from: unknown, to: unknown, today: string): { from: string; to: string } | null {
  if (typeof from !== "string" || typeof to !== "string") return null;
  const start = daysBetween(today, from);
  const end = daysBetween(from, to);
  const last = daysBetween(today, to);
  return start !== null && end !== null && last !== null && end >= 0 && last >= 0 && last <= MAX_GUIDE_AHEAD ? { from, to } : null;
}

// ----- the guest Wi-Fi -----

export interface GuestWifi {
  name: string;
  /** Null for a network with no password. */
  password: string | null;
}
export type WifiCode = "bad_wifi_name" | "bad_wifi_password";

const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069]/;

/**
 * A network name (1 to 32 bytes) and its password (8 to 63 plain characters, or 64 hex digits), as Wi-Fi itself allows.
 * Kept exactly as typed: a space at either end is refused, not trimmed, because one would make the code join nothing.
 */
export function checkWifi(input: { name: unknown; password: unknown; open: boolean }): { ok: true; value: GuestWifi } | { ok: false; code: WifiCode } {
  const { name, password } = input;
  if (typeof name !== "string" || !name || name !== name.trim() || HIDDEN.test(name) || new TextEncoder().encode(name).length > 32) return { ok: false, code: "bad_wifi_name" };
  if (input.open) return { ok: true, value: { name, password: null } };
  if (typeof password !== "string" || password !== password.trim() || !(/^[\x20-\x7E]{8,63}$/.test(password) || /^[0-9a-fA-F]{64}$/.test(password))) return { ok: false, code: "bad_wifi_password" };
  return { ok: true, value: { name, password } };
}

/** The text a phone's camera reads to join: at most 208 bytes, so it fits Mantel's codes (src/qr.ts holds 213). */
export function wifiText(w: GuestWifi): string {
  const esc = (s: string): string => s.replace(/[\\;,:"]/g, "\\$&");
  return w.password === null ? `WIFI:T:nopass;S:${esc(w.name)};;` : `WIFI:T:WPA;S:${esc(w.name)};P:${esc(w.password)};;`;
}
