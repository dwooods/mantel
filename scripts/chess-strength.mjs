#!/usr/bin/env node
// Are the computer's three levels really different strengths? (David's spec, 2026-12-20: "genuinely different".)
// Plays the levels against each other with the vendored Stockfish 19 lite, each side in its own engine process,
// exactly as the page asks for moves (engine.mjs's bestMove, so Easy's slips are in). Colours alternate. A game
// still going at 200 plies is scored by a full-strength look at the position (more than 3 pawns up wins).
// Prints each game and a table. Takes a few minutes (Hard thinks 2.5 s a move).
//
// Not part of `npm test`:  node scripts/chess-strength.mjs [games per pairing, default 2]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UciEngine } from "../public/chess/engine.mjs";
import { ChessGame, parseUci } from "../public/chess/game.mjs";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const vendor = path.join(repo, "public", "chess", "vendor");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mantel-sf-"));
fs.copyFileSync(path.join(vendor, "stockfish-19-lite-single.js"), path.join(dir, "sf.cjs"));
fs.copyFileSync(path.join(vendor, "stockfish-19-lite-single.wasm"), path.join(dir, "sf.wasm"));
const kids = [];
async function engine() {
  const child = spawn(process.execPath, [path.join(dir, "sf.cjs")], { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
  kids.push(child);
  const e = new UciEngine((l) => child.stdin.write(l + "\n"));
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d.toString();
    const parts = buf.split("\n");
    buf = parts.pop();
    for (const p of parts) e.receive(p);
  });
  await e.start();
  return e;
}

const GAMES = Number(process.argv[2]) || 2;
const pairings = [["hard", "easy"], ["medium", "easy"], ["hard", "medium"]];
const judge = await engine();
const table = [];
for (const [a, b] of pairings) {
  const ea = await engine();
  const eb = await engine();
  let score = 0;
  for (let n = 0; n < GAMES; n++) {
    const white = n % 2 === 0 ? a : b;
    const g = new ChessGame();
    await ea.newGame();
    await eb.newGame();
    while (!g.isOver() && g.plies() < 200) {
      const level = g.turn() === "w" ? white : white === a ? b : a;
      const e = level === a ? ea : eb;
      const u = await e.bestMove(g.fen(), level);
      if (!u || !g.play(parseUci(u))) break;
    }
    let winner = g.outcome() ? g.outcome().winner : null;
    let how = g.outcome() ? g.outcome().reason : "adjudicated";
    if (!g.outcome()) {
      const s = await judge.evaluate(g.fen(), 14);
      const forMover = s.mate !== null ? (s.mate > 0 ? 10_000 : -10_000) : s.cp;
      const forWhite = g.turn() === "w" ? forMover : -forMover;
      winner = forWhite > 300 ? "w" : forWhite < -300 ? "b" : null;
    }
    const aWon = winner && (winner === "w") === (white === a);
    score += winner === null ? 0.5 : aWon ? 1 : 0;
    console.log(`${white} (White) v ${white === a ? b : a}: ${winner === null ? "draw" : `${winner === "w" ? "White" : "Black"} wins`} by ${how} in ${g.plies()} plies`);
  }
  table.push(`${a} v ${b}: ${score} / ${GAMES} for ${a}`);
  for (const e of [ea, eb]) e.send("quit");
}
console.log("\n" + table.join("\n"));
judge.send("quit");
for (const k of kids) k.kill();
fs.rmSync(dir, { recursive: true, force: true });
