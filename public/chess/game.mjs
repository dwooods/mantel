// The rules side of the wall's chess (David, 2026-12-20). chess.js decides every rule (legal moves, check, mate,
// stalemate, castling, en passant, promotion, insufficient material, threefold repetition, the fifty-move rule);
// this file keeps one game's line of moves on top of it: undo and redo, looking back at earlier positions,
// captured pieces and the material count, how the game ended, and the saved form. No DOM, no drawing: Node runs it.
import { Chess, DEFAULT_POSITION, validateFen } from "./vendor/chess.js";

export const START_FEN = DEFAULT_POSITION;
/** Standard piece values, for the material count beside each player. */
export const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
/** Order captured pieces are shown in: the most valuable first. */
const SHOW_ORDER = { q: 0, r: 1, b: 2, n: 3, p: 4, k: 5 };
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
/** A long game is about 150 plies; this is far past any real one and keeps a saved file bounded. */
export const MAX_PLIES = 1200;

/** "e7e8q" -> { from, to, promotion }. */
export function parseUci(uci) {
  if (typeof uci !== "string" || !UCI.test(uci)) return null;
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length === 5 ? uci[4] : undefined };
}
export function uciOf(m) {
  return m.from + m.to + (m.promotion || "");
}

/** The FEN if chess.js accepts it as a position, else null. */
export function cleanFen(raw) {
  if (typeof raw !== "string") return null;
  const fen = raw.trim().replace(/\s+/g, " ");
  if (!fen || fen.length > 120) return null;
  try {
    if (!validateFen(fen).ok) return null;
    new Chess(fen);
    return fen;
  } catch {
    return null;
  }
}

/**
 * How a game ended, or null while it goes on. `ending` is a resignation or an agreed draw, which the board cannot
 * see. Threefold repetition and the fifty-move rule end the game here at once (as most chess apps do), rather than
 * waiting for a claim.
 */
export function outcomeOf(chess, ending = null) {
  if (ending && ending.reason === "resigned") {
    const winner = ending.loser === "w" ? "b" : "w";
    return { reason: "resigned", winner, result: winner === "w" ? "1-0" : "0-1" };
  }
  if (ending && ending.reason === "agreed") return { reason: "agreed", winner: null, result: "1/2-1/2" };
  if (chess.isCheckmate()) {
    const winner = chess.turn() === "w" ? "b" : "w";
    return { reason: "checkmate", winner, result: winner === "w" ? "1-0" : "0-1" };
  }
  if (chess.isStalemate()) return { reason: "stalemate", winner: null, result: "1/2-1/2" };
  if (chess.isInsufficientMaterial()) return { reason: "insufficient", winner: null, result: "1/2-1/2" };
  if (chess.isThreefoldRepetition()) return { reason: "threefold", winner: null, result: "1/2-1/2" };
  if (chess.isDrawByFiftyMoves()) return { reason: "fifty", winner: null, result: "1/2-1/2" };
  return null;
}

/** The ending in words, for the banner and the saved games list. Colours are named; the page adds people's names. */
export function outcomeWords(o, names = { w: "White", b: "Black" }) {
  if (!o) return "";
  switch (o.reason) {
    case "checkmate": return `Checkmate. ${names[o.winner]} wins.`;
    case "resigned": return `${names[o.winner === "w" ? "b" : "w"]} resigned. ${names[o.winner]} wins.`;
    case "agreed": return "Draw agreed.";
    case "stalemate": return "Stalemate. It's a draw.";
    case "insufficient": return "Draw. Neither side can checkmate.";
    case "threefold": return "Draw by threefold repetition.";
    case "fifty": return "Draw by the fifty-move rule.";
    default: return "";
  }
}

