/**
 * Demo mode's games and Today in history (David, 2026-12-14: clips of the games, polls and history for the product
 * page). The wall talks to the real classes (WordGame, ArcadeScores, WallTrivia, WallHistory); only what sits behind
 * them is made up:
 *
 * - Daily word and the arcade scores keep their files in the demo's temporary folder, started with a few days of
 *   made-up games so the boards have streaks and best scores.
 * - Trivia: WallTrivia's calls to the Worker are answered here by a small stand-in room with the Worker's timings and
 *   scoring (worker/trivia.ts: 20 s a question, 7 s reveal, 100 down to 50 points), ten made-up questions written for
 *   the demo, and three phones (Blake, Casey, Drew) that join a new game and answer each question within a few seconds.
 * - History: WallHistory's call to the Worker is answered with the day's lines from the bundled snapshot
 *   (public/history/on-this-day.json), credited as the live pull would be.
 *
 * Nothing here reaches the network.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ArcadeScores, ARCADE_GAMES } from "../arcade-scores.js";
import { WallHistory } from "../history-live.js";
import { WallSmiles } from "../smiles-live.js";
import { qrSvg } from "../qr.js";
import { WallTrivia } from "../trivia.js";
import { WordGame, wordOfDay } from "../word-game.js";
import * as F from "./fixtures.js";

const QUESTION_MS = 20_000;
const REVEAL_MS = 7_000;
const LOBBY_MS = 10 * 60_000;
const DONE_KEEP_MS = 10 * 60_000;

/** Made up for the demo, general knowledge only. r is the right answer, w the three wrong ones. */
export const DEMO_QUESTIONS: { q: string; r: string; w: [string, string, string] }[] = [
  { q: "Which planet is known as the Red Planet?", r: "Mars", w: ["Venus", "Jupiter", "Mercury"] },
  { q: "How many legs does a spider have?", r: "Eight", w: ["Six", "Ten", "Twelve"] },
  { q: "What is the largest ocean on Earth?", r: "Pacific", w: ["Atlantic", "Indian", "Arctic"] },
  { q: "Which gas do plants take in from the air to make food?", r: "Carbon dioxide", w: ["Oxygen", "Nitrogen", "Helium"] },
  { q: "How many sides does a hexagon have?", r: "Six", w: ["Five", "Seven", "Eight"] },
  { q: "What is frozen water called?", r: "Ice", w: ["Steam", "Dew", "Fog"] },
  { q: "Which animal is the tallest in the world?", r: "Giraffe", w: ["Elephant", "Camel", "Moose"] },
  { q: "How many minutes are in two hours?", r: "120", w: ["100", "90", "200"] },
  { q: "Which instrument has 88 keys?", r: "Piano", w: ["Guitar", "Violin", "Trumpet"] },
  { q: "What colour do you get by mixing blue and yellow?", r: "Green", w: ["Purple", "Orange", "Brown"] },
];

/** The phones in the demo: how fast each answers (ms after the question opens) and how often they are right. */
const PHONES = [
  { name: F.PEOPLE[1].label, fast: 2600, right: 0.85 },
  { name: F.PEOPLE[2].label, fast: 4200, right: 0.7 },
  { name: F.PEOPLE[3].label, fast: 5800, right: 0.6 },
];

interface Q { q: string; a: string[]; k: number }
interface Game {
  id: string;
  cat: string;
  qs: Q[];
  i: number;
  phase: "lobby" | "question" | "reveal" | "done";
  endsAt: number;
  openedAt: number;
  players: string[];
  answers: Record<string, { k: number; at: number }>;
  scores: Record<string, number>;
  gained: Record<string, number>;
  winners: string[];
  /** When each phone joins (lobby) or answers (question), decided when the phase opens. */
  plan: { name: string; at: number; k?: number }[];
}

/** A small seeded random, so a recording plays the same game each run. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The stand-in for the Worker's trivia room: the same phases, timings and points, with three phones that play. */
export class DemoTriviaRoom {
  private game: Game | null = null;
  private wins: Record<string, number> = { [F.PEOPLE[1].label]: 3, [F.PEOPLE[2].label]: 2, [F.PEOPLE[0].label]: 1 };
  private readonly rand = seeded(20261214);

  constructor(private readonly now: () => number) {}

  private points(ms: number): number {
    return Math.round(100 - 50 * Math.min(Math.max(ms / QUESTION_MS, 0), 1));
  }

