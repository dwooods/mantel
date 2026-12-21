// The computer opponent for the wall's chess (David, 2026-12-20): Stockfish 19 (lite, single-threaded WebAssembly,
// public/chess/vendor), spoken to over UCI. In the browser it runs in a Web Worker, so the board stays smooth while
// it thinks; in tests the same class talks to it through a child process.
//
// The three levels differ in how the engine is set up and how long it may search, not only in their names:
// - Easy: Stockfish's weakest skill (Skill Level 0), a very shallow search, and four candidate lines; about one move
//   in four it takes a lesser candidate on purpose, but never one that walks into a mate it can see.
// - Medium: Skill Level 8, a deeper search (depth 10, at most 0.8 s).
// - Hard: full strength (Skill Level 20) with 2.5 s to think.
// A short pause before the move lands makes it feel like a person across the board; it is never longer than the
// level's minimum, and a long search adds none.
export const LEVELS = {
  easy: { skill: 0, depth: 3, movetime: 300, multipv: 4, slip: 0.25, minMs: 900 },
  medium: { skill: 8, depth: 10, movetime: 800, multipv: 1, slip: 0, minMs: 900 },
  hard: { skill: 20, depth: 30, movetime: 2500, multipv: 1, slip: 0, minMs: 600 },
};
export const LEVEL_NAMES = { easy: "Easy", medium: "Medium", hard: "Hard" };

/** One "info ... multipv N ... score cp X|mate Y ... pv m1 m2" line, or null. */
export function parseInfo(line) {
  if (!line.startsWith("info ") || !line.includes(" pv ")) return null;
  const t = line.split(" ");
  const at = (k) => t.indexOf(k);
  const mpv = at("multipv") >= 0 ? Number(t[at("multipv") + 1]) : 1;
  const s = at("score");
  if (s < 0) return null;
  const kind = t[s + 1];
  const value = Number(t[s + 2]);
  const pv = t[at("pv") + 1];
  if (!pv || !Number.isFinite(value)) return null;
  return { multipv: mpv, move: pv, cp: kind === "cp" ? value : null, mate: kind === "mate" ? value : null, depth: Number(t[at("depth") + 1]) || 0 };
}

/**
 * Which move to play from the engine's answer. `best` is its bestmove; `lines` the candidate lines by multipv
 * number (the last report of each). On Easy, with chance `slip`, a lesser candidate is taken, never one whose score
 * says it loses to a mate. `rand` is Math.random unless a test gives its own.
 */
export function chooseMove(best, lines, level, rand = Math.random) {
  const cfg = LEVELS[level] || LEVELS.medium;
  if (!cfg.slip || !lines || lines.length < 2 || rand() >= cfg.slip) return best;
  const options = lines.filter((l) => l && l.move && l.move !== best && !(l.mate !== null && l.mate < 0));
  if (!options.length) return best;
  return options[Math.floor(rand() * options.length) % options.length].move;
}

/** The UCI lines that set up one search at a level. */
export function searchCommands(fen, level) {
  const cfg = LEVELS[level] || LEVELS.medium;
  return [
    `setoption name Skill Level value ${cfg.skill}`,
    `setoption name MultiPV value ${cfg.multipv}`,
    `position fen ${fen}`,
    `go depth ${cfg.depth} movetime ${cfg.movetime}`,
  ];
}

/**
 * A UCI engine behind any line transport: `send(line)` sends a command, and the owner calls `receive(line)` for
 * each line the engine prints. Only one search runs at a time; `cancel()` drops the one in flight.
 */
export class UciEngine {
  constructor(send) {
    this.send = send;
    this.waiters = [];
    this.search = null;
    this.ready = null;
    this.dead = false;
    // A cancelled search still ends with its own "bestmove"; that many are skipped, with their info lines.
    this.stale = 0;
  }

