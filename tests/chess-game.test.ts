/**
 * The wall's chess, rules side (David, 2026-12-20): public/chess/game.mjs over chess.js. Properties: every special
 * rule holds (castling both ways and never through check or after the king moved, en passant only at once,
 * promotion to any piece, check, checkmate, stalemate, insufficient material, threefold repetition, the fifty-move
 * rule); undo and redo walk one line and a new move drops the taken-back ones; a resignation or agreed draw is final;
 * the saved form and PGN and FEN come back as the same game; looking back shows the board as it was; captured
 * pieces and material follow the board; whole games, a famous one and random ones to the end, play through.
 */
import { describe, expect, it } from "vitest";
import {
  ChessGame, START_FEN, MAX_PLIES, cleanFen, fenParts, materialOf, outcomeWords, parseUci, uciOf,
} from "../public/chess/game.mjs";

const mv = (u: string) => parseUci(u)!;
function playAll(g: ChessGame, line: string) {
  for (const u of line.split(/\s+/).filter(Boolean)) {
    const done = g.play(mv(u));
    if (!done) throw new Error("illegal in test line: " + u);
  }
  return g;
}

// Morphy v Duke of Brunswick and Count Isouard, Paris 1858 (the Opera game): queenside castling, a sacrifice line
// and a back-rank mate.
const OPERA = "e2e4 e7e5 g1f3 d7d6 d2d4 c8g4 d4e5 g4f3 d1f3 d6e5 f1c4 g8f6 f3b3 d8e7 b1c3 c7c6 c1g5 b7b5 c3b5 c6b5 " +
  "c4b5 b8d7 e1c1 a8d8 d1d7 d8d7 h1d1 e7e6 b5d7 f6d7 b3b8 d7b8 d1d8";

describe("chess rules", () => {
  it("fool's mate is checkmate, Black wins 0-1", () => {
    const g = playAll(new ChessGame(), "f2f3 e7e5 g2g4 d8h4");
    expect(g.inCheck()).toBe(true);
    expect(g.outcome()).toEqual({ reason: "checkmate", winner: "b", result: "0-1" });
    expect(outcomeWords(g.outcome(), { w: "Ann", b: "Bo" })).toBe("Checkmate. Bo wins.");
    expect(g.movesFrom("e1")).toEqual([]);
    expect(g.play(mv("a2a3"))).toBeNull();
  });

  it("castles on both sides, and never through check or after the king has moved", () => {
    const both = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
    const k = new ChessGame({ startFen: both });
    expect(k.play(mv("e1g1"))!.isKingsideCastle()).toBe(true);
    expect(k.fen().startsWith("r3k2r/8/8/8/8/8/8/R4RK1 b kq")).toBe(true);
    const q = new ChessGame({ startFen: both });
    expect(q.play(mv("e1c1"))!.isQueensideCastle()).toBe(true);
    expect(q.fen().startsWith("r3k2r/8/8/8/8/8/8/2KR3R b kq")).toBe(true);
    // A black rook on f8 watches f1: no castling that way, the other way still works.
    const watched = new ChessGame({ startFen: "4kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1" });
    expect(watched.movesFrom("e1").map((m) => m.to)).not.toContain("g1");
    expect(watched.movesFrom("e1").map((m) => m.to)).toContain("c1");
    // In check: no castling at all.
    const checked = new ChessGame({ startFen: "4r1k1/8/8/8/8/8/8/R3K2R w KQ - 0 1" });
    expect(checked.movesFrom("e1").map((m) => m.to)).not.toContain("g1");
    expect(checked.movesFrom("e1").map((m) => m.to)).not.toContain("c1");
    // The king went out and back: the right is gone.
    const moved = playAll(new ChessGame({ startFen: both }), "e1f1 a8b8 f1e1 b8a8");
    expect(moved.movesFrom("e1").map((m) => m.to)).not.toContain("g1");
    expect(fenParts(moved.fen()).castling).toBe("k");
  });

  it("takes en passant only on the move straight after the double step", () => {
    const g = playAll(new ChessGame(), "e2e4 a7a6 e4e5 d7d5");
    expect(fenParts(g.fen()).enPassant).toBe("d6");
    const ep = g.movesFrom("e5").find((m) => m.to === "d6")!;
    expect(ep.isEnPassant()).toBe(true);
    const late = playAll(new ChessGame(), "e2e4 a7a6 e4e5 d7d5 h2h3 h7h6");
    expect(late.movesFrom("e5").map((m) => m.to)).not.toContain("d6");
    const taken = g.play(mv("e5d6"))!;
    expect(taken.captured).toBe("p");
    expect(g.captured()).toEqual({ w: ["p"], b: [] });
  });

  it("asks which piece on promotion and promotes to any of them; a taken promoted piece counts as what it became", () => {
    const fen = "1r5k/P7/8/8/8/8/8/K7 w - - 0 1";
    const g = new ChessGame({ startFen: fen });
    expect(g.needsPromotion("a7", "a8")).toBe(true);
    expect(g.needsPromotion("a1", "a2")).toBe(false);
    expect(g.play({ from: "a7", to: "a8" })).toBeNull(); // no piece chosen: chess.js would quietly pick a queen; we ask
    for (const p of ["q", "r", "b", "n"]) {
      const h = new ChessGame({ startFen: fen });
      expect(h.play(mv("a7b8" + p))!.promotion).toBe(p);
      expect(h.chess.get("b8")).toEqual({ type: p, color: "w" });
    }
    const n = playAll(new ChessGame({ startFen: fen }), "a7a8n b8a8");
    expect(n.captured()).toEqual({ w: [], b: ["n"] });
  });

  it("knows stalemate and insufficient material as draws", () => {
    const stale = new ChessGame({ startFen: "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1" });
    expect(stale.outcome()).toEqual({ reason: "stalemate", winner: null, result: "1/2-1/2" });
    const bare = playAll(new ChessGame({ startFen: "7k/8/8/8/8/8/6q1/6K1 w - - 0 1" }), "g1g2");
    expect(bare.outcome()!.reason).toBe("insufficient");
    expect(outcomeWords(bare.outcome())).toBe("Draw. Neither side can checkmate.");
  });

  it("ends on threefold repetition and on the fifty-move rule", () => {
    const g = playAll(new ChessGame(), "g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1");
    expect(g.isOver()).toBe(false);
    g.play(mv("f6g8"));
    expect(g.outcome()!.reason).toBe("threefold");
    const fifty = new ChessGame({ startFen: "7k/8/8/8/8/8/8/R6K w - - 99 80" });
    expect(fifty.isOver()).toBe(false);
    fifty.play(mv("a1a2"));
    expect(fifty.outcome()).toEqual({ reason: "fifty", winner: null, result: "1/2-1/2" });
  });

  it("refuses moves that leave the king in check", () => {
    const pinned = new ChessGame({ startFen: "4r1k1/8/8/8/8/8/4N3/4K3 w - - 0 1" });
    expect(pinned.movesFrom("e2")).toEqual([]);
    expect(pinned.play(mv("e2c3"))).toBeNull();
  });
});