export class ChessGame {
  /**
   * `startFen` is where the game began (the usual start, or an imported position). `moves` are the moves played,
   * as UCI ("e2e4", "e7e8q"); `redo` the moves taken back that Redo can play again, next first. Throws if a move
   * is not legal where it stands.
   */
  constructor({ startFen = START_FEN, moves = [], redo = [], ending = null } = {}) {
    const fen = cleanFen(startFen);
    if (!fen) throw new Error("bad_fen");
    this.startFen = fen;
    this.chess = new Chess(fen);
    this.redoStack = [];
    this.ending = null;
    if (!Array.isArray(moves) || moves.length > MAX_PLIES) throw new Error("bad_moves");
    for (const u of moves) {
      const m = parseUci(u);
      if (!m || !this.tryMove(m)) throw new Error("bad_moves");
    }
    // Redo moves are kept only while they still follow on legally; the first that doesn't ends the list.
    if (Array.isArray(redo)) {
      const probe = new Chess(this.chess.fen());
      for (const u of redo.slice(0, MAX_PLIES)) {
        const m = parseUci(u);
        if (!m || !safeMove(probe, m)) break;
        this.redoStack.push(uciOf(m));
      }
    }
    if (ending && (ending.reason === "resigned" || ending.reason === "agreed")) {
      this.ending = ending.reason === "resigned" ? { reason: "resigned", loser: ending.loser === "b" ? "b" : "w" } : { reason: "agreed" };
    }
  }

  tryMove(m) {
    return safeMove(this.chess, m);
  }

  /** Whose move it is: "w" or "b". */
  turn() {
    return this.chess.turn();
  }
  fen() {
    return this.chess.fen();
  }
  plies() {
    return this.chess.history().length;
  }
  outcome() {
    return outcomeOf(this.chess, this.ending);
  }
  isOver() {
    return this.outcome() !== null;
  }
  inCheck() {
    return this.chess.inCheck();
  }

  /** The legal moves of the piece on `square` (none once the game is over). */
  movesFrom(square) {
    if (this.isOver()) return [];
    try {
      return this.chess.moves({ square, verbose: true });
    } catch {
      return [];
    }
  }

  /** True when a pawn from `from` to `to` would promote, so the page must ask what to. */
  needsPromotion(from, to) {
    return this.movesFrom(from).some((m) => m.to === to && m.promotion);
  }

  /** Play a move ({from, to, promotion}). Returns chess.js's move, or null if it is not legal or the game is over. */
  play(m) {
    if (this.isOver()) return null;
    const done = safeMove(this.chess, m);
    if (!done) return null;
    // A new move starts a new line: the moves taken back are gone.
    const u = uciOf(done);
    if (this.redoStack.length && this.redoStack[0] === u) this.redoStack.shift();
    else this.redoStack = [];
    return done;
  }

  /** True when there is a move to take back. A resignation or an agreed draw is final. */
  canUndo() {
    return this.ending === null && this.plies() > 0;
  }
  canRedo() {
    return this.ending === null && this.redoStack.length > 0;
  }
  /** Take back the last move; it waits on the redo list. Returns the move taken back, or null. */
  undo() {
    if (!this.canUndo()) return null;
    const m = this.chess.undo();
    if (m) this.redoStack.unshift(uciOf(m));
    return m;
  }
  redo() {
    if (!this.canRedo()) return null;
    const m = parseUci(this.redoStack[0]);
    const done = m ? safeMove(this.chess, m) : null;
    if (!done) {
      this.redoStack = [];
      return null;
    }
    this.redoStack.shift();
    return done;
  }

  resign(loser) {
    if (this.isOver()) return false;
    this.ending = { reason: "resigned", loser: loser === "b" ? "b" : "w" };
    this.redoStack = [];
    return true;
  }
  agreeDraw() {
    if (this.isOver()) return false;
    this.ending = { reason: "agreed" };
    this.redoStack = [];
    return true;
  }

  /** The moves so far, with chess.js's details (san, from, to, captured, flags...). */
  history() {
    return this.chess.history({ verbose: true });
  }
  /** The moves so far as SAN, in order. */
  sans() {
    return this.chess.history();
  }
  uciMoves() {
    return this.history().map(uciOf);
  }

  /** A chess.js board after `ply` moves (0 = the start), for looking back. */
  positionAt(ply) {
    const hist = this.history();
    const n = Math.max(0, Math.min(ply, hist.length));
    const c = new Chess(this.startFen);
    for (let i = 0; i < n; i++) c.move({ from: hist[i].from, to: hist[i].to, promotion: hist[i].promotion });
    return c;
  }

