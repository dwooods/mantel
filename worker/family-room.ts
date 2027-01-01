/**
 * The family room (David, 2026-12-12: "Family poll ... sound good"; shared with the games thread's trivia).
 *
 * One Durable Object for the things the family does together from their phones and sees on the wall. It holds:
 * - who is who: the Cloudflare Access user id (`sub`) of each phone and the Skylight person they picked, once
 *   (`who:<sub>`). Every phone write goes through `asPerson`, which turns the caller into that name or refuses.
 * - polls (`polls`): a question and two to six choices, voted on at the wall (tap a choice's Vote, then your
 *   name) or from a phone as the person it picked (David, 2026-12-23: "Vote on phones and wall"); one vote per person
 *   wherever it is cast, changeable until it closes (David, 2026-12-13: "clicking vote ask you to sleect your name"; "1 vote per person"; "Mantel cant validate who votes"; "max votes per
 *   people on calendar"). Honour system: the wall cannot tell who taps. A poll closes at its time or once every person
 *   on the calendar has voted, whichever comes first.
 * - trivia (the games thread, David 2026-12-12/13) under its own `trivia:*` keys: the game in play (`trivia:game`),
 *   the games each person has won (`trivia:wins`) and the questions asked lately (`trivia:seen`). The game's rules are
 *   in trivia.ts; the methods below only load, run and save them. Phones join and answer as their `who:<sub>` person.
 * - Ask Mantel (ask.ts) under its own `ask:*` keys: who may ask (`ask:who`), who has read what is sent
 *   (`ask:told:<sub>`), and the counts and cost of today and this month (`ask:use`), and whether the
 *   kitchen may use Speak (`ask:speak`). Never a question or an answer.
 * - meal ratings (meal-ratings.ts) under `meal-rating:<name of the meal>`: each person's thumb up or down. Which photos
 *   are on a meal (meal-photos.ts) under `meal-photos:<name of the meal>`: names only, the pictures are in R2.
 *
 * - the house guide (guide.ts): its page (`guide:page`), today's ticks (`guide:done`), who is here (`guide:here`), the guest Wi-Fi (`guide:wifi`)
 *   and the Google Doc kept in step with it (`guide:doc`, guide-doc.ts). This object's alarm is only for that Doc.
 * - birthdays (birthdays.ts) under `birthdays`: a person's name to a month and a day, never a year.
 *
 * It holds names, family-typed words and times; never a sign-in, an email address or a Skylight id. The one secret here is
 * the guest Wi-Fi's password, which only `guestWifi` returns and only the display's token may ask for. The words
 * are untrusted display text: every screen escapes them. Each method runs without an await, so two phones voting at
 * the same moment are applied one after the other, never interleaved.
 */
import { createHash } from "node:crypto";
import { DurableObject } from "cloudflare:workers";
import { HOLD_MICRO, take, useOn, type AskUse, type TakeCode } from "./ask-limits";
import type { Env } from "./env";
import { localDate } from "./google-events";
import type { HistDay } from "./history-lines";
import type { SmileDay } from "./smiles-lines";
import { birthdayCountdowns, MAX_BIRTHDAYS, type Birthday, type Birthdays } from "./birthdays";
import { byDate, checkCountdown, MAX_COUNTDOWNS, wallCountdown, type Countdown, type CountdownCode, type CountdownInput } from "./countdowns";
import { googleFor } from "./google";
import { DOC_PROBLEMS, DOC_SOON_MS, NO_PARTS, asRaw, docIdFrom, docLines, docNextMs, mergeDoc, readDoc, type DocLine, type DocLook, type DocProblem, type GuideDoc } from "./guide-doc";
import { babysitterEnds, checkStay, checkTasks, checkWifi, cleanLines, clockIn, fromItems, MAX_GUIDE_TASKS, NOBODY, stillHere, taskOn, taskOrder, wifiText, type GuestWifi, type GuideCode, type GuideDone, type GuideHere, type GuidePage, type OldItem, type TaskInput, type WifiCode } from "./guide";
import { BANK } from "./trivia-bank";
import type { Rating, Vote } from "./meal-ratings";
import { isMealPhoto, MAX_PER_MEAL } from "./meal-photos";
import { cleanLine } from "./clean-line";
import { tellPhones } from "./push-box";
import type { Result } from "./session";
import { voteWords } from "./push-words";
import { loadExtra } from "./trivia-extra";
import { advance, answer as answerTrivia, join as joinTrivia, newGame, SEEN_KEEP, start as startTrivia, triviaView, type Game, type TriviaOutcome, type TriviaView } from "./trivia";

export const MAX_QUESTION = 80;
export const MAX_CHOICE = 40;
export const MIN_CHOICES = 2;
export const MAX_CHOICES = 6;
/** Open polls at once (design 2026-12-12). */
export const MAX_OPEN = 5;
/** Polls kept in all, open and closed. */
export const MAX_KEPT = 20;
/** A closed poll is kept, with its winner, this long. */
export const CLOSED_KEEP_MS = 3 * 24 * 60 * 60 * 1000;
/** A name, as Skylight has it. */
export const MAX_NAME = 40;
/** The longest a poll may stay open. */
export const MAX_OPEN_MS = 8 * 24 * 60 * 60 * 1000;

export interface Poll {
  id: string;
  question: string;
  choices: string[];
  /** Who added it. */
  by: string;
  at: number;
  /** When it closes by itself. Null only on polls saved with "when everyone has voted" (12-12): those close MAX_OPEN_MS after `at`. */
  closesAt: number | null;
  /** The people asked: Skylight's people when it was added. "Everyone has voted" means each of these. */
  of: string[];
  /** Person's name (one of `of`) to the index of the choice they voted for, at the wall or on their phone. */
  votes: Record<string, number>;
  /** When it closed, by time, by the last person's vote, or by someone's Close Now. Null while open. */
  closedAt: number | null;
}

export type RoomOutcome = "ok" | "not_found" | "closed" | "bad_input" | "too_many_open" | "no_name" | "not_asked";