describe("undo, redo and endings", () => {
  it("undo then redo comes back to the same position; a different move drops what was taken back", () => {
    const g = playAll(new ChessGame(), "e2e4 e7e5 g1f3");
    const fen = g.fen();
    expect(uciOf(g.undo()!)).toBe("g1f3");
    expect(uciOf(g.undo()!)).toBe("e7e5");
    expect(g.canRedo()).toBe(true);
    g.redo();
    g.redo();
    expect(g.fen()).toBe(fen);
    expect(g.canRedo()).toBe(false);
    g.undo();
    g.undo();
    // Playing the move Redo would play keeps the rest of the line; any other move ends it.
    g.play(mv("e7e5"));
    expect(g.canRedo()).toBe(true);
    g.undo();
    g.play(mv("c7c5"));
    expect(g.canRedo()).toBe(false);
    expect(g.redo()).toBeNull();
  });

  it("undoes nothing at the start and everything back to an imported position", () => {
    const g = new ChessGame();
    expect(g.canUndo()).toBe(false);
    expect(g.undo()).toBeNull();
    const fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
    const h = playAll(new ChessGame({ startFen: fen }), "e2e4 e8d7");
    h.undo();
    h.undo();
    expect(h.fen()).toBe(fen);
  });

  it("makes a resignation and an agreed draw final: no more moves, no undo, no redo", () => {
    const g = playAll(new ChessGame(), "e2e4 e7e5");
    g.undo();
    expect(g.resign("b")).toBe(true);
    expect(g.outcome()).toEqual({ reason: "resigned", winner: "w", result: "1-0" });
    expect(outcomeWords(g.outcome(), { w: "Ann", b: "Bo" })).toBe("Bo resigned. Ann wins.");
    expect(g.canUndo()).toBe(false);
    expect(g.canRedo()).toBe(false);
    expect(g.turn()).toBe("b");
    expect(g.play(mv("e7e5"))).toBeNull(); // legal on the board, but the game is over
    expect(g.resign("w")).toBe(false);
    expect(g.agreeDraw()).toBe(false);
    const d = playAll(new ChessGame(), "d2d4");
    d.agreeDraw();
    expect(d.outcome()!.result).toBe("1/2-1/2");
    expect(d.pgn().trimEnd().endsWith("1/2-1/2")).toBe(true);
  });
});

