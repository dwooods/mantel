/**
 * Daily word (David, 2026-12-12/13): the marks, the day's word, one game per person per day, the answer kept from the
 * page until that person's game is over, the streaks, and the file that keeps them.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import { dayBefore, marksFor, MAX_GUESSES, MAX_PLAYERS, WordGame, wordOfDay } from "../src/word-game.js";
import { ANSWERS, BLOCKED, GUESSES } from "../src/word-lists.js";
// @ts-expect-error: the page's render module is plain JavaScript.
import * as R from "../public/panel-render.mjs";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "word-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A guess word that is not the answer for `date` (and is a real word). */
function wrong(date: string, n = 0): string {
  const a = wordOfDay(date);
  return ANSWERS.filter((w) => w !== a)[n] as string;
}

describe("marks", () => {
  it("marks right, near and no", () => {
    expect(marksFor("crane", "cater")).toEqual(["right", "near", "near", "no", "near"]);
  });
  it("marks a repeated letter only as often as the answer has it, right places first", () => {
    // answer has one L: the second L (right place) wins, the first is "no".
    expect(marksFor("llama", "hotel")).toEqual(["near", "no", "no", "no", "no"]);
    expect(marksFor("label", "hotel")).toEqual(["no", "no", "no", "right", "right"]);
    expect(marksFor("eerie", "there")).toEqual(["near", "no", "near", "no", "right"]);
  });
  it("all right for the answer itself", () => {
    expect(marksFor("model", "model")).toEqual(["right", "right", "right", "right", "right"]);
  });
});

describe("the day's word", () => {
  it("is an answer, the same every time for a date, and different the next day", () => {
    const w = wordOfDay("2026-12-13");
    expect(ANSWERS).toContain(w);
    expect(wordOfDay("2026-12-13")).toBe(w);
    expect(wordOfDay("2026-12-14")).not.toBe(w);
  });
  it("never repeats until every answer has been used", () => {
    const seen = new Set<string>();
    let d = "2026-01-01";
    for (let i = 0; i < ANSWERS.length; i++) {
      seen.add(wordOfDay(d));
      d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    }
    expect(seen.size).toBe(ANSWERS.length);
  });
  it("the lists: answers are five lower-case letters, all guessable, none blocked", () => {
    expect(ANSWERS.length).toBeGreaterThan(1500);
    for (const w of ANSWERS) {
      expect(w).toMatch(/^[a-z]{5}$/);
      expect(GUESSES.has(w)).toBe(true);
      expect(BLOCKED.has(w)).toBe(false);
    }
    for (const w of BLOCKED) expect(GUESSES.has(w)).toBe(false);
  });
});

describe("a game", () => {
  it("refuses a word not in the list, keeps the answer until the game is over, and allows one game a day", async () => {
    const day = "2026-12-13";
    const g = new WordGame(null, () => day);
    expect((await g.guess("Alex", "zzzzz")).ok).toBe(false);
    const first = await g.guess("Alex", wrong(day));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.view.answer).toBeNull();
    expect(first.view.guesses).toHaveLength(1);
    for (let i = 1; i < MAX_GUESSES; i++) await g.guess("Alex", wrong(day, i));
    const over = g.view("Alex");
    expect(over?.done).toBe(true);
    expect(over?.solved).toBe(false);
    expect(over?.answer).toBe(wordOfDay(day));
    const again = await g.guess("Alex", wordOfDay(day));
    expect(again).toMatchObject({ ok: false, reason: "over" });
    // Another person's game is their own.
    const other = await g.guess("Sam", wordOfDay(day));
    expect(other.ok && other.view.solved).toBe(true);
  });
  it("keeps a guess in capitals or with spaces, and refuses a bad name", async () => {
    const day = "2026-12-13";
    const g = new WordGame(null, () => day);
    expect((await g.guess("Alex", ` ${wordOfDay(day).toUpperCase()} `)).ok).toBe(true);
    expect((await g.guess("", "crane")).ok).toBe(false);
    expect((await g.guess("x".repeat(41), "crane")).ok).toBe(false);
    expect((await g.guess(42, "crane")).ok).toBe(false);
  });
  it("takes at most MAX_PLAYERS players a day", async () => {
    const day = "2026-12-13";
    const g = new WordGame(null, () => day);
    for (let i = 0; i < MAX_PLAYERS; i++) expect((await g.guess(`P${i}`, wrong(day))).ok).toBe(true);
    expect(await g.guess("One more", wrong(day))).toMatchObject({ ok: false, reason: "full" });
  });
});

