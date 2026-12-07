/**
 * An event's repeat on the phone's add page, in the wall's words (David, 2026-12-06: "the wall's add form has the
 * full repeat choices. The phone's is smaller"). A port of the wall's `describeRepeat` and `eventSkipsLine`
 * (public/panel-render.mjs); tests/phone-repeat.test.ts fails if the two drift apart.
 *
 * Words only. No date of the series is worked out here: the dates a preview shows are the library's.
 */

export type RepeatUnit = "day" | "week" | "month" | "year";
export const REPEAT_UNITS: readonly RepeatUnit[] = ["day", "week", "month", "year"];

export type Weekday = "SU" | "MO" | "TU" | "WE" | "TH" | "FR" | "SA";
/** Sunday first, as Skylight and the library order them. */
export const WEEKDAY_CODES: readonly Weekday[] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** The rule as the form asks for it and the library takes it (no count). Weekly: the days, Sunday first, the start's among them. */
export interface EventRule {
  every: RepeatUnit;
  interval: number;
  weekdays?: Weekday[];
  monthlyOn?: "date" | "weekday";
  /** The last day, or absent for a monthly rule with no end and for every yearly rule. */
  until?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const FULL_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ORDINAL_WORDS = ["first", "second", "third", "fourth", "fifth"];
const UNIT_WORDS: Record<RepeatUnit, [string, string]> = { day: ["day", "days"], week: ["week", "weeks"], month: ["month", "months"], year: ["year", "years"] };

const dayOfWeek = (ymd: string): number => new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)))).getUTCDay();
const dayNum = (ymd: string): number => Number(ymd.slice(8, 10));
const monthDay = (ymd: string): string => `${SHORT_MONTHS[Number(ymd.slice(5, 7)) - 1]} ${dayNum(ymd)}`;
const ordinal = (n: number): string => {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th";
  return `${n}${suffix}`;
};
const nthWeekday = (ymd: string): string => `${ORDINAL_WORDS[Math.ceil(dayNum(ymd) / 7) - 1]} ${FULL_DAYS[dayOfWeek(ymd)]}`;
const andList = (items: string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/**
 * A weekly rule's days in words, Sunday first, as the wall says them (its weekdayWords): up to three apart in full;
 * a run of three or more in a row as a range, every day then short ("Mon\u2013Fri"); four or more short.
 */
function weekdayWords(codes: readonly Weekday[]): string[] {
  const runs: [number, number][] = [];
  for (const i of codes.map((c) => WEEKDAY_CODES.indexOf(c))) {
    const last = runs[runs.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else runs.push([i, i]);
  }
  const short = codes.length >= 4 || runs.some(([a, b]) => b - a >= 2);
  const name = short ? SHORT_DAYS : FULL_DAYS;
  return runs.flatMap(([a, b]) => (b - a >= 2 ? [`${name[a]}\u2013${name[b]}`] : b > a ? [name[a]!, name[b]!] : [name[a]!]));
}

/** How often, for the form's choice: "Every week", "Every 2 weeks". */
export function everyWords(unit: RepeatUnit, n: number): string {
  return n > 1 ? `Every ${n} ${UNIT_WORDS[unit][1]}` : `Every ${UNIT_WORDS[unit][0]}`;
}

/**
 * The rule in words from its first day, as the wall says it: "Every Friday, until Dec 11, 2026", "Every 2 months on
 * the first Monday", "Every Monday, Wednesday and Friday", "Every year on March 4".
 */
export function eventRepeatWords(rule: EventRule, date: string): string {
  if (!REPEAT_UNITS.includes(rule.every) || !DATE.test(date)) return "Repeats";
  const n = Number.isInteger(rule.interval) && rule.interval > 1 ? rule.interval : 1;
  const every = everyWords(rule.every, n);
  let text: string;
  if (rule.every === "week") {
    // The days asked for, or the first day's when none are given (a rule from before 1.32.0).
    const codes = Array.isArray(rule.weekdays) && rule.weekdays.length ? rule.weekdays : [WEEKDAY_CODES[dayOfWeek(date)]!];
    const days = weekdayWords(WEEKDAY_CODES.filter((c) => codes.includes(c)));
    if (!days.length) return "Repeats";
    text = n > 1 ? `${every} on ${andList(days)}` : `Every ${andList(days)}`;
  } else if (rule.every === "month") {
    text = `${every} on the ${rule.monthlyOn === "weekday" ? nthWeekday(date) : ordinal(dayNum(date))}`;
  } else if (rule.every === "year") {
    text = `${every} on ${MONTH_NAMES[Number(date.slice(5, 7)) - 1]} ${dayNum(date)}`;
  } else {
    text = every;
  }
  return typeof rule.until === "string" && DATE.test(rule.until) ? `${text}, until ${monthDay(rule.until)}, ${rule.until.slice(0, 4)}` : text;
}

/** What a repeating event skips, from the library's list ("2027-04" months, "2027" years with no Feb 29). Empty when nothing is. */
export function skipsWords(skipped: unknown): string {
  const list = (Array.isArray(skipped) ? skipped : []).filter((x): x is string => typeof x === "string" && /^\d{4}(-\d{2})?$/.test(x));
  if (!list.length) return "";
  const months = list.filter((x) => x.length === 7).map((x) => `${MONTH_NAMES[Number(x.slice(5, 7)) - 1]} ${x.slice(0, 4)}`);
  const years = list.filter((x) => x.length === 4);
  const parts: string[] = [];
  if (months.length) parts.push(`No repeat in ${andList(months)}: ${months.length > 1 ? "those months have" : "that month has"} no such day.`);
  if (years.length) parts.push(`No repeat in ${andList(years)}: no February 29.`);
  return parts.join(" ");
}

/**
 * The end a fresh form opens on: two months after the first day, kept inside the month (the wall's default,
 * David 2026-11-24). Only so the date field never opens empty (Safari shows an empty date as a grey example that
 * reads as set, 2026-12-02); the person changes it, and the library checks it.
 */
export function defaultUntil(date: string): string {
  if (!DATE.test(date)) return "";
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1 + 2;
  const ty = y + Math.floor(m / 12);
  const tm = m % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return `${ty}-${String(tm + 1).padStart(2, "0")}-${String(Math.min(dayNum(date), last)).padStart(2, "0")}`;
}

/** The last day a repeat may end: a year after the first day (David, 2026-11-21); the same rule as phone meals'. */
export function aYearAfter(date: string): string {
  const t = new Date(Date.UTC(Number(date.slice(0, 4)) + 1, Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))));
  return t.toISOString().slice(0, 10);
}

