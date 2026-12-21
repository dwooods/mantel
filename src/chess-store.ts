/**
 * The wall's chess games, guest players and chess settings (David, 2026-12-20), kept on the Pi so a game survives
 * the page closing, the wall restarting and the kiosk's browser profile being made again.
 *
 * Rules kept here:
 * - One file beside the settings file (mode 600, written whole through a temporary file, one write at a time);
 *   with no settings file it all lives in memory. Anything unreadable means an empty store; a bad entry is dropped
 *   on its own.
 * - The page plays the game and checks every move (chess.js); this file keeps what it is sent, in bounded, plain
 *   shapes: names are cleaned and short, moves are UCI strings, a game has at most MAX_PLIES moves, there are at
 *   most MAX_GAMES games and MAX_GUESTS guests. Anything else is refused, never trimmed silently.
 * - The family's names come from the wall (Skylight's people) and are only kept here as the names on a game and
 *   as a person's preferred colour; guests are the wall's own list.
 * - A save that could not be written is taken back, so what the page is told matches the file.
 */
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { cleanPlayer } from "./word-game.js";

export const MAX_GAMES = 100;
export const MAX_GUESTS = 24;
export const MAX_PLIES = 1200;
export const MAX_NAME = 60;

const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const FEN = /^[1-8pnbrqkPNBRQK/]{15,71} [wb] (-|[KQkq]{1,4}) (-|[a-h][36]) \d{1,3} \d{1,4}$/;
const SAN = /^[a-hKQRBNOx0-9=+#\-]{2,8}$/;
const ID = /^g_[0-9a-f]{12}$/;
const GUEST_ID = /^u_[0-9a-f]{8}$/;
const PIECES = /^[pnbrq]$/;

const LEVELS = ["easy", "medium", "hard"] as const;
const STATUSES = ["playing", "checkmate", "stalemate", "insufficient", "threefold", "fifty", "resigned", "agreed"] as const;
const RESULTS = ["*", "1-0", "0-1", "1/2-1/2"] as const;
const KINDS = ["person", "guest", "computer"] as const;

export type Color = "w" | "b";
export interface Player {
  kind: (typeof KINDS)[number];
  name: string;
}
export interface Ending {
  reason: "resigned" | "agreed";
  loser?: Color;
}
export interface SavedGame {
  id: string;
  name: string;
  type: "two" | "computer";
  level: (typeof LEVELS)[number] | null;
  white: Player;
  black: Player;
  startFen: string;
  moves: string[];
  redo: string[];
  ending: Ending | null;
  /** The position now, and its parts (whose turn, castling rights, en passant square, the move counters). */
  fen: string;
  turn: Color;
  castling: string;
  enPassant: string;
  halfMoves: number;
  fullMoves: number;
  san: string[];
  captured: { w: string[]; b: string[] };
  status: (typeof STATUSES)[number];
  result: (typeof RESULTS)[number];
  createdAt: string;
  updatedAt: string;
}
export type GameSummary = Omit<SavedGame, "moves" | "redo" | "san" | "startFen" | "ending"> & { plies: number };
export interface Guest {
  id: string;
  name: string;
  color: Color | null;
}

export const DEFAULT_SETTINGS = {
  sound: true,
  board: "walnut",
  finish: "boxwood",
  orientation: "player",
  camera: "standard",
  speed: "normal",
  quality: "best",
  defaultLevel: "medium",
  defaultPlayers: "last",
} as const;
type Settings = { -readonly [K in keyof typeof DEFAULT_SETTINGS]: string | boolean };
const SETTING_VALUES: Record<string, readonly (string | boolean)[]> = {
  sound: [true, false],
  board: ["walnut", "rosewood"],
  finish: ["boxwood", "ivory"],
  orientation: ["white", "player", "turn"],
  camera: ["standard", "top"],
  speed: ["slow", "normal", "fast", "off"],
  quality: ["best", "fast"],
  defaultLevel: [...LEVELS],
  defaultPlayers: ["last", "none"],
};

/** The last New game choices, so the next one starts the same way. */
export interface LastSetup {
  type: "two" | "computer";
  white: Player | null;
  black: Player | null;
  human: Player | null;
  humanColor: Color;
  level: (typeof LEVELS)[number];
}

export type ChessResult<T = unknown> = ({ ok: true } & T) | { ok: false; reason: "invalid" | "not_found" | "full" | "not_saved" };

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function oneOf<T extends string>(v: unknown, list: readonly T[]): T | null {
  return typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null;
}
function color(v: unknown): Color | null {
  return v === "w" || v === "b" ? v : null;
}
function name(v: unknown, max = MAX_NAME): string | null {
  const n = cleanPlayer(typeof v === "string" ? v.slice(0, max * 2) : v);
  return n && n.length <= max ? n : null;
}
function whole(v: unknown, max: number): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null;
}
function date(v: unknown): string | null {
  return typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null;
}
function list(v: unknown, test: RegExp, max: number): string[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  return v.every((x) => typeof x === "string" && test.test(x)) ? (v as string[]) : null;
}

