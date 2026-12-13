/**
 * Family trivia's rules (worker/trivia.ts), the phone page's words (worker/trivia-page.ts gameBody), the Pi's reading
 * of the Worker's answer (src/trivia.ts) and the wall's screen (renderTrivia). Pure code, in Node; the room and the
 * routes run in workerd in trivia-worker.test.ts.
 *
 * What matters: the right answer never shows while its question is open; an answer counts once, only for the question
 * it names and only in time; the game moves on by time or once everyone has answered; points fall from 100 to 50;
 * winners are counted once; family and question text is escaped everywhere.
 */
import { describe, expect, it } from "vitest";
import { advance, answer, join, newGame, pickQuestions, pointsFor, QUESTION_MS, REVEAL_MS, LOBBY_MS, DONE_KEEP_MS, start, triviaView, type Game } from "../worker/trivia";
import type { BankQuestion } from "../worker/trivia-bank";
import { gameBody } from "../worker/trivia-words";
import { readGame, WallTrivia } from "../src/trivia";
import * as R from "../public/panel-render.mjs";

const bank = (n: number, c = "science"): BankQuestion[] =>
  Array.from({ length: n }, (_, i) => ({ id: `q${String(i).padStart(3, "0")}`, c, q: `Question ${i}?`, r: `Right ${i}`, w: [`Wrong ${i}a`, `Wrong ${i}b`, `Wrong ${i}c`] as [string, string, string] }));
const T0 = 1_800_000_000_000;

function game(n = 3, players = ["Mom", "Gran"]): Game {
  const g = newGame("science", 10, new Set(), T0, bank(n))!;
  for (const p of players) expect(join(g, p)).toBe("ok");
  return g;
}

describe("picking questions", () => {
  it("asks questions not seen lately first, and each answer list holds the right answer once at k", () => {
    const b = [...bank(6), ...bank(4, "history").map((q) => ({ ...q, id: `h${q.id}` }))];
    const seen = new Set(["q000", "q001", "q002", "q003"]);
    for (let round = 0; round < 20; round++) {
      const qs = pickQuestions("science", 4, seen, b);
      expect(qs).toHaveLength(4);
      // The two unseen science questions come first.
      expect(new Set(qs.slice(0, 2).map((q) => q.id))).toEqual(new Set(["q004", "q005"]));
      for (const q of qs) {
        expect(q.cat).toBe("science");
        expect(q.a).toHaveLength(4);
        const src = b.find((x) => x.id === q.id)!;
        expect(q.a[q.k]).toBe(src.r);
        expect(new Set(q.a)).toEqual(new Set([src.r, ...src.w]));
      }
    }
    expect(pickQuestions("mix", 20, new Set(), b)).toHaveLength(10);
  });

  it("the right answer moves around (not always first)", () => {
    const places = new Set<number>();
    for (let i = 0; i < 40; i++) places.add(pickQuestions("science", 1, new Set(), bank(1))[0]!.k);
    expect(places.size).toBeGreaterThan(2);
  });

  it("refuses a category or length the wall does not offer", () => {
    expect(newGame("politics", 10, new Set(), T0, bank(3))).toBeNull();
    expect(newGame("science", 15, new Set(), T0, bank(3))).toBeNull();
    expect(newGame("science", "10", new Set(), T0, bank(3))).toBeNull();
    expect(newGame("geography", 10, new Set(), T0, bank(3))).toBeNull();
    expect(newGame("mix", 20, new Set(), T0, bank(3))?.qs).toHaveLength(3);
  });
});

