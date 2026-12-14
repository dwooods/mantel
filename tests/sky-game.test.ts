/**
 * Lightkeeper (the games thread, David 2026-12-14): the rules (public/sky-game.mjs), the high scores
 * (src/arcade-scores.ts), the Pi server's /api/arcade routes and the cards over the game. Properties: a comet left
 * alone puts out the house it lands on; a shield in its path catches it and scores; a caught comet's burst catches a
 * comet close by for more; a shield costs light, no light means no shield, and the light fills back up; a wave ends
 * with a bonus for each house standing and every third wave puts a house back; the last house going ends the game;
 * a paused game stands still; a long frame cannot carry a comet through a shield. Scores: only a better score
 * replaces the best, Guest is never kept, bad numbers and unknown games are refused, the file survives a reload and
 * a write that fails is taken back.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Sky from "../public/sky-game.mjs";
import * as R from "../public/panel-render.mjs";
import { ArcadeScores, arcadeFileFor, MAX_SCORE } from "../src/arcade-scores.js";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";

type Game = ReturnType<typeof Sky.newGame>;
const H = 900;

/** A game with nothing waiting to fall: comets are put in by hand. */
function quiet(): Game {
  const g = Sky.newGame(H, 42);
  g.left = 0;
  g.nextIn = Infinity;
  return g;
}
/** A comet straight down at x, from y, at `speed` units a second. */
function comet(g: Game, x: number, y: number, speed = 200) {
  g.comets.push({ x, y, tx: x, ty: Sky.ground(g.h), vx: 0, vy: speed, kind: "plain", splitAt: Infinity, trail: [] });
}
function run(g: Game, ms: number, frame = 33) {
  for (let t = 0; t < ms; t += frame) Sky.step(g, frame);
}
/** Steps until the wave ends (or `ms` runs out), so the break's own clock has not moved yet. */
function toBreak(g: Game, ms = 10_000) {
  for (let t = 0; t < ms && g.phase === "play"; t += 33) Sky.step(g, 33);
}

