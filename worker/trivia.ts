/**
 * Family trivia (David, 2026-12-12/13: "Daily word and trivia yes"; question source: an Open Trivia Database snapshot).
 *
 * The wall starts a game and shows each question with its four answers and a clock; phones join through /app/trivia
 * (Cloudflare Access, family only) as the person they picked once (the room's `who:<sub>`) and answer with four big
 * buttons; the wall shows who got it and the scores after each question.
 *
 * This file is the game itself, as pure functions over one `Game` value, so they can be tested without workerd. The
 * family room (family-room.ts) keeps the game under `trivia:game` and runs these functions inside its own methods,
 * each without an await, so two phones answering at the same moment are applied one after the other.
 *
 * Rules kept here:
 * - Time moves the game: a question ends at its time or once every player has answered, a reveal after REVEAL_MS,
 *   an unstarted game after LOBBY_MS, a finished one is kept DONE_KEEP_MS. `advance` applies all of that for `now`.
 * - The right answer is never in what anyone reads while its question is open.
 * - An answer names the question it is for, so a form left open from the last question never answers the next one.
 * - One answer per player per question; the first counts.
 * - Score: a right answer earns 50 to 100 points, more the sooner it came; a wrong one or none, 0.
 * - Names are Skylight people's names (family text): kept as given by the room, escaped by every screen.
 */
import { BANK, CATEGORIES, type BankQuestion } from "./trivia-bank";

export const QUESTION_MS = 20_000;
export const REVEAL_MS = 7_000;
/** A game nobody starts is dropped after this. */
export const LOBBY_MS = 10 * 60_000;
/** A finished game's scores stay on screen this long. */
export const DONE_KEEP_MS = 10 * 60_000;
export const MAX_PLAYERS = 12;
export const COUNTS = [10, 20] as const;
/** Questions remembered as asked, so the next games pick others first. */
export const SEEN_KEEP = 1500;

export type Phase = "lobby" | "question" | "reveal" | "done";

export interface GameQuestion {
  /** The bank's id (for "seen"). */
  id: string;
  cat: string;
  q: string;
  /** Four answers, in the order shown. */
  a: string[];
  /** Index of the right one in `a`. */
  k: number;
}

export interface Game {
  id: string;
  /** The category key picked on the wall ("mix" or one of CATEGORIES). */
  cat: string;
  qs: GameQuestion[];
  /** The question shown (or just shown). -1 in the lobby. */
  i: number;
  phase: Phase;
  /** When the lobby, question or reveal ends, or when a finished game is dropped. */
  endsAt: number;
  /** When the question on screen opened (for the score). */
  openedAt: number;
  players: string[];
  /** This question's answers: name to the answer index picked and when. */
  answers: Record<string, { k: number; at: number }>;
  scores: Record<string, number>;
  /** The last revealed question's points per player (0 for wrong or none). */
  gained: Record<string, number>;
  /** Names with the top score once done; empty if nobody scored. */
  winners: string[];
}

export type TriviaOutcome = "ok" | "no_game" | "busy" | "bad_input" | "not_now" | "already" | "full" | "no_players";

/** A whole-number random below n, from the runtime's own random source. */
function randomBelow(n: number): number {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return (b[0] as number) % n;
}

function shuffle<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomBelow(i + 1);
    const t = out[i] as T;
    out[i] = out[j] as T;
    out[j] = t;
  }
  return out;
}

/** The category keys a wall may pick: "mix" (all of them) or one of CATEGORIES. */
export function categoryKeys(): string[] {
  return ["mix", ...Object.keys(CATEGORIES)];
}

/**
 * Pick `count` questions for a category, questions not seen lately first, each with its answers in a fresh order.
 * Fewer only if the bank has fewer.
 */
export function pickQuestions(cat: string, count: number, seen: ReadonlySet<string>, bank: readonly BankQuestion[] = BANK): GameQuestion[] {
  const pool = bank.filter((b) => cat === "mix" || b.c === cat);
  const fresh = shuffle(pool.filter((b) => !seen.has(b.id)));
  const old = shuffle(pool.filter((b) => seen.has(b.id)));
  return [...fresh, ...old].slice(0, count).map((b) => {
    const order = shuffle([0, 1, 2, 3]);
    return { id: b.id, cat: b.c, q: b.q, a: order.map((o) => (o === 0 ? b.r : (b.w[o - 1] as string))), k: order.indexOf(0) };
  });
}

/** A new game in the lobby. Null for a category or count the wall may not ask for, or an empty pick. */
export function newGame(cat: unknown, count: unknown, seen: ReadonlySet<string>, now: number, bank: readonly BankQuestion[] = BANK): Game | null {
  if (typeof cat !== "string" || !categoryKeys().includes(cat)) return null;
  if (typeof count !== "number" || !(COUNTS as readonly number[]).includes(count)) return null;
  const qs = pickQuestions(cat, count, seen, bank);
  if (qs.length === 0) return null;
  return { id: crypto.randomUUID(), cat, qs, i: -1, phase: "lobby", endsAt: now + LOBBY_MS, openedAt: 0, players: [], answers: {}, scores: {}, gained: {}, winners: [] };
}

function openQuestion(g: Game, i: number, now: number): void {
  g.i = i;
  g.phase = "question";
  g.openedAt = now;
  g.endsAt = now + QUESTION_MS;
  g.answers = {};
}