describe("playing", () => {
  it("cannot start with nobody, and a lobby nobody starts goes after LOBBY_MS", () => {
    const g = newGame("science", 10, new Set(), T0, bank(3))!;
    expect(start(g, T0)).toBe("no_players");
    expect(advance(g, T0 + LOBBY_MS - 1)).toBe(g);
    expect(advance(g, T0 + LOBBY_MS)).toBeNull();
  });

  it("an answer counts once, only for the question it names, only in time", () => {
    const g = game();
    expect(answer(g, "Mom", 0, 1, T0)).toBe("not_now"); // still the lobby
    expect(start(g, T0)).toBe("ok");
    expect(answer(g, "Mom", 1, 1, T0 + 1000)).toBe("not_now"); // the next question's number
    expect(answer(g, "Mom", 0, 4, T0 + 1000)).toBe("bad_input");
    expect(answer(g, "Mom", 0, 1, T0 + 1000)).toBe("ok");
    expect(answer(g, "Mom", 0, 2, T0 + 1500)).toBe("already");
    expect(g.answers.Mom).toEqual({ k: 1, at: T0 + 1000 });
    expect(answer(g, "Gran", 0, 1, T0 + QUESTION_MS)).toBe("not_now"); // the bell has gone
  });

  it("a late phone joins by answering", () => {
    const g = game(3, ["Mom"]);
    start(g, T0);
    expect(answer(g, "Alex", 0, 0, T0 + 100)).toBe("ok");
    expect(g.players).toEqual(["Mom", "Alex"]);
    expect(g.scores.Alex).toBe(0);
  });

  it("moves on by time: question, reveal, next question, and the end with its winner counted once", () => {
    const g = game(2);
    start(g, T0);
    const right = g.qs[0]!.k;
    answer(g, "Mom", 0, right, T0); // at once: 100
    answer(g, "Gran", 0, (right + 1) % 4, T0 + 5000);
    // Everyone answered: revealed at once, not at the bell.
    advance(g, T0 + 5000);
    expect(g.phase).toBe("reveal");
    expect(g.scores).toEqual({ Mom: 100, Gran: 0 });
    expect(g.gained).toEqual({ Mom: 100, Gran: 0 });
    advance(g, T0 + 5000 + REVEAL_MS);
    expect(g.phase).toBe("question");
    expect(g.i).toBe(1);
    expect(g.answers).toEqual({});
    let finished = 0;
    // Nobody answers the last one: it ends at its bell, and a long gap still ends the game once.
    advance(g, T0 + 10 * 60_000, () => finished++);
    expect(g.phase).toBe("done");
    expect(finished).toBe(1);
    expect(g.winners).toEqual(["Mom"]);
    advance(g, T0 + 10 * 60_000 + 1, () => finished++);
    expect(finished).toBe(1);
    expect(advance(g, T0 + 5000 + REVEAL_MS + QUESTION_MS + REVEAL_MS + DONE_KEEP_MS)).toBeNull();
  });

  it("points fall from 100 at once to 50 at the bell; a tie names both; nobody scoring names nobody", () => {
    expect(pointsFor(0)).toBe(100);
    expect(pointsFor(QUESTION_MS / 2)).toBe(75);
    expect(pointsFor(QUESTION_MS)).toBe(50);
    expect(pointsFor(QUESTION_MS * 3)).toBe(50);
    const g = game(1);
    start(g, T0);
    const k = g.qs[0]!.k;
    answer(g, "Mom", 0, k, T0 + 2000);
    answer(g, "Gran", 0, k, T0 + 2000);
    advance(g, T0 + 2000 + REVEAL_MS);
    expect(g.phase).toBe("done");
    expect(g.winners).toEqual(["Mom", "Gran"]);
    const h = game(1);
    start(h, T0);
    advance(h, T0 + QUESTION_MS + REVEAL_MS);
    expect(h.winners).toEqual([]);
  });

  it("the view never holds the right answer, or anyone's pick, while the question is open", () => {
    const g = game(2);
    start(g, T0);
    answer(g, "Mom", 0, g.qs[0]!.k, T0 + 100);
    const open = triviaView(g, T0 + 200);
    expect(open.right).toBeNull();
    expect(open.players.find((p) => p.name === "Mom")).toMatchObject({ answered: true, picked: null });
    expect(JSON.stringify(open)).not.toContain('"k"');
    expect(open.leftMs).toBe(QUESTION_MS - 200);
    advance(g, T0 + QUESTION_MS);
    const shown = triviaView(g, T0 + QUESTION_MS);
    expect(shown.right).toBe(g.qs[0]!.k);
    expect(shown.players[0]).toMatchObject({ name: "Mom", picked: g.qs[0]!.k });
  });
});