  receive(line) {
    const text = String(line).trim();
    if (!text) return;
    for (const w of [...this.waiters]) {
      if (w.test(text)) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.resolve(text);
      }
    }
    if (this.stale > 0) {
      if (text.startsWith("bestmove")) this.stale--;
      return;
    }
    const s = this.search;
    if (!s) return;
    const info = parseInfo(text);
    if (info) s.lines[info.multipv - 1] = info;
    if (text.startsWith("bestmove")) {
      this.search = null;
      const best = text.split(" ")[1];
      s.resolve(best && best !== "(none)" ? { best, lines: s.lines.filter(Boolean) } : null);
    }
  }

  waitFor(test, ms = 20_000) {
    return new Promise((resolve, reject) => {
      const w = { test, resolve };
      this.waiters.push(w);
      setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) {
          this.waiters.splice(i, 1);
          reject(new Error("engine_timeout"));
        }
      }, ms);
    });
  }

  /** Starts the engine once; later calls wait on the same start. */
  start() {
    this.ready ??= (async () => {
      const uciok = this.waitFor((l) => l === "uciok");
      this.send("uci");
      await uciok;
      this.send("setoption name Hash value 16");
      const ok = this.waitFor((l) => l === "readyok");
      this.send("isready");
      await ok;
    })();
    return this.ready;
  }

  /** A new game: the engine forgets what it learned in the last one. */
  async newGame() {
    await this.start();
    this.send("ucinewgame");
    const ok = this.waitFor((l) => l === "readyok");
    this.send("isready");
    await ok;
  }

  /**
   * The move to play in `fen` at `level`, as UCI ("e2e4"), or null when there is none or the search was
   * cancelled. `rand` is for tests.
   */
  async bestMove(fen, level, rand = Math.random) {
    await this.start();
    this.cancel();
    const result = await new Promise((resolve) => {
      this.search = { lines: [], resolve };
      for (const c of searchCommands(fen, level)) this.send(c);
    });
    if (!result) return null;
    return chooseMove(result.best, result.lines, level, rand);
  }

  /**
   * How good the position in `fen` is for the side to move, by a full-strength look `depth` deep: { cp } in
   * hundredths of a pawn, or { mate } in moves (negative: being mated). Null if cancelled.
   */
  async evaluate(fen, depth = 12) {
    await this.start();
    this.cancel();
    const result = await new Promise((resolve) => {
      this.search = { lines: [], resolve };
      for (const c of ["setoption name Skill Level value 20", "setoption name MultiPV value 1", `position fen ${fen}`, `go depth ${depth} movetime 1500`]) this.send(c);
    });
    const line = result && result.lines[0];
    return line ? { cp: line.cp, mate: line.mate } : null;
  }

  /** Drop the search in flight: it resolves to null and the engine stops. */
  cancel() {
    const s = this.search;
    if (!s) return;
    this.search = null;
    this.stale++;
    s.resolve(null);
    this.send("stop");
  }
}

/** The engine in a Web Worker (the browser). `url` is the engine's script; its .wasm sits beside it. */
export function workerEngine(url) {
  const worker = new Worker(url);
  const engine = new UciEngine((line) => worker.postMessage(line));
  worker.onmessage = (e) => {
    if (typeof e.data === "string") for (const l of e.data.split("\n")) engine.receive(l);
  };
  worker.onerror = () => {
    engine.dead = true;
    engine.cancel();
  };
  engine.terminate = () => worker.terminate();
  return engine;
}

/** How far ahead (hundredths of a pawn) the computer may be and still take a draw, by level. */
const DRAW_LIMIT = { easy: 150, medium: 30, hard: -60 };

/**
 * Whether the computer accepts a draw, from its own view of the position (`score` from evaluate(), for the
 * computer's side). It takes a draw when it is not clearly better; never when it sees a mate for itself.
 */
export function computerTakesDraw(score, level) {
  if (!score) return false;
  if (score.mate !== null && score.mate !== undefined) return score.mate < 0;
  return typeof score.cp === "number" && score.cp <= (DRAW_LIMIT[level] ?? DRAW_LIMIT.medium);
}
