/**
 * The wall's chess, the computer (David, 2026-12-20): public/chess/engine.mjs and the vendored Stockfish 19 lite.
 * Properties: the three levels set the engine up differently (skill, depth, time, candidate lines); Easy sometimes
 * takes a lesser line but never one that loses to a mate it sees; a cancelled search never answers the next one;
 * the computer takes a draw only when it is not clearly better, by level; the real engine (run here in a child
 * process, as the page runs it in a Web Worker) answers a legal move at every level, finds a mate in one at Medium
 * and a mate in two at Hard, and says how the position stands for the side to move.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LEVELS, UciEngine, chooseMove, computerTakesDraw, parseInfo, searchCommands } from "../public/chess/engine.mjs";
import { ChessGame, START_FEN, parseUci } from "../public/chess/game.mjs";

describe("levels", () => {
  it("each level asks the engine for something different, weakest first", () => {
    const [e, m, h] = (["easy", "medium", "hard"] as const).map((l) => searchCommands(START_FEN, l));
    expect(e[0]).toBe("setoption name Skill Level value 0");
    expect(m[0]).toBe("setoption name Skill Level value 8");
    expect(h[0]).toBe("setoption name Skill Level value 20");
    expect(e[3]).toBe("go depth 3 movetime 300");
    expect(h[3]).toBe("go depth 30 movetime 2500");
    expect(LEVELS.easy.depth).toBeLessThan(LEVELS.medium.depth);
    expect(LEVELS.medium.movetime).toBeLessThan(LEVELS.hard.movetime);
    expect(e[2]).toBe(`position fen ${START_FEN}`);
  });

  it("reads info lines", () => {
    expect(parseInfo("info depth 12 seldepth 18 multipv 2 score cp -35 nodes 1 pv e7e5 g1f3")).toEqual({ multipv: 2, move: "e7e5", cp: -35, mate: null, depth: 12 });
    expect(parseInfo("info depth 5 score mate -3 pv a1a2")).toEqual({ multipv: 1, move: "a1a2", cp: null, mate: -3, depth: 5 });
    expect(parseInfo("info string NNUE evaluation")).toBeNull();
    expect(parseInfo("bestmove e2e4")).toBeNull();
  });

  it("Easy slips to a lesser line about as often as set, never into a mate against it; the others never slip", () => {
    const lines = [
      { move: "a", cp: 50, mate: null }, { move: "b", cp: 20, mate: null }, { move: "c", cp: null, mate: -2 },
    ];
    const seq = (vals: number[]) => { let i = 0; return () => vals[i++ % vals.length]; };
    expect(chooseMove("a", lines, "easy", seq([0.1, 0.0]))).toBe("b");
    expect(chooseMove("a", lines, "easy", seq([0.1, 0.99]))).toBe("b"); // only b qualifies; c loses to mate
    expect(chooseMove("a", lines, "easy", seq([0.3]))).toBe("a");
    expect(chooseMove("a", lines, "medium", seq([0.0]))).toBe("a");
    expect(chooseMove("a", lines, "hard", seq([0.0]))).toBe("a");
    expect(chooseMove("a", [lines[0], lines[2]], "easy", seq([0.0]))).toBe("a");
    let slips = 0;
    for (let i = 0; i < 2000; i++) if (chooseMove("a", lines, "easy") !== "a") slips++;
    expect(slips).toBeGreaterThan(350);
    expect(slips).toBeLessThan(650);
  });

  it("takes a draw only when not clearly better, more readily on Easy; never when it sees its own mate", () => {
    expect(computerTakesDraw({ cp: 100, mate: null }, "easy")).toBe(true);
    expect(computerTakesDraw({ cp: 100, mate: null }, "medium")).toBe(false);
    expect(computerTakesDraw({ cp: 0, mate: null }, "medium")).toBe(true);
    expect(computerTakesDraw({ cp: 0, mate: null }, "hard")).toBe(false);
    expect(computerTakesDraw({ cp: -100, mate: null }, "hard")).toBe(true);
    expect(computerTakesDraw({ cp: null, mate: 3 }, "easy")).toBe(false);
    expect(computerTakesDraw({ cp: null, mate: -3 }, "hard")).toBe(true);
    expect(computerTakesDraw(null, "easy")).toBe(false);
  });
});

describe("the UCI conversation (a fake engine)", () => {
  it("a cancelled search answers null, and its late bestmove never answers the next search", async () => {
    const sent: string[] = [];
    const e = new UciEngine((l: string) => sent.push(l));
    e.ready = Promise.resolve();
    const first = e.bestMove(START_FEN, "hard");
    await Promise.resolve();
    const second = e.bestMove(START_FEN, "hard");
    await Promise.resolve();
    expect(await first).toBeNull();
    expect(sent).toContain("stop");
    e.receive("info depth 9 score cp 30 pv d2d4");
    e.receive("bestmove d2d4"); // the cancelled search's answer
    e.receive("info depth 9 score cp 31 pv e2e4");
    e.receive("bestmove e2e4");
    expect(await second).toBe("e2e4");
  });

  it("no legal move answers null", async () => {
    const e = new UciEngine(() => {});
    e.ready = Promise.resolve();
    const r = e.bestMove("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", "medium");
    await Promise.resolve();
    e.receive("bestmove (none)");
    expect(await r).toBeNull();
  });
});

// The real engine. The vendored file is a plain script that reads UCI from stdin under Node when loaded as
// CommonJS; it finds its .wasm by its own name, so both are copied side by side under one name.
describe("Stockfish 19 lite (the vendored engine)", () => {
  let dir = "";
  let child: ChildProcess | null = null;
  let engine: UciEngine;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "mantel-sf-"));
    const vendor = path.join(__dirname, "..", "public", "chess", "vendor");
    await copyFile(path.join(vendor, "stockfish-19-lite-single.js"), path.join(dir, "sf.cjs"));
    await copyFile(path.join(vendor, "stockfish-19-lite-single.wasm"), path.join(dir, "sf.wasm"));
    child = spawn(process.execPath, [path.join(dir, "sf.cjs")], { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
    engine = new UciEngine((l: string) => child!.stdin!.write(l + "\n"));
    let buf = "";
    child.stdout!.on("data", (d: Buffer) => {
      buf += d.toString();
      const parts = buf.split("\n");
      buf = parts.pop()!;
      for (const p of parts) engine.receive(p);
    });
    await engine.start();
  }, 60_000);

  afterAll(async () => {
    child?.kill();
    await rm(dir, { recursive: true, force: true });
  });

  it("answers a legal move at each level, from the start and from a middlegame", async () => {
    const middle = "r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R1BQ1RK1 w - - 0 8";
    for (const level of ["easy", "medium", "hard"] as const) {
      for (const fen of [START_FEN, middle]) {
        const u = await engine.bestMove(fen, level);
        const g = new ChessGame({ startFen: fen });
        expect(g.play(parseUci(u)!), `${level} ${u}`).not.toBeNull();
      }
    }
  }, 60_000);

  it("finds a mate in one at Medium and a mate in two at Hard", async () => {
    const m1 = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1"; // Rd8#
    expect(await engine.bestMove(m1, "medium")).toBe("d1d8");
    const m2 = "r1b2k1r/ppp1bppp/8/1B1Q4/5q2/2P5/PPP2PPP/R3R1K1 w - - 1 0"; // Qd8+ Bxd8 Re8#
    const u = await engine.bestMove(m2, "hard");
    expect(u).toBe("d5d8");
  }, 60_000);

  it("says how the position stands for the side to move", async () => {
    const whiteUp = "4k3/8/8/8/8/8/8/QQQ1K3 w - - 0 1";
    const forWhite = await engine.evaluate(whiteUp, 8);
    expect(forWhite!.mate !== null || forWhite!.cp! > 1000).toBe(true);
    const forBlack = await engine.evaluate(whiteUp.replace(" w ", " b "), 8);
    expect(forBlack!.mate !== null ? forBlack!.mate! < 0 : forBlack!.cp! < -1000).toBe(true);
    expect(computerTakesDraw(forBlack, "hard")).toBe(true);
    expect(computerTakesDraw(forWhite, "easy")).toBe(false);
  }, 60_000);
});
