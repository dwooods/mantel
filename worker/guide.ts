/**
 * The house guide: the one page a family leaves for a babysitter or a house-sitter (David, 2026-12-27: "There is usually 1
 * page we create, the contacts, things that need to get done and when they need to get done"). It holds who to call, the
 * instructions, and the to-do list. The family types it on a phone (guide-page.ts); Mantel shows it behind a tile, and,
 * while someone is here, today's tasks on the calendar. It lives in the family room (family-room.ts). Nothing here touches
 * Skylight, and nothing is looked up: a package is a task someone typed.
 *
 * Rules kept here, so the room and the page agree:
 * - Contacts and instructions are plain text, typed or pasted, lines kept.
 * - A task is one line and when it is for: every day, some days of the week, or one day, with a time or none. A task for
 *   one day is gone the day after. Several lines typed at once are several tasks.
 * - A task can be ticked off for today. Ticks are for one day: tomorrow the list starts clear.
 * - Who is here (David, 2026-12-26: "a babysitter watching the kids for the night or house-sitter watching house for a
 *   couple of days or a guest is over for WiFi"): three switches of their own, so tonight's babysitter does not undo next
 *   week's house-sitter. A babysitter ends by itself at 6 the next morning, a house-sitter after their last day; a guest
 *   stays until someone turns it off. Times are the household's own wall clock, compared as text ("2026-12-27T06:00").
 * - Everything typed is family text: cleaned here, escaped by every screen.
 * - The guest Wi-Fi's password is written, never read back to a phone. Only the display's token may fetch the text that
 *   Mantel turns into a code (GET /app/room/wifi). It is never logged.
 */
import { daysBetween } from "./countdowns";
import { cleanLine } from "./clean-line";
import { readTasks } from "./guide-when";

export const MAX_GUIDE_TITLE = 80;
/** For contacts and for instructions, each: a long page, and more than the first guide's items could ever add up to. */
export const MAX_GUIDE_TEXT = 12_000;
export const MAX_GUIDE_LINES = 400;
export const MAX_GUIDE_TASKS = 40;
/** How far ahead a task for one day may be: a year. */
export const MAX_GUIDE_AHEAD = 366;

export const WHENS = ["daily", "weekly", "once"] as const;
export type When = (typeof WHENS)[number];

export interface GuideTask {
  id: string;
  title: string;
  when: When;
  /** weekly: days of the week, 0 Sunday to 6 Saturday, in order. */
  days?: number[];
  /** once: YYYY-MM-DD in the household's zone. */
  date?: string;
  /** "HH:MM". */
  time?: string;
  /** When it was added: a steady order between two alike. */
  at: number;
}
export interface GuidePage {
  contacts: string;
  notes: string;
  tasks: GuideTask[];
}
/** The day's ticks: a task's id and the time it was ticked, "HH:MM". */
export interface GuideDone {
  day: string;
  at: Record<string, string>;
}

export interface TaskInput {
  /** One task a line. */
  title: unknown;
  days: unknown[];
  date: unknown;
  time: unknown;
}
export type GuideCode = "bad_title" | "bad_both" | "bad_date" | "bad_time" | "bad_input";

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

/**
 * What was typed, one task a line, checked against `today`; or why it can't be saved. Days or a date that were picked hold
 * for every line. With neither, a new line says when itself (guide-when.ts), and one that doesn't is for every day.
 */
export function checkTasks(input: TaskInput, today: string, adding: boolean): { ok: true; value: Omit<GuideTask, "id" | "at">[] } | { ok: false; code: GuideCode } {
  const lines = (typeof input.title === "string" ? input.title : "").split(/\r\n?|\n/).filter((l) => l.trim());
  const time = input.time === undefined || input.time === "" ? undefined : input.time;
  if (time !== undefined && (typeof time !== "string" || !TIME.test(time))) return { ok: false, code: "bad_time" };
  const at = time === undefined ? {} : { time: time as string };
  const days = [...new Set(input.days.map(Number))].sort();
  if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return { ok: false, code: "bad_input" };
  const dated = input.date !== undefined && input.date !== "";
  if (dated && days.length) return { ok: false, code: "bad_both" };
  let typed: Omit<GuideTask, "id" | "at">[];
  if (dated) {
    const ahead = typeof input.date === "string" ? daysBetween(today, input.date) : null;
    if (ahead === null || ahead < 0 || ahead > MAX_GUIDE_AHEAD) return { ok: false, code: "bad_date" };
    typed = lines.map((title) => ({ title, when: "once", date: input.date as string, ...at }));
  } else if (days.length || !adding) typed = lines.map((title) => ({ title, ...(days.length % 7 ? { when: "weekly" as const, days } : { when: "daily" as const }), ...at }));
  else {
    const read = readTasks(lines, today);
    if (read.past) return { ok: false, code: "bad_date" };
    typed = read.tasks.map((t) => ({ ...t, ...at }));
  }
  const titles = typed.map((t) => cleanLine(t.title, MAX_GUIDE_TITLE));
  if (!titles.length || titles.includes(null)) return { ok: false, code: "bad_title" };
  return { ok: true, value: typed.map((t, k) => ({ ...t, title: titles[k]! })) };
}

/** Whether a task is for `date`. */
export function taskOn(t: Pick<GuideTask, "when" | "days" | "date">, date: string): boolean {
  if (t.when === "weekly") return (t.days ?? []).includes(new Date(`${date}T12:00:00Z`).getUTCDay());
  return t.when === "daily" || t.date === date;
}

/** Every day, then days of the week from Sunday, then single days by date; by time inside each, then as added. */
export function taskOrder(a: GuideTask, b: GuideTask): number {
  return WHENS.indexOf(a.when) - WHENS.indexOf(b.when) || (a.days?.[0] ?? 0) - (b.days?.[0] ?? 0) || (a.date ?? "").localeCompare(b.date ?? "") || (a.time ?? "").localeCompare(b.time ?? "") || a.at - b.at;
}

/** An entry of the first guide (PR 154, live for a day): a form for each, with an icon and whom it was for. */
export interface OldItem {
  id: string;
  title: string;
  icon: string;
  text: string;
  who: string[];
  when: When | "any";
  days?: number[];
  date?: string;
  time?: string;
  at: number;
}

/**
 * The first guide's entries as the one page, with nothing typed lost: one with a day becomes a task, and its instructions
 * go under its name in the instructions; one for any time goes there whole, or into the contacts if it had the phone icon.
 */
export function fromItems(items: OldItem[]): GuidePage {
  const page: GuidePage = { contacts: "", notes: "", tasks: [] };
  const contacts: string[] = [];
  const notes: string[] = [];
  for (const i of [...items].sort((a, b) => a.at - b.at)) {
    const title = i.who.length === 1 ? `${i.title} (${i.who[0] === "babysitter" ? "babysitter" : "house-sitter"})` : i.title;
    const words = [title, i.text].filter(Boolean).join("\n");
    if (i.when === "any") (i.icon === "phone" ? contacts : notes).push(words);
    else {
      page.tasks.push({ id: i.id, title, when: i.when, ...(i.days ? { days: i.days } : {}), ...(i.date ? { date: i.date } : {}), ...(i.time ? { time: i.time } : {}), at: i.at });
      if (i.text) notes.push(words);
    }
  }
  page.contacts = contacts.join("\n\n");
  page.notes = notes.join("\n\n");
  return page;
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
