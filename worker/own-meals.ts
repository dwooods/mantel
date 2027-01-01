/**
 * Meals Mantel keeps itself, used only while the Skylight fallback is on (David, 2026-12-26: "only be used once
 * breaks"). They start from the last copy of Skylight's (meal-copy.ts); nothing is copied back.
 *
 * It answers the same calls as the library's `meals`, with the same refusals, so every page, preview, duplicate check
 * and limit in session.ts works on it unchanged:
 * - A repeating meal needs a scope the person chose; a one-off, or a day that was changed on its own, takes none.
 * - "one" makes that day a meal of its own; "future" splits the series there; "all" changes the whole series.
 * - An edit or delete names the version it was shown; a meal changed since is refused as stale.
 * - Every write is one step inside the session's storage, so it either happened or it did not: there is no
 *   "outcome unknown" here.
 */
import type { CreateMealInput, CreateMealPreview, DeleteMealInput, DeleteMealPreview, MealCategoryDto, MealRepeat, MealSittingDto, ProfileDto, UpdateMealInput, UpdateMealPreview } from "@davidwoods/skylight-mcp";
import { addDays, parseDate } from "./google-events";
import { refused } from "./refusal";
import { fallsOn, readRule, seriesDates, skippedMonths } from "./repeat-dates";
import type { Skylight } from "./skylight-used";

export const OWN_MEAL_PREFIX = "own-meal:";
const PREFIX = OWN_MEAL_PREFIX;
const MAX_TITLE = 200;
const MAX_TEXT = 5000;
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_DAYS = 400;

/** A meal as stored. The kind is kept by name, so it outlives Skylight's ids. */
export interface OwnMeal {
  id: string;
  title: string | null;
  category: string | null;
  description: string | null;
  note: string | null;
  profileIds: string[];
  /** The day, or a series' first day. */
  date: string;
  repeat: MealRepeat | null;
  /** Days taken out of a series: deleted, or changed on their own. */
  skips: string[];
  /** A day of a series that was changed on its own. */
  detached: boolean;
  /** Came from Skylight's copy and nobody has changed it here, so a newer copy may replace it. */
  copied?: true;
}

type Scope = "one" | "future" | "all" | null;
type Changes = UpdateMealPreview<MealSittingDto>["changes"];

export interface OwnMealsOptions {
  kv: DurableObjectStorage["kv"];
  people: () => ProfileDto[];
  categories: () => MealCategoryDto[];
}