describe("saving, PGN and FEN", () => {
  it("the saved form comes back as the same game, redo list and ending included", () => {
    const g = playAll(new ChessGame(), "e2e4 c7c5 g1f3 d7d6 d2d4");
    g.undo();
    const back = ChessGame.fromJSON(JSON.parse(JSON.stringify(g.toJSON())));
    expect(back.fen()).toBe(g.fen());
    expect(back.sans()).toEqual(g.sans());
    expect(back.redo()!.san).toBe("d4");
    const r = playAll(new ChessGame(), "e2e4");
    r.resign("w");
    expect(ChessGame.fromJSON(r.toJSON()).outcome()!.reason).toBe("resigned");
  });

  it("refuses a saved game with an illegal move or a bad position, and drops redo moves that no longer fit", () => {
    expect(() => ChessGame.fromJSON({ moves: ["e2e5"] })).toThrow("bad_moves");
    expect(() => ChessGame.fromJSON({ moves: ["junk"] })).toThrow("bad_moves");
    expect(() => ChessGame.fromJSON({ startFen: "not a fen" })).toThrow("bad_fen");
    expect(() => ChessGame.fromJSON({ moves: new Array(MAX_PLIES + 1).fill("e2e4") })).toThrow("bad_moves");
    const g = ChessGame.fromJSON({ moves: ["e2e4"], redo: ["e7e5", "a1a8", "g1f3"] });
    expect(g.toJSON().redo).toEqual(["e7e5"]);
  });

  it("plays the Opera game through to mate and back through PGN", () => {
    const g = playAll(new ChessGame(), OPERA);
    expect(g.outcome()).toEqual({ reason: "checkmate", winner: "w", result: "1-0" });
    expect(g.sans()[22]).toBe("O-O-O");
    expect(g.sans().at(-1)).toBe("Rd8#");
    const pgn = g.pgn({ White: "Morphy", Black: "Allies \"quoted\"" });
    expect(pgn).toContain('[White "Morphy"]');
    expect(pgn).not.toContain('\\"quoted');
    expect(pgn.trimEnd().endsWith("1-0")).toBe(true);
    const back = ChessGame.fromPgn(pgn)!;
    expect(back.game.fen()).toBe(g.fen());
    expect(back.headers.White).toBe("Morphy");
  });

  it("keeps an imported start position through PGN, and a resignation in the result", () => {
    const fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
    const g = playAll(new ChessGame({ startFen: fen }), "e2e4");
    g.resign("b");
    const pgn = g.pgn();
    expect(pgn).toContain('[FEN "' + fen + '"]');
    const back = ChessGame.fromPgn(pgn)!.game;
    expect(back.startFen).toBe(fen);
    expect(back.outcome()).toEqual({ reason: "resigned", winner: "w", result: "1-0" });
    expect(ChessGame.fromPgn("1. e4 e5 2. Qxf7")).toBeNull();
    expect(ChessGame.fromPgn(42 as unknown as string)).toBeNull();
  });

  it("loads a legal FEN and refuses a bad one", () => {
    expect(ChessGame.fromFen(START_FEN)!.fen()).toBe(START_FEN);
    expect(ChessGame.fromFen("  4k3/8/8/8/8/8/8/4K3   w - - 0 1 ")!.fen()).toBe("4k3/8/8/8/8/8/8/4K3 w - - 0 1");
    expect(ChessGame.fromFen("8/8/8/8/8/8/8/8 w - - 0 1")).toBeNull(); // no kings
    expect(ChessGame.fromFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0")).toBeNull();
    expect(cleanFen("x".repeat(200))).toBeNull();
    expect(parseUci("e2e4")).toEqual({ from: "e2", to: "e4", promotion: undefined });
    expect(parseUci("e7e8k")).toBeNull();
    expect(parseUci("e2e9")).toBeNull();
  });
});

describe("looking back, captures and material", () => {
  it("shows each earlier position, and the pieces taken and the material up to it", () => {
    const g = playAll(new ChessGame(), "e2e4 d7d5 e4d5 d8d5 b1c3 d5a2 a1a2");
    expect(g.positionAt(0).fen()).toBe(START_FEN);
    expect(g.positionAt(3).get("d5")).toEqual({ type: "p", color: "w" });
    expect(g.captured(3)).toEqual({ w: ["p"], b: [] });
    expect(g.material(3)).toBe(1);
    expect(g.captured()).toEqual({ w: ["q", "p"], b: ["p", "p"] });
    expect(g.material()).toBe(8); // Black lost a queen and a pawn (10), White two pawns (2)
    expect(materialOf(g.chess)).toBe(8);
    expect(g.positionAt(99).fen()).toBe(g.fen());
  });
});

describe("whole games", () => {
  it("random games always play to an ending (or the length cap) and save and reload exactly", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const endings = new Set<string>();
    for (let n = 0; n < 6; n++) {
      const g = new ChessGame();
      while (!g.isOver() && g.plies() < 300) {
        const moves = g.chess.moves({ verbose: true });
        const m = moves[Math.floor(rand() * moves.length)];
        expect(g.play({ from: m.from, to: m.to, promotion: m.promotion })).not.toBeNull();
      }
      if (g.isOver()) endings.add(g.outcome()!.reason);
      const back = ChessGame.fromJSON(JSON.parse(JSON.stringify(g.toJSON())));
      expect(back.fen()).toBe(g.fen());
      expect(back.isOver()).toBe(g.isOver());
      expect(ChessGame.fromPgn(g.pgn())!.game.fen()).toBe(g.fen());
    }
    expect(endings.size).toBeGreaterThan(0);
  }, 120_000);
});