describe("the phone page", () => {
  const view = (over: Partial<ReturnType<typeof triviaView>>) => ({ id: "x", phase: "question" as const, cat: "science", number: 2, of: 10, question: "Is <b>this</b> it?", answers: ["<i>a</i>", "b", "c", "d"], right: null, leftMs: 14_200, players: [{ name: "Mom", score: 0, answered: false, picked: null, gained: 0 }], winners: [], ...over });

  it("an open question waiting for this phone reloads only after its bell, so a reload never lands under a thumb", () => {
    const { body, refresh } = gameBody(view({}), "Mom", null);
    expect(refresh).toBe(16);
    expect(body).toContain(`name="q" value="1"`);
    expect(body).toContain("Is &lt;b&gt;this&lt;/b&gt; it?");
    expect(body).toContain("&lt;i&gt;a&lt;/i&gt;");
    expect(body).not.toContain("<b>this</b>");
    expect((body.match(/action="\/app\/trivia\/answer"/g) ?? []).length).toBe(4);
  });

  it("once answered it shows the pick, no buttons, and follows every 2 s", () => {
    const { body, refresh } = gameBody(view({}), "Mom", 2);
    expect(refresh).toBe(2);
    expect(body).toContain("Locked in: C. c");
    expect(body).not.toContain("/app/trivia/answer");
  });

  it("a reveal says right or not and shows the answer; the end names the winner, escaped", () => {
    const r = gameBody(view({ phase: "reveal", right: 1, players: [{ name: "Mom", score: 90, answered: true, picked: 1, gained: 90 }] }), "Mom", null);
    expect(r.body).toContain("Right! +90");
    expect(r.body).toContain("Answer: B. b");
    const d = gameBody(view({ phase: "done", winners: ["<Kid>"], players: [{ name: "<Kid>", score: 300, answered: false, picked: null, gained: 0 }] }), "Mom", null);
    expect(d.body).toContain("&lt;Kid&gt; wins!");
    expect(d.body).not.toContain("<Kid>");
    expect(gameBody(null, "Mom", null).refresh).toBe(10);
  });
});

describe("the Pi's copy of the game", () => {
  const raw = { id: "6f1c1f8e-3f43-4b7e-9a51-1f0f5d7f2a10", phase: "question", cat: "science", number: 1, of: 10, question: "Q‮?", answers: ["a", "b", "c", "d"], right: null, leftMs: 5000, players: [{ name: "Mom", score: 0, answered: true, picked: null, gained: 0 }], winners: [] };

  it("is rebuilt field by field, cleaned, with the end time on the wall's clock", () => {
    const g = readGame(raw, 1000)!;
    expect(g.question).toBe("Q ?");
    expect(g.endsAt).toBe(6000);
    expect(g.players).toEqual([{ name: "Mom", score: 0, answered: true, picked: null, gained: 0 }]);
  });

  it("refuses a game that shows the right answer while its question is open, or a bad field", () => {
    expect(readGame({ ...raw, right: 2 }, 0)).toBeNull();
    expect(readGame({ ...raw, cat: "politics" }, 0)).toBeNull();
    expect(readGame({ ...raw, answers: ["a", "b"] }, 0)).toBeNull();
    expect(readGame({ ...raw, id: "../x" }, 0)).toBeNull();
    expect(readGame({ ...raw, phase: "reveal", right: 2 }, 0)?.right).toBe(2);
  });

  it("passes on a credit line the Worker sends only when it is short, plain text", async () => {
    const credits = ["Extra set, CC BY-SA 4.0", "x".repeat(101), "Hidden\u202Eline", 42];
    const seen: unknown[] = [];
    for (const credit of credits) {
      const fetchFn = (async () => new Response(JSON.stringify({ status: "ok", trivia: { game: raw, wins: [], credit } }))) as unknown as typeof fetch;
      const t = new WallTrivia({ baseUrl: "https://worker.example.com", clientId: "id", clientSecret: "secret", fetchFn, now: () => 10_000 });
      seen.push((await t.current()).credit);
    }
    expect(seen).toEqual(["Extra set, CC BY-SA 4.0", undefined, undefined, undefined]);
  });

  it("reads at most once a second however often the screen asks, and sends only the buttons it knows", async () => {
    const calls: { url: string; body?: string }[] = [];
    let now = 10_000;
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: init.body as string | undefined });
      await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ status: "ok", trivia: { game: raw, wins: [{ name: "Mom", wins: 2 }] } }));
    }) as unknown as typeof fetch;
    const t = new WallTrivia({ baseUrl: "https://worker.example.com", clientId: "id", clientSecret: "secret", fetchFn, now: () => now });
    await Promise.all([t.current(), t.current(), t.current()]);
    await t.current();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://worker.example.com/app/room?parts=trivia");
    now += 1000;
    const r = await t.current();
    expect(calls).toHaveLength(2);
    expect(r.wins).toEqual([{ name: "Mom", wins: 2 }]);
    expect((await t.act({ action: "new", cat: "politics", count: 10 })).reason).toBe("bad_input");
    expect((await t.act({ action: "answer" })).reason).toBe("bad_input");
    expect(calls).toHaveLength(2);
    await t.act({ action: "new", cat: "music", count: 20, extra: "x" });
    expect(JSON.parse(calls[2]!.body!)).toEqual({ action: "new", cat: "music", count: 20 });
  });
});

