/**
 * The family room (David, 2026-12-12: "Family poll ... sound good"; shared with the games thread's trivia).
 *
 * One Durable Object for the things the family does together from their phones and sees on the wall. It holds:
 * - who is who: the Cloudflare Access user id (`sub`) of each phone and the Skylight person they picked, once
 *   (`who:<sub>`). Every phone write goes through `asPerson`, which turns the caller into that name or refuses.
 * - polls (`polls`): a question, two to six choices, one vote per person, changeable until the poll closes.
 * - later, trivia under its own `trivia:*` keys (the games thread). Nothing here reads or writes those.
 *
 * It holds names, family-typed words and times only; never a credential, an email address or a Skylight id. The words
 * are untrusted display text: every screen escapes them. Each method runs without an await, so two phones voting at
 * the same moment are applied one after the other, never interleaved.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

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
  /** When it closes by itself; null when it closes once everyone has voted. */
  closesAt: number | null;
  /** The people asked: Skylight's people when it was added. "Everyone has voted" means each of these. */
  of: string[];
  /** Person's name to the index of the choice they picked. */
  votes: Record<string, number>;
  /** When it closed, by time, by the last vote, or by someone's Close Now. Null while open. */
  closedAt: number | null;
}

export type RoomOutcome = "ok" | "not_found" | "closed" | "bad_input" | "too_many_open" | "no_name";

const POLLS = "polls";
const WHO = "who:";
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

/** One line of family-typed text, cleaned: hidden and direction characters dropped, spaces collapsed. Null when empty or too long. */
export function cleanLine(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
  if (s.length === 0 || Array.from(s).length > max) return null;
  return s;
}

/** The choices that won: every choice with the most votes. Empty when nobody voted. */
export function winners(poll: Pick<Poll, "choices" | "votes">): number[] {
  const counts = poll.choices.map(() => 0);
  for (const i of Object.values(poll.votes)) if (counts[i] !== undefined) counts[i]++;
  const top = Math.max(0, ...counts);
  return top === 0 ? [] : counts.flatMap((c, i) => (c === top ? [i] : []));
}

export function roomFor(env: Env): DurableObjectStub<FamilyRoom> | null {
  if (!env.ROOM) return null;
  return env.ROOM.get(env.ROOM.idFromName("family"));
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
      if (p.closedAt === null && p.closesAt !== null && now >= p.closesAt) {
        p.closedAt = p.closesAt;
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

  /**
   * Add a poll as `sub`'s person. `of` is Skylight's people (the caller reads them); `closesAt` is null for "when
   * everyone has voted". Returns the outcome and, when added, its id.
   */
  async addPoll(sub: string, input: { question: unknown; choices: unknown; closesAt: number | null; of: string[] }, now = Date.now()): Promise<{ outcome: RoomOutcome; id?: string }> {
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
    if (closesAt !== null && (typeof closesAt !== "number" || !Number.isFinite(closesAt) || closesAt <= now || closesAt > now + MAX_OPEN_MS)) return { outcome: "bad_input" };
    const of = Array.isArray(input.of) ? [...new Set(input.of.map((n) => cleanLine(n, MAX_NAME)).filter((n): n is string => n !== null))].slice(0, 20) : [];
    // "When everyone has voted" needs a list of everyone.
    if (closesAt === null && of.length === 0) return { outcome: "bad_input" };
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

  /** Vote, or change a vote, as `sub`'s person. The last vote of everyone asked closes a "when everyone has voted" poll. */
  async vote(sub: string, id: string, choice: number, now = Date.now()): Promise<RoomOutcome> {
    const who = this.#name(sub);
    if (!who) return "no_name";
    const all = this.#polls(now);
    const poll = all.find((p) => p.id === id);
    if (!poll) return "not_found";
    if (poll.closedAt !== null) return "closed";
    if (!Number.isInteger(choice) || choice < 0 || choice >= poll.choices.length) return "bad_input";
    poll.votes[who] = choice;
    if (poll.closesAt === null && poll.of.length > 0 && poll.of.every((n) => n in poll.votes)) poll.closedAt = now;
    this.#kv.put(POLLS, all);
    return "ok";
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
  choices: { text: string; votes: number; who: string[] }[];
  voted: number;
  /** How many were asked. */
  of: number;
  /** Indexes of the winning choices once closed (more than one is a tie); empty while open or when nobody voted. */
  winners: number[];
}

export function wallPoll(p: Poll): WallPoll {
  const choices = p.choices.map((text, i) => {
    const who = Object.entries(p.votes)
      .filter(([, c]) => c === i)
      .map(([n]) => n)
      .sort();
    return { text, votes: who.length, who };
  });
  const open = p.closedAt === null;
  return { id: p.id, question: p.question, by: p.by, at: p.at, open, closesAt: p.closesAt, closedAt: p.closedAt, choices, voted: Object.keys(p.votes).length, of: p.of.length, winners: open ? [] : winners(p) };
}

const HEADERS: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/**
 * GET /app/room?parts=polls: what the wall shows from the room, for a signed-in person or the display's token. One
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
    return new Response(JSON.stringify(body), { headers: HEADERS });
  } catch {
    return new Response(JSON.stringify({ status: "unavailable" }), { status: 503, headers: HEADERS });
  }
}
