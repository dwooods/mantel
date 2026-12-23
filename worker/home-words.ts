/**
 * Words and checks for the phone pages (Set up, More), kept free of Worker imports so tests run them in Node.
 */
/** The parts of a meal's repeat rule the library returns (MealRepeat, or { every: "other" }), as plain data. */
export interface RepeatParts {
  every: string;
  interval?: number;
  weekdays?: string[];
  monthlyOn?: string;
  until?: string | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Jan 2" from YYYY-MM-DD, with ", 2027" when the year isn't this year's; the text unchanged when it isn't a date. */
export function shortDate(date: string, thisYear: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return date;
  const md = `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
  return Number(m[1]) === thisYear ? md : `${md}, ${m[1]}`;
}

/**
 * The upload page's address, only when it is plain http to the home network: a private IPv4 address or a
 * .local name, with an optional port and nothing after the host but "/". Anything else hides the tile.
 */
export function uploadUrl(value: string | undefined): string | null {
  if (!value) return null;
  const m = /^http:\/\/([a-z0-9-]+\.local|\d{1,3}(?:\.\d{1,3}){3})(?::(\d{2,5}))?\/?$/i.exec(value.trim());
  if (!m) return null;
  const host = m[1] as string;
  if (/^\d/.test(host)) {
    const parts = host.split(".").map(Number);
    if (parts.some((n) => n > 255)) return null;
    const [a, b] = parts as [number, number];
    const lan = a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
    if (!lan) return null;
  }
  return `http://${host}${m[2] ? `:${m[2]}` : ""}/`;
}

/** "Sat, Dec 5" from YYYY-MM-DD. */
export function dayWords(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]}, ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} ${d.getUTCDate()}`;
}

const WEEKDAY_WORDS: Record<string, string> = { SU: "Sun", MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat" };
const UNIT: Record<string, string> = { day: "day", week: "week", month: "month", year: "year" };

/**
 * The library's repeat rule in words ("Every week until Sat, Jan 3"), not "Repeats: Yes" (design review fix 5). Only
 * the parts the library returned are put in words; no date is worked out here. A rule the library can't describe,
 * or one that is missing, says only that the meal repeats and where its rule was set.
 */
export function repeatWords(r: RepeatParts | null | undefined): string {
  if (!r || !UNIT[r.every]) return "Yes, on a rule set in the Skylight app";
  const n = typeof r.interval === "number" && Number.isInteger(r.interval) && r.interval > 1 ? r.interval : 1;
  let words = n === 1 ? `Every ${UNIT[r.every]}` : `Every ${n} ${UNIT[r.every]}s`;
  const days = (r.weekdays ?? []).map((d) => WEEKDAY_WORDS[d]).filter((d): d is string => !!d);
  if (r.every === "week" && days.length) words += ` on ${days.join(", ")}`;
  if (r.every === "month" && r.monthlyOn === "date") words += ", same date";
  if (r.every === "month" && r.monthlyOn === "weekday") words += ", same weekday";
  if (r.until && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(r.until)) words += ` until ${dayWords(r.until)}`;
  return words;
}

/** Home's hello, by the household's own hour. */
export function greeting(hour: number): string {
  return hour >= 4 && hour < 12 ? "Good morning" : hour >= 12 && hour < 17 ? "Good afternoon" : "Good evening";
}

/** "Now", "Next, in 40 minutes", "Next, in 2 hours 15 minutes". */
export function untilText(minutes: number): string {
  if (minutes <= 0) return "Now";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const words = [h ? `${h} hour${h === 1 ? "" : "s"}` : "", m ? `${m} minute${m === 1 ? "" : "s"}` : ""].filter(Boolean).join(" ");
  return `Next, in ${words}`;
}
