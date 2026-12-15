/**
 * Duck Dash (the games thread, David 2026-12-14): the rules (public/hop-game.mjs), its key on the arcade board
 * (src/arcade-scores.ts), the Pi server's routes for it and the cards over the game. Properties: a hop moves one row
 * or one step and scores only a new furthest row; a tap hops toward it; a hop in the air waits for the landing; a
 * vehicle on the duckling's row costs a life, a clear row does not; on the creek a log carries the duckling and
 * water or the edge costs a life; the trip's time running out costs a life; reaching the nest scores with a time
 * bonus and five clear the level (quicker next); the last life ends the game; a paused game stands still; a long
 * frame cannot carry a vehicle through the duckling.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Hop from "../public/hop-game.mjs";
import * as R from "../public/panel-render.mjs";
import { ArcadeScores } from "../src/arcade-scores.js";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";

type Game = ReturnType<typeof Hop.newGame>;
const H = 910;

/** A game with every lane empty: things are put in by hand. */
function empty(): Game {
  const g = Hop.newGame(H, 42);
  for (const l of g.lanes) l.items = [];
  return g;
}
/** Steps `ms` in frames of `frame`. */
function run(g: Game, ms: number, frame = 33) {
  for (let t = 0; t < ms; t += frame) Hop.step(g, frame);
}
/** Hops and lets the hop land. */
function hopLand(g: Game, dir: string) {
  const r = Hop.hop(g, dir);
  run(g, Hop.HOP_MS + 40);
  return r;
}
/** A log under the duckling's spot on `row`, `len` long, starting `before` units left of it. */
function logAt(g: Game, row: number, x: number, len = 300, before = 150) {
  const lane = Hop.laneAt(g, row)!;
  lane.items.push({ x: x - before, len, tint: 0 });
  return lane;
}
/** Puts the duckling straight on `row` at `x` (the tests' shortcut for a walk there). */
function place(g: Game, row: number, x = Hop.START_X) {
  Object.assign(g.duck, { row, x, fromRow: row, fromX: x, hopT: 0, queued: null });
  g.best = Math.min(g.best, row);
}