/** Points for a right answer `ms` after the question opened: 100 at once, down to 50 at the bell. */
export function pointsFor(ms: number): number {
  const f = Math.min(Math.max(ms / QUESTION_MS, 0), 1);
  return Math.round(100 - 50 * f);
}

function reveal(g: Game, at: number): void {
  const q = g.qs[g.i];
  g.gained = {};
  for (const name of g.players) {
    const a = g.answers[name];
    const pts = q && a && a.k === q.k ? pointsFor(a.at - g.openedAt) : 0;
    g.gained[name] = pts;
    g.scores[name] = (g.scores[name] ?? 0) + pts;
  }
  g.phase = "reveal";
  g.endsAt = at + REVEAL_MS;
}

function finish(g: Game, at: number): void {
  g.phase = "done";
  g.endsAt = at + DONE_KEEP_MS;
  const top = Math.max(0, ...g.players.map((n) => g.scores[n] ?? 0));
  g.winners = top > 0 ? g.players.filter((n) => (g.scores[n] ?? 0) === top) : [];
}

/**
 * Move the game on to `now`: a question whose time is up (or that everyone answered) is revealed, a reveal that is
 * over opens the next question or ends the game. Returns the game, or null once it is gone (an unstarted lobby
 * timed out, or a finished game past its keep). `onFinish` runs once, when the game ends, with its winners.
 */
export function advance(g: Game | null, now: number, onFinish?: (g: Game) => void): Game | null {
  if (!g) return null;
  for (let guard = 0; guard < 100; guard++) {
    if (g.phase === "lobby") return now >= g.endsAt ? null : g;
    if (g.phase === "done") return now >= g.endsAt ? null : g;
    if (g.phase === "question") {
      const all = g.players.length > 0 && g.players.every((n) => n in g.answers);
      if (now < g.endsAt && !all) return g;
      // Everyone answered: revealed from the last answer, not from whenever this read happens to come.
      const last = Math.max(g.openedAt, ...Object.values(g.answers).map((a) => a.at));
      reveal(g, all ? Math.min(last, g.endsAt) : g.endsAt);
      continue;
    }
    // reveal
    if (now < g.endsAt) return g;
    const at = g.endsAt;
    if (g.i + 1 < g.qs.length) openQuestion(g, g.i + 1, at);
    else {
      finish(g, at);
      onFinish?.(g);
    }
  }
  return g;
}

/** The wall's Start: the first question opens. Needs at least one player. */
export function start(g: Game | null, now: number): TriviaOutcome {
  if (!g) return "no_game";
  if (g.phase !== "lobby") return "not_now";
  if (g.players.length === 0) return "no_players";
  openQuestion(g, 0, now);
  return "ok";
}

/** A phone joins as `name`. In the lobby, or during the game (a late joiner starts at 0). */
export function join(g: Game | null, name: string): TriviaOutcome {
  if (!g) return "no_game";
  if (g.phase === "done") return "not_now";
  if (g.players.includes(name)) return "already";
  if (g.players.length >= MAX_PLAYERS) return "full";
  g.players.push(name);
  g.scores[name] = g.scores[name] ?? 0;
  return "ok";
}

/** A phone's answer to question `qi`: answer index `k`. Joins the game if needed. */
export function answer(g: Game | null, name: string, qi: unknown, k: unknown, now: number): TriviaOutcome {
  if (!g) return "no_game";
  if (g.phase !== "question" || qi !== g.i || now >= g.endsAt) return "not_now";
  if (typeof k !== "number" || !Number.isInteger(k) || k < 0 || k > 3) return "bad_input";
  if (!g.players.includes(name)) {
    const j = join(g, name);
    if (j !== "ok") return j;
  }
  if (name in g.answers) return "already";
  g.answers[name] = { k, at: now };
  return "ok";
}

export interface TriviaPlayerView {
  name: string;
  score: number;
  /** Answered the open question (never which answer while it is open). */
  answered: boolean;
  /** During a reveal or at the end: the answer index they picked (null for none) and the points it earned. */
  picked: number | null;
  gained: number;
}

/** What the wall (and anyone reading the room) sees. No right answer while the question is open. */
export interface TriviaView {
  id: string;
  phase: Phase;
  cat: string;
  /** 1-based question number, 0 in the lobby. */
  number: number;
  of: number;
  question: string | null;
  answers: string[];
  /** The right answer's index: only during a reveal and at the end. */
  right: number | null;
  /** Milliseconds left in this phase, from the room's own clock. */
  leftMs: number;
  players: TriviaPlayerView[];
  winners: string[];
}

export function triviaView(g: Game, now: number): TriviaView {
  const q = g.i >= 0 ? g.qs[g.i] : undefined;
  const shown = g.phase === "reveal" || g.phase === "done";
  const players = g.players
    .map((name) => ({
      name,
      score: g.scores[name] ?? 0,
      answered: name in g.answers,
      picked: shown ? (g.answers[name]?.k ?? null) : null,
      gained: shown ? (g.gained[name] ?? 0) : 0,
    }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return {
    id: g.id,
    phase: g.phase,
    cat: g.cat,
    number: g.i + 1,
    of: g.qs.length,
    question: q ? q.q : null,
    answers: q ? [...q.a] : [],
    right: shown && q ? q.k : null,
    leftMs: Math.max(0, g.endsAt - now),
    players,
    winners: [...g.winners],
  };
}