/** The library's dates for a repeating event's preview, as the session passes them; null when they are missing. */
export function seriesOf(raw: unknown): { first: string[]; last: string | null; skipped: string[] } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as { first?: unknown; last?: unknown; skipped?: unknown };
  const ymd = (d: unknown): d is string => typeof d === "string" && DATE.test(d);
  const first = Array.isArray(r.first) ? r.first.filter(ymd) : [];
  if (!first.length) return null;
  return { first, last: ymd(r.last) ? r.last : null, skipped: Array.isArray(r.skipped) ? r.skipped.filter((x): x is string => typeof x === "string") : [] };
}

/**
 * A stored series' rule in words, from the event's `repeat` as the library reads it (1.32.0: series made anywhere)
 * and the occurrence's own date. Null for a one-off, a rule the library does not model ({ every: "other" }) or
 * anything unreadable, so the page falls back to saying only that it repeats.
 */
export function storedRepeatWords(raw: unknown, date: string): string | null {
  if (typeof raw !== "object" || raw === null || !DATE.test(date)) return null;
  const r = raw as { every?: unknown; interval?: unknown; weekdays?: unknown; monthlyOn?: unknown; until?: unknown };
  if (!(REPEAT_UNITS as readonly unknown[]).includes(r.every)) return null;
  const weekdays = Array.isArray(r.weekdays) ? r.weekdays.filter((d): d is Weekday => (WEEKDAY_CODES as readonly unknown[]).includes(d)) : [];
  // A weekly rule that names no day we can read is not guessed from the date: say only that it repeats.
  if (r.every === "week" && !weekdays.length) return null;
  const rule: EventRule = {
    every: r.every as RepeatUnit,
    interval: typeof r.interval === "number" && Number.isInteger(r.interval) && r.interval >= 1 ? r.interval : 1,
    ...(weekdays.length ? { weekdays } : {}),
    ...(r.monthlyOn === "weekday" || r.monthlyOn === "date" ? { monthlyOn: r.monthlyOn } : {}),
    ...(typeof r.until === "string" && DATE.test(r.until) ? { until: r.until } : {}),
  };
  return eventRepeatWords(rule, date);
}