describe("the rules", () => {
  it("a hop moves one row or one step, scores only a new furthest row, and stays inside the field", () => {
    const g = empty();
    expect(hopLand(g, "up")).toBe("hop");
    expect(g.duck.row).toBe(Hop.START_ROW - 1);
    expect(g.score).toBe(Hop.ROW_POINTS);
    hopLand(g, "down");
    expect(g.score).toBe(Hop.ROW_POINTS); // back costs nothing
    hopLand(g, "up");
    expect(g.score).toBe(Hop.ROW_POINTS); // the same row again scores nothing
    expect(hopLand(g, "down")).toBe("hop");
    expect(Hop.hop(g, "down")).toBe("none"); // the meadow is the bottom
    hopLand(g, "left");
    expect(g.duck.x).toBe(Hop.START_X - Hop.STEP_X);
    for (let i = 0; i < 20; i++) hopLand(g, "right");
    expect(g.duck.x).toBe(Hop.W - Hop.EDGE);
  });

  it("a tap hops toward it: above or below beats beside when the row distance is near, and a tap on the duckling hops up", () => {
    const g = empty();
    place(g, Hop.PATH_ROW);
    const y = Hop.rowY(g.h, Hop.PATH_ROW);
    const rh = Hop.rowH(g.h);
    expect(Hop.tapAt(g, Hop.START_X + 30, y - rh * 1.2)).toBe("hop");
    expect(g.duck.row).toBe(Hop.PATH_ROW - 1);
    place(g, Hop.PATH_ROW);
    Hop.tapAt(g, Hop.START_X - 20, y + rh);
    expect(g.duck.row).toBe(Hop.PATH_ROW + 1);
    place(g, Hop.PATH_ROW);
    Hop.tapAt(g, Hop.START_X + 400, y + 10);
    expect([g.duck.row, g.duck.x]).toEqual([Hop.PATH_ROW, Hop.START_X + Hop.STEP_X]);
    place(g, Hop.PATH_ROW);
    Hop.tapAt(g, Hop.START_X - 300, y);
    expect(g.duck.x).toBe(Hop.START_X - Hop.STEP_X);
    place(g, Hop.PATH_ROW);
    Hop.tapAt(g, Hop.START_X + 5, y + 5);
    expect(g.duck.row).toBe(Hop.PATH_ROW - 1);
    expect(Hop.tapAt(g, NaN, 3)).toBe("none");
  });

  it("a hop asked for in the air waits for the landing, and only the last one counts", () => {
    const g = empty();
    Hop.hop(g, "up");
    expect(Hop.hop(g, "left")).toBe("queued");
    expect(Hop.hop(g, "up")).toBe("queued");
    expect(g.duck.row).toBe(Hop.START_ROW - 1);
    run(g, Hop.HOP_MS * 3);
    expect(g.duck.row).toBe(Hop.START_ROW - 2);
    expect(g.duck.x).toBe(Hop.START_X);
  });

  it("a vehicle reaching the duckling on its row costs a life; one on another row does not", () => {
    const g = empty();
    hopLand(g, "up"); // row 11: cars going left
    const lane = Hop.laneAt(g, 11)!;
    const other = Hop.laneAt(g, 10)!;
    other.items.push({ x: Hop.START_X - 50, len: 190, tint: 0 }); // right over the duckling's x, a row up
    expect(g.phase).toBe("play");
    run(g, 200);
    expect(g.phase).toBe("play");
    lane.items.push({ x: Hop.START_X + 120, len: 110, tint: 0 });
    run(g, 1500);
    expect(g.phase).toBe("hurt");
    expect(g.hurt).toBe("car");
    expect(g.lives).toBe(Hop.LIVES - 1);
    run(g, Hop.HURT_MS + 100);
    expect(g.phase).toBe("play");
    expect([g.duck.row, g.duck.x]).toEqual([Hop.START_ROW, Hop.START_X]);
  });

  it("hopping into a vehicle's row in front of it costs a life even in the air", () => {
    const g = empty();
    Hop.laneAt(g, 11)!.items.push({ x: Hop.START_X - 40, len: 110, tint: 0 });
    Hop.hop(g, "up");
    Hop.step(g, 16);
    expect(g.phase).toBe("hurt");
  });

  it("a log carries the duckling with it; water costs a life (a splash)", () => {
    const g = empty();
    place(g, Hop.PATH_ROW);
    const lane = logAt(g, 5, Hop.START_X);
    hopLand(g, "up");
    expect(g.phase).toBe("play");
    const x = g.duck.x;
    run(g, 1000);
    expect(g.phase).toBe("play");
    expect(g.duck.x).toBeGreaterThan(x + lane.speed * 0.8);
    // Up onto open water.
    hopLand(g, "up");
    expect(g.phase).toBe("hurt");
    expect(g.hurt).toBe("splash");
  });

  it("riding a log off the edge of the field costs a life", () => {
    const g = empty();
    place(g, 4, Hop.EDGE + 10); // row 4 goes left, so near the left edge
    logAt(g, 4, Hop.EDGE + 10, 300, 100);
    run(g, 200);
    expect(g.phase).toBe("play");
    run(g, 600);
    expect(g.phase).toBe("hurt");
    expect(g.hurt).toBe("swept");
  });

  it("the trip's time running out costs a life", () => {
    const g = empty();
    run(g, Hop.TRIP_MS - 500);
    expect(g.phase).toBe("play");
    run(g, 1000);
    expect(g.phase).toBe("hurt");
    expect(g.hurt).toBe("time");
  });

  it("reaching the nest scores with a time bonus, and the next duckling starts at the meadow", () => {
    const g = empty();
    place(g, 2);
    logAt(g, 2, Hop.START_X, 400, 200);
    g.tripLeft = 12_400;
    const before = g.score;
    hopLand(g, "up");
    expect(g.home).toBe(1);
    // The row scored as it was reached, then home: 100 plus 5 a whole second left.
    expect(g.score - before).toBe(Hop.ROW_POINTS + Hop.HOME_POINTS + Hop.TIME_POINTS * 12);
    expect([g.duck.row, g.duck.x]).toEqual([Hop.START_ROW, Hop.START_X]);
    expect(g.tripLeft).toBeGreaterThan(Hop.TRIP_MS - 200);
  });

  it("five ducklings home clears the level with a bonus, and the next level is quicker", () => {
    const g = empty();
    const speed = Hop.laneAt(g, 9)!.speed;
    for (let i = 0; i < Hop.HOME_PER_LEVEL; i++) {
      place(g, 2);
      logAt(g, 2, Hop.START_X, 400, 200);
      hopLand(g, "up");
    }
    expect(g.phase).toBe("break");
    expect(g.bonus).toBe(Hop.LEVEL_POINTS);
    run(g, Hop.BREAK_MS + 100);
    expect(g.phase).toBe("play");
    expect(g.level).toBe(2);
    expect(g.home).toBe(0);
    expect(Hop.laneAt(g, 9)!.speed).toBeGreaterThan(speed);
    expect(Hop.laneRules(30)[0].speed).toBe(Hop.laneRules(11)[0].speed); // capped
  });

  it("the last life going ends the game", () => {
    const g = Hop.newGame(H, 5);
    for (let i = 0; i < Hop.LIVES; i++) {
      g.tripLeft = 1;
      run(g, 100);
      expect(g.phase).toBe("hurt");
      run(g, Hop.HURT_MS + 100);
    }
    expect(g.phase).toBe("over");
    expect(g.lives).toBe(0);
    expect(Hop.hop(g, "up")).toBe("none");
  });

  it("a paused game stands still, and a hop carries it on without moving the duckling", () => {
    const g = Hop.newGame(H, 9);
    g.paused = true;
    const xs = g.lanes.map((l) => l.items.map((i) => i.x));
    run(g, 2000);
    expect(g.lanes.map((l) => l.items.map((i) => i.x))).toEqual(xs);
    expect(Hop.tapAt(g, 100, 100)).toBe("resumed");
    expect(g.paused).toBe(false);
    expect(g.duck.row).toBe(Hop.START_ROW);
  });

  it("a long frame counts as MAX_STEP_MS, so a fast bike cannot jump over the duckling", () => {
    const g = empty();
    place(g, 8); // bikes going right, fast
    const lane = Hop.laneAt(g, 8)!;
    lane.speed = 1000;
    lane.items.push({ x: Hop.START_X - 120, len: 64, tint: 0 });
    Hop.step(g, 5000); // one stalled frame
    // Moved at most MAX_STEP_MS worth (100 units), so it is on the duckling now, not past it.
    expect(g.phase).toBe("hurt");
  });

  it("the same seed plays the same game", () => {
    const a = Hop.newGame(H, 77);
    const b = Hop.newGame(H, 77);
    for (const g of [a, b]) { Hop.hop(g, "up"); run(g, 5000); Hop.hop(g, "up"); run(g, 5000); }
    expect(JSON.stringify({ ...a, rand: 0 })).toBe(JSON.stringify({ ...b, rand: 0 }));
  });

  it("left alone, a game ends by itself", () => {
    const g = Hop.newGame(H, 3);
    run(g, (Hop.TRIP_MS + Hop.HURT_MS) * Hop.LIVES + 2000, 50);
    expect(g.phase).toBe("over");
  });
});