describe("streaks", () => {
  async function solveOn(g: { setDay: (d: string) => void; game: WordGame }, d: string, who: string) {
    g.setDay(d);
    const r = await g.game.guess(who, wordOfDay(d));
    expect(r.ok).toBe(true);
  }
  function clock(start: string) {
    let day = start;
    return { game: new WordGame(null, () => day), setDay: (d: string) => { day = d; } };
  }

  it("counts days in a row, still counts until today is over, and a lost day ends it", async () => {
    const c = clock("2026-12-10");
    await solveOn(c, "2026-12-10", "Alex");
    await solveOn(c, "2026-12-11", "Alex");
    await solveOn(c, "2026-12-12", "Alex");
    c.setDay("2026-12-13");
    // Not played yet today: yesterday's run still shows.
    expect(c.game.board().players[0]).toMatchObject({ name: "Alex", streak: 3, best: 3, today: "none" });
    for (let i = 0; i < MAX_GUESSES; i++) await c.game.guess("Alex", wrong("2026-12-13", i));
    expect(c.game.board().players[0]).toMatchObject({ streak: 0, best: 3, today: "lost", tries: MAX_GUESSES });
  });
  it("a missed day breaks it; best remembers the longest run", async () => {
    const c = clock("2026-12-01");
    await solveOn(c, "2026-12-01", "Alex");
    await solveOn(c, "2026-12-02", "Alex");
    await solveOn(c, "2026-12-04", "Alex");
    c.setDay("2026-12-04");
    expect(c.game.board().players[0]).toMatchObject({ streak: 1, best: 2, today: "solved", tries: 1 });
  });
  it("the family streak counts days anyone solved; Guest never counts and has no row", async () => {
    const c = clock("2026-12-10");
    await solveOn(c, "2026-12-10", "Alex");
    await solveOn(c, "2026-12-11", "Sam");
    await solveOn(c, "2026-12-12", "Guest");
    c.setDay("2026-12-12");
    const b = c.game.board();
    expect(b.family).toBe(2);
    expect(b.players.map((p) => p.name)).toEqual(["Alex", "Sam"]);
    await solveOn(c, "2026-12-12", "Alex");
    expect(c.game.board().family).toBe(3);
  });
  it("dayBefore crosses months and years", () => {
    expect(dayBefore("2027-01-01")).toBe("2026-12-31");
    expect(dayBefore("2026-03-01")).toBe("2026-02-28");
  });
});

describe("the file", () => {
  it("keeps games across a restart, mode 600, and drops bad entries", async () => {
    const file = path.join(dir, "word-games.json");
    const day = "2026-12-13";
    const g = new WordGame(file, () => day);
    await g.guess("Alex", wrong(day));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const raw = JSON.parse(await readFile(file, "utf8"));
    raw.days[day]["Bad‮name"] = { g: ["NOTOK", "crane", 7] };
    raw.days["not-a-date"] = {};
    await writeFile(file, JSON.stringify(raw));
    const h = new WordGame(file, () => day);
    await h.load();
    expect(h.view("Alex")?.guesses).toHaveLength(1);
    expect(h.view("Badname")?.guesses.map((x) => x.word)).toEqual(["crane"]);
  });
  it("an unreadable file means no history", async () => {
    const file = path.join(dir, "broken.json");
    await writeFile(file, "{not json");
    const g = new WordGame(file, () => "2026-12-13");
    await g.load();
    expect(g.board().players).toEqual([]);
  });
  it("a guess that cannot be written is taken back and refused", async () => {
    const ro = await mkdtemp(path.join(tmpdir(), "word-ro-"));
    const file = path.join(ro, "word-games.json");
    await chmod(ro, 0o500);
    try {
      const g = new WordGame(file, () => "2026-12-13");
      const r = await g.guess("Alex", wrong("2026-12-13"));
      // Root can write anywhere; the check only means something when the write really failed.
      if (process.getuid && process.getuid() === 0) return;
      expect(r).toMatchObject({ ok: false, reason: "not_saved" });
      expect(g.view("Alex")?.guesses).toHaveLength(0);
    } finally {
      await chmod(ro, 0o700);
      await rm(ro, { recursive: true, force: true });
    }
  });
});