  private open(g: Game, i: number, at: number): void {
    g.i = i;
    g.phase = "question";
    g.openedAt = at;
    g.endsAt = at + QUESTION_MS;
    g.answers = {};
    const q = g.qs[i]!;
    g.plan = g.players.map((name) => {
      const phone = PHONES.find((p) => p.name === name);
      const k = this.rand() < (phone?.right ?? 0.7) ? q.k : (q.k + 1 + Math.floor(this.rand() * 3)) % 4;
      return { name, at: at + (phone?.fast ?? 4000) + Math.floor(this.rand() * 2500), k };
    });
  }

  /** Moves the game on to `now`, as worker/trivia.ts advance() does, with the phones' joins and answers due by then. */
  private advance(now: number): Game | null {
    const g = this.game;
    if (!g) return null;
    for (let guard = 0; guard < 100; guard++) {
      if (g.phase === "lobby") {
        for (const p of g.plan.filter((x) => x.at <= now && !g.players.includes(x.name))) {
          g.players.push(p.name);
          g.scores[p.name] = 0;
        }
        if (now >= g.endsAt) return (this.game = null);
        return g;
      }
      if (g.phase === "done") return now >= g.endsAt ? (this.game = null) : g;
      if (g.phase === "question") {
        for (const p of g.plan) if (p.at <= Math.min(now, g.endsAt - 1) && !(p.name in g.answers) && p.k !== undefined) g.answers[p.name] = { k: p.k, at: p.at };
        const all = g.players.length > 0 && g.players.every((n) => n in g.answers);
        if (now < g.endsAt && !all) return g;
        const last = Math.max(g.openedAt, ...Object.values(g.answers).map((a) => a.at));
        const at = all ? Math.min(last, g.endsAt) : g.endsAt;
        const q = g.qs[g.i]!;
        g.gained = {};
        for (const n of g.players) {
          const a = g.answers[n];
          const pts = a && a.k === q.k ? this.points(a.at - g.openedAt) : 0;
          g.gained[n] = pts;
          g.scores[n] = (g.scores[n] ?? 0) + pts;
        }
        g.phase = "reveal";
        g.endsAt = at + REVEAL_MS;
        continue;
      }
      if (now < g.endsAt) return g;
      const at = g.endsAt;
      if (g.i + 1 < g.qs.length) this.open(g, g.i + 1, at);
      else {
        g.phase = "done";
        g.endsAt = at + DONE_KEEP_MS;
        const top = Math.max(0, ...g.players.map((n) => g.scores[n] ?? 0));
        g.winners = top > 0 ? g.players.filter((n) => (g.scores[n] ?? 0) === top) : [];
        for (const w of g.winners) this.wins[w] = (this.wins[w] ?? 0) + 1;
      }
    }
    return g;
  }

  /** What GET /app/room?parts=trivia answers. */
  read(): Record<string, unknown> {
    const now = this.now();
    const g = this.advance(now);
    const wins = Object.entries(this.wins).map(([name, w]) => ({ name, wins: w })).sort((a, b) => b.wins - a.wins || a.name.localeCompare(b.name));
    if (!g) return { game: null, wins };
    const q = g.i >= 0 ? g.qs[g.i] : undefined;
    const shown = g.phase === "reveal" || g.phase === "done";
    const players = g.players
      .map((name) => ({ name, score: g.scores[name] ?? 0, answered: name in g.answers, picked: shown ? (g.answers[name]?.k ?? null) : null, gained: shown ? (g.gained[name] ?? 0) : 0 }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    return {
      game: { id: g.id, phase: g.phase, cat: g.cat, number: g.i + 1, of: g.qs.length, question: q ? q.q : null, answers: q ? [...q.a] : [], right: shown && q ? q.k : null, leftMs: Math.max(0, g.endsAt - now), players, winners: [...g.winners] },
      wins,
    };
  }

  /** What POST /app/room/trivia does: new, start or end. The demo has ten questions, so a game is ten long. */
  act(body: Record<string, unknown>): string {
    const now = this.now();
    const g = this.advance(now);
    if (body.action === "new") {
      if (g && (g.phase === "question" || g.phase === "reveal")) return "busy";
      if (typeof body.cat !== "string") return "bad_input";
      const order = DEMO_QUESTIONS.map((x) => ({ x, r: this.rand() })).sort((a, b) => a.r - b.r).map((o) => o.x);
      const qs = order.map((b) => {
        const slots = [0, 1, 2, 3].map((o) => ({ o, r: this.rand() })).sort((a, b) => a.r - b.r).map((s) => s.o);
        return { q: b.q, a: slots.map((o) => (o === 0 ? b.r : b.w[o - 1]!)), k: slots.indexOf(0) };
      });
      // The phones join one after another over the first few seconds, as people pick up their phones.
      const plan = PHONES.map((p, i) => ({ name: p.name, at: now + 1500 + i * 1700 }));
      this.game = { id: randomUUID(), cat: body.cat, qs, i: -1, phase: "lobby", endsAt: now + LOBBY_MS, openedAt: 0, players: [], answers: {}, scores: {}, gained: {}, winners: [], plan };
      return "ok";
    }
    if (body.action === "start") {
      if (!g) return "no_game";
      if (g.phase !== "lobby") return "not_now";
      if (g.players.length === 0) return "no_players";
      this.open(g, 0, now);
      return "ok";
    }
    if (body.action === "end") {
      if (!g) return "no_game";
      this.game = null;
      return "ok";
    }
    return "bad_input";
  }

  /** WallTrivia's fetch: the two Worker routes it calls, answered here. */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/app/room" && (init?.method ?? "GET") === "GET") return json(200, { status: "ok", trivia: this.read() });
    if (url.pathname === "/app/room/trivia" && init?.method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      } catch {
        // bad_input below
      }
      const status = this.act(body);
      return json(status === "bad_input" ? 400 : 200, { status, trivia: this.read() });
    }
    return json(404, {});
  };
}