describe("the rules", () => {
  it("a comet left alone puts out the house it lands on, and only that one", () => {
    const g = quiet();
    const x = Sky.houseXs()[1];
    comet(g, x, 100);
    toBreak(g);
    expect(g.houses.map((h) => h.up)).toEqual([true, false, true, true, true, true]);
    expect(g.caught).toBe(0);
    expect(g.score).toBe(g.bonus);
  });

  it("a comet landing between houses puts nothing out", () => {
    const g = quiet();
    comet(g, Sky.TOWER_X, 100);
    run(g, 5000);
    expect(Sky.housesUp(g)).toBe(Sky.HOUSES);
  });

  it("a shield in a comet's path catches it, scores, and saves the house", () => {
    const g = quiet();
    const x = Sky.houseXs()[0];
    comet(g, x, 300);
    // Tapped a little ahead of the comet, as a player does: it flies into the shield while the shield is up.
    expect(Sky.tap(g, x, 400)).toBe("shield");
    toBreak(g);
    expect(g.caught).toBe(1);
    expect(g.houses[0].up).toBe(true);
    // The comet scores POINTS; the wave then ends (nothing else to send) with its bonus on top.
    expect(g.score).toBe(Sky.POINTS + (g.bonus ?? 0));
  });

  it("a caught comet's burst catches a comet close by, for more points", () => {
    const g = quiet();
    const x = Sky.houseXs()[2];
    comet(g, x + Sky.SHIELD_R - 12, 350, 0); // still, inside the shield near its edge
    comet(g, x + Sky.SHIELD_R + 25, 350, 0); // still, outside the shield but inside the first one's burst
    Sky.tap(g, x, 350);
    run(g, 600);
    expect(g.caught).toBe(2);
    expect(g.score - (g.bonus ?? 0)).toBe(Sky.POINTS + Sky.CHAIN_POINTS);
  });

  it("a comet outside every shield and burst is not caught", () => {
    const g = quiet();
    const x = Sky.houseXs()[2];
    comet(g, x, 350, 0);
    comet(g, x + Sky.SHIELD_R + Sky.BURST_R + 40, 350, 0);
    Sky.tap(g, x, 350);
    run(g, 1200);
    expect(g.caught).toBe(1);
  });

  it("each shield costs light; with none left nothing opens; the light fills back up", () => {
    const g = quiet();
    comet(g, 100, -5000, 1); // keeps the wave from ending while the light is checked
    for (let i = 0; i < Sky.LIGHT_MAX; i++) expect(Sky.tap(g, 200 + i * 100, 300)).toBe("shield");
    expect(Math.floor(g.light)).toBe(0);
    expect(Sky.tap(g, 800, 300)).toBe("empty");
    expect(g.shields.length).toBe(Sky.LIGHT_MAX);
    run(g, Sky.REFILL_MS + 50);
    expect(Sky.tap(g, 800, 300)).toBe("shield");
  });

  it("a tap below the ground line opens nothing and costs nothing", () => {
    const g = quiet();
    expect(Sky.tap(g, 800, Sky.ground(g.h) - 5)).toBe("none");
    expect(g.light).toBe(Sky.LIGHT_MAX);
  });

  it("a wave ends with a bonus for each house standing, then the next wave starts with full light", () => {
    const g = quiet();
    comet(g, Sky.houseXs()[0], 100);
    Sky.tap(g, 200, 300);
    toBreak(g);
    expect(g.phase).toBe("break");
    expect(g.bonus).toBe(Sky.HOUSE_BONUS * 5 + Sky.LIGHT_BONUS * Math.floor(g.light));
    run(g, Sky.BREAK_MS + 100);
    expect(g.phase).toBe("play");
    expect(g.wave).toBe(2);
    expect(g.light).toBe(Sky.LIGHT_MAX);
    expect(g.left).toBe(Sky.waveRules(2).count);
  });

  it("clearing every third wave puts one dark house back, and other waves do not", () => {
    for (const [wave, back] of [[2, false], [3, true], [6, true]] as const) {
      const g = quiet();
      g.wave = wave;
      g.houses[4].up = false;
      run(g, 100);
      expect(g.phase).toBe("break");
      expect(g.houses[4].up).toBe(back);
      expect(g.rebuilt).toBe(back);
    }
  });

  it("the last house going ends the game, a moment later", () => {
    const g = quiet();
    for (const h of g.houses) if (h !== g.houses[3]) h.up = false;
    comet(g, Sky.houseXs()[3], 100);
    comet(g, 300, -4000, 1);
    run(g, 4500);
    expect(Sky.housesUp(g)).toBe(0);
    expect(g.phase === "ending" || g.phase === "over").toBe(true);
    run(g, Sky.END_MS + 100);
    expect(g.phase).toBe("over");
    expect(Sky.tap(g, 500, 300)).toBe("none");
    const before = g.score;
    run(g, 1000);
    expect(g.score).toBe(before);
  });

  it("a paused game stands still, and a tap carries it on without opening a shield", () => {
    const g = quiet();
    comet(g, 300, 100);
    g.paused = true;
    run(g, 2000);
    expect(g.comets[0].y).toBe(100);
    expect(Sky.tap(g, 300, 300)).toBe("resumed");
    expect(g.shields.length).toBe(0);
    run(g, 100);
    expect(g.comets[0].y).toBeGreaterThan(100);
  });

  it("a long frame counts as MAX_STEP_MS, so a fast comet cannot jump over a shield", () => {
    const g = quiet();
    comet(g, 500, 200, 600);
    Sky.tap(g, 500, 420);
    run(g, 120, 33); // the shield grows
    Sky.step(g, 10_000); // a stall: counts as MAX_STEP_MS only
    run(g, 1000);
    expect(g.caught).toBe(1);
  });

  it("splitters split in three on the way down from wave 3, and later waves are harder", () => {
    expect(Sky.waveRules(1).split).toBe(0);
    expect(Sky.waveRules(3).split).toBeGreaterThan(0);
    expect(Sky.waveRules(5).quick).toBeGreaterThan(0);
    expect(Sky.waveRules(8).speed).toBeGreaterThan(Sky.waveRules(2).speed);
    expect(Sky.waveRules(8).gapMs).toBeLessThan(Sky.waveRules(2).gapMs);
    const g = quiet();
    g.comets.push({ x: 800, y: 100, tx: 800, ty: Sky.ground(g.h), vx: 0, vy: 300, kind: "split", splitAt: 300, trail: [] });
    run(g, 900);
    expect(g.comets.length).toBe(3);
  });

  it("the same seed plays the same game", () => {
    const a = Sky.newGame(H, 7);
    const b = Sky.newGame(H, 7);
    run(a, 20_000);
    run(b, 20_000);
    expect(a.houses.map((h) => h.up)).toEqual(b.houses.map((h) => h.up));
    expect(a.comets.map((c) => Math.round(c.x))).toEqual(b.comets.map((c) => Math.round(c.x)));
  });

  it("left alone, a game ends by itself (nobody plays a game for ever by not touching it)", () => {
    const g = Sky.newGame(H, 3);
    run(g, 10 * 60_000, 50);
    expect(g.phase).toBe("over");
  });
});

