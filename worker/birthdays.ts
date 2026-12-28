/**
 * Birthday countdowns (David, 2026-12-27: "in the months of the birthday, we should auto generate a countdown for the
 * persons birthday. This would be a list to manage for people on the calendar"). The family gives each person's month
 * and day once (birthdays-page.ts); the family room (family-room.ts) keeps them under one key.
 *
 * Rules:
 * - A birthday counts down from the 1st of its month through its own day, every year, with nobody adding it. The
 *   countdown is worked out at each read and never stored, so it can't be left behind or doubled.
 * - February 29 is February 28 in a year without one.
 * - No year is asked for or kept: nothing here knows anyone's age.
 * - The list is the people on the calendar, and anyone else the family adds by name (David, 2026-12-27: "lets be able to
 *   add other people"). Both are kept the same way; only a name the family typed can be changed.
 * - One the family typed itself wins: a Birthday countdown on the same day with the person's name in it stands alone.
 * - Birthday countdowns do not use up the family's MAX_COUNTDOWNS.
 */
import { createHash } from "node:crypto";
import { cleanLine } from "./family-room";
import { byDate, MAX_COUNTDOWN_NAME, type Countdown } from "./countdowns";

export interface Birthday {
  /** 1 to 12. */
  month: number;
  /** 1 to 31, a day that month can have (February 29 included). */
  day: number;
}
/** Person's name, as Skylight has it or as the family typed it, to their birthday. */
export type Birthdays = Record<string, Birthday>;

export const MAX_BIRTHDAYS = 60;
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
const LONGEST = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const two = (n: number): string => String(n).padStart(2, "0");

/** The month and day as picked on the form, or null when there is no such day. */
export function checkBirthday(month: unknown, day: unknown): Birthday | null {
  const read = (v: unknown): number => (typeof v === "string" && /^\d{1,2}$/.test(v) ? Number(v) : NaN);
  const b = { month: read(month), day: read(day) };
  const most = LONGEST[b.month - 1];
  return most !== undefined && b.day >= 1 && b.day <= most ? b : null;
}

/** A typed person's name, cleaned, or null. "Gran's birthday" is Gran: the countdown says "'s birthday" itself. */
export function checkPerson(name: unknown): string | null {
  if (typeof name !== "string") return null;
  return cleanLine(name.replace(/['’]s\s+birthday\s*$/i, ""), MAX_COUNTDOWN_NAME);
}

/** The birthday's day in `year`, YYYY-MM-DD. */
export function birthdayIn(b: Birthday, year: number): string {
  const last = new Date(Date.UTC(year, b.month, 0)).getUTCDate();
  return `${year}-${two(b.month)}-${two(Math.min(b.day, last))}`;
}

/** This year's birthday when its countdown is on: `today` is in its month and no later than the day. Else null. */
export function countingTo(b: Birthday, today: string): string | null {
  const date = birthdayIn(b, Number(today.slice(0, 4)));
  return today.slice(0, 7) === date.slice(0, 7) && today <= date ? date : null;
}

const digest = (s: string): string => createHash("sha256").update(s).digest("hex");
/** A person on the Birthdays list, named in an address without their name. */
export const personKey = (name: string): string => digest(`birthday:${name}`).slice(0, 16);

/** The same id at every read, so the day's reveal shows once; new each year. In a UUID's shape, which the Pi asks for. */
function idFor(name: string, date: string): string {
  const h = digest(`birthday:${name}:${date}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** "Alex's birthday", with a long name cut so the whole fits a countdown's name. */
function nameFor(person: string): string {
  const tail = "'s birthday";
  const room = MAX_COUNTDOWN_NAME - tail.length;
  const chars = Array.from(person);
  return (chars.length > room ? `${chars.slice(0, room - 1).join("").trimEnd()}…` : person) + tail;
}

const words = (s: string): string => ` ${s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ")} `;

/** The birthday countdowns on `today`, nearest first. `typed` is what the family added itself. */
export function birthdayCountdowns(all: Birthdays, today: string, typed: Countdown[]): Countdown[] {
  const out: Countdown[] = [];
  for (const [person, b] of Object.entries(all)) {
    const date = countingTo(b, today);
    if (!date) continue;
    if (typed.some((c) => c.look === "birthday" && c.date === date && words(c.name).includes(words(person)))) continue;
    // Added on the 1st, at noon: where the path on Mantel starts.
    out.push({ id: idFor(person, date), name: nameFor(person), date, look: "birthday", unit: "days", at: Date.parse(`${date.slice(0, 7)}-01T12:00:00Z`), person });
  }
  return out.sort(byDate);
}
