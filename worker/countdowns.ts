/**
 * Family countdowns (David, 2026-12-17: "build the countdown"; design in the Claude Doc "Family countdowns: UX and UI
 * changes"). The family adds them on a phone (countdowns-page.ts); the wall shows the nearest one beside today's date,
 * all of them on the screensaver's corner card, and on the day itself a short reveal. They live in the family room
 * (family-room.ts) under one key. Nothing here touches Skylight.
 *
 * Rules kept here, so the room and the page agree:
 * - Only what the family types in counts down (no holidays or calendar birthdays by themselves).
 * - A countdown is a name, a day, a look and a unit. The look is one of five fixed ones and gives the emoji and how the
 *   day is celebrated: Plain never celebrates (a dentist countdown fires no confetti). Days and sleeps are the same
 *   number, the nights until the day; only the word differs.
 * - The day is a calendar date in the wall's time zone, from today up to two years ahead. A countdown stays through its
 *   own day and is gone the day after.
 * - The name is family text: cleaned like a poll's question, escaped by every screen.
 */
import { cleanLine } from "./family-room";

export const LOOKS = ["christmas", "birthday", "trip", "party", "plain"] as const;
export type Look = (typeof LOOKS)[number];
export const UNITS = ["days", "sleeps"] as const;
export type Unit = (typeof UNITS)[number];

export const LOOK_EMOJI: Record<Look, string> = { christmas: "\u{1F384}", birthday: "\u{1F382}", trip: "\u2708\uFE0F", party: "\u{1F389}", plain: "\u{1F4C5}" };
export const LOOK_NAME: Record<Look, string> = { christmas: "Christmas", birthday: "Birthday", trip: "Trip", party: "Party", plain: "Plain" };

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
  /** When it was added (for a steady order between two on the same day). */
  at: number;
}

export type CountdownCode = "bad_name" | "bad_date" | "bad_input";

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

/** A countdown's fields checked against `today` (YYYY-MM-DD, the wall's zone), or the reason they cannot be saved. */
export function checkCountdown(input: { name: unknown; date: unknown; look: unknown; unit: unknown }, today: string): { ok: true; value: Omit<Countdown, "id" | "at"> } | { ok: false; code: CountdownCode } {
  const name = cleanLine(input.name, MAX_COUNTDOWN_NAME);
  if (!name) return { ok: false, code: "bad_name" };
  if (typeof input.date !== "string") return { ok: false, code: "bad_date" };
  const ahead = daysBetween(today, input.date);
  if (ahead === null || ahead < 0 || ahead > MAX_AHEAD_DAYS) return { ok: false, code: "bad_date" };
  if (!LOOKS.includes(input.look as Look) || !UNITS.includes(input.unit as Unit)) return { ok: false, code: "bad_input" };
  return { ok: true, value: { name, date: input.date, look: input.look as Look, unit: input.unit as Unit } };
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

/** What the wall reads (GET /app/room?parts=countdowns): no add time, nothing but the fields it shows. */
export interface WallCountdown {
  id: string;
  name: string;
  date: string;
  look: Look;
  unit: Unit;
}

export function wallCountdown(c: Countdown): WallCountdown {
  return { id: c.id, name: c.name, date: c.date, look: c.look, unit: c.unit };
}