function titleOf(raw: unknown): string {
  const title = typeof raw === "string" ? raw.trim() : "";
  if (title === "" || title.length > MAX_TITLE || CONTROL.test(title)) throw refused("invalid_title");
  return title;
}
/** Free text, line breaks kept. Empty clears it. */
function textOf(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.trim().length > MAX_TEXT) throw refused("bad_input");
  return raw.trim() || null;
}
function dayOf(raw: unknown): string {
  if (parseDate(raw) === null) throw refused("bad_input");
  return raw as string;
}
export const onDay = (m: Pick<OwnMeal, "date" | "repeat" | "skips">, day: string): boolean => (m.repeat ? fallsOn(m.repeat, m.date, day) && !m.skips.includes(day) : m.date === day);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A fingerprint of what a screen was shown: not of which other days a series has lost. */
async function versionOf(m: OwnMeal): Promise<string> {
  const { skips: _skips, copied: _copied, ...shown } = m;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(shown)));
  return [...new Uint8Array(hash).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Digits, as Skylight's meal ids are: the kitchen screen accepts nothing else. */
export function newMealId(kv: DurableObjectStorage["kv"]): string {
  for (;;) {
    const [a, b] = crypto.getRandomValues(new Uint32Array(2));
    const id = `${(a! % 900_000_000) + 100_000_000}${String(b! % 1_000_000).padStart(6, "0")}`;
    if (kv.get(PREFIX + id) === undefined) return id;
  }
}

export function ownMeals({ kv, people, categories }: OwnMealsOptions): Skylight["meals"] {
  const all = (): OwnMeal[] => [...kv.list<OwnMeal>({ prefix: PREFIX })].map(([, m]) => m);
  const put = (m: OwnMeal): void => kv.put(PREFIX + m.id, m);
  const drop = (m: OwnMeal): void => void kv.delete(PREFIX + m.id);
  const newId = (): string => newMealId(kv);

  const known = (ids: readonly string[]): ProfileDto[] => ids.flatMap((id) => people().find((p) => p.id === id) ?? []);
  const checkPeople = (raw: unknown): string[] => {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw refused("bad_input");
    const ids = [...new Set(raw as string[])];
    if (known(ids).length !== ids.length) throw refused("unknown_profile");
    return ids;
  };
  const checkCategory = (raw: unknown): MealCategoryDto => {
    const found = categories().find((c) => c.id === raw);
    if (!found) throw refused("unknown_meal_category");
    return found;
  };

  const dto = async (m: OwnMeal, dates: string[]): Promise<MealSittingDto> => {
    const who = known(m.profileIds);
    return {
      id: m.id, dates, title: m.title, category: m.category, recipeId: null, recurring: m.repeat !== null || m.detached,
      description: m.description, note: m.note, profiles: who.map((p) => p.label), profileIds: who.map((p) => p.id),
      detached: m.detached, repeat: m.repeat, version: await versionOf(m),
    };
  };

  const planCreate = (input: CreateMealInput): { meal: Omit<OwnMeal, "id">; preview: CreateMealPreview } => {
    const title = titleOf(input.title);
    const date = dayOf(input.date);
    const category = checkCategory(input.category);
    const description = input.description === undefined ? null : textOf(input.description);
    const note = input.note === undefined ? null : textOf(input.note);
    const profileIds = checkPeople(input.profileIds);
    const repeat = input.repeat === undefined ? null : readRule(input.repeat, date);
    return {
      meal: { title, category: category.name, description, note, profileIds, date, repeat, skips: [], detached: false },
      preview: {
        action: "create", title, date, category, description, note, profileIds, profiles: known(profileIds).map((p) => p.label), repeat,
        occurrences: repeat ? seriesDates(repeat, date) : null, notices: repeat ? skippedMonths(repeat, date) : [], warnings: [],
      },
    };
  };

  /** The meal an edit or delete names, if it is still there, still as shown, and the scope fits it. */
  const find = async (ref: { id: string; date: string; version: string; scope?: unknown }): Promise<{ meal: OwnMeal; scope: Scope }> => {
    const date = dayOf(ref.date);
    if (ref.scope !== undefined && ref.scope !== "one" && ref.scope !== "future" && ref.scope !== "all") throw refused("bad_input");
    const meal = typeof ref.id === "string" ? kv.get<OwnMeal>(PREFIX + ref.id) : undefined;
    if (!meal || !onDay(meal, date)) throw refused("not_found");
    if ((await versionOf(meal)) !== ref.version) throw refused("stale");
    if (meal.repeat && ref.scope === undefined) throw refused("scope_required");
    if (!meal.repeat && ref.scope !== undefined) throw refused("scope_not_allowed");
    return { meal, scope: (ref.scope as Scope | undefined) ?? null };
  };

  const planUpdate = async (input: UpdateMealInput): Promise<{ meal: OwnMeal; after: OwnMeal; scope: Scope; changes: Changes }> => {
    const { meal, scope } = await find(input);
    const c = input.changes;
    // How a meal repeats is not something Mantel's screens change.
    if (c.repeat !== undefined) throw refused("unsupported");
    const after = { ...meal };
    const changes: Changes = {};
    if (c.title !== undefined) after.title = changes.title = titleOf(c.title);
    if (c.category !== undefined) {
      changes.category = checkCategory(c.category);
      after.category = changes.category.name;
    }
    if (c.description !== undefined) after.description = changes.description = textOf(c.description);
    if (c.note !== undefined) after.note = changes.note = textOf(c.note);
    if (c.profileIds !== undefined) {
      after.profileIds = changes.profileIds = checkPeople(c.profileIds);
      changes.profiles = known(after.profileIds).map((p) => p.label);
    }
    if (c.date !== undefined && dayOf(c.date) !== input.date) {
      if (meal.repeat || meal.detached) throw refused("unsupported");
      after.date = changes.date = c.date;
    }
    if (same({ ...after, profileIds: [...after.profileIds].sort() }, { ...meal, profileIds: [...meal.profileIds].sort() })) throw refused("bad_input");
    delete after.copied;
    return { meal, after, scope, changes };
  };

  /** Ends a series the day before `date`. A series with no days left is gone. */
  const endBefore = (m: OwnMeal, date: string): void => {
    const until = addDays(date, -1);
    if (until < m.date) return drop(m);
    keep({ ...m, repeat: { ...m.repeat!, until }, skips: m.skips.filter((d) => d < date) });
  };
  /** Stores a series, or removes it when every one of its days has been taken out. */
  const keep = (m: OwnMeal): void => {
    const until = m.repeat!.until;
    if (until !== null) {
      let left = false;
      for (let day = m.date; day <= until && !left; day = addDays(day, 1)) left = onDay(m, day);
      if (!left) return drop(m);
    }
    put(m);
  };

  return {
    async sittings({ from, to }) {
      const days: string[] = [];
      for (let day = dayOf(from); day <= dayOf(to); day = addDays(day, 1)) {
        if (days.push(day) > MAX_DAYS) throw refused("bad_range");
      }
      const order = categories().map((c) => c.name);
      const found = all().map((m) => ({ m, dates: days.filter((d) => onDay(m, d)) })).filter((x) => x.dates.length > 0);
      found.sort((a, b) => a.dates[0]!.localeCompare(b.dates[0]!) || order.indexOf(a.m.category ?? "") - order.indexOf(b.m.category ?? "") || (a.m.title ?? "").localeCompare(b.m.title ?? ""));
      return Promise.all(found.map((x) => dto(x.m, x.dates)));
    },
    recipes: async () => [],
    categories: async () => categories(),
    previewCreate: async (input) => planCreate(input).preview,
    async create(input) {
      const meal: OwnMeal = { id: newId(), ...planCreate(input).meal };
      put(meal);
      return dto(meal, [meal.date]);
    },
    async previewUpdate(input) {
      const { meal, scope, changes } = await planUpdate(input);
      return { action: "update", meal: await dto(meal, [input.date]), scope, changes, effect: "", occurrences: null, notices: [], warnings: [] };
    },
    async update(input) {
      const { meal, after, scope } = await planUpdate(input);
      const { date } = input;
      let stored = after;
      if (scope === "one") {
        stored = { ...after, id: newId(), date, repeat: null, skips: [], detached: true };
        put(stored);
        keep({ ...meal, skips: [...meal.skips, date] });
      } else if (scope === "future" && date !== meal.date) {
        stored = { ...after, id: newId(), date, skips: meal.skips.filter((d) => d > date) };
        put(stored);
        endBefore(meal, date);
      } else put(stored);
      return dto(stored, [stored.repeat ? date : stored.date]);
    },
    async previewDelete(input: DeleteMealInput): Promise<DeleteMealPreview<MealSittingDto>> {
      const { meal, scope } = await find(input);
      return { action: "delete", meal: await dto(meal, [input.date]), scope, effect: "" };
    },
    async delete(input) {
      const { meal, scope } = await find(input);
      if (scope === "one") keep({ ...meal, skips: [...meal.skips, input.date] });
      else if (scope === "future") endBefore(meal, input.date);
      else drop(meal);
      return { deleted: true, id: meal.id, scope };
    },
  };
}