describe("the high scores", () => {
  let dir: string;
  beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "mantel-arcade-")); });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it("only a better score replaces the best; every game counts as played", async () => {
    const s = new ArcadeScores(null);
    expect(await s.record("sky", "Alex", 500, 3)).toEqual({ ok: true, kept: true, newBest: true });
    expect(await s.record("sky", "Alex", 200, 2)).toEqual({ ok: true, kept: true, newBest: false });
    expect(await s.record("sky", "Alex", 900, 4)).toEqual({ ok: true, kept: true, newBest: true });
    expect(s.board("sky")).toEqual([{ name: "Alex", best: 900, wave: 4, played: 3 }]);
  });

  it("Guest plays but is never kept", async () => {
    const s = new ArcadeScores(null);
    expect(await s.record("sky", "Guest", 5000, 6)).toEqual({ ok: true, kept: false, newBest: false });
    expect(s.board("sky")).toEqual([]);
  });

  it("bad numbers, names and games are refused", async () => {
    const s = new ArcadeScores(null);
    expect(await s.record("sky", "Alex", -1, 1)).toMatchObject({ ok: false, reason: "bad_score" });
    expect(await s.record("sky", "Alex", 1.5, 1)).toMatchObject({ ok: false, reason: "bad_score" });
    expect(await s.record("sky", "Alex", MAX_SCORE + 1, 1)).toMatchObject({ ok: false, reason: "bad_score" });
    expect(await s.record("sky", "Alex", "100", 1)).toMatchObject({ ok: false, reason: "bad_score" });
    expect(await s.record("sky", "", 100, 1)).toMatchObject({ ok: false, reason: "bad_player" });
    expect(await s.record("other", "Alex", 100, 1)).toMatchObject({ ok: false, reason: "bad_game" });
    expect(s.board("other")).toEqual([]);
  });

  it("the board is best first, then by name", async () => {
    const s = new ArcadeScores(null);
    await s.record("sky", "Sam", 300, 2);
    await s.record("sky", "Alex", 300, 3);
    await s.record("sky", "Bo", 900, 5);
    expect(s.board("sky").map((r) => r.name)).toEqual(["Bo", "Alex", "Sam"]);
  });

  it("scores survive a reload from the file, which is private to the wall's user", async () => {
    const file = arcadeFileFor(path.join(dir, "settings.json")) as string;
    const a = new ArcadeScores(file);
    await a.load();
    await a.record("sky", "Alex", 1234, 5);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const b = new ArcadeScores(file);
    await b.load();
    expect(b.board("sky")).toEqual([{ name: "Alex", best: 1234, wave: 5, played: 1 }]);
    expect(JSON.parse(await readFile(file, "utf8")).games.sky.Alex.best).toBe(1234);
  });

  it("a score that could not be written is taken back", async () => {
    // A folder that does not exist: the write fails for every user, root included.
    const s = new ArcadeScores(path.join(dir, "no-such-folder", "arcade-scores.json"));
    expect(await s.record("sky", "Alex", 100, 1)).toMatchObject({ ok: false, reason: "not_saved" });
    expect(s.board("sky")).toEqual([]);
  });

  it("an unreadable file means no scores, and bad entries are dropped one by one", async () => {
    const { writeFile } = await import("node:fs/promises");
    const file = path.join(dir, "bad.json");
    await writeFile(file, JSON.stringify({ games: { sky: { Alex: { best: 10, wave: 1, played: 1 }, Guest: { best: 99, wave: 1, played: 1 }, Bo: { best: -3, wave: 1, played: 1 } }, nope: { X: { best: 1, wave: 1, played: 1 } } } }));
    const s = new ArcadeScores(file);
    await s.load();
    expect(s.board("sky").map((r) => r.name)).toEqual(["Alex"]);
    await writeFile(file, "{not json");
    await s.load();
    expect(s.board("sky")).toEqual([]);
  });
});