describe("the wall's screen", () => {
  const read = (game: unknown) => ({ state: "ok", game, wins: [{ name: "<Gran>", wins: 3 }] });
  const g = { id: "x", phase: "question", cat: "music", number: 3, of: 10, question: "<script>x</script>", answers: ["<b>a</b>", "b", "c", "d"], right: null, endsAt: 20_500, players: [{ name: "<Mom>", score: 180, answered: true, picked: null, gained: 0 }], winners: [] };

  it("a question: the clock, four lettered answers, who has answered; everything escaped", () => {
    const html = R.renderTrivia({ read: read(g), qr: null, cat: "mix", count: 10, busy: false, note: null, confirmEnd: false, setup: false }, 10_000);
    expect(html).toContain(`aria-label="11 seconds left"`);
    expect((html.match(/class="tv-letter"/g) ?? []).length).toBe(4);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;Mom&gt;");
    expect(html).not.toMatch(/<script>|<Mom>|<b>a<\/b>/);
    expect(html).toContain("1 of 1 answered");
    expect(html).not.toContain("tv-right");
  });

  it("the reveal marks the right answer and who picked what", () => {
    const html = R.renderTrivia({ read: read({ ...g, phase: "reveal", right: 2, players: [{ name: "Mom", score: 280, answered: true, picked: 2, gained: 100 }] }), cat: "mix", count: 10 }, 0);
    expect(html).toMatch(/tv-a2 tv-right"><b class="tv-letter">C<\/b><span class="tv-ans-text">c<\/span><span class="tv-picked">Mom</);
    expect(html).toContain("+100");
  });

  it("setup offers the ten categories and 10 or 20, with the source's credit and the wins board", () => {
    const html = R.renderTrivia({ read: read(null), cat: "history", count: 20 }, 0);
    expect((html.match(/data-trivia-cat=/g) ?? []).length).toBe(10);
    expect(html).toContain(`data-trivia-cat="history" aria-pressed="true"`);
    expect(html).toContain(`data-trivia-count="20" aria-pressed="true"`);
    expect(html).toContain("CC BY-SA 4.0");
    expect(html).toContain("&lt;Gran&gt;");
  });

  it("End Game asks first; Start is off until someone joins", () => {
    const lobby = { ...g, phase: "lobby", number: 0, question: null, answers: [], players: [] };
    const html = R.renderTrivia({ read: read(lobby), qr: "<svg></svg>", cat: "mix", count: 10, confirmEnd: false }, 0);
    expect(html).toMatch(/data-trivia-act="start" disabled/);
    expect(html).toContain(`data-trivia-act="end"`);
    expect(html).not.toContain("end-yes");
    expect(R.renderTrivia({ read: read(lobby), cat: "mix", count: 10, confirmEnd: true }, 0)).toContain(`data-trivia-act="end-yes"`);
  });
});
