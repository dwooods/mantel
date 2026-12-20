/**
 * Settings a person changes on the screen, kept in one small file on the Pi.
 *
 * Rules kept here:
 * - Only known settings with allowed values are ever stored. An unknown key or a bad value
 *   refuses the whole change; nothing is half-applied.
 * - A change takes effect only after it is saved. If the file cannot be written, what is in
 *   force stays as it was.
 * - A broken or missing file means defaults. The file never holds a credential or a person's name. It may
 *   hold the home town (`home`), a city-level place the family picked on the wall.
 */
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

/** Minutes after midnight, Pi local time. `from` included, `to` excluded. */
export interface Window {
  from: number;
  to: number;
}

/** A time the calendar shows instead of the slideshow, on the days picked (0 Sunday to 6 Saturday). */
export interface CalendarTime extends Window {
  days: number[];
}

export interface MealKinds {
  breakfast: boolean;
  lunch: boolean;
  dinner: boolean;
  snack: boolean;
}

export interface Settings {
  /** What shows in the corner over the slideshow. */
  screensaver: { weather: boolean; clock: boolean; events: boolean; meals: boolean };
  /**
   * When the calendar shows by itself instead of the slideshow (under Sleep on Display since 2026-12-09, David:
   * "add + button, if you dont add, then nothing shows"). Each time has its own days. Until 2026-12-09 it was
   * {enabled, weekdays, weekends}; `migrateSchedule` turns a file of that shape into this one.
   */
  schedule: { times: CalendarTime[] };
  /** When the screen goes dark. `from` and `to` are minutes after midnight; the time may cross midnight. */
  sleep: { enabled: boolean; from: number; to: number };
  /** After a touch, how long the panel stays before the slideshow returns. */
  idleSeconds: number;
  slideshow: { order: "shuffle" | "chronological"; fit: "fit" | "fill"; blur: boolean; seconds: number };
  /** "today": a rolling week, today and the next six days (David, 2026-11-19). */
  /** `view`: Week or Month on the calendar screen (David, 2026-11-27); it stays as last chosen. */
  calendar: { weekStart: "sunday" | "monday" | "today"; dimPast: boolean; shadeWeekends: boolean; view: "week" | "month" };
  /** Which kinds of meal show on the calendar's day tiles. */
  calendarMeals: MealKinds;
  /** Which kinds of meal the Meals view lists (its filter). */
  mealsFilter: MealKinds;
  textSize: "small" | "medium" | "large";
  /** When each kind of meal leaves the screensaver, in minutes after midnight (David, 2026-11-22). */
  mealTimes: { breakfast: number; lunch: number; snack: number; dinner: number };
  /** Holiday themes on Calendar and Meals, by date (David, 2026-11-28): on unless turned off. */
  themes: boolean;
  /**
   * Home (David, 2026-11-28, "if I move, I just change it"): the town picked on the wall. It drives the weather,
   * the weather alerts and the address search's lean. Null means the Pi's WEATHER_LAT and WEATHER_LON.
   * Coordinates are kept to 2 decimals (about 1 km): a town, never a house.
   */
  home: Home | null;
  /**
   * Which side-rail sections the wall shows (David, 2026-12-03: for a household without those connections).
   * Calendar and Settings always show. Off goes everywhere the section's data shows: Meals off drops meals from
   * the calendar and the screensaver too; Weather off drops the weather everywhere and stops its reads; House off
   * stops its checks. Photos off hides only the Photos screen; the slideshow keeps running.
   */
  sections: Sections;
  /** Texts sent to the wall's number show as cards (David, 2026-11-22: every new feature ships with a switch). Off reads nothing. */
  texts: boolean;
  /** Family polls from the phones show as notes on Calendar and over the slideshow (David, 2026-12-12). Off reads nothing. */
  polls: boolean;
  /** Family countdowns from the phones: a chip on today, a turn on the screensaver card, a reveal on the day (David, 2026-12-17). Off reads nothing. */
  countdowns: boolean;
  /** The doorbell popup (src/ring.ts; David, 2026-12-06). Off: the wall does not ask about rings. */
  doorbell: boolean;
  /** A chime from the wall's speakers when the doorbell rings (David, 2026-12-07), separate from the popup. */
  doorbellSound: boolean;
  /** An alarm from the wall's speakers when a kitchen timer ends (David, 2026-12-07: "sound alarm"). */
  timerSound: boolean;
  /** Today in history: a line from this day in history on the screensaver (David, 2026-12-12). */
  history: boolean;
  /** A joke takes turns with the history line on the same card (David, 2026-12-14). */
  jokes: boolean;
  /** A quote takes turns with the history line on the same card (David, 2026-12-14). */
  quotes: boolean;
  /**
   * Which way the screen stands on its mount (David, 2026-12-18): landscape, or portrait with the screen's top
   * turned to the left or to the right. The page asks the screen service to turn the picture (src/orientation.ts);
   * the layout follows the screen's real shape, not this value.
   */
  orientation: "landscape" | "left" | "right";
  /**
   * The wall's volume in percent, 10 to 100 in steps of 10 (David, 2026-12-20: the music bar's and the Playing
   * sheet's − and +). The page asks the screen service to set it (src/volume.ts), which acts on the wall's whole
   * sound output or only on the music, by its MANTEL_VOLUME_SCOPE. 100 is full, as the wall played before.
   */
  volume: number;
}