const POLLS = "polls";
/** Family countdowns (countdowns.ts), nearest first. */
const COUNTDOWNS = "countdowns";
/** Each person's birthday, month and day only (birthdays.ts). */
const BIRTHDAYS = "birthdays";
/** The house guide (guide.ts). */
const G_PAGE = "guide:page";
const G_DONE = "guide:done";
/** The first guide's items (PR 154), read until the page is first changed. */
const G_ITEMS = "guide:items";
const G_HERE = "guide:here";
const G_WIFI = "guide:wifi";
const G_DOC = "guide:doc";
const T_GAME = "trivia:game";
const T_WINS = "trivia:wins";
const T_SEEN = "trivia:seen";
/** The credit line for the extra questions the current game used (trivia-extra.ts); absent when it used none. */
const T_CREDIT = "trivia:credit";
/** People kept on the trivia wins board. */
export const MAX_WINNERS = 30;
const WHO = "who:";
/** A meal's ratings by its name (meal-key.ts): person to true (up) or false (down). */
const M_RATING = "meal-rating:";
/** The photos on a meal by its name, newest first (meal-photos.ts). */
const M_PHOTOS = "meal-photos:";
const MAX_MEAL_KEY = 200;
/** Today in history: a pulled day (`history:MM-DD`) and when a pull of it was last tried (`history-tried:MM-DD`). */
const H_DAY = "history:";
const H_TRIED = "history-tried:";
const HIST_DAY = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** Jokes and quotes (smiles.ts): only the newest day pulled, and when a pull was last tried and for which day. */
const S_DAY = "smiles:day";
const S_TRIED = "smiles:tried";
const SMILE_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** Ask Mantel: the Access user ids that may ask, who has read what is sent, and what has been used. */
const A_WHO = "ask:who";
const A_TOLD = "ask:told:";
const A_USE = "ask:use";
/** Speak in the kitchen (speak.ts): on unless someone who has Ask Mantel turned it off. */
const A_SPEAK = "ask:speak";
/** The kitchen's place in the day's counts. An Access user id has no colon, so it is nobody's. */
const KITCHEN = "kitchen:speak";
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** A person on the list of who may ask, named to a page without their Access user id. */
const askKey = (sub: string): string => createHash("sha256").update(`ask:${sub}`).digest("hex").slice(0, 16);

export interface AskPerson {
  key: string;
  /** The name they picked, or null when they have picked none. */
  name: string | null;
  on: boolean;
  me: boolean;
}
export { cleanLine };
export type AskTake = { ok: true; name: string | null; left: number } | { ok: false; code: "not_allowed" | "not_told" | "bad_input" | TakeCode };

/** Each choice's number of votes. */
export function totals(poll: Pick<Poll, "choices" | "votes">): number[] {
  const counts = poll.choices.map(() => 0);
  for (const i of Object.values(poll.votes ?? {})) if (counts[i] !== undefined) counts[i]++;
  return counts;
}

/** When a poll closes by itself: its time, or for one saved with "when everyone has voted" (no time), MAX_OPEN_MS after it was added. */
export function closesAtOf(p: Pick<Poll, "closesAt" | "at">): number {
  return p.closesAt ?? p.at + MAX_OPEN_MS;
}

/** The choices that won: every choice with the most votes. Empty when nobody voted. */
export function winners(poll: Pick<Poll, "choices" | "votes">): number[] {
  const counts = totals(poll);
  const top = Math.max(0, ...counts);
  return top === 0 ? [] : counts.flatMap((c, i) => (c === top ? [i] : []));
}

export function roomFor(env: Env): DurableObjectStub<FamilyRoom> | null {
  if (!env.ROOM) return null;
  return env.ROOM.get(env.ROOM.idFromName("family"));
}

/** Why Google didn't do it, as the phone page says it. */
function docProblem(done: Result<unknown> | null): DocProblem {
  const code = done === null || (!done.ok && done.error.code === "GOOGLE_SIGNED_OUT") ? "google_signed_out" : done.ok ? null : done.error.code;
  return DOC_PROBLEMS.find((p) => p === code) ?? "unavailable";
}

