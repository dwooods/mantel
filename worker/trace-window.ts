/**
 * When the write trace is on (David, 2026-11-24: it must switch itself off). LOG_WRITE_RESULTS holds the time
 * the trace ends, in UTC with a Z ("20261125T0300Z", or "2026-11-25T03:00:00Z"), at most 24 hours ahead. The trace is on from the
 * deploy until that time and off after it, with no second deploy. Anything else is off: "on", "off", a time
 * already past, a time more than 24 hours ahead, a time without the Z, or anything that is not a time.
 */
export const TRACE_MAX_AHEAD_MS = 24 * 60 * 60 * 1000;
const TRACE_END = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;
// The same time without dashes or colons ("20261125T0300Z"), so it passes through `--var NAME:VALUE` on the
// deploy command whole, whatever wrangler does with a second colon.
const TRACE_END_BASIC = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})Z$/;

export function traceOn(value: unknown, now: number): boolean {
  if (typeof value !== "string") return false;
  const basic = TRACE_END_BASIC.exec(value);
  const iso = basic ? `${basic[1]}-${basic[2]}-${basic[3]}T${basic[4]}:${basic[5]}Z` : value;
  if (!TRACE_END.test(iso)) return false;
  const end = Date.parse(iso);
  return Number.isFinite(end) && end > now && end - now <= TRACE_MAX_AHEAD_MS;
}