describe("the wall's routes", () => {
  let port: number;
  let server: http.Server;
  const day = "2026-12-13";
  beforeAll(async () => {
    const config = loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" });
    const library = new MediaLibrary(dir);
    await library.refresh();
    const words = new WordGame(null, () => day);
    server = createServer(config, library, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, words);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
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

  it("a guess from another site is refused", async () => {
    const r = await call("/api/word/guess", "POST", JSON.stringify({ player: "Alex", word: wrong(day) }), { "Content-Type": "application/json", Origin: "http://evil.example" });
    expect(r.status).toBe(403);
  });
  it("a guess comes back with marks and never the answer before the game is over", async () => {
    const r = await call("/api/word/guess", "POST", JSON.stringify({ player: "Alex", word: wrong(day) }), own());
    expect(r.status).toBe(200);
    const body = JSON.parse(r.body);
    expect(body.ok).toBe(true);
    expect(body.view.guesses[0].marks).toHaveLength(5);
    expect(r.body).not.toContain(`"${wordOfDay(day)}"`);
    const read = await call(`/api/word?player=Alex`);
    expect(read.body).not.toContain(`"${wordOfDay(day)}"`);
    expect(JSON.parse(read.body).board.players[0].name).toBe("Alex");
  });
  it("the answer comes back once the game is solved", async () => {
    const r = await call("/api/word/guess", "POST", JSON.stringify({ player: "Sam", word: wordOfDay(day) }), own());
    expect(JSON.parse(r.body).view).toMatchObject({ solved: true, done: true, answer: wordOfDay(day) });
  });
});

describe("the screen", () => {
  it("escapes names, shows the typed letters, and marks the pad with each letter's best mark", () => {
    const people = [{ label: "<b>Al</b>", color: "#2f5d8a" }];
    const game = { date: "2026-12-13", player: "<b>Al</b>", guesses: [{ word: "crane", marks: ["no", "near", "right", "no", "no"] }, { word: "rated", marks: ["right", "right", "no", "no", "no"] }], done: false, solved: false, answer: null };
    const html = R.renderWord(people, { player: "<b>Al</b>", game, typing: "ab", board: { date: "2026-12-13", family: 2, players: [{ name: "<i>x</i>", streak: 2, best: 5, today: "playing", tries: 2 }] } });
    expect(html).not.toContain("<b>Al</b>");
    expect(html).not.toContain("<i>x</i>");
    expect(html).toContain('data-word-key="r"');
    expect(html).toMatch(/class="word-key mark-right" data-word-key="r"/);
    expect(html).toMatch(/class="word-key mark-no" data-word-key="c"/);
    expect(html).toContain("4 tries left.");
    expect(html).toContain("Family streak");
    expect(R.padMarks(game.guesses)).toMatchObject({ r: "right", a: "right", n: "no", c: "no", e: "no" });
  });
  it("with no player chosen the pad is off and the note asks who is playing", () => {
    const html = R.renderWord([], {});
    expect(html).toContain("Who&#39;s playing?");
    expect(html).toMatch(/data-word-key="q" disabled/);
    expect(html).toContain('data-word-player="Guest"');
  });
  it("a lost game says the word", () => {
    expect(R.wordNote({ guesses: Array(6).fill({}), done: true, solved: false, answer: "crane" }, null)).toBe("Out of tries. The word was CRANE.");
  });
  it("the Apps screen has the Daily word tile, before Trivia and Timer", () => {
    const html = R.renderAppsHome({ youtube: [], web: [] });
    expect(html.indexOf('data-apps-open="word"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-apps-open="word"')).toBeLessThan(html.indexOf('data-apps-open="trivia"'));
    expect(html.indexOf('data-apps-open="trivia"')).toBeLessThan(html.indexOf('data-timers="open"'));
  });
});