export interface Sections {
  meals: boolean;
  weather: boolean;
  photos: boolean;
  house: boolean;
  apps: boolean;
}

export interface Home {
  name: string;
  lat: number;
  lon: number;
}

export const DEFAULTS: Settings = Object.freeze({
  screensaver: { weather: true, clock: true, events: true, meals: true },
  schedule: {
    times: [
      { from: 390, to: 510, days: [1, 2, 3, 4, 5] },
      { from: 960, to: 1140, days: [1, 2, 3, 4, 5] },
      { from: 450, to: 600, days: [0, 6] },
      { from: 1020, to: 1140, days: [0, 6] },
    ],
  },
  sleep: { enabled: true, from: 1200, to: 390 },
  idleSeconds: 300,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
  textSize: "medium",
  mealTimes: { breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 },
  themes: true,
  home: null,
  sections: { meals: true, weather: true, photos: true, house: true, apps: true },
  texts: true,
  polls: true,
  countdowns: true,
  doorbell: true,
  doorbellSound: true,
  timerSound: true,
  history: true,
  jokes: true,
  orientation: "landscape",
  quotes: true,
  volume: 100,
}) as Settings;

type Check = (value: unknown) => boolean;
const bool: Check = (v) => typeof v === "boolean";
const oneOf = (...choices: string[]): Check => (v) => typeof v === "string" && choices.includes(v);
const whole = (min: number, max: number): Check => (v) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
/** A time of day on a quarter hour. */
const quarter = (min: number, max: number): Check => (v) => whole(min, max)(v) && (v as number) % 15 === 0;
const plain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const windows: Check = (v) =>
  Array.isArray(v) &&
  v.length <= 6 &&
  v.every(
    (w) =>
      plain(w) &&
      Object.keys(w).length === 2 &&
      whole(0, 1439)(w.from) &&
      whole(1, 1440)(w.to) &&
      (w.from as number) < (w.to as number),
  );

/** At most 8 times, each a span inside one day with its days: unique, 0 to 6, in order. No days is allowed (it does nothing). */
const calendarTimes: Check = (v) =>
  Array.isArray(v) &&
  v.length <= 8 &&
  v.every(
    (w) =>
      plain(w) &&
      Object.keys(w).length === 3 &&
      whole(0, 1439)(w.from) &&
      whole(1, 1440)(w.to) &&
      (w.from as number) < (w.to as number) &&
      Array.isArray(w.days) &&
      w.days.length <= 7 &&
      w.days.every((d, i, a) => whole(0, 6)(d) && (i === 0 || (a[i - 1] as number) < (d as number))),
  );

