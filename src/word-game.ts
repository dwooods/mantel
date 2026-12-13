/**
 * Daily word (David, 2026-12-12/13): one five-letter word a day, the same for everyone; each person picks their
 * chip and gets one game a day with six guesses and their own streak. A family streak counts the days in a row
 * that anyone solved it.
 *
 * Rules kept here:
 * - The word is picked on the wall from the date (a fixed shuffle of ANSWERS), so it needs no network. The page
 *   never gets it until that person's game is over: a guess goes to this server, which answers with the marks.
 * - The date is the wall's own local date (the Pi's time zone).
 * - A player is a name the page sends (a Skylight person's name, or "Guest"): family text, kept only on the wall,
 *   cleaned and capped here; the page escapes it. Guest plays but has no streak.
 * - One file beside the settings file keeps every game (mode 600, written whole through a temporary file); with no
 *   settings file games live in memory. Kept KEEP_DAYS days. Anything unreadable means no history.
 */
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { ANSWERS, GUESSES } from "./word-lists.js";

export const WORD_LENGTH = 5;
export const MAX_GUESSES = 6;
export const KEEP_DAYS = 400;
/** The most players one day keeps (a family, plus room for a guest and a renamed person). */
export const MAX_PLAYERS = 16;
export const MAX_NAME = 40;
export const GUEST = "Guest";
/** Day 0 of the shuffle. Changing it, or ANSWERS, changes every day's word. */
const EPOCH = Date.UTC(2026, 0, 1);
const SEED = 0x6d616e74; // "mant"
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "right": this letter, this place. "near": in the word, another place. "no": not in the word (or no more of it). */
export type Mark = "right" | "near" | "no";

/**
 * The marks for one guess. A letter that appears more often in the guess than in the answer is marked only as
 * many times as the answer has it: places that are right first, then from the left.
 */
export function marksFor(guess: string, answer: string): Mark[] {
  const out: Mark[] = Array.from({ length: guess.length }, () => "no");
  const left = new Map<string, number>();
  for (let i = 0; i < answer.length; i++) {
    const a = answer.charAt(i);
    if (guess.charAt(i) === a) out[i] = "right";
    else left.set(a, (left.get(a) ?? 0) + 1);
  }
  for (let i = 0; i < guess.length; i++) {
    if (out[i] === "right") continue;
    const g = guess.charAt(i);
    const n = left.get(g) ?? 0;
    if (n > 0) {
      out[i] = "near";
      left.set(g, n - 1);
    }
  }
  return out;
}

/** A small seeded generator (mulberry32): the same sequence on every wall and every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let order: readonly string[] | null = null;
function shuffled(): readonly string[] {
  if (order) return order;
  const list = [...ANSWERS];
  const next = seeded(SEED);
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    const t = list[i] as string;
    list[i] = list[j] as string;
    list[j] = t;
  }
  order = Object.freeze(list);
  return order;
}

/** Whole days from EPOCH to a "YYYY-MM-DD" date (negative before it). */
function dayNumber(date: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - EPOCH) / 86_400_000);
}

/** The day's word: every word once before any repeats (about five years), then round again. */
export function wordOfDay(date: string): string {
  const list = shuffled();
  const n = dayNumber(date);
  return list[((n % list.length) + list.length) % list.length] as string;
}

/** The wall's local date, "YYYY-MM-DD". */
export function localDate(at: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
}