export function cleanPlayerEntry(v: unknown): Player | null {
  const o = obj(v);
  if (!o) return null;
  const kind = oneOf(o.kind, KINDS);
  const n = name(o.name, 40);
  return kind && n ? { kind, name: n } : null;
}

/** A game as the page sends it, cleaned; null if any part is not in its allowed shape. */
export function cleanGame(v: unknown): Omit<SavedGame, "createdAt" | "updatedAt"> & { createdAt: string | null } | null {
  const o = obj(v);
  if (!o) return null;
  const id = typeof o.id === "string" && ID.test(o.id) ? o.id : null;
  const gameName = name(o.name);
  const type = oneOf(o.type, ["two", "computer"] as const);
  const level = o.level === null || o.level === undefined ? null : oneOf(o.level, LEVELS);
  const white = cleanPlayerEntry(o.white);
  const black = cleanPlayerEntry(o.black);
  const startFen = typeof o.startFen === "string" && FEN.test(o.startFen) ? o.startFen : null;
  const fen = typeof o.fen === "string" && FEN.test(o.fen) ? o.fen : null;
  const moves = list(o.moves, UCI, MAX_PLIES);
  const redo = list(o.redo ?? [], UCI, MAX_PLIES);
  const san = list(o.san, SAN, MAX_PLIES);
  const cap = obj(o.captured);
  const capW = cap ? list(cap.w, PIECES, 15) : null;
  const capB = cap ? list(cap.b, PIECES, 15) : null;
  const end = obj(o.ending);
  const ending: Ending | null | undefined = o.ending === null || o.ending === undefined ? null
    : end && end.reason === "agreed" ? { reason: "agreed" }
    : end && end.reason === "resigned" && color(end.loser) ? { reason: "resigned", loser: color(end.loser)! }
    : undefined;
  const status = oneOf(o.status, STATUSES);
  const result = oneOf(o.result, RESULTS);
  const turn = color(o.turn);
  const half = whole(o.halfMoves, 999);
  const full = whole(o.fullMoves, 9999);
  const castling = typeof o.castling === "string" && /^(-|[KQkq]{1,4})$/.test(o.castling) ? o.castling : null;
  const ep = typeof o.enPassant === "string" && /^(-|[a-h][36])$/.test(o.enPassant) ? o.enPassant : null;
  if (!id || !gameName || !type || level === null && type === "computer" || (o.level !== null && o.level !== undefined && !level)) return null;
  if (!white || !black || !startFen || !fen || !moves || !redo || !san || san.length !== moves.length || !capW || !capB) return null;
  if (ending === undefined || !status || !result || !turn || half === null || full === null || castling === null || ep === null) return null;
  if (type === "computer" && white.kind !== "computer" && black.kind !== "computer") return null;
  if (type === "two" && (white.kind === "computer" || black.kind === "computer")) return null;
  return {
    id, name: gameName, type, level: type === "computer" ? level : null, white, black, startFen, moves, redo, ending, fen, turn, castling,
    enPassant: ep, halfMoves: half, fullMoves: full, san, captured: { w: capW, b: capB }, status, result,
    createdAt: date(o.createdAt),
  };
}

function summary(g: SavedGame): GameSummary {
  const { moves, redo: _r, san: _s, startFen: _f, ending: _e, ...rest } = g;
  return { ...rest, plies: moves.length };
}

