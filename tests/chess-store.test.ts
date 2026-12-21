/**
 * The wall's chess, saving on the Pi (David, 2026-12-20): src/chess-store.ts and the server's /api/chess routes.
 * Properties: a game saved with the page's own fields comes back exactly (moves, redo list, ending, position) after
 * the store is read again from its file, as after a restart; saving the same game again replaces it and keeps when it
 * began; rename and delete change only that game and reach the file; a write that fails is taken back, so the page is
 * never told something the file does not hold; anything outside the allowed shapes is refused, not trimmed; the
 * limits hold (100 games, 24 guests); a bad file or a bad entry costs only itself; the file is mode 600; the routes
 * answer only same-origin JSON posts, with 404 and 422 for what does not exist or is not allowed.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ChessGame, parseUci, savedFields } from "../public/chess/game.mjs";
import { ChessStore, MAX_GAMES, MAX_GUESTS, chessFileFor, cleanGame } from "../src/chess-store.js";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";

let n = 0;
function record(line = "e2e4 e7e5 g1f3", extra: Record<string, unknown> = {}) {
  const g = new ChessGame();
  for (const u of line.split(" ").filter(Boolean)) g.play(parseUci(u)!);
  const id = "g_" + (n++).toString(16).padStart(12, "0");
  return {
    id, name: "Person One vs Guest, Dec 20", type: "two", level: null,
    white: { kind: "person", name: "Person One" }, black: { kind: "guest", name: "Guest" },
    createdAt: "2026-12-20T18:00:00.000Z", ...savedFields(g), ...extra,
  };
}

let dir = "";
let file = "";
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "mantel-chess-"));
  file = path.join(dir, "chess.json");
});

describe("ChessStore", () => {
  it("a saved game comes back exactly after the store reads its file again (a restart)", async () => {
    const g = new ChessGame();
    for (const u of ["e2e4", "c7c5", "g1f3", "d7d6"]) g.play(parseUci(u)!);
    g.undo();
    const rec = { ...record(""), ...savedFields(g) };
    const a = new ChessStore(file);
    await a.load();
    expect((await a.save(rec)).ok).toBe(true);
    const b = new ChessStore(file);
    await b.load();
    const back = b.game(rec.id)!;
    expect(back.moves).toEqual(["e2e4", "c7c5", "g1f3"]);
    expect(back.redo).toEqual(["d7d6"]);
    const again = ChessGame.fromJSON(back);
    expect(again.fen()).toBe(g.fen());
    expect(again.redo()!.san).toBe("d6");
    expect(back.createdAt).toBe("2026-12-20T18:00:00.000Z");
    expect(b.overview().games[0]).toMatchObject({ id: rec.id, plies: 3, status: "playing", result: "*" });
    expect("moves" in b.overview().games[0]!).toBe(false);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("saving again replaces the game, keeps when it began, and puts it first", async () => {
    let t = 0;
    const s = new ChessStore(file, () => new Date(Date.UTC(2026, 11, 20, 12, t++)));
    await s.load();
    const one = record("e2e4");
    const two = record("d2d4");
    await s.save(one);
    await s.save(two);
    expect(s.overview().games.map((g) => g.id)).toEqual([two.id, one.id]);
    const later = { ...record("e2e4 e7e5"), id: one.id, createdAt: "2030-01-01T00:00:00.000Z" };
    await s.save(later);
    expect(s.overview().games.map((g) => g.id)).toEqual([one.id, two.id]);
    expect(s.game(one.id)!.moves).toEqual(["e2e4", "e7e5"]);
    expect(s.game(one.id)!.createdAt).toBe("2026-12-20T18:00:00.000Z");
    expect(s.overview().games).toHaveLength(2);
  });

  it("rename and delete change only that game, and reach the file", async () => {
    const s = new ChessStore(file);
    await s.load();
    const a = record("e2e4"), b = record("d2d4");
    await s.save(a);
    await s.save(b);
    expect(await s.rename(a.id, "  Sunday   game ")).toEqual({ ok: true });
    expect(await s.remove(b.id)).toEqual({ ok: true });
    expect(await s.remove(b.id)).toEqual({ ok: false, reason: "not_found" });
    expect(await s.rename("g_ffffffffffff", "x")).toEqual({ ok: false, reason: "not_found" });
    expect(await s.rename(a.id, "")).toEqual({ ok: false, reason: "invalid" });
    const r = new ChessStore(file);
    await r.load();
    expect(r.overview().games.map((g) => [g.id, g.name])).toEqual([[a.id, "Sunday game"]]);
    expect(r.game(b.id)).toBeNull();
  });

  it("a write that fails is taken back, for every kind of change", async () => {
    const s = new ChessStore(file);
    await s.load();
    const a = record("e2e4");
    await s.save(a);
    const before = JSON.stringify(s.overview());
    // The file's place is taken by a folder with something in it: the final rename fails, even for root.
    await rm(file);
    await mkdir(file);
    await writeFile(path.join(file, "x"), "");
    expect(await s.save(record("d2d4"))).toEqual({ ok: false, reason: "not_saved" });
    expect(await s.save({ ...a, name: "changed" })).toEqual({ ok: false, reason: "not_saved" });
    expect(await s.rename(a.id, "other")).toEqual({ ok: false, reason: "not_saved" });
    expect(await s.remove(a.id)).toEqual({ ok: false, reason: "not_saved" });
    expect(await s.setGuests([{ id: "u_00000001", name: "Sam", color: null }])).toEqual({ ok: false, reason: "not_saved" });
    expect(await s.setPrefs({ "Person One": "b" })).toEqual({ ok: false, reason: "not_saved" });
    expect(await s.setSettings({ sound: false }, undefined)).toEqual({ ok: false, reason: "not_saved" });
    expect(JSON.stringify(s.overview())).toBe(before);
    expect((await readdir(dir)).filter((f) => f.endsWith(".tmp"))).toEqual([]); // no temporary files left behind
  });

  it("refuses what is outside the allowed shapes instead of trimming it", () => {
    const ok = record();
    expect(cleanGame(ok)).not.toBeNull();
    const bad: Record<string, unknown>[] = [
      { id: "1" }, { id: "g_XYZ" }, { name: "" }, { name: "x".repeat(61) }, { type: "three" },
      { type: "computer", level: "medium" }, // a computer game with no computer player
      { type: "two", white: { kind: "computer", name: "Computer" } },
      { level: "grandmaster" }, { white: { kind: "alien", name: "Zed" } }, { white: { kind: "guest", name: "" } },
      { moves: ["e2e4", "<script>"] }, { moves: ["e2e4"] }, // a move list that no longer matches its SAN list
      { san: ["e4", "e5", "Nf3; rm"] }, { fen: "not a fen" }, { startFen: "x" },
      { captured: { w: ["k"], b: [] } }, { status: "won" }, { result: "2-0" }, { ending: { reason: "timeout" } },
      { ending: { reason: "resigned", loser: "x" } }, { halfMoves: -1 }, { fullMoves: 1.5 }, { castling: "KX" }, { enPassant: "e4" },
    ];
    for (const b of bad) expect(cleanGame({ ...ok, ...b }), JSON.stringify(b)).toBeNull();
    expect(cleanGame(null)).toBeNull();
    expect(cleanGame([ok])).toBeNull();
  });

  it("keeps at most 100 games and 24 guests", async () => {
    const s = new ChessStore(null);
    await s.load();
    for (let i = 0; i < MAX_GAMES; i++) expect((await s.save(record("e2e4"))).ok).toBe(true);
    expect(await s.save(record("e2e4"))).toEqual({ ok: false, reason: "full" });
    const first = s.overview().games[0]!;
    expect((await s.save({ ...record("d2d4"), id: first.id })).ok).toBe(true); // replacing still works when full
    const guests = Array.from({ length: MAX_GUESTS + 1 }, (_, i) => ({ id: "u_" + i.toString(16).padStart(8, "0"), name: "Guest " + i, color: null }));
    expect(await s.setGuests(guests)).toEqual({ ok: false, reason: "invalid" });
    expect(await s.setGuests(guests.slice(0, MAX_GUESTS))).toEqual({ ok: true });
    expect(await s.setGuests([guests[0], guests[0]])).toEqual({ ok: false, reason: "invalid" });
  });

  it("settings, the last setup and colour preferences are checked and kept", async () => {
    const s = new ChessStore(file);
    await s.load();
    expect(s.overview().settings).toMatchObject({ sound: true, defaultLevel: "medium", camera: "standard" });
    expect(await s.setSettings({ sound: "loud" }, undefined)).toEqual({ ok: false, reason: "invalid" });
    const last = { type: "computer", white: null, black: null, human: { kind: "person", name: "Person One" }, humanColor: "b", level: "hard" };
    expect(await s.setSettings({ sound: false, board: "rosewood" }, last)).toEqual({ ok: true });
    expect(await s.setSettings(undefined, { ...last, level: "x" })).toEqual({ ok: false, reason: "invalid" });
    expect(await s.setPrefs({ "Person One": "b", Guest: "w" })).toEqual({ ok: true });
    expect(await s.setPrefs({ "Person One": "red" })).toEqual({ ok: false, reason: "invalid" });
    const r = new ChessStore(file);
    await r.load();
    expect(r.overview()).toMatchObject({ settings: { sound: false, board: "rosewood", camera: "standard" }, last, prefs: { "Person One": "b", Guest: "w" } });
  });

  it("an unreadable file is an empty store, and a bad entry costs only itself", async () => {
    await writeFile(file, "{ not json");
    const s = new ChessStore(file);
    await s.load();
    expect(s.overview().games).toEqual([]);
    const good = { ...record("e2e4"), updatedAt: "2026-12-20T19:00:00.000Z" };
    await writeFile(file, JSON.stringify({ games: [good, { ...good, id: "bad" }, { ...good }], guests: "x", settings: { sound: 7 } }));
    await s.load();
    expect(s.overview().games.map((g) => g.id)).toEqual([good.id]);
    expect(s.overview().guests).toEqual([]);
    expect(s.overview().settings.sound).toBe(true);
  });

  it("lives beside the settings file, or in memory without one", () => {
    expect(chessFileFor("/etc/mantel/settings.json")).toBe("/etc/mantel/chess.json");
    expect(chessFileFor(null)).toBeNull();
  });
});

describe("the /api/chess routes", () => {
  let port: number;
  let server: http.Server;
  let sdir: string;
  beforeAll(async () => {
    sdir = await mkdtemp(path.join(tmpdir(), "mantel-chess-srv-"));
    await mkdir(path.join(sdir, "media"));
    const config = loadConfig({ SCREENSAVER_MEDIA_DIR: path.join(sdir, "media"), SCREENSAVER_PORT: "0" });
    const library = new MediaLibrary(path.join(sdir, "media"));
    await library.refresh();
    const chess = new ChessStore(path.join(sdir, "chess.json"));
    await chess.load();
    const u = undefined;
    server = createServer(config, library, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, chess);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.close();
    await rm(sdir, { recursive: true, force: true });
  });
  function call(p: string, method = "GET", body?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string; type: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString(), type: String(res.headers["content-type"] ?? "") }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  const own = () => ({ "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}`, Host: `127.0.0.1:${port}` });
  const post = (b: unknown, h = own()) => call("/api/chess", "POST", JSON.stringify(b), h);

  it("saves, lists, opens, renames and deletes a game", async () => {
    const rec = record("e2e4 e7e5");
    expect((await post({ op: "save", game: rec })).status).toBe(200);
    const all = JSON.parse((await call("/api/chess")).body);
    expect(all.ok).toBe(true);
    expect(all.games.map((g: { id: string }) => g.id)).toContain(rec.id);
    const one = JSON.parse((await call("/api/chess/game?id=" + rec.id)).body);
    expect(one.game.moves).toEqual(["e2e4", "e7e5"]);
    expect((await post({ op: "rename", id: rec.id, name: "Rematch" })).status).toBe(200);
    expect((await post({ op: "delete", id: rec.id })).status).toBe(200);
    expect((await call("/api/chess/game?id=" + rec.id)).status).toBe(404);
    expect((await post({ op: "delete", id: rec.id })).status).toBe(404);
  });

  it("answers only same-origin JSON posts, and refuses bad bodies", async () => {
    const rec = record();
    expect((await post({ op: "save", game: rec }, { ...own(), Origin: "http://evil.example" })).status).toBe(403);
    expect((await post({ op: "save", game: rec }, { ...own(), "Content-Type": "text/plain" })).status).toBe(403);
    expect((await call("/api/chess", "POST", "{", own())).status).toBe(400);
    expect((await post({ op: "nuke" })).status).toBe(422);
    expect((await post({ op: "save", game: { ...rec, moves: ["zz"] } })).status).toBe(422);
    expect((await call("/api/chess", "POST", JSON.stringify({ op: "save", pad: "x".repeat(100 * 1024) }), own())).status).toBe(413);
    expect((await call("/api/chess/game", "POST", "{}", own())).status).toBe(405);
  });

  it("serves the page, its modules and the vendored engine with the right types", async () => {
    const page = await call("/chess/");
    expect(page.status).toBe(200);
    expect(page.body).toContain('<canvas id="board"');
    expect((await call("/chess/main.mjs")).type).toMatch(/javascript/);
    const wasm = await call("/chess/vendor/stockfish-19-lite-single.wasm");
    expect(wasm.status).toBe(200);
    expect(wasm.type).toBe("application/wasm");
    expect((await call("/chess/vendor/three.module.js")).status).toBe(200);
    expect((await call("/chess/vendor/../../server.js")).status).toBe(404);
  });
});
