/**
 * High scores for the wall's arcade games (Lightkeeper first; David 2026-12-14). Each person's best score and the
 * wave it reached, and how many games they have played, per game.
 *
 * Rules kept here:
 * - A player is a name the page sends (a Skylight person's name, or "Guest"), cleaned as Daily word cleans it. Guest
 *   plays but is never kept.
 * - The page sends a finished game's score; nothing checks it was earned (the wall is the family's own screen).
 *   Scores are whole numbers up to MAX_SCORE, waves up to MAX_WAVE; anything else is refused.
 * - One file beside the settings file (mode 600, written whole through a temporary file); with no settings file the
 *   scores live in memory. Anything unreadable means no scores. A score that could not be written is taken back.
 */
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { cleanPlayer, GUEST } from "./word-game.js";

/** The games that keep scores: Lightkeeper and Duck Dash (the level reached is kept as its "wave"). */
export const ARCADE_GAMES = ["sky", "hop"] as const;
export type ArcadeGame = (typeof ARCADE_GAMES)[number];
export const MAX_SCORE = 10_000_000;
export const MAX_WAVE = 999;
/** The most players one game keeps (a family, plus room for renamed people). */
export const MAX_PLAYERS = 24;

interface Entry {
  best: number;
  wave: number;
  played: number;
}
export interface ScoreRow {
  name: string;
  best: number;
  wave: number;
  played: number;
}
export type ScoreResult =
  | { ok: true; kept: boolean; newBest: boolean }
  | { ok: false; reason: "bad_game" | "bad_player" | "bad_score" | "full" | "not_saved" };

function isGame(v: unknown): v is ArcadeGame {
  return typeof v === "string" && (ARCADE_GAMES as readonly string[]).includes(v);
}
function whole(v: unknown, max: number): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null;
}

export class ArcadeScores {
  private scores: Record<string, Record<string, Entry>> = {};
  private saving: Promise<void> = Promise.resolve();

  /** `file` null keeps scores in memory only. */
  constructor(private readonly file: string | null) {}

  /** Never throws: anything unreadable means no scores. Bad entries are dropped one by one. */
  async load(): Promise<void> {
    this.scores = {};
    if (!this.file) return;
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(this.file, "utf8"));
    } catch {
      return;
    }
    const games = raw && typeof raw === "object" ? (raw as Record<string, unknown>).games : null;
    if (!games || typeof games !== "object") return;
    for (const [game, players] of Object.entries(games as Record<string, unknown>)) {
      if (!isGame(game) || !players || typeof players !== "object") continue;
      const kept: Record<string, Entry> = {};
      for (const [name, e] of Object.entries(players as Record<string, unknown>).slice(0, MAX_PLAYERS)) {
        const who = cleanPlayer(name);
        const v = e && typeof e === "object" ? (e as Record<string, unknown>) : null;
        const best = v ? whole(v.best, MAX_SCORE) : null;
        const wave = v ? whole(v.wave, MAX_WAVE) : null;
        const played = v ? whole(v.played, Number.MAX_SAFE_INTEGER) : null;
        if (!who || who === GUEST || best === null || wave === null || played === null) continue;
        kept[who] = { best, wave, played };
      }
      this.scores[game] = kept;
    }
  }

  /** The board for one game: best score first, then the name. Unknown games have an empty board. */
  board(rawGame: unknown): ScoreRow[] {
    if (!isGame(rawGame)) return [];
    return Object.entries(this.scores[rawGame] ?? {})
      .map(([name, e]) => ({ name, ...e }))
      .sort((a, b) => b.best - a.best || a.name.localeCompare(b.name));
  }

  /** A finished game. Guest's games are counted as fine but never kept. */
  async record(rawGame: unknown, rawPlayer: unknown, rawScore: unknown, rawWave: unknown): Promise<ScoreResult> {
    if (!isGame(rawGame)) return { ok: false, reason: "bad_game" };
    const player = cleanPlayer(rawPlayer);
    if (!player) return { ok: false, reason: "bad_player" };
    const score = whole(rawScore, MAX_SCORE);
    const wave = whole(rawWave, MAX_WAVE);
    if (score === null || wave === null) return { ok: false, reason: "bad_score" };
    if (player === GUEST) return { ok: true, kept: false, newBest: false };
    const game = (this.scores[rawGame] ??= {});
    const was = game[player];
    if (!was && Object.keys(game).length >= MAX_PLAYERS) return { ok: false, reason: "full" };
    const newBest = !was || score > was.best;
    game[player] = {
      best: newBest ? score : was.best,
      wave: newBest ? wave : was.wave,
      played: (was?.played ?? 0) + 1,
    };
    if (!(await this.save())) {
      if (was) game[player] = was;
      else delete game[player];
      return { ok: false, reason: "not_saved" };
    }
    return { ok: true, kept: true, newBest };
  }

  private save(): Promise<boolean> {
    const run = this.saving.then(() => this.write());
    this.saving = run.then(() => undefined, () => undefined);
    return run;
  }

  private async write(): Promise<boolean> {
    if (!this.file) return true;
    const temp = path.join(path.dirname(this.file), `.arcade-${randomBytes(6).toString("hex")}.tmp`);
    try {
      await writeFile(temp, JSON.stringify({ games: this.scores }) + "\n", { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, this.file);
      return true;
    } catch {
      await unlink(temp).catch(() => undefined);
      return false;
    }
  }
}

export function arcadeFileFor(settingsFile: string | null): string | null {
  return settingsFile ? path.join(path.dirname(settingsFile), "arcade-scores.json") : null;
}
