/**
 * Which days a repeating meal falls on, for meals Mantel keeps itself (own-meals.ts). Used only while the Skylight
 * fallback is on: with Skylight, the library works out every date and nothing here runs.
 *
 * The rules match what the family already sees: every N days, weeks, months or years from the first day; weeks start
 * on Sunday; a month or a year with no such day (the 31st, a fifth Tuesday, February 29) is skipped, never moved; the
 * end is included. Pure: no clock, no network, no storage. Dates are YYYY-MM-DD.
 */
import type { MealOccurrences, MealRepeat, RepeatNotice } from "@davidwoods/skylight-mcp";
import { addDays, parseDate } from "./google-events";
import { refused } from "./refusal";
import { WEEKDAY_CODES, type Weekday } from "./repeat-words";

const DAY_MS = 86_400_000;
const MAX_INTERVAL = 99;
const SHOWN = 5;
/** How far a search for dates looks (about 550 years: five turns of a yearly rule at the largest interval). */
const MAX_LOOK = 200_000;
const KEYS = new Set(["every", "interval", "weekdays", "monthlyOn", "until"]);

const dayNumber = (d: string): number => Date.parse(`${d}T00:00:00Z`) / DAY_MS;
const weekday = (d: string): number => new Date(dayNumber(d) * DAY_MS).getUTCDay();
const monthNumber = (d: string): number => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;
const dayOfMonth = (d: string): number => Number(d.slice(8, 10));
/** 1 for the first such weekday of its month, 2 for the second, and so on. */
const nth = (d: string): number => Math.ceil(dayOfMonth(d) / 7);

/** A rule as asked, checked and in one form, or invalid_repeat. `date` is the first day. */
export function readRule(raw: unknown, date: string): MealRepeat {
  const own = WEEKDAY_CODES[weekday(date)]!;
  if (raw === "weekly") return { every: "week", interval: 1, weekdays: [own], until: null };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw refused("invalid_repeat");
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).some((k) => !KEYS.has(k))) throw refused("invalid_repeat");
  const { every, interval = 1, weekdays, monthlyOn, until = null } = r;
  if (every !== "day" && every !== "week" && every !== "month" && every !== "year") throw refused("invalid_repeat");
  if (typeof interval !== "number" || !Number.isInteger(interval) || interval < 1 || interval > MAX_INTERVAL) throw refused("invalid_repeat");
  if (until !== null && (parseDate(until) === null || (until as string) < date)) throw refused("invalid_repeat");
  const rule: MealRepeat = { every, interval, until: until as string | null };
  if (every === "week") {
    const days = weekdays ?? [own];
    if (!Array.isArray(days) || !days.includes(own) || new Set(days).size !== days.length || days.some((d) => !WEEKDAY_CODES.includes(d as Weekday))) throw refused("invalid_repeat");
    rule.weekdays = WEEKDAY_CODES.filter((d) => days.includes(d));
  } else if (weekdays !== undefined) throw refused("invalid_repeat");
  if (every === "month") {
    if (monthlyOn !== undefined && monthlyOn !== "date" && monthlyOn !== "weekday") throw refused("invalid_repeat");
    rule.monthlyOn = monthlyOn ?? "date";
  } else if (monthlyOn !== undefined) throw refused("invalid_repeat");
  return rule;
}

/** Whether a day matches the rule's day of the month, whichever month it is in. */
const rightDay = (rule: MealRepeat, start: string, day: string): boolean =>
  rule.monthlyOn === "weekday" ? weekday(day) === weekday(start) && nth(day) === nth(start) : dayOfMonth(day) === dayOfMonth(start);

/** Whether the series that starts on `start` falls on `day`. */
export function fallsOn(rule: MealRepeat, start: string, day: string): boolean {
  if (day < start || (rule.until !== null && day > rule.until)) return false;
  switch (rule.every) {
    case "day":
      return (dayNumber(day) - dayNumber(start)) % rule.interval === 0;
    case "week": {
      const sunday = (d: string) => dayNumber(d) - weekday(d);
      return (rule.weekdays ?? []).includes(WEEKDAY_CODES[weekday(day)]!) && ((sunday(day) - sunday(start)) / 7) % rule.interval === 0;
    }
    case "month":
      return (monthNumber(day) - monthNumber(start)) % rule.interval === 0 && rightDay(rule, start, day);
    case "year":
      return day.slice(5) === start.slice(5) && (Number(day.slice(0, 4)) - Number(start.slice(0, 4))) % rule.interval === 0;
  }
}

/** The first few days of a series, and its last one when it ends. */
export function seriesDates(rule: MealRepeat, start: string): MealOccurrences {
  const first: string[] = [];
  for (let day = start, i = 0; i < MAX_LOOK && first.length < SHOWN && (rule.until === null || day <= rule.until); i++, day = addDays(day, 1)) {
    if (fallsOn(rule, start, day)) first.push(day);
  }
  if (rule.until === null) return { first, last: null };
  // The first day always matches, so looking back from the end always finds one.
  let last = rule.until;
  while (last > start && !fallsOn(rule, start, last)) last = addDays(last, -1);
  return { first, last };
}

/** The months a monthly rule skips in its first year, because they have no such day. */
export function skippedMonths(rule: MealRepeat, start: string): RepeatNotice[] {
  if (rule.every !== "month") return [];
  const months: number[] = [];
  for (let k = 0; k < 12; k += rule.interval) {
    const n = monthNumber(start) + k;
    const month = `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
    let found = false;
    for (let day = `${month}-01`; day.startsWith(month); day = addDays(day, 1)) found ||= rightDay(rule, start, day);
    if (!found) months.push((n % 12) + 1);
  }
  return months.length ? [{ code: "skips_months", months }] : [];
}