/** The demo's trivia, through the real WallTrivia; the phones' page as a code to a placeholder address. */
export function demoTrivia(now: () => number): { game: WallTrivia; phoneQr: string; room: DemoTriviaRoom } {
  const room = new DemoTriviaRoom(now);
  const game = new WallTrivia({ baseUrl: "https://family.example.com", clientId: "demo", clientSecret: "demo", fetchFn: room.fetch, now });
  return { game, phoneQr: qrSvg("https://family.example.com/app/trivia"), room };
}

/** Today in history through the real WallHistory: the bundled snapshot's lines for the day, credited as a live pull. */
export function demoHistory(publicDir: string, now: () => number): WallHistory {
  const snapshot = JSON.parse(readFileSync(path.join(publicDir, "history", "on-this-day.json"), "utf8")) as { days: Record<string, { y: number; t: string }[]> };
  const fetchFn: typeof fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const day = url.searchParams.get("day") ?? "";
    return new Response(JSON.stringify({ status: "ok", day, lines: snapshot.days[day] ?? [], credit: "Wikipedia, CC BY-SA 4.0" }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return new WallHistory({ baseUrl: "https://family.example.com", clientId: "demo", clientSecret: "demo", fetchFn, now });
}

/** Jokes and quotes through the real WallSmiles: a few made-up, harmless ones (the demo never calls API Ninjas). */
export function demoSmiles(now: () => number): WallSmiles {
  const body = {
    status: "ok",
    jokes: ["Why did the scarecrow win an award? He was outstanding in his field.", "What do you call a sleeping dinosaur? A dino-snore."],
    quotes: [{ q: "The best way to predict the future is to invent it.", a: "Alan Kay" }, { q: "Well begun is half done.", a: "Aristotle" }],
  };
  const fetchFn: typeof fetch = async () => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  return new WallSmiles({ baseUrl: "https://family.example.com", clientId: "demo", clientSecret: "demo", fetchFn, now });
}

/** Daily word with a few made-up days behind it: streaks for two people, and nobody has played today yet. */
export async function demoWords(dir: string, today: () => string): Promise<WordGame> {
  const file = path.join(dir, "word-games.json");
  const days: Record<string, Record<string, { g: string[] }>> = {};
  const t = new Date(`${today()}T12:00:00`);
  for (let back = 4; back >= 1; back--) {
    const d = F.ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() - back));
    const answer = wordOfDay(d);
    // Earlier days' answers are real words from the same list, so they pass as guesses.
    const other = (n: number) => wordOfDay(F.ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() - back - 10 - n)));
    days[d] = {
      [F.PEOPLE[1].label]: { g: [other(1), other(2), answer] },
      [F.PEOPLE[2].label]: { g: back === 4 ? [other(3), other(4), other(5), other(6), other(7), other(8)] : [other(3), answer] },
    };
  }
  writeFileSync(file, JSON.stringify({ days }), { mode: 0o600 });
  const words = new WordGame(file, today);
  await words.load();
  return words;
}

/** Best scores for the arcade game, so its board is not empty. */
export async function demoArcade(dir: string): Promise<ArcadeScores> {
  const file = path.join(dir, "arcade-scores.json");
  const game = ARCADE_GAMES[0];
  writeFileSync(file, JSON.stringify({ games: { [game]: {
    [F.PEOPLE[1].label]: { best: 4350, wave: 7, played: 9 },
    [F.PEOPLE[3].label]: { best: 2900, wave: 5, played: 4 },
    [F.PEOPLE[0].label]: { best: 1800, wave: 4, played: 2 },
  } } }), { mode: 0o600 });
  const arcade = new ArcadeScores(file);
  await arcade.load();
  return arcade;
}
