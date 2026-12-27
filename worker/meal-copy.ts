/**
 * The copy of Skylight's meals, for the day Skylight breaks (David, 2026-12-26: "We should store meal in case
 * something happens"). While Skylight works, the session reads the next weeks of meals once an hour on its own alarm
 * and keeps them here, in Cloudflare: neither the Pi nor an open phone is needed. Nothing shows the copy until a person
 * turns on "Run without Skylight" (fallback-setup.ts); then it becomes the starting point of Mantel's own meals
 * (own-meals.ts). Nothing is ever written back to Skylight.
 *
 * - Skylight's meal ids are not kept: they change, and Mantel's own meals get their own.
 * - A read that fails keeps the last copy. So does one with no meals at all, when the copy has some: a broken service
 *   can answer "nothing", and old meals drop off by date anyway.
 */
import type { MealRepeat, MealSittingDto } from "@davidwoods/skylight-mcp";
import { addDays } from "./google-events";
import { OWN_MEAL_PREFIX, onDay, type OwnMeal } from "./own-meals";
import { fallsOn } from "./repeat-dates";

const COPY_KEY = "skylight-meals";
/** When the copy last put into Mantel's own meals was made, so turning the switch off and on puts nothing in twice. */
const TAKEN_KEY = "skylight-meals-taken";
/** A week back, so the kitchen screen's whole week is there, and eight weeks ahead. */
const DAYS_BACK = 7;
const DAYS_AHEAD = 56;

type Kv = DurableObjectStorage["kv"];
type Copied = Omit<OwnMeal, "id" | "copied">;
interface MealCopy {
  /** When it was read, epoch ms. */
  at: number;
  from: string;
  to: string;
  meals: Copied[];
}

export function copyRange(today: string): { from: string; to: string } {
  return { from: addDays(today, -DAYS_BACK), to: addDays(today, DAYS_AHEAD) };
}

/**
 * One of Skylight's meals as Mantel's own would hold it. A series starts at its first day in the range, and the days it
 * lacks there are taken out. When the rule can't account for every day Skylight gave, the days win: each becomes a
 * one-off, and nothing shows after the range.
 */
function asOwn(m: MealSittingDto, range: { from: string; to: string }): Copied[] {
  const dates = m.dates.filter((d) => d >= range.from && d <= range.to).sort();
  if (dates.length === 0) return [];
  const base = { title: m.title, category: m.category, description: m.description, note: m.note, profileIds: m.profileIds };
  const rule = m.repeat && m.repeat.every !== "other" ? (m.repeat as MealRepeat) : null;
  const start = dates[0]!;
  if (rule && dates.every((d) => fallsOn(rule, start, d))) {
    const skips: string[] = [];
    for (let day = start; day <= range.to; day = addDays(day, 1)) if (fallsOn(rule, start, day) && !dates.includes(day)) skips.push(day);
    return [{ ...base, date: start, repeat: rule, skips, detached: false }];
  }
  return dates.map((date) => ({ ...base, date, repeat: null, skips: [], detached: m.detached }));
}

/** Keeps a good read. */
export function keepCopy(kv: Kv, sittings: MealSittingDto[], range: { from: string; to: string }, at: number): void {
  const meals = sittings.flatMap((m) => asOwn(m, range));
  if (meals.length === 0 && (kv.get<MealCopy>(COPY_KEY)?.meals.length ?? 0) > 0) return;
  kv.put(COPY_KEY, { at, ...range, meals } satisfies MealCopy);
}

/** When the copy was made and how many meals it holds. */
export function copyInfo(kv: Kv): { at: number; meals: number } | null {
  const copy = kv.get<MealCopy>(COPY_KEY);
  return copy ? { at: copy.at, meals: copy.meals.length } : null;
}

const alike = (a: { title: string | null; category: string | null }, b: { title: string | null; category: string | null }): boolean =>
  a.category === b.category && (a.title ?? "").trim().toLowerCase() === (b.title ?? "").trim().toLowerCase();

/**
 * Puts the copy into Mantel's own meals, once for each copy. Meals from an earlier copy that nobody changed are
 * replaced. Meals a person added or changed here stay, and a copied meal gives way to the same one on the same day.
 */
export function takeCopy(kv: Kv, newId: () => string): void {
  const copy = kv.get<MealCopy>(COPY_KEY);
  if (!copy || kv.get<number>(TAKEN_KEY) === copy.at) return;
  const kept: OwnMeal[] = [];
  for (const [key, m] of [...kv.list<OwnMeal>({ prefix: OWN_MEAL_PREFIX })]) {
    if (m.copied) kv.delete(key);
    else kept.push(m);
  }
  for (const meal of copy.meals) {
    const own = kept.filter((k) => alike(k, meal));
    const skips = [...meal.skips];
    let shows = false;
    for (let day = meal.date; day <= copy.to; day = addDays(day, 1)) {
      if (!onDay(meal, day)) continue;
      if (own.some((k) => onDay(k, day))) skips.push(day);
      else shows = true;
      if (!meal.repeat) break;
    }
    if (!shows) continue;
    const id = newId();
    kv.put(OWN_MEAL_PREFIX + id, { ...meal, skips, id, copied: true } satisfies OwnMeal);
  }
  kv.put(TAKEN_KEY, copy.at);
}