export function cleanSettings(v: unknown, base: Settings = { ...DEFAULT_SETTINGS }): Settings | null {
  const o = obj(v);
  if (!o) return null;
  const out = { ...base };
  for (const [k, allowed] of Object.entries(SETTING_VALUES)) {
    if (!(k in o)) continue;
    if (!allowed.includes(o[k] as string | boolean)) return null;
    (out as Record<string, string | boolean>)[k] = o[k] as string | boolean;
  }
  return out;
}

export function cleanLast(v: unknown): LastSetup | null {
  const o = obj(v);
  if (!o) return null;
  const type = oneOf(o.type, ["two", "computer"] as const);
  const level = oneOf(o.level, LEVELS);
  const humanColor = color(o.humanColor);
  const p = (x: unknown) => (x === null || x === undefined ? null : cleanPlayerEntry(x));
  const white = p(o.white), black = p(o.black), human = p(o.human);
  if (!type || !level || !humanColor) return null;
  if ((o.white && !white) || (o.black && !black) || (o.human && !human)) return null;
  return { type, white, black, human, humanColor, level };
}

export function cleanGuests(v: unknown): Guest[] | null {
  if (!Array.isArray(v) || v.length > MAX_GUESTS) return null;
  const out: Guest[] = [];
  const seen = new Set<string>();
  for (const g of v) {
    const o = obj(g);
    const id = o && typeof o.id === "string" && GUEST_ID.test(o.id) ? o.id : null;
    const n = o ? name(o.name, 30) : null;
    const c = o && (o.color === null || o.color === undefined) ? null : o ? color(o.color) : undefined;
    if (!id || !n || c === undefined || seen.has(id)) return null;
    seen.add(id);
    out.push({ id, name: n, color: c });
  }
  return out;
}

export function cleanPrefs(v: unknown): Record<string, Color> | null {
  const o = obj(v);
  if (!o || Object.keys(o).length > 40) return null;
  const out: Record<string, Color> = {};
  for (const [k, c] of Object.entries(o)) {
    const n = name(k, 40);
    const col = color(c);
    if (!n || !col) return null;
    out[n] = col;
  }
  return out;
}

export class ChessStore {
  private games: SavedGame[] = [];
  private guests: Guest[] = [];
  private prefs: Record<string, Color> = {};
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private last: LastSetup | null = null;
  private saving: Promise<void> = Promise.resolve();

  /** `file` null keeps everything in memory only. `now` is for tests. */
  constructor(private readonly file: string | null, private readonly now: () => Date = () => new Date()) {}

  /** Never throws: anything unreadable means an empty store. */
  async load(): Promise<void> {
    this.games = [];
    this.guests = [];
    this.prefs = {};
    this.settings = { ...DEFAULT_SETTINGS };
    this.last = null;
    if (!this.file) return;
    let raw: Record<string, unknown> | null;
    try {
      raw = obj(JSON.parse(await readFile(this.file, "utf8")));
    } catch {
      return;
    }
    if (!raw) return;
    if (Array.isArray(raw.games)) {
      for (const g of raw.games.slice(0, MAX_GAMES)) {
        const c = cleanGame(g);
        const updated = date(obj(g)?.updatedAt);
        if (c && updated && !this.games.some((x) => x.id === c.id)) this.games.push({ ...c, createdAt: c.createdAt ?? updated, updatedAt: updated });
      }
    }
    this.guests = cleanGuests(raw.guests) ?? [];
    this.prefs = cleanPrefs(raw.prefs) ?? {};
    this.settings = cleanSettings(raw.settings) ?? { ...DEFAULT_SETTINGS };
    this.last = cleanLast(raw.last);
  }

  /** Everything the chess page opens with; games newest first, without their moves. */
  overview() {
    return {
      guests: this.guests.map((g) => ({ ...g })),
      prefs: { ...this.prefs },
      settings: { ...this.settings },
      last: this.last,
      games: [...this.games].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(summary),
    };
  }

  game(id: unknown): SavedGame | null {
    const g = typeof id === "string" ? this.games.find((x) => x.id === id) : undefined;
    return g ? structuredClone(g) : null;
  }

