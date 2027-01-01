/**
 * Family countdowns (David, 2026-12-17: "build the countdown"; design in the Claude Doc "Family countdowns: UX and UI
 * changes"). The family adds them on a phone (countdowns-page.ts); the wall shows the nearest one beside today's date,
 * all of them on the screensaver's corner card, and on the day itself a short reveal. They live in the family room
 * (family-room.ts) under one key. Nothing here touches Skylight.
 *
 * Rules kept here, so the room and the page agree:
 * - Only what the family types in counts down, and the birthdays it gave (birthdays.ts; David, 2026-12-27). No holidays.
 * - A countdown is a name, a day, a look and a unit. The look is one of a fixed list (LOOK_TABLE) and gives the emoji and
 *   how the day is celebrated: Plain never celebrates (a dentist countdown fires no confetti). Days and sleeps are the same
 *   number, the nights until the day; only the word differs.
 * - The day is a calendar date in the wall's time zone, from today up to two years ahead. A countdown stays through its
 *   own day and is gone the day after.
 * - The name is family text: cleaned like a poll's question, escaped by every screen.
 */
import { cleanLine } from "./clean-line";

export { LOOK_TABLE, LOOKS, LOOK_EMOJI, LOOK_NAME, LOOK_GROUPS, type Look } from "./countdown-looks";
import { LOOKS, type Look } from "./countdown-looks";
export const UNITS = ["days", "sleeps"] as const;
export type Unit = (typeof UNITS)[number];


export const MAX_COUNTDOWN_NAME = 30;
export const MAX_COUNTDOWNS = 12;
/** How far ahead a countdown may be: two years. */
export const MAX_AHEAD_DAYS = 731;

export interface Countdown {
  id: string;
  name: string;
  /** YYYY-MM-DD, a day in the wall's time zone. */
  date: string;
  look: Look;
  unit: Unit;
  /** Optional time on the day, "HH:MM" (24 h) in the wall's zone; missing = all day (counted to the day's start). */
  time?: string;
  /** Optional checkpoints before the day (David's brief, 2026-12-17): "Packing day", "Christmas Eve". At most three. */
  milestones?: Milestone[];
  /** When it was added: a steady order between two on the same day, and where the wall's path starts. */
  at: number;
  /** Whose birthday it is, on one that birthdays.ts worked out. Such a one is never stored, changed or deleted here. */
  person?: string;
}

export interface Milestone {
  name: string;
  date: string;
}

export const MAX_MILESTONES = 3;
export const MAX_MILESTONE_NAME = 24;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export type CountdownCode = "bad_name" | "bad_date" | "bad_input" | "bad_time" | "bad_milestone";

const DATE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Days from `from` to `to`, both YYYY-MM-DD; null if either is not a real date. */
export function daysBetween(from: string, to: string): number | null {
  const a = dayNumber(from);
  const b = dayNumber(to);
  return a === null || b === null ? null : b - a;
}

function dayNumber(date: string): number | null {
  const m = DATE.exec(date);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // 2027-02-30 rolls over to March: refuse it.
  if (new Date(ms).toISOString().slice(0, 10) !== date) return null;
  return Math.round(ms / 86_400_000);
}

/** What the phone sends: the add form's four fields; the change page also sends a time and up to three milestones. */
export interface CountdownInput {
  name: unknown;
  date: unknown;
  look: unknown;
  unit: unknown;
  time?: unknown;
  milestones?: { name: unknown; date: unknown }[];
}

/** A day already gone that one of the `saved` milestones has: it was fine when it was saved, and it may stay. */
export function passedMilestone(date: string, today: string, saved: Milestone[]): boolean {
  return date < today && saved.some((m) => m.date === date);
}

/**
 * A countdown's fields checked against `today` (YYYY-MM-DD, the wall's zone), or the reason they cannot be saved. A change
 * sends every field again, so it passes the countdown's `saved` milestones: one whose day has gone by stays as it is and
 * does not stop the rest from being saved (2027-01-01).
 */
export function checkCountdown(input: CountdownInput, today: string, saved: Milestone[] = []): { ok: true; value: Omit<Countdown, "id" | "at"> } | { ok: false; code: CountdownCode } {
  const name = cleanLine(input.name, MAX_COUNTDOWN_NAME);
  if (!name) return { ok: false, code: "bad_name" };
  if (typeof input.date !== "string") return { ok: false, code: "bad_date" };
  const ahead = daysBetween(today, input.date);
  if (ahead === null || ahead < 0 || ahead > MAX_AHEAD_DAYS) return { ok: false, code: "bad_date" };
  if (!LOOKS.includes(input.look as Look) || !UNITS.includes(input.unit as Unit)) return { ok: false, code: "bad_input" };
  const value: Omit<Countdown, "id" | "at"> = { name, date: input.date, look: input.look as Look, unit: input.unit as Unit };
  if (input.time !== undefined && input.time !== "") {
    if (typeof input.time !== "string" || !TIME.test(input.time)) return { ok: false, code: "bad_time" };
    value.time = input.time;
  }
  const milestones: Milestone[] = [];
  for (const m of input.milestones ?? []) {
    // No name is no milestone, whatever its day says: an iPhone's date field fills itself in when it is opened and has no
    // plain way to be cleared, so a cleared name is how a person takes one out (David, 2026-12-30).
    const mName = cleanLine(m.name, MAX_MILESTONE_NAME);
    if (!mName) continue;
    const before = typeof m.date === "string" ? daysBetween(m.date, input.date) : null;
    const fromToday = typeof m.date === "string" ? daysBetween(today, m.date) : null;
    if (before === null || fromToday === null || before < 1 || (fromToday < 0 && !passedMilestone(m.date as string, today, saved))) return { ok: false, code: "bad_milestone" };
    milestones.push({ name: mName, date: m.date as string });
  }
  if (milestones.length > MAX_MILESTONES) return { ok: false, code: "bad_milestone" };
  if (milestones.length) value.milestones = milestones.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { ok: true, value };
}

/** "Today!", "Tomorrow!" or "1 sleep!", "8 days" or "8 sleeps". Null for a day already gone. */
export function leftText(days: number, unit: Unit): string | null {
  if (!Number.isInteger(days) || days < 0) return null;
  if (days === 0) return "Today!";
  if (days === 1) return unit === "sleeps" ? "1 sleep!" : "Tomorrow!";
  return `${days} ${unit}`;
}

/** Nearest first; two on one day in the order they were added. */
export function byDate(a: Countdown, b: Countdown): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : a.at - b.at;
}

/** What the wall reads (GET /app/room?parts=countdowns): the fields it shows, and the day it was added (the path's start). */
export interface WallCountdown {
  id: string;
  name: string;
  date: string;
  look: Look;
  unit: Unit;
  time?: string;
  milestones?: Milestone[];
  /** YYYY-MM-DD in the wall's zone. */
  added: string;
}

export function wallCountdown(c: Countdown, addedDay: string): WallCountdown {
  const w: WallCountdown = { id: c.id, name: c.name, date: c.date, look: c.look, unit: c.unit, added: addedDay };
  if (c.time) w.time = c.time;
  if (c.milestones?.length) w.milestones = c.milestones.map((m) => ({ name: m.name, date: m.date }));
  return w;
}
