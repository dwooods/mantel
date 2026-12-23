/** Which days the Calendar page draws (calendar-view.ts). Dates only: no zone, no clock. */
import { addDays } from "./google-events";

export type View = "list" | "week" | "month";
export const LIST_DAYS = 14;
const weekday = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay();

/** The first of the month `n` months from this date's. */
export function monthFrom(date: string, n: number): string {
  const d = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}

/** The days a view draws: two weeks from the day, the day's week from Sunday, or its month in whole weeks. */
export function daysOf(view: View, date: string): string[] {
  if (view === "list") return Array.from({ length: LIST_DAYS }, (_v, i) => addDays(date, i));
  const first = view === "week" ? date : monthFrom(date, 0);
  const start = addDays(first, -weekday(first));
  const last = view === "week" ? addDays(start, 6) : addDays(monthFrom(date, 1), -1);
  const days: string[] = [];
  for (let d = start; d <= last || days.length % 7; d = addDays(d, 1)) days.push(d);
  return days;
}
