/**
 * When a new phone form starts, as the wall's does (`newAdd` in public/panel-render.mjs): today in the household's
 * timezone, from the next half hour (at most 10 PM) for an hour. Safari draws an empty date or time field with a
 * grey example value that reads as filled in (David's screenshot, 2026-12-02), so an empty field misled.
 * With an unreadable timezone it gives nothing and the fields stay empty. No runtime imports: tests run it in Node.
 */
export function freshWhen(timezone: string, now: Date = new Date()): { date: string; startTime: string; endTime: string } | Record<string, never> {
  let parts: Intl.DateTimeFormatPart[];
  try {
    if (!timezone) return {};
    parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  } catch {
    return {};
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  if (!Number.isFinite(minutes) || get("year") === "") return {};
  const start = Math.min(Math.ceil((minutes + 1) / 30) * 30, 22 * 60);
  const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, startTime: clock(start), endTime: clock(start + 60) };
}
