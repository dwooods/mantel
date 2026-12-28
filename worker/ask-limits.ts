/**
 * What Ask Mantel may spend, and how it is counted (David's card, 2026-12-23, approving the plan's limits). Plain
 * functions on plain data: the family room keeps the record and applies them, so two phones asking at once can't both
 * take the last question.
 *
 * Money is counted in millionths of a dollar, from the usage Claude reports. Before a question starts, the most it could
 * cost is set aside (HOLD); when it ends the real cost takes its place. A question whose cost is never learned (a
 * timeout) keeps its hold, so the count is never lower than the bill. A question starts only if its hold still fits under
 * the month's limit.
 */
export const PERSON_A_DAY = 20;
export const HOUSE_A_DAY = 40;
export const MONTH_MICRO = 40_000_000;
/** Calls to Claude for one question. */
export const MAX_CALLS = 5;
/** Claude's words and thinking for one call, in tokens. */
export const MAX_TOKENS = 3000;
/** Looked-up text sent for one question, in characters. */
export const MAX_LOOKED_UP = 60_000;
/** Claude Sonnet 5.6, in millionths of a dollar a token ($2 in, $10 out, $2.50 cache write, $0.10 cache read a million; 2026-12). */
const PRICE = { input: 2, output: 10, write: 2.5, read: 0.1 };
/**
 * The most one question can cost: five calls, each at the output limit and each sending everything looked up again with
 * nothing read from the cache. 60,000 characters is taken as 24,000 tokens, and the rest of a call (what Claude is told,
 * and its tools) as 9,000, plus what Claude wrote before.
 */
export const HOLD_MICRO = 650_000;

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

const count = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);

export const costMicro = (u: Usage): number =>
  Math.ceil(count(u.input_tokens) * PRICE.input + count(u.output_tokens) * PRICE.output + count(u.cache_creation_input_tokens) * PRICE.write + count(u.cache_read_input_tokens) * PRICE.read);

export interface AskUse {
  day: string;
  /** Questions today, by Access user id. */
  by: Record<string, number>;
  month: string;
  /** Questions and cost this month. */
  asked: number;
  micro: number;
}

/** The record as it stands on this day: a new day or month starts at nothing. */
export function useOn(stored: AskUse | undefined, day: string): AskUse {
  const month = day.slice(0, 7);
  return {
    day,
    by: stored?.day === day ? { ...stored.by } : {},
    month,
    asked: stored?.month === month ? stored.asked : 0,
    micro: stored?.month === month ? stored.micro : 0,
  };
}

export type TakeCode = "person_day" | "house_day" | "month";

/** One question taken from what is left, or which limit refuses it. */
export function take(use: AskUse, sub: string): { ok: true; use: AskUse; left: number } | { ok: false; code: TakeCode } {
  if (use.micro + HOLD_MICRO > MONTH_MICRO) return { ok: false, code: "month" };
  const mine = use.by[sub] ?? 0;
  const all = Object.values(use.by).reduce((a, b) => a + b, 0);
  if (mine >= PERSON_A_DAY) return { ok: false, code: "person_day" };
  if (all >= HOUSE_A_DAY) return { ok: false, code: "house_day" };
  const next = { ...use, by: { ...use.by, [sub]: mine + 1 }, asked: use.asked + 1, micro: use.micro + HOLD_MICRO };
  return { ok: true, use: next, left: Math.min(PERSON_A_DAY - mine - 1, HOUSE_A_DAY - all - 1) };
}