  /**
   * Pieces each side has taken, up to `ply`: { w: [...], b: [...] } where w is what White captured (Black's
   * pieces), most valuable first. A promoted piece that is taken counts as what it became.
   */
  captured(ply = this.plies()) {
    const out = { w: [], b: [] };
    for (const m of this.history().slice(0, ply)) if (m.captured) out[m.color].push(m.captured);
    for (const k of ["w", "b"]) out[k].sort((a, b) => SHOW_ORDER[a] - SHOW_ORDER[b]);
    return out;
  }

  /** White's material minus Black's, by standard values, from the pieces on the board at `ply`. */
  material(ply = this.plies()) {
    return materialOf(ply === this.plies() ? this.chess : this.positionAt(ply));
  }

  /** The game as PGN, with the given headers (Event, White, Black, Date...). */
  pgn(headers = {}) {
    const c = new Chess(this.startFen);
    for (const [k, v] of Object.entries(headers)) if (typeof v === "string" && v) c.setHeader(k, v.replace(/[\r\n"\\]/g, " "));
    if (this.startFen !== START_FEN) {
      c.setHeader("SetUp", "1");
      c.setHeader("FEN", this.startFen);
    }
    for (const m of this.history()) c.move({ from: m.from, to: m.to, promotion: m.promotion });
    const o = this.outcome();
    c.setHeader("Result", o ? o.result : "*");
    let text = c.pgn();
    // chess.js writes the result only when the board shows it; a resignation or an agreed draw needs it added.
    if (o && !text.trimEnd().endsWith(o.result)) text = text.trimEnd() + " " + o.result;
    return text;
  }

  /** The saved form (plain data). */
  toJSON() {
    return { startFen: this.startFen, moves: this.uciMoves(), redo: [...this.redoStack], ending: this.ending };
  }
  static fromJSON(data) {
    return new ChessGame(data || {});
  }

  /** A game from PGN text; null if chess.js cannot read it. A resignation or draw in its result is kept. */
  static fromPgn(text) {
    if (typeof text !== "string" || text.length > 100_000) return null;
    const c = new Chess();
    try {
      c.loadPgn(text);
    } catch {
      return null;
    }
    const headers = c.getHeaders();
    const start = headers.FEN && headers.SetUp === "1" ? headers.FEN : START_FEN;
    let game;
    try {
      game = new ChessGame({ startFen: start, moves: c.history({ verbose: true }).map(uciOf) });
    } catch {
      return null;
    }
    const result = headers.Result;
    if (!game.isOver() && result === "1-0") game.resign("b");
    else if (!game.isOver() && result === "0-1") game.resign("w");
    else if (!game.isOver() && result === "1/2-1/2") game.agreeDraw();
    return { game, headers };
  }

  /** A game starting from a FEN position; null if it is not a legal position. */
  static fromFen(text) {
    const fen = cleanFen(text);
    return fen ? new ChessGame({ startFen: fen }) : null;
  }
}

function safeMove(chess, m) {
  try {
    return chess.move({ from: m.from, to: m.to, promotion: m.promotion });
  } catch {
    return null;
  }
}

export function materialOf(chess) {
  let diff = 0;
  for (const row of chess.board()) for (const sq of row) if (sq) diff += (sq.color === "w" ? 1 : -1) * VALUES[sq.type];
  return diff;
}

/** Castling rights, the en passant square and the half-move count, read from a FEN (for the saved record). */
export function fenParts(fen) {
  const [, turn = "w", castling = "-", ep = "-", half = "0", full = "1"] = String(fen).split(" ");
  return { turn, castling, enPassant: ep, halfMoves: Number(half) || 0, fullMoves: Number(full) || 1 };
}

/** What a save sends for the game itself (the page adds its id, name, type, level and players). */
export function savedFields(game) {
  const fen = game.fen();
  const o = game.outcome();
  return {
    ...game.toJSON(), fen, ...fenParts(fen), san: game.sans(), captured: game.captured(),
    status: o ? o.reason : "playing", result: o ? o.result : "*",
  };
}