describe("the high scores", () => {
  it("Duck Dash keeps its own board, apart from Lightkeeper's", async () => {
    const s = new ArcadeScores(null);
    expect(await s.record("hop", "Alex", 900, 2)).toEqual({ ok: true, kept: true, newBest: true });
    expect(s.board("hop")).toEqual([{ name: "Alex", best: 900, wave: 2, played: 1 }]);
    expect(s.board("sky")).toEqual([]);
    expect(await s.record("frog", "Alex", 9, 1)).toEqual({ ok: false, reason: "bad_game" });
  });
});

describe("the wall's routes", () => {
  let port: number;
  let server: http.Server;
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "mantel-hop-srv-"));
    const config = loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" });
    const library = new MediaLibrary(dir);
    await library.refresh();
    const arcade = new ArcadeScores(null);
    server = createServer(config, library, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, arcade);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  function call(p: string, method = "GET", body?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  const own = () => ({ "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}`, Host: `127.0.0.1:${port}` });

  it("a Duck Dash score is kept and comes back on its board", async () => {
    const r = await call("/api/arcade/score", "POST", JSON.stringify({ game: "hop", player: "Alex", score: 1450, wave: 3 }), own());
    expect(JSON.parse(r.body)).toMatchObject({ ok: true, kept: true, newBest: true });
    expect(JSON.parse((await call("/api/arcade?game=hop")).body)).toEqual({ ok: true, board: [{ name: "Alex", best: 1450, wave: 3, played: 1 }] });
  });
  it("the page's module is served", async () => {
    const r = await call("/hop-game.mjs");
    expect(r.status).toBe(200);
    expect(r.body).toContain("export function tapAt");
  });
});

describe("the cards over the game", () => {
  const people = [{ label: "Person One", color: "#2f7d4f" }, { label: "<b>Two</b>", color: "#8a2f6b" }];
  it("the tile opens Duck Dash", () => {
    expect(R.hopTile()).toContain('data-apps-open="hop"');
  });
  it("before a game: the people and Guest, Play off until one is picked, names escaped", () => {
    const html = R.renderHopCard(people, { phase: "pick", player: null, board: null }) as string;
    expect(html).toContain('data-hop-player="Person One"');
    expect(html).toContain('data-hop-player="Guest"');
    expect(html).not.toContain("<b>Two</b>");
    expect(html).toMatch(/data-hop-act="play" disabled/);
    expect(R.renderHopCard(people, { phase: "pick", player: "Guest", board: null })).not.toMatch(/data-hop-act="play" disabled/);
  });
  it("during a game: nothing, or Paused", () => {
    expect(R.renderHopCard(people, { phase: "play", player: "Guest", paused: false })).toBe("");
    expect(R.renderHopCard(people, { phase: "play", player: "Guest", paused: true })).toContain('data-hop-act="resume"');
  });
  it("after a game: the score, the level, a new best, and the board in levels with names escaped", () => {
    const html = R.renderHopCard(people, { phase: "over", player: "Person One", result: { score: 2345, level: 3, newBest: true, kept: true }, board: [{ name: "<i>x</i>", best: 9, wave: 1, played: 1 }] }) as string;
    expect(html).toContain("2,345");
    expect(html).toContain("level 3");
    expect(html).toContain("A new best for Person One!");
    expect(html).toContain("&lt;i&gt;x&lt;/i&gt;");
    expect(html).toContain("Level 1");
    expect(html).toContain('data-hop-act="again"');
  });
});