/**
 * A settings file from before 2026-12-09 holds `schedule: {enabled, weekdays, weekends}`. Left alone it would
 * refuse the whole file (an unknown key), and the wall would fall back to defaults. This turns it into the times
 * that were in force: weekday times on Monday to Friday, weekend times on Saturday and Sunday, none if it was off.
 * Anything else is returned as it was, for applyPatch to judge.
 */
export function migrateSchedule(file: unknown): unknown {
  if (!plain(file) || !plain(file.schedule)) return file;
  const old = file.schedule;
  if (own(old, "times")) return file;
  if (!own(old, "enabled") && !own(old, "weekdays") && !own(old, "weekends")) return file;
  if (!windows(old.weekdays ?? []) || !windows(old.weekends ?? [])) return file;
  const on = old.enabled !== false;
  const span = (w: Window) => ({ from: w.from, to: w.to });
  const times = on
    ? [
        ...((old.weekdays ?? DEFAULTS.schedule.times.slice(0, 2)) as Window[]).map((w) => ({ ...span(w), days: [1, 2, 3, 4, 5] })),
        ...((old.weekends ?? DEFAULTS.schedule.times.slice(2)) as Window[]).map((w) => ({ ...span(w), days: [0, 6] })),
      ].slice(0, 8)
    : [];
  return { ...file, schedule: { times } };
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const twoPlaces = (v: unknown, max: number): boolean =>
  typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= max && Math.round(v * 100) / 100 === v;
/** Null, or exactly a name (one line, 2 to 120 characters) and coordinates with at most 2 decimals. */
export const homeOk: Check = (v) =>
  v === null ||
  (plain(v) &&
    Object.keys(v).length === 3 &&
    typeof v.name === "string" &&
    v.name.trim().length >= 2 &&
    v.name.length <= 120 &&
    !CONTROL.test(v.name) &&
    twoPlaces(v.lat, 90) &&
    twoPlaces(v.lon, 180));

/** Every setting that exists, and what it may hold. Nothing outside this is accepted. */
const SCHEMA: Record<string, Check | Record<string, Check>> = {
  screensaver: { weather: bool, clock: bool, events: bool, meals: bool },
  schedule: { times: calendarTimes },
  sleep: { enabled: bool, from: whole(0, 1439), to: whole(0, 1439) },
  idleSeconds: whole(30, 3600),
  slideshow: { order: oneOf("shuffle", "chronological"), fit: oneOf("fit", "fill"), blur: bool, seconds: whole(3, 600) },
  calendar: { weekStart: oneOf("sunday", "monday", "today"), dimPast: bool, shadeWeekends: bool, view: oneOf("week", "month") },
  calendarMeals: { breakfast: bool, lunch: bool, dinner: bool, snack: bool },
  mealsFilter: { breakfast: bool, lunch: bool, dinner: bool, snack: bool },
  textSize: oneOf("small", "medium", "large"),
  mealTimes: { breakfast: quarter(15, 1440), lunch: quarter(15, 1440), snack: quarter(15, 1440), dinner: quarter(15, 1440) },
  themes: bool,
  home: homeOk,
  sections: { meals: bool, weather: bool, photos: bool, house: bool, apps: bool },
  texts: bool,
  polls: bool,
  countdowns: bool,
  doorbell: bool,
  doorbellSound: bool,
  timerSound: bool,
  history: bool,
  jokes: bool,
  quotes: bool,
  orientation: oneOf("landscape", "left", "right"),
  volume: (v) => whole(10, 100)(v) && (v as number) % 10 === 0,
};

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** How long before the screen wakes the Skylight reads start again, so it wakes to a fresh week. */
export const WAKE_LEAD_MS = 2 * 60_000;

/**
 * True when the screen is dark at `when` (Pi local time; the span may cross midnight). The page has
 * its own copy, `asleep` in public/panel-render.mjs; a test runs both over every minute of the day.
 */
export function isAsleep(sleep: Settings["sleep"], when: Date): boolean {
  if (!sleep.enabled || sleep.from === sleep.to) return false;
  const m = when.getHours() * 60 + when.getMinutes();
  return sleep.from < sleep.to ? m >= sleep.from && m < sleep.to : m >= sleep.from || m < sleep.to;
}

/** True while the 5-minute Skylight read should not run: dark now and still dark when the lead ends. */
export function readsPaused(sleep: Settings["sleep"], now: Date): boolean {
  return isAsleep(sleep, now) && isAsleep(sleep, new Date(now.getTime() + WAKE_LEAD_MS));
}

export type PatchResult = { ok: true; settings: Settings } | { ok: false; error: "invalid" };

/** A copy of `base` with `patch` laid over it, or a refusal. `base` is never changed. */
export function applyPatch(base: Settings, patch: unknown): PatchResult {
  if (!plain(patch)) return { ok: false, error: "invalid" };
  const next = JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
  for (const key of Object.keys(patch)) {
    if (!own(SCHEMA, key)) return { ok: false, error: "invalid" };
    const rule = SCHEMA[key] as Check | Record<string, Check>;
    const value = patch[key];
    if (typeof rule === "function") {
      if (!rule(value)) return { ok: false, error: "invalid" };
      next[key] = value;
      continue;
    }
    if (!plain(value)) return { ok: false, error: "invalid" };
    const section = next[key] as Record<string, unknown>;
    for (const inner of Object.keys(value)) {
      if (!own(rule, inner)) return { ok: false, error: "invalid" };
      if (!(rule[inner] as Check)(value[inner])) return { ok: false, error: "invalid" };
      section[inner] = JSON.parse(JSON.stringify(value[inner]));
    }
  }
  // A sleep time that starts and ends at the same minute would mean "always" or "never"; refuse it.
  const sleep = next.sleep as Settings["sleep"];
  if (sleep.from === sleep.to) return { ok: false, error: "invalid" };
  return { ok: true, settings: next as unknown as Settings };
}

export type UpdateResult = { ok: true; settings: Settings } | { ok: false; error: "invalid" | "not_saved" };

export class SettingsStore {
  private settings: Settings = DEFAULTS;
  private queue: Promise<unknown> = Promise.resolve();

  /** `file` null keeps settings in memory only: they reset when the server restarts. */
  constructor(private readonly file: string | null) {}

  get persistent(): boolean {
    return this.file !== null;
  }

  current(): Settings {
    return JSON.parse(JSON.stringify(this.settings)) as Settings;
  }

  /** Never throws. Anything unreadable or not allowed means defaults. */
  async load(): Promise<void> {
    this.settings = DEFAULTS;
    if (!this.file) return;
    try {
      const r = applyPatch(DEFAULTS, migrateSchedule(JSON.parse(await readFile(this.file, "utf8"))));
      if (r.ok) this.settings = r.settings;
    } catch {
      // Missing or unreadable: defaults.
    }
  }

  /** Changes are applied one at a time, each on top of the one before. */
  update(patch: unknown): Promise<UpdateResult> {
    const run = this.queue.then(() => this.apply(patch));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async apply(patch: unknown): Promise<UpdateResult> {
    const r = applyPatch(this.settings, patch);
    if (!r.ok) return r;
    if (this.file) {
      const temp = path.join(path.dirname(this.file), `.settings-${randomBytes(6).toString("hex")}.tmp`);
      try {
        await writeFile(temp, JSON.stringify(r.settings, null, 2) + "\n", { mode: 0o600 });
        await chmod(temp, 0o600);
        await rename(temp, this.file);
      } catch {
        await unlink(temp).catch(() => {});
        return { ok: false, error: "not_saved" };
      }
    }
    this.settings = r.settings;
    return { ok: true, settings: this.current() };
  }
}