export class FamilyRoom extends DurableObject<Env> {
  get #kv() {
    return this.ctx.storage.kv;
  }

  /** The person this phone picked, or null. */
  async whoIs(sub: string): Promise<string | null> {
    return this.#name(sub);
  }

  #name(sub: string): string | null {
    if (typeof sub !== "string" || sub.length === 0 || sub.length > 200) return null;
    return this.#kv.get<string>(WHO + sub) ?? null;
  }

  /** Remember who this phone is. The caller checks the name is one of Skylight's people. */
  async setName(sub: string, name: string): Promise<RoomOutcome> {
    const clean = cleanLine(name, MAX_NAME);
    if (typeof sub !== "string" || sub.length === 0 || sub.length > 200 || !clean) return "bad_input";
    this.#kv.put(WHO + sub, clean);
    return "ok";
  }

  /** Polls kept now, after closing any whose time has come and forgetting closed ones past their keep. Writes back only on change. */
  #polls(now: number): Poll[] {
    const all = this.#kv.get<Poll[]>(POLLS) ?? [];
    let changed = false;
    for (const p of all) {
      if (p.closedAt === null && now >= closesAtOf(p)) {
        p.closedAt = closesAtOf(p);
        changed = true;
      }
    }
    const kept = all.filter((p) => p.closedAt === null || now - p.closedAt < CLOSED_KEEP_MS);
    if (kept.length !== all.length) changed = true;
    if (changed) this.#kv.put(POLLS, kept);
    return kept;
  }

  /** Every poll kept, newest first. */
  async polls(now = Date.now()): Promise<Poll[]> {
    return this.#polls(now).sort((a, b) => b.at - a.at);
  }

  /** Add a poll as `sub`'s person. `of` is Skylight's people (the caller reads them). Returns the outcome and, when added, its id. */
  async addPoll(sub: string, input: { question: unknown; choices: unknown; closesAt: number; of: string[] }, now = Date.now()): Promise<{ outcome: RoomOutcome; id?: string }> {
    const by = this.#name(sub);
    if (!by) return { outcome: "no_name" };
    const question = cleanLine(input.question, MAX_QUESTION);
    if (!question || !Array.isArray(input.choices)) return { outcome: "bad_input" };
    const choices: string[] = [];
    for (const c of input.choices) {
      if (typeof c === "string" && c.trim() === "") continue;
      const line = cleanLine(c, MAX_CHOICE);
      if (!line) return { outcome: "bad_input" };
      if (choices.some((x) => x.toLowerCase() === line.toLowerCase())) return { outcome: "bad_input" };
      choices.push(line);
    }
    if (choices.length < MIN_CHOICES || choices.length > MAX_CHOICES) return { outcome: "bad_input" };
    const closesAt = input.closesAt;
    if (typeof closesAt !== "number" || !Number.isFinite(closesAt) || closesAt <= now || closesAt > now + MAX_OPEN_MS) return { outcome: "bad_input" };
    const of = Array.isArray(input.of) ? [...new Set(input.of.map((n) => cleanLine(n, MAX_NAME)).filter((n): n is string => n !== null))].slice(0, 20) : [];
    // The wall's name picker needs the people.
    if (of.length === 0) return { outcome: "bad_input" };
    const all = this.#polls(now);
    if (all.filter((p) => p.closedAt === null).length >= MAX_OPEN) return { outcome: "too_many_open" };
    const poll: Poll = { id: crypto.randomUUID(), question, choices, by, at: now, closesAt, of, votes: {}, closedAt: null };
    all.push(poll);
    // Room for it: the oldest closed polls go first. Open ones are at most MAX_OPEN, so this always makes room.
    while (all.length > MAX_KEPT) {
      const oldestClosed = all.filter((p) => p.closedAt !== null).sort((a, b) => a.at - b.at)[0];
      if (!oldestClosed) break;
      all.splice(all.indexOf(oldestClosed), 1);
    }
    this.#kv.put(POLLS, all);
    return { outcome: "ok", id: poll.id };
  }

  /**
   * A vote tapped at the wall (the caller checks it is the display's token): `name` must be one of the people asked,
   * `choice` one of the choices. One vote per person; a second vote by the same name replaces the first. The last
   * person's vote closes the poll (so the most votes is the number of people on the calendar). `was` is the choice that
   * name had before, or null.
   */
  async wallVote(id: string, choice: number, name: string, now = Date.now()): Promise<{ outcome: RoomOutcome; poll?: Poll; was?: number | null }> {
    const all = this.#polls(now);
    const poll = all.find((p) => p.id === id);
    if (!poll) return { outcome: "not_found" };
    if (poll.closedAt !== null) return { outcome: "closed", poll };
    if (!Number.isInteger(choice) || choice < 0 || choice >= poll.choices.length) return { outcome: "bad_input" };
    if (typeof name !== "string" || !poll.of.includes(name)) return { outcome: "bad_input" };
    const was = poll.votes[name] ?? null;
    poll.votes[name] = choice;
    if (poll.of.every((n) => n in poll.votes)) poll.closedAt = now;
    this.#kv.put(POLLS, all);
    return { outcome: "ok", poll, was };
  }

  /** A vote from a phone: as the person that phone picked, and nobody else. Otherwise the wall's own rules. */
  async phoneVote(sub: string, id: string, choice: number, now = Date.now()): Promise<{ outcome: RoomOutcome; poll?: Poll; was?: number | null; name?: string }> {
    const name = this.#name(sub);
    if (!name) return { outcome: "no_name" };
    const poll = this.#polls(now).find((p) => p.id === id);
    if (poll && poll.closedAt === null && !poll.of.includes(name)) return { outcome: "not_asked", poll };
    return { ...(await this.wallVote(id, choice, name, now)), name };
  }

  /** Close a poll now. Anyone may (David, 2026-12-03: everyone can do everything). */
  async closePoll(sub: string, id: string, now = Date.now()): Promise<RoomOutcome> {
    if (!this.#name(sub)) return "no_name";
    const all = this.#polls(now);
    const poll = all.find((p) => p.id === id);
    if (!poll) return "not_found";
    if (poll.closedAt !== null) return "closed";
    poll.closedAt = now;
    this.#kv.put(POLLS, all);
    return "ok";
  }

  /** The trivia game moved on to `now`; saved back only when it changed. A game that ends here counts its winners' wins. */
  #game(now: number): Game | null {
    const before = this.#kv.get<Game>(T_GAME) ?? null;
    if (!before) return null;
    const was = JSON.stringify(before);
    const g = advance(before, now, (done) => this.#won(done.winners));
    if (!g) this.#kv.delete(T_GAME);
    else if (JSON.stringify(g) !== was) this.#kv.put(T_GAME, g);
    return g;
  }

  #won(names: string[]): void {
    if (names.length === 0) return;
    const wins = this.#kv.get<Record<string, number>>(T_WINS) ?? {};
    for (const n of names) wins[n] = (wins[n] ?? 0) + 1;
    const kept = Object.entries(wins).sort((a, b) => b[1] - a[1]).slice(0, MAX_WINNERS);
    this.#kv.put(T_WINS, Object.fromEntries(kept));
  }

  /** The game as everyone sees it (null when none), and the wins board, most first. */
  async trivia(now = Date.now()): Promise<{ game: TriviaView | null; wins: { name: string; wins: number }[]; credit?: string }> {
    const g = this.#game(now);
    const wins = Object.entries(this.#kv.get<Record<string, number>>(T_WINS) ?? {})
      .map(([name, n]) => ({ name, wins: n }))
      .sort((a, b) => b.wins - a.wins || a.name.localeCompare(b.name));
    const credit = g ? this.#kv.get<string>(T_CREDIT) : undefined;
    return { game: g ? triviaView(g, now) : null, wins, ...(credit ? { credit } : {}) };
  }

  /** The person this phone picked, and the game as it stands, in one call (the phone page). */
  async triviaFor(sub: string, now = Date.now()): Promise<{ me: string | null; game: TriviaView | null; mine: number | null }> {
    const me = this.#name(sub);
    const g = this.#game(now);
    const mine = me && g && g.phase === "question" ? (g.answers[me]?.k ?? null) : null;
    return { me, game: g ? triviaView(g, now) : null, mine };
  }

  #busy(now: number): boolean {
    const g = this.#game(now);
    return !!g && (g.phase === "question" || g.phase === "reveal");
  }

  /** The wall's New game: a lobby with `count` questions from `cat`. Refused while a game is being played. */
  async triviaNew(cat: unknown, count: unknown, now = Date.now()): Promise<TriviaOutcome> {
    if (this.#busy(now)) return "busy";
    // Read the extra questions first: other calls can run while the bucket answers, so check for a game again after.
    const seen = this.#kv.get<string[]>(T_SEEN) ?? [];
    const extra = typeof cat === "string" ? await loadExtra(this.env.TRIVIA_EXTRA, cat, new Set(seen)) : { questions: [], credit: null };
    if (this.#busy(now)) return "busy";
    const game = newGame(cat, count, new Set(seen), now, extra.questions.length > 0 ? [...BANK, ...extra.questions] : BANK);
    if (!game) return "bad_input";
    const usedExtra = extra.credit !== null && game.qs.some((q) => q.id.startsWith("x"));
    if (usedExtra) this.#kv.put(T_CREDIT, extra.credit);
    else this.#kv.delete(T_CREDIT);
    this.#kv.put(T_SEEN, [...seen.filter((id) => !game.qs.some((q) => q.id === id)), ...game.qs.map((q) => q.id)].slice(-SEEN_KEEP));
    this.#kv.put(T_GAME, game);
    return "ok";
  }

  /** The wall's Start. */
  async triviaStart(now = Date.now()): Promise<TriviaOutcome> {
    const g = this.#game(now);
    const outcome = startTrivia(g, now);
    if (outcome === "ok") this.#kv.put(T_GAME, g);
    return outcome;
  }

  /** The wall's End game: the game is dropped, nobody wins. */
  async triviaEnd(now = Date.now()): Promise<TriviaOutcome> {
    if (!this.#game(now)) return "no_game";
    this.#kv.delete(T_GAME);
    return "ok";
  }

  /** A phone joins as its person. */
  async triviaJoin(sub: string, now = Date.now()): Promise<TriviaOutcome | "no_name"> {
    const me = this.#name(sub);
    if (!me) return "no_name";
    const g = this.#game(now);
    const outcome = joinTrivia(g, me);
    if (outcome === "ok") this.#kv.put(T_GAME, g);
    return outcome;
  }

  /** A phone's answer `k` to question `qi`. The game moves on at once if that was the last answer. */
  async triviaAnswer(sub: string, qi: unknown, k: unknown, now = Date.now()): Promise<TriviaOutcome | "no_name"> {
    const me = this.#name(sub);
    if (!me) return "no_name";
    const g = this.#game(now);
    const outcome = answerTrivia(g, me, qi, k, now);
    if (outcome === "ok" && g) {
      this.#kv.put(T_GAME, g);
      this.#game(now);
    }
    return outcome;
  }

  /** Delete a poll, open or closed. The page asks first. */
  async deletePoll(sub: string, id: string, now = Date.now()): Promise<RoomOutcome> {
    if (!this.#name(sub)) return "no_name";
    const all = this.#polls(now);
    const at = all.findIndex((p) => p.id === id);
    if (at < 0) return "not_found";
    all.splice(at, 1);
    this.#kv.put(POLLS, all);
    return "ok";
  }

  /** Countdowns kept on `today` (YYYY-MM-DD, the wall's zone): one whose day has passed is forgotten. Writes back only on change. */
  #countdowns(today: string): Countdown[] {
    const all = this.#kv.get<Countdown[]>(COUNTDOWNS) ?? [];
    const kept = all.filter((c) => c.date >= today);
    if (kept.length !== all.length) this.#kv.put(COUNTDOWNS, kept);
    return kept.sort(byDate);
  }

  /** Every countdown still to come or today, nearest first: what the family added, and this month's birthdays. */
  async countdowns(today: string): Promise<Countdown[]> {
    const typed = this.#countdowns(today);
    return [...typed, ...birthdayCountdowns(await this.birthdays(), today, typed)].sort(byDate);
  }

  async birthdays(): Promise<Birthdays> {
    return this.#kv.get<Birthdays>(BIRTHDAYS) ?? {};
  }

  /** Save a person's birthday, or forget it (null). `was` is the name it had, when that changes. The caller checks both. */
  async setBirthday(name: string, birthday: Birthday | null, was: string = name): Promise<"ok" | "too_many_birthdays"> {
    const others = Object.entries(this.#kv.get<Birthdays>(BIRTHDAYS) ?? {}).filter(([n]) => n !== name && n !== was);
    if (birthday && others.length >= MAX_BIRTHDAYS) return "too_many_birthdays";
    this.#kv.put(BIRTHDAYS, Object.fromEntries(birthday ? [...others, [name, { month: birthday.month, day: birthday.day }]] : others));
    return "ok";
  }

  /** Add one. Anyone signed in may (everyone can do everything); a countdown carries no name, so no "who are you". */
  async addCountdown(input: CountdownInput, today: string, now = Date.now()): Promise<{ outcome: RoomOutcome | CountdownCode | "too_many"; id?: string }> {
    const checked = checkCountdown(input, today);
    if (!checked.ok) return { outcome: checked.code };
    const all = this.#countdowns(today);
    if (all.length >= MAX_COUNTDOWNS) return { outcome: "too_many" };
    const c: Countdown = { id: crypto.randomUUID(), ...checked.value, at: now };
    all.push(c);
    this.#kv.put(COUNTDOWNS, all.sort(byDate));
    return { outcome: "ok", id: c.id };
  }

  /** Change one in place: every field is sent again, as the phone's card has them all. */
  async editCountdown(id: unknown, input: CountdownInput, today: string): Promise<RoomOutcome | CountdownCode> {
    const all = this.#countdowns(today);
    const c = all.find((x) => x.id === id);
    if (!c) return "not_found";
    const checked = checkCountdown(input, today, c.milestones);
    if (!checked.ok) return checked.code;
    // Every field is sent again; a time or milestones left out are cleared.
    delete c.time;
    delete c.milestones;
    Object.assign(c, checked.value);
    this.#kv.put(COUNTDOWNS, all.sort(byDate));
    return "ok";
  }

  async deleteCountdown(id: unknown, today: string): Promise<RoomOutcome> {
    const all = this.#countdowns(today);
    const at = all.findIndex((x) => x.id === id);
    if (at < 0) return "not_found";
    all.splice(at, 1);
    this.#kv.put(COUNTDOWNS, all);
    return "ok";
  }

  // ----- The house guide (guide.ts) -----

  /** The page, without tasks for a day gone by. Until it is first changed, it is made from the first guide's items. */
  #guide(today: string): GuidePage {
    const page = this.#kv.get<GuidePage>(G_PAGE) ?? fromItems(this.#kv.get<OldItem[]>(G_ITEMS) ?? []);
    return { ...page, tasks: page.tasks.filter((t) => t.when !== "once" || (t.date ?? "") >= today).sort(taskOrder) };
  }
  #saveGuide(page: GuidePage): void {
    this.#kv.put(G_PAGE, page);
    this.#kv.delete(G_ITEMS);
    this.#docChanged();
  }

  // ----- its Google Doc (guide-doc.ts) -----

  /** The guide changed: write the Doc in a moment. The phone never waits for Google. */
  #docChanged(): void {
    const doc = this.#kv.get<GuideDoc>(G_DOC);
    if (!doc) return;
    this.#kv.put(G_DOC, { ...doc, seq: doc.seq + 1 });
    void this.ctx.storage.setAlarm(Date.now() + DOC_SOON_MS);
  }

  /** The Doc, for a signed-in phone: null when there is none. `behind`: a change isn't in it yet. */
  async guideDoc(): Promise<{ id: string; at: number | null; problem: DocProblem | null } | null> {
    const doc = this.#kv.get<GuideDoc>(G_DOC);
    return doc ? { id: doc.id, at: doc.at, problem: doc.problem } : null;
  }

  /** Use the Doc at this address from now on, and bring the two together. */
  async setGuideDoc(link: unknown): Promise<"ok" | "bad_link"> {
    const id = docIdFrom(link);
    if (!id) return "bad_link";
    this.#kv.put(G_DOC, { id, seq: 0, digest: null, at: null, problem: null, tries: 0 } satisfies GuideDoc);
    await this.syncGuideDoc();
    return "ok";
  }

  /** Stop keeping it. The Doc itself stays as it is, in the family's own Google Drive. */
  async clearGuideDoc(): Promise<void> {
    this.#kv.delete(G_DOC);
    await this.ctx.storage.deleteAlarm();
  }

  override async alarm(): Promise<void> {
    await this.syncGuideDoc();
  }

  /** Take what changed in the Doc into the guide, write the Doc if the guide changed, then set when to look again. */
  async syncGuideDoc(): Promise<void> {
    const doc = this.#kv.get<GuideDoc>(G_DOC);
    if (!doc) return;
    let problem: DocProblem | null = null;
    let did: "read" | "wrote" | null = null;
    let seq = doc.seq;
    try {
      const google = googleFor(this.env);
      const look = google ? await google.readGuideDoc(doc.id) : null;
      if (look?.ok) ({ problem, did, seq } = await this.#meetDoc(doc.id, look.data, (lines) => google!.writeGuideDoc(doc.id, lines, look.data)));
      else problem = docProblem(look);
    } catch {
      problem = "unavailable";
    }
    // Never the Doc's address or a word of it. A look that found nothing new says nothing.
    if (did || problem) console.log(JSON.stringify({ mantel: "guide-doc", outcome: problem ?? did }));
    // The link may have been changed, or the guide edited, while Google answered.
    const now = this.#kv.get<GuideDoc>(G_DOC);
    if (!now || now.id !== doc.id) return;
    const tries = problem === null ? 0 : now.tries + 1;
    this.#kv.put(G_DOC, { ...now, problem, tries, ...(problem === null ? { at: Date.now() } : {}) } satisfies GuideDoc);
    const next = now.seq !== seq ? DOC_SOON_MS : docNextMs(problem, tries);
    if (next !== null) await this.ctx.storage.setAlarm(Date.now() + next);
  }

  /** The two sides, once Google said what the Doc holds. No wait between reading the guide and saving it. */
  async #meetDoc(id: string, look: DocLook, write: (lines: DocLine[]) => Promise<Result<null>>): Promise<{ problem: DocProblem | null; did: "read" | "wrote" | null; seq: number }> {
    const doc = this.#kv.get<GuideDoc>(G_DOC);
    if (!doc || doc.id !== id) return { problem: null, did: null, seq: 0 };
    const seq = doc.seq;
    const today = guideClock(this.env).slice(0, 10);
    const wifi = this.#kv.get<GuestWifi>(G_WIFI) !== undefined;
    const digestOf = (p: GuidePage): string => createHash("sha256").update(JSON.stringify(docLines(p, wifi))).digest("hex");
    const before = this.#guide(today);
    // A Doc somebody emptied is filled again, not a reason to empty the guide.
    const stale = look.parts === null || doc.digest !== digestOf(before);
    let page = before;
    let did: "read" | "wrote" | null = null;
    if (look.parts) {
      const merged = mergeDoc(before, look.parts, doc.last, today, Date.now());
      if (merged === "too_long") return { problem: "doc_too_long", did, seq };
      page = { ...merged.page, tasks: merged.page.tasks.sort(taskOrder) };
      if (JSON.stringify(page) !== JSON.stringify(before)) {
        did = "read";
        this.#kv.put(G_PAGE, page);
        this.#kv.delete(G_ITEMS);
      }
      // If the Doc is to be written too and that fails, the digest stays old and the next look writes it.
      this.#kv.put(G_DOC, { ...doc, last: merged.last, ...(stale ? {} : { digest: digestOf(page) }) } satisfies GuideDoc);
    }
    if (!stale) return { problem: null, did, seq };
    const lines = docLines(page, wifi, look.keepFrom !== null);
    const done = await write(lines);
    if (!done.ok) return { problem: docProblem(done), did, seq };
    const now = this.#kv.get<GuideDoc>(G_DOC);
    const wrote = readDoc(asRaw(lines));
    if (now?.id === id && wrote !== null && wrote !== "not_ours") this.#kv.put(G_DOC, { ...now, digest: digestOf(page), last: { doc: wrote.parts ?? NO_PARTS, guide: { contacts: page.contacts, notes: page.notes } } } satisfies GuideDoc);
    return { problem: null, did: "wrote", seq };
  }

  /** Who is here at `clock` (the household's, as text). One whose time is over is forgotten. */
  #here(clock: string): GuideHere {
    const kept = this.#kv.get<GuideHere>(G_HERE) ?? NOBODY;
    const now = stillHere(kept, clock);
    if (now.babysitter !== kept.babysitter || now.housesitter !== kept.housesitter) this.#kv.put(G_HERE, now);
    return now;
  }

  /** The page, today's ticks, who is here, and the guest network's name (never its password). */
  async guide(clock: string): Promise<GuidePage & { done: Record<string, string>; here: GuideHere; wifi: string | null }> {
    const wifi = this.#kv.get<GuestWifi>(G_WIFI)?.name ?? null;
    const here = this.#here(clock);
    const today = clock.slice(0, 10);
    const done = this.#kv.get<GuideDone>(G_DONE);
    return { ...this.#guide(today), done: done?.day === today ? done.at : {}, here, wifi };
  }

  /** The contacts and the instructions, saved together. */
  /** The boxes that were sent; the other one stays as it is. */
  async setGuideText(input: { contacts?: unknown; notes?: unknown }, today: string): Promise<"ok" | "too_long"> {
    const page = this.#guide(today);
    const contacts = input.contacts === undefined ? page.contacts : cleanLines(input.contacts);
    const notes = input.notes === undefined ? page.notes : cleanLines(input.notes);
    if (contacts === null || notes === null) return "too_long";
    this.#saveGuide({ ...page, contacts, notes });
    return "ok";
  }

  /** A task for each line typed: all of them, or none. */
  async addTasks(input: TaskInput, today: string, now = Date.now()): Promise<"ok" | "too_many" | GuideCode> {
    const checked = checkTasks(input, today, true);
    if (!checked.ok) return checked.code;
    const page = this.#guide(today);
    if (page.tasks.length + checked.value.length > MAX_GUIDE_TASKS) return "too_many";
    this.#saveGuide({ ...page, tasks: [...page.tasks, ...checked.value.map((t, k) => ({ id: crypto.randomUUID(), ...t, at: now + k }))] });
    return "ok";
  }

  /** Change one in place: every field is sent again, so one left out is cleared. */
  async editTask(id: unknown, input: TaskInput, today: string): Promise<RoomOutcome | GuideCode> {
    const page = this.#guide(today);
    const at = page.tasks.findIndex((t) => t.id === id);
    if (at < 0) return "not_found";
    const checked = checkTasks(input, today, false);
    if (!checked.ok) return checked.code;
    if (checked.value.length > 1) return "bad_title";
    page.tasks[at] = { id: page.tasks[at]!.id, ...checked.value[0]!, at: page.tasks[at]!.at };
    this.#saveGuide(page);
    return "ok";
  }

  async deleteTask(id: unknown, today: string): Promise<RoomOutcome> {
    const page = this.#guide(today);
    const tasks = page.tasks.filter((t) => t.id !== id);
    if (tasks.length === page.tasks.length) return "not_found";
    this.#saveGuide({ ...page, tasks });
    return "ok";
  }

  /** Tick a task off for today, or take the tick back. `date` is the day Mantel shows: a tap just after midnight must not tick the new day's. */
  async tickTask(id: string, on: boolean, date: string, clock: string): Promise<{ outcome: "ok" | "not_found"; done: Record<string, string> }> {
    const { tasks, done } = await this.guide(clock);
    const task = tasks.find((t) => t.id === id);
    if (date !== clock.slice(0, 10) || !task || !taskOn(task, date)) return { outcome: "not_found", done };
    const at = { ...done };
    if (!on) delete at[id];
    else at[id] ??= clock.slice(11);
    this.#kv.put(G_DONE, { day: date, at } satisfies GuideDone);
    return { outcome: "ok", done: at };
  }

  /** The sitter's switch: on until 6 the next morning. Off ends a stay under way too; days still to come are kept. */
  async setSitter(on: boolean, clock: string): Promise<void> {
    const { babysitter, housesitter } = this.#here(clock);
    const later = housesitter && housesitter.from > clock.slice(0, 10) ? housesitter : null;
    this.#kv.put(G_HERE, on ? { babysitter: babysitter ?? babysitterEnds(clock), housesitter } : { babysitter: null, housesitter: later });
  }

  /** The days of a longer stay, or null for none. */
  async setStay(stay: { from: unknown; to: unknown } | null, clock: string): Promise<"ok" | "bad_stay"> {
    const checked = stay && checkStay(stay.from, stay.to, clock.slice(0, 10));
    if (stay && !checked) return "bad_stay";
    this.#kv.put(G_HERE, { ...this.#here(clock), housesitter: checked });
    return "ok";
  }

  async setGuestWifi(input: { name: unknown; password: unknown; open: boolean }): Promise<"ok" | WifiCode> {
    const checked = checkWifi(input);
    if (!checked.ok) return checked.code;
    this.#kv.put(G_WIFI, checked.value);
    this.#docChanged();
    return "ok";
  }

  async clearGuestWifi(): Promise<void> {
    this.#kv.delete(G_WIFI);
    this.#docChanged();
  }

  /** What Mantel turns into a code. The only method that returns the password: the caller checks it is the display. */
  async guestWifi(): Promise<{ name: string; text: string } | null> {
    const w = this.#kv.get<GuestWifi>(G_WIFI);
    return w ? { name: w.name, text: wifiText(w) } : null;
  }

  // ----- Meal ratings (meal-ratings.ts) -----

  /** The ratings kept under these keys; a meal nobody has rated is left out. */
  async mealRatings(keys: string[]): Promise<Record<string, Rating>> {
    const out: Record<string, Rating> = {};
    for (const key of keys) {
      const votes = this.#kv.get<Record<string, boolean>>(M_RATING + key);
      if (!votes) continue;
      const names = Object.keys(votes).sort((a, b) => a.localeCompare(b));
      out[key] = { up: names.filter((n) => votes[n]), down: names.filter((n) => !votes[n]) };
    }
    return out;
  }

  /** This phone's person rates a meal; "none" takes their rating back. Everyone else's stays. */
  async rateMeal(sub: string, key: string, vote: Vote): Promise<RoomOutcome> {
    const name = this.#name(sub);
    if (!name) return "no_name";
    if (typeof key !== "string" || !key || key.length > MAX_MEAL_KEY) return "bad_input";
    const votes = Object.entries(this.#kv.get<Record<string, boolean>>(M_RATING + key) ?? {}).filter(([n]) => n !== name);
    if (vote !== "none") votes.push([name, vote === "up"]);
    if (votes.length) this.#kv.put(M_RATING + key, Object.fromEntries(votes));
    else this.#kv.delete(M_RATING + key);
    return "ok";
  }

  // ----- Meal photos (meal-photos.ts) -----

  /** The photos on these meals, newest first; a meal with none is left out. */
  async mealPhotos(keys: string[]): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    for (const key of keys) {
      const names = this.#kv.get<string[]>(M_PHOTOS + key);
      if (names?.length) out[key] = names;
    }
    return out;
  }

  /** Puts a stored photo on a meal, first. */
  async addMealPhoto(key: string, name: string): Promise<"added" | "already" | "enough" | "not_a_photo"> {
    if (typeof key !== "string" || !key || key.length > MAX_MEAL_KEY || !isMealPhoto(name)) return "not_a_photo";
    const names = this.#kv.get<string[]>(M_PHOTOS + key) ?? [];
    if (names.includes(name)) return "already";
    if (names.length >= MAX_PER_MEAL) return "enough";
    this.#kv.put(M_PHOTOS + key, [name, ...names]);
    return "added";
  }

  /** Takes a photo off a meal. Its stored copy stays. */
  async removeMealPhoto(key: string, name: string): Promise<void> {
    const names = (this.#kv.get<string[]>(M_PHOTOS + key) ?? []).filter((n) => n !== name);
    if (names.length) this.#kv.put(M_PHOTOS + key, names);
    else this.#kv.delete(M_PHOTOS + key);
  }

  // ----- Ask Mantel (ask.ts) -----

  #mayAsk(): string[] {
    return this.#kv.get<string[]>(A_WHO) ?? [];
  }

  /** Whether this person may ask, whether they have read what is sent, and whether anyone has been chosen yet. */
  async askState(sub: string): Promise<{ allowed: boolean; told: boolean; chosen: boolean }> {
    const who = this.#mayAsk();
    return { allowed: who.includes(sub), told: this.#kv.get<boolean>(A_TOLD + sub) === true, chosen: who.length > 0 };
  }

  /** This person has read what is sent and went on. */
  async askTold(sub: string): Promise<"ok" | "not_allowed"> {
    if (!this.#mayAsk().includes(sub)) return "not_allowed";
    this.#kv.put(A_TOLD + sub, true);
    return "ok";
  }

  /** Takes one question from what is left today and this month, with the most it can cost set aside, or says why not. */
  async askTake(sub: string, day: string): Promise<AskTake> {
    if (!DAY.test(day)) return { ok: false, code: "bad_input" };
    if (!this.#mayAsk().includes(sub)) return { ok: false, code: "not_allowed" };
    if (this.#kv.get<boolean>(A_TOLD + sub) !== true) return { ok: false, code: "not_told" };
    const got = take(useOn(this.#kv.get<AskUse>(A_USE), day), sub);
    if (!got.ok) return got;
    this.#kv.put(A_USE, got.use);
    return { ok: true, name: this.#name(sub), left: got.left };
  }

  async speakOn(): Promise<boolean> {
    return this.#kv.get<boolean>(A_SPEAK) !== false;
  }

  /** The switch for Speak in the kitchen: only someone who has Ask Mantel may turn it. */
  async speakSet(sub: string, on: boolean): Promise<"ok" | "not_allowed"> {
    if (!this.#mayAsk().includes(sub)) return "not_allowed";
    this.#kv.put(A_SPEAK, on);
    return "ok";
  }

  /** One use of Speak, from the same allowance as a question, or why not. The kitchen counts as one person. */
  async speakTake(day: string): Promise<{ ok: true } | { ok: false; code: "off" | "bad_input" | TakeCode }> {
    if (!DAY.test(day)) return { ok: false, code: "bad_input" };
    if (this.#kv.get<boolean>(A_SPEAK) === false) return { ok: false, code: "off" };
    const got = take(useOn(this.#kv.get<AskUse>(A_USE), day), KITCHEN);
    if (!got.ok) return got;
    this.#kv.put(A_USE, got.use);
    return { ok: true };
  }

  /** The question that began on `day` is over: its real cost takes the place of what was set aside. */
  async askSettle(day: string, micro: number): Promise<void> {
    const use = this.#kv.get<AskUse>(A_USE);
    if (!use || use.month !== day.slice(0, 7) || !Number.isFinite(micro) || micro < 0) return;
    this.#kv.put(A_USE, { ...use, micro: Math.max(0, use.micro - HOLD_MICRO + Math.ceil(micro)) });
  }

  /**
   * Who may ask, for its settings page: everyone who has picked a name on a phone, and the person looking. Once someone
   * is chosen only the chosen can see or change the list, so a person left out can't add themselves.
   */
  async askPeople(sub: string, day: string): Promise<{ people: AskPerson[]; asked: number; micro: number } | "not_allowed"> {
    const who = this.#mayAsk();
    if (who.length && !who.includes(sub)) return "not_allowed";
    const names = new Map<string, string | null>([...this.#kv.list<string>({ prefix: WHO })].map(([k, name]) => [k.slice(WHO.length), name]));
    for (const s of [sub, ...who]) if (!names.has(s)) names.set(s, null);
    const people = [...names].map(([s, name]) => ({ key: askKey(s), name, on: who.includes(s), me: s === sub }));
    const { asked, micro } = useOn(this.#kv.get<AskUse>(A_USE), day);
    return { people: people.sort((a, b) => Number(b.me) - Number(a.me) || (a.name ?? "~").localeCompare(b.name ?? "~")), asked, micro };
  }

  /** Saves the list: `on` of those the page showed (`seen`); anyone it did not show stays as they were. Never left empty. */
  async askSetPeople(sub: string, seen: string[], on: string[]): Promise<"ok" | "not_allowed" | "nobody"> {
    const who = this.#mayAsk();
    if (who.length && !who.includes(sub)) return "not_allowed";
    const subs = new Set([sub, ...who, ...[...this.#kv.list({ prefix: WHO })].map(([k]) => k.slice(WHO.length))]);
    const next = [...subs].filter((s) => (seen.includes(askKey(s)) ? on.includes(askKey(s)) : who.includes(s)));
    if (!next.length) return "nobody";
    this.#kv.put(A_WHO, next);
    return "ok";
  }

  /** Today in history (history.ts): the day last pulled for this date, if any, and when a pull was last tried. */
  async historyGet(day: string): Promise<{ day: HistDay | null; triedAt: number }> {
    if (!HIST_DAY.test(day)) return { day: null, triedAt: 0 };
    return { day: this.#kv.get<HistDay>(H_DAY + day) ?? null, triedAt: this.#kv.get<number>(H_TRIED + day) ?? 0 };
  }

  /** Keep a pulled day (the caller has filtered and capped it), or, for a failed pull, only when it was tried. */
  async historyPut(day: string, pulled: HistDay | null, now = Date.now()): Promise<void> {
    if (!HIST_DAY.test(day)) return;
    this.#kv.put(H_TRIED + day, now);
    if (pulled) this.#kv.put(H_DAY + day, pulled);
  }

  /** Jokes and quotes (smiles.ts): the newest day kept, and when a pull was last tried and for which date. */
  async smilesGet(): Promise<{ day: SmileDay | null; triedAt: number; triedFor: string | null }> {
    const tried = this.#kv.get<{ at: number; date: string }>(S_TRIED);
    return { day: this.#kv.get<SmileDay>(S_DAY) ?? null, triedAt: tried?.at ?? 0, triedFor: tried?.date ?? null };
  }

  /** Keep a pulled day in place of the last one (the caller has filtered it), or, for a failed pull, only the try. */
  async smilesPut(date: string, pulled: SmileDay | null, now = Date.now()): Promise<void> {
    if (!SMILE_DATE.test(date)) return;
    this.#kv.put(S_TRIED, { at: now, date });
    if (pulled) this.#kv.put(S_DAY, pulled);
  }
}

/** A poll as the wall reads it: counts, who picked each choice, and the winner once closed. */
export interface WallPoll {
  id: string;
  question: string;
  by: string;
  at: number;
  open: boolean;
  closesAt: number | null;
  closedAt: number | null;
  /** Each choice's votes and who cast them. */
  choices: { text: string; votes: number; who: string[] }[];
  /** Votes in all. */
  voted: number;
  /** The most a poll takes: one per person on the calendar. */
  max: number;
  /** The people who may vote, as the wall's name picker shows them. */
  names: string[];
  /** How many were asked. */
  of: number;
  /** Indexes of the winning choices once closed (more than one is a tie); empty while open or when nobody voted. */
  winners: number[];
}

export function wallPoll(p: Poll): WallPoll {
  const counts = totals(p);
  const choices = p.choices.map((text, i) => {
    const who = Object.entries(p.votes ?? {})
      .filter(([, c]) => c === i)
      .map(([n]) => n)
      .sort();
    return { text, votes: counts[i] ?? 0, who };
  });
  const open = p.closedAt === null;
  return { id: p.id, question: p.question, by: p.by, at: p.at, open, closesAt: closesAtOf(p), closedAt: p.closedAt, choices, voted: counts.reduce((a, b) => a + b, 0), max: p.of.length, names: [...p.of], of: p.of.length, winners: open ? [] : winners(p) };
}

/** Today in the wall's time zone (Skylight's, as the polls use), YYYY-MM-DD. */
export function todayIn(env: Env, now = Date.now()): string {
  let tz = env.SKYLIGHT_TIMEZONE ?? "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }
  return localDate(now, tz);
}

/** The household's clock, for the house guide. */
export const guideClock = (env: Env, now = Date.now()): string => {
  try {
    return clockIn(env.SKYLIGHT_TIMEZONE ?? "UTC", now);
  } catch {
    return clockIn("UTC", now);
  }
};

const HEADERS: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/**
 * GET /app/room?parts=polls[,trivia][,countdowns][,guide]: what the wall shows from the room, for a signed-in person or the display's token. One
 * Durable Object call, nothing else, so the wall may read it often while a poll is open on screen. Unknown parts are
 * ignored, so the games thread can add `trivia` without breaking an older wall.
 */
export async function handleRoom(request: Request, env: Env, reader: string | null): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  if (!reader) return new Response(JSON.stringify({ error: "not_allowed" }), { status: 403, headers: HEADERS });
  const parts = new Set((new URL(request.url).searchParams.get("parts") ?? "polls").split(",").map((s) => s.trim()));
  const room = roomFor(env);
  if (!room) return new Response(JSON.stringify({ status: "not_configured" }), { headers: HEADERS });
  try {
    const body: Record<string, unknown> = { status: "ok" };
    if (parts.has("polls")) body.polls = (await room.polls()).map(wallPoll);
    if (parts.has("trivia")) body.trivia = await room.trivia();
    if (parts.has("countdowns")) body.countdowns = (await room.countdowns(todayIn(env))).map((c) => wallCountdown(c, todayIn(env, c.at)));
    if (parts.has("guide")) {
      const now = guideClock(env);
      const g = await room.guide(now);
      // Whether there is a guest network, not its name: this part is read often, and the name shows only with the code.
      body.guide = { ...g.here, wifi: g.wifi !== null, contacts: g.contacts, notes: g.notes, tasks: g.tasks.map(({ at: _at, ...task }) => task), day: now.slice(0, 10), done: Object.keys(g.done) };
    }
    return new Response(JSON.stringify(body), { headers: HEADERS });
  } catch {
    return new Response(JSON.stringify({ status: "unavailable" }), { status: 503, headers: HEADERS });
  }
}

/**
 * GET /app/room/wifi: the guest network's name and the text of its code, for Mantel's House guide. It holds the password,
 * so the display's service token only: a signed-in phone is refused too. Asked for when someone opens the code, not on a timer.
 */
export async function handleRoomWifi(request: Request, env: Env, display: boolean): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  if (!display) return new Response(JSON.stringify({ status: "not_allowed" }), { status: 403, headers: HEADERS });
  const room = roomFor(env);
  if (!room) return new Response(JSON.stringify({ status: "not_configured" }), { headers: HEADERS });
  try {
    const wifi = await room.guestWifi();
    return new Response(JSON.stringify(wifi ? { status: "ok", ...wifi } : { status: "not_set" }), { headers: HEADERS });
  } catch {
    return new Response(JSON.stringify({ status: "unavailable" }), { status: 503, headers: HEADERS });
  }
}

/**
 * POST /app/room/vote: a vote from the wall (David, 2026-12-13: "clicking vote
 * ask you to sleect your name"). The display's service token only; a signed-in phone is refused, because here a name is
 * taken on trust; phones vote through /app/polls/vote. Body:
 * {"id", "choice", "name"}, JSON, at most 300 bytes. Answers {"status": outcome, "poll": the poll as the wall reads it},
 * so the wall shows the new count at once.
 */
export async function handleRoomVote(request: Request, env: Env, display: boolean, ctx: Pick<ExecutionContext, "waitUntil">): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "POST" } });
  if (!display) return new Response(JSON.stringify({ status: "not_allowed" }), { status: 403, headers: HEADERS });
  const room = roomFor(env);
  if (!room) return new Response(JSON.stringify({ status: "not_configured" }), { headers: HEADERS });
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 300) throw new Error("too large");
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return new Response(JSON.stringify({ status: "bad_input" }), { status: 400, headers: HEADERS });
  }
  const { id, choice, name } = body;
  if (typeof id !== "string" || id.length > 64 || typeof choice !== "number" || typeof name !== "string" || name.length > MAX_NAME * 4) {
    return new Response(JSON.stringify({ status: "bad_input" }), { status: 400, headers: HEADERS });
  }
  try {
    const { outcome, poll, was } = await room.wallVote(id, choice, name);
    // The phones hear after the wall has its answer. The same choice tapped again is not news.
    if (outcome === "ok" && poll && was !== choice) ctx.waitUntil(tellPhones(env, "vote", voteWords(wallPoll(poll), name, choice, was !== null), name));
    console.log(JSON.stringify({ mantel: "polls-write", action: "wall_vote", outcome, user: "display" }));
    return new Response(JSON.stringify({ status: outcome, ...(poll ? { poll: wallPoll(poll) } : {}) }), { status: outcome === "bad_input" ? 400 : outcome === "not_found" ? 404 : 200, headers: HEADERS });
  } catch {
    return new Response(JSON.stringify({ status: "unavailable" }), { status: 503, headers: HEADERS });
  }
}

/**
 * POST /app/room/guide: a task ticked off on Mantel (David, 2026-12-27), or its tick taken back. The display's service token
 * only. Body: {"id", "on", "date"}, JSON, at most 200 bytes; `date` is the day the list was drawn for. Answers {"status":
 * outcome, "done": today's ticked ids}.
 */
export async function handleRoomGuide(request: Request, env: Env, display: boolean): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "POST" } });
  if (!display) return new Response(JSON.stringify({ status: "not_allowed" }), { status: 403, headers: HEADERS });
  const room = roomFor(env);
  if (!room) return new Response(JSON.stringify({ status: "not_configured" }), { headers: HEADERS });
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 200) throw new Error("too large");
    body = JSON.parse(raw) as Record<string, unknown>;
    if (typeof body.id !== "string" || typeof body.on !== "boolean" || typeof body.date !== "string") throw new Error("bad fields");
  } catch {
    return new Response(JSON.stringify({ status: "bad_input" }), { status: 400, headers: HEADERS });
  }
  try {
    const { outcome, done } = await room.tickTask(body.id as string, body.on as boolean, body.date as string, guideClock(env));
    console.log(JSON.stringify({ mantel: "guide-write", action: body.on ? "tick" : "untick", outcome, user: "display" }));
    return new Response(JSON.stringify({ status: outcome, done: Object.keys(done) }), { status: outcome === "ok" ? 200 : 404, headers: HEADERS });
  } catch {
    return new Response(JSON.stringify({ status: "unavailable" }), { status: 503, headers: HEADERS });
  }
}

/**
 * POST /app/room/trivia: the wall's trivia buttons (the games thread). The display's service token only. Body:
 * {"action": "new", "cat", "count"} | {"action": "start"} | {"action": "end"}, JSON, at most 200 bytes. Answers
 * {"status": outcome, "trivia": the game and wins as GET /app/room?parts=trivia has them}, so the wall moves at once.
 */
export async function handleRoomTrivia(request: Request, env: Env, display: boolean): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "POST" } });
  if (!display) return new Response(JSON.stringify({ status: "not_allowed" }), { status: 403, headers: HEADERS });
  const room = roomFor(env);
  if (!room) return new Response(JSON.stringify({ status: "not_configured" }), { headers: HEADERS });
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 200) throw new Error("too large");
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return new Response(JSON.stringify({ status: "bad_input" }), { status: 400, headers: HEADERS });
  }
  try {
    let outcome: TriviaOutcome;
    if (body.action === "new") outcome = await room.triviaNew(body.cat, body.count);
    else if (body.action === "start") outcome = await room.triviaStart();
    else if (body.action === "end") outcome = await room.triviaEnd();
    else return new Response(JSON.stringify({ status: "bad_input" }), { status: 400, headers: HEADERS });
    console.log(JSON.stringify({ mantel: "trivia-write", action: body.action, outcome, user: "display" }));
    return new Response(JSON.stringify({ status: outcome, trivia: await room.trivia() }), { status: outcome === "bad_input" ? 400 : 200, headers: HEADERS });
  } catch {
    return new Response(JSON.stringify({ status: "unavailable" }), { status: 503, headers: HEADERS });
  }
}