  /** Save a game: a new one is added, a known one replaced (keeping when it began). */
  async save(raw: unknown): Promise<ChessResult<{ game: GameSummary }>> {
    const c = cleanGame(raw);
    if (!c) return { ok: false, reason: "invalid" };
    const at = this.games.findIndex((g) => g.id === c.id);
    if (at < 0 && this.games.length >= MAX_GAMES) return { ok: false, reason: "full" };
    const stamp = this.now().toISOString();
    const was = at >= 0 ? this.games[at]! : null;
    const next: SavedGame = { ...c, createdAt: was?.createdAt ?? c.createdAt ?? stamp, updatedAt: stamp };
    if (was) this.games[at] = next;
    else this.games.push(next);
    if (!(await this.write())) {
      if (was) this.games[at] = was;
      else this.games.splice(this.games.indexOf(next), 1);
      return { ok: false, reason: "not_saved" };
    }
    return { ok: true, game: summary(next) };
  }

  async rename(id: unknown, rawName: unknown): Promise<ChessResult> {
    const n = name(rawName);
    if (!n) return { ok: false, reason: "invalid" };
    const g = typeof id === "string" ? this.games.find((x) => x.id === id) : undefined;
    if (!g) return { ok: false, reason: "not_found" };
    const was = g.name;
    g.name = n;
    if (!(await this.write())) {
      g.name = was;
      return { ok: false, reason: "not_saved" };
    }
    return { ok: true };
  }

  /** Delete a game: all of it, from the file. */
  async remove(id: unknown): Promise<ChessResult> {
    const at = typeof id === "string" ? this.games.findIndex((x) => x.id === id) : -1;
    if (at < 0) return { ok: false, reason: "not_found" };
    const [was] = this.games.splice(at, 1);
    if (!(await this.write())) {
      this.games.splice(at, 0, was!);
      return { ok: false, reason: "not_saved" };
    }
    return { ok: true };
  }

  async setGuests(raw: unknown): Promise<ChessResult> {
    const g = cleanGuests(raw);
    if (!g) return { ok: false, reason: "invalid" };
    const was = this.guests;
    this.guests = g;
    if (!(await this.write())) {
      this.guests = was;
      return { ok: false, reason: "not_saved" };
    }
    return { ok: true };
  }

  async setPrefs(raw: unknown): Promise<ChessResult> {
    const p = cleanPrefs(raw);
    if (!p) return { ok: false, reason: "invalid" };
    const was = this.prefs;
    this.prefs = p;
    if (!(await this.write())) {
      this.prefs = was;
      return { ok: false, reason: "not_saved" };
    }
    return { ok: true };
  }

  /** Settings and the last New game choices; either may be left out. */
  async setSettings(rawSettings: unknown, rawLast: unknown): Promise<ChessResult> {
    const s = rawSettings === undefined ? this.settings : cleanSettings(rawSettings, this.settings);
    const l = rawLast === undefined ? this.last : rawLast === null ? null : cleanLast(rawLast);
    if (!s || (rawLast !== undefined && rawLast !== null && !l)) return { ok: false, reason: "invalid" };
    const was = [this.settings, this.last] as const;
    this.settings = s;
    this.last = l;
    if (!(await this.write())) {
      [this.settings, this.last] = was;
      return { ok: false, reason: "not_saved" };
    }
    return { ok: true };
  }

  private write(): Promise<boolean> {
    const run = this.saving.then(() => this.writeNow());
    this.saving = run.then(() => undefined, () => undefined);
    return run;
  }

  private async writeNow(): Promise<boolean> {
    if (!this.file) return true;
    const temp = path.join(path.dirname(this.file), `.chess-${randomBytes(6).toString("hex")}.tmp`);
    const body = { version: 1, guests: this.guests, prefs: this.prefs, settings: this.settings, last: this.last, games: this.games };
    try {
      await writeFile(temp, JSON.stringify(body) + "\n", { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, this.file);
      return true;
    } catch {
      await unlink(temp).catch(() => undefined);
      return false;
    }
  }
}

export function chessFileFor(settingsFile: string | null): string | null {
  return settingsFile ? path.join(path.dirname(settingsFile), "chess.json") : null;
}