/** The day before a "YYYY-MM-DD" date. */
export function dayBefore(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/** A player's name as kept, or null: one line, no hidden characters, at most MAX_NAME. */
export function cleanPlayer(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.replace(HIDDEN, "").replace(/\s+/g, " ").trim();
  return t.length >= 1 && t.length <= MAX_NAME ? t : null;
}

/** One person's game on one day: the guesses, in order, lower case. */
interface Game {
  g: string[];
}
/** date -> player -> game */
type History = Record<string, Record<string, Game>>;

export interface ShownGuess {
  word: string;
  marks: Mark[];
}
export interface WordView {
  date: string;
  player: string;
  guesses: ShownGuess[];
  done: boolean;
  solved: boolean;
  /** Only once the game is over. */
  answer: string | null;
}
export interface PlayerRow {
  name: string;
  streak: number;
  best: number;
  /** Today: "solved" (with tries), "lost", "playing" (guesses so far) or "none". */
  today: "solved" | "lost" | "playing" | "none";
  tries: number;
}
export interface WordBoard {
  date: string;
  family: number;
  players: PlayerRow[];
}
export type GuessResult =
  | { ok: true; view: WordView }
  | { ok: false; reason: "bad_player" | "not_a_word" | "over" | "full" | "not_saved"; view?: WordView };

function solvedGame(g: Game | undefined, answer: string): boolean {
  return !!g && g.g.includes(answer);
}
function overGame(g: Game | undefined, answer: string): boolean {
  return !!g && (g.g.includes(answer) || g.g.length >= MAX_GUESSES);
}

export class WordGame {
  private history: History = {};
  private saving: Promise<void> = Promise.resolve();

  /** `file` null keeps games in memory only. */
  constructor(
    private readonly file: string | null,
    private readonly today: () => string = () => localDate(),
  ) {}

  /** Never throws: anything unreadable means no history. Bad entries are dropped one by one. */
  async load(): Promise<void> {
    this.history = {};
    if (!this.file) return;
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(this.file, "utf8"));
    } catch {
      return;
    }
    const days = raw && typeof raw === "object" ? (raw as Record<string, unknown>).days : null;
    if (!days || typeof days !== "object") return;
    for (const [date, players] of Object.entries(days as Record<string, unknown>)) {
      if (!DATE.test(date) || !players || typeof players !== "object") continue;
      const kept: Record<string, Game> = {};
      for (const [name, game] of Object.entries(players as Record<string, unknown>).slice(0, MAX_PLAYERS)) {
        const who = cleanPlayer(name);
        const g = game && typeof game === "object" ? (game as Record<string, unknown>).g : null;
        if (!who || !Array.isArray(g)) continue;
        const guesses = g.filter((w): w is string => typeof w === "string" && /^[a-z]{5}$/.test(w)).slice(0, MAX_GUESSES);
        kept[who] = { g: guesses };
      }
      this.history[date] = kept;
    }
    this.prune();
  }

  /** A player's game today, as the page shows it. */
  view(rawPlayer: unknown): WordView | null {
    const player = cleanPlayer(rawPlayer);
    if (!player) return null;
    const date = this.today();
    return this.viewOf(date, player);
  }

  private viewOf(date: string, player: string): WordView {
    const answer = wordOfDay(date);
    const game = this.history[date]?.[player];
    const guesses = (game?.g ?? []).map((word) => ({ word, marks: marksFor(word, answer) }));
    const done = overGame(game, answer);
    return { date, player, guesses, done, solved: solvedGame(game, answer), answer: done ? answer : null };
  }

  /** One guess. Refused: not a word, the game is over, or the day already has MAX_PLAYERS players. */
  async guess(rawPlayer: unknown, rawWord: unknown): Promise<GuessResult> {
    const player = cleanPlayer(rawPlayer);
    if (!player) return { ok: false, reason: "bad_player" };
    const date = this.today();
    const word = typeof rawWord === "string" ? rawWord.trim().toLowerCase() : "";
    const answer = wordOfDay(date);
    const day = (this.history[date] ??= {});
    const game = day[player];
    if (overGame(game, answer)) return { ok: false, reason: "over", view: this.viewOf(date, player) };
    if (!GUESSES.has(word)) return { ok: false, reason: "not_a_word", view: this.viewOf(date, player) };
    if (!game && Object.keys(day).length >= MAX_PLAYERS) return { ok: false, reason: "full" };
    const before = game ? [...game.g] : null;
    day[player] = { g: [...(game?.g ?? []), word] };
    this.prune();
    if (!(await this.save())) {
      // Not kept on disk: take the guess back, so the screen never shows a guess the next restart forgets.
      if (before) day[player] = { g: before };
      else delete day[player];
      return { ok: false, reason: "not_saved", view: this.viewOf(date, player) };
    }
    return { ok: true, view: this.viewOf(date, player) };
  }

  /** The streak board: every named player seen in the kept days (Guest has none), and the family streak. */
  board(): WordBoard {
    const date = this.today();
    const names = new Set<string>();
    for (const players of Object.values(this.history)) for (const name of Object.keys(players)) if (name !== GUEST) names.add(name);
    const players = [...names].sort((a, b) => a.localeCompare(b)).map((name) => this.row(date, name));
    return { date, family: this.familyStreak(date), players };
  }

  private row(date: string, name: string): PlayerRow {
    const answer = wordOfDay(date);
    const game = this.history[date]?.[name];
    const today: PlayerRow["today"] = !game || !game.g.length ? "none" : solvedGame(game, answer) ? "solved" : overGame(game, answer) ? "lost" : "playing";
    const streak = today === "lost" ? 0 : this.streak(date, (d) => solvedGame(this.history[d]?.[name], wordOfDay(d)));
    return { name, streak, best: this.best(name), today, tries: game ? game.g.length : 0 };
  }

  private familyStreak(date: string): number {
    return this.streak(date, (d) => Object.entries(this.history[d] ?? {}).some(([n, g]) => n !== GUEST && solvedGame(g, wordOfDay(d))));
  }

  /**
   * Days in a row solved, ending today when today is solved, otherwise ending yesterday: a streak still counts
   * while today can be solved. A person who lost today has 0 (row()); the family's counts until today ends.
   */
  private streak(date: string, solved: (d: string) => boolean): number {
    let d = solved(date) ? date : dayBefore(date);
    let n = 0;
    while (solved(d) && n < KEEP_DAYS) {
      n++;
      d = dayBefore(d);
    }
    return n;
  }

  private best(name: string): number {
    const days = Object.keys(this.history).sort();
    let best = 0;
    let run = 0;
    let prev: string | null = null;
    for (const d of days) {
      const ok = solvedGame(this.history[d]?.[name], wordOfDay(d));
      run = ok ? (prev !== null && dayBefore(d) === prev ? run + 1 : 1) : 0;
      if (ok) prev = d;
      else prev = null;
      best = Math.max(best, run);
    }
    return best;
  }

  private prune(): void {
    const keep = this.today();
    const oldest = new Date(Date.parse(`${keep}T00:00:00Z`) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (const d of Object.keys(this.history)) if (d < oldest) delete this.history[d];
  }

  /** Writes the whole file through a temporary file; false when it could not be written. */
  private save(): Promise<boolean> {
    const run = this.saving.then(() => this.write());
    this.saving = run.then(() => undefined, () => undefined);
    return run;
  }

  private async write(): Promise<boolean> {
    if (!this.file) return true;
    const temp = path.join(path.dirname(this.file), `.word-${randomBytes(6).toString("hex")}.tmp`);
    try {
      await writeFile(temp, JSON.stringify({ days: this.history }) + "\n", { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, this.file);
      return true;
    } catch {
      await unlink(temp).catch(() => undefined);
      return false;
    }
  }
}

export function wordFileFor(settingsFile: string | null): string | null {
  return settingsFile ? path.join(path.dirname(settingsFile), "word-games.json") : null;
}
