/**
 * A calendar date as "YYYY-MM-DD" that exists. The shape alone lets "2026-11-31" through, and `Date.parse` quietly
 * rolls it over to Dec 1 (V8 accepts any day up to 31), so a check by parsing alone is not enough: the date must
 * read back as itself.
 */
const SHAPE = /^\d{4}-\d{2}-\d{2}$/;

export function isRealDate(value: unknown): value is string {
  if (typeof value !== "string" || !SHAPE.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value;
}