describe("the wall's routes", () => {
  let port: number;
  let server: http.Server;
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "mantel-arcade-srv-"));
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

  it("a score from another site is refused", async () => {
    const r = await call("/api/arcade/score", "POST", JSON.stringify({ game: "sky", player: "Alex", score: 10, wave: 1 }), { "Content-Type": "application/json", Origin: "http://evil.example" });
    expect(r.status).toBe(403);
    expect(JSON.parse((await call("/api/arcade?game=sky")).body).board).toEqual([]);
  });
  it("a score is kept and comes back on the board", async () => {
    const r = await call("/api/arcade/score", "POST", JSON.stringify({ game: "sky", player: "Alex", score: 750, wave: 4 }), own());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({ ok: true, kept: true, newBest: true, board: [{ name: "Alex", best: 750, wave: 4, played: 1 }] });
    expect(JSON.parse((await call("/api/arcade?game=sky")).body)).toEqual({ ok: true, board: [{ name: "Alex", best: 750, wave: 4, played: 1 }] });
  });
  it("the page's module is served", async () => {
    const r = await call("/sky-game.mjs");
    expect(r.status).toBe(200);
    expect(r.body).toContain("export function newGame");
  });
});

describe("the cards over the game", () => {
  const people = [{ label: "Person One", color: "#2f7d4f" }, { label: "<b>Two</b>", color: "#8a2f6b" }];
  it("before a game: the people and Guest, Play off until one is picked, names escaped", () => {
    const html = R.renderSkyCard(people, { phase: "pick", player: null, board: null }) as string;
    expect(html).toContain('data-sky-player="Person One"');
    expect(html).toContain('data-sky-player="Guest"');
    expect(html).not.toContain("<b>Two</b>");
    expect(html).toMatch(/data-sky-act="play" disabled/);
    expect(R.renderSkyCard(people, { phase: "pick", player: "Guest", board: null })).not.toMatch(/data-sky-act="play" disabled/);
  });
  it("during a game: nothing, or Paused", () => {
    expect(R.renderSkyCard(people, { phase: "play", player: "Guest", paused: false })).toBe("");
    expect(R.renderSkyCard(people, { phase: "play", player: "Guest", paused: true })).toContain('data-sky-act="resume"');
  });
  it("after a game: the score, a new best, and the board with names escaped", () => {
    const html = R.renderSkyCard(people, { phase: "over", player: "Person One", result: { score: 12345, wave: 6, newBest: true, kept: true }, board: [{ name: "<i>x</i>", best: 9, wave: 1, played: 1 }, { name: "Person One", best: 12345, wave: 6, played: 2 }] }) as string;
    expect(html).toContain("12,345");
    expect(html).toContain("A new best for Person One!");
    expect(html).toContain("&lt;i&gt;x&lt;/i&gt;");
    expect(html).toContain('data-sky-act="again"');
    expect(R.renderSkyCard(people, { phase: "over", player: "Guest", result: { score: 5, wave: 1, newBest: false, kept: false }, board: [] })).toContain("Guest games aren't kept.");
  });
});
