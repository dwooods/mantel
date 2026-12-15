/**
 * Jokes and quotes on the history card (David, 2026-12-14): the Worker's filter and pull (against a fake API Ninjas),
 * the Pi's cache of the Worker's answer, and the page's turn-taking and markup. Nothing real is read.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { familySafe } from "../worker/history-lines";
import { cleanJoke, cleanQuote, dateKey, JOKE_CALLS, JOKES_URL, pullSmiles, QUOTE_CALLS, QUOTES_URL, readSmileDay, SMILE_VERSION } from "../worker/smiles-lines";
import { ASK_MS, forSettings, RETRY_MS, WallSmiles } from "../src/smiles-live";
// @ts-expect-error -- plain JS module
import * as R from "../public/panel-render.mjs";

const KEY = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

/** A fake API Ninjas: jokes and quotes in turn from lists, with a delay, recording each URL and key header. */
function fakeNinjas(opts: { jokes?: string[]; quotes?: { quote: string; author: string }[]; status?: number } = {}) {
  const seen: { url: string; key: string | null; redirect: string | undefined }[] = [];
  const jokes = [...(opts.jokes ?? [])];
  const quotes = [...(opts.quotes ?? [])];
  const fetchFn = async (url: string, init?: RequestInit) => {
    seen.push({ url, key: new Headers(init?.headers).get("X-Api-Key"), redirect: init?.redirect });
    await new Promise((r) => setTimeout(r, 2));
    if (opts.status) return new Response("{}", { status: opts.status });
    if (url.startsWith(JOKES_URL)) {
      const j = jokes.shift();
      return j === undefined ? new Response("{}", { status: 500 }) : Response.json([{ joke: j }]);
    }
    const q = quotes.shift();
    return q === undefined ? new Response("{}", { status: 500 }) : Response.json([{ ...q, work: "", categories: ["humor"] }]);
  };
  return { seen, fetchFn };
}

describe("the Worker's jokes and quotes", () => {
  it("pulls quotes only, keeps the family-safe ones and drops repeats (fails if jokes were still pulled, or the filter or dedupe were skipped)", async () => {
    const f = fakeNinjas({
      jokes: ["A joke that should never be asked for."],
      quotes: [
        { quote: "The best way to predict the future is to invent it.", author: "Alan Kay" },
        { quote: "Everyone dies alone in the end, my friend.", author: "Someone" },
        { quote: "Simplicity is the ultimate sophistication, they say.", author: "" },
        { quote: "The best way to predict the future is to invent it.", author: "Alan Kay" },
      ],
    });
    const r = await pullSmiles("2026-12-14", KEY, f.fetchFn, 5);
    expect(r.outcome).toBe("ok");
    expect(r.day).toEqual({
      date: "2026-12-14",
      jokes: [],
      quotes: [{ q: "The best way to predict the future is to invent it.", a: "Alan Kay" }, { q: "Simplicity is the ultimate sophistication, they say.", a: "" }],
      at: 5,
      v: SMILE_VERSION,
    });
    expect(JOKE_CALLS).toBe(0);
    expect(f.seen.some((x) => x.url.startsWith(JOKES_URL))).toBe(false);
  });

  it("spends exactly JOKE_CALLS + QUOTE_CALLS calls, only to API Ninjas, with the key in the header and no redirects (fails if a pull cost more of the monthly quota or the key went anywhere else)", async () => {
    const f = fakeNinjas({ jokes: Array(10).fill("A perfectly harmless joke about cheese."), quotes: Array(10).fill({ quote: "A perfectly harmless quote about cheese.", author: "A" }) });
    await pullSmiles("2026-12-14", KEY, f.fetchFn, 0);
    expect(f.seen).toHaveLength(JOKE_CALLS + QUOTE_CALLS);
    expect(f.seen.every((s) => s.url.startsWith("https://api.api-ninjas.com/") && s.key === KEY && s.redirect === "manual")).toBe(true);
    expect(f.seen.filter((s) => s.url === QUOTES_URL)).toHaveLength(QUOTE_CALLS);
    expect(QUOTES_URL).toContain("exclude_categories=death,faith,love,relationships,fear");
  });

  it("stops at once when the key is refused (fails if a wrong or rotated key kept spending calls)", async () => {
    const f = fakeNinjas({ status: 401 });
    const r = await pullSmiles("2026-12-14", KEY, f.fetchFn, 0);
    expect(r).toEqual({ day: null, outcome: "denied" });
    expect(f.seen).toHaveLength(1);
  });

  it("answers no day when nothing passed (fails if an empty day were kept over a good one)", async () => {
    const f = fakeNinjas({});
    expect((await pullSmiles("2026-12-14", KEY, f.fetchFn, 0)).day).toBeNull();
  });

  it("filters jokes and quote authors, and re-filters a kept day on read (fails if a kept bad line or a bad author showed)", () => {
    expect(cleanJoke("Why do cows wear bells? Their horns don't work.")).not.toBeNull();
    expect(cleanJoke("A joke that mentions the war.")).toBeNull();
    // A quote that got through on the first real pull, 2026-12-14.
    expect(cleanQuote("Satan fell by the force of gravity.", "G.K. Chesterton")).toBeNull();
    expect(cleanJoke("Why is the devil always late? He is a slow walker.")).toBeNull();
    expect(cleanJoke("What did one hello say to the other? Hello again!")).not.toBeNull();
    // Bad language (David, 2026-12-14), including word forms.
    for (const bad of ["Well, damn, that was close.", "What the fuck is this?", "This is bullshit, he said.", "He was a real bastard about it.", "Total shitshow at the zoo."]) expect(cleanJoke(bad)).toBeNull();
    for (const ok of ["The class passed the assessment with ease.", "A cocktail of fruit juices for the picnic.", "Dickens wrote a Christmas story."]) expect(cleanJoke(ok)).not.toBeNull();
    expect(cleanQuote("Fine words about learning to cook.", "Hitler")).toBeNull();
    expect(cleanQuote("Fine words about learning to cook.", "A".repeat(61))).toBeNull();
    const kept = readSmileDay({ date: "2026-12-14", at: 1, v: 1, jokes: ["A clean joke about a duck.", "A joke where everyone died."], quotes: [{ q: "A clean quote about a garden.", a: "B" }, { q: "War is the answer, they said.", a: "C" }] });
    expect(kept).toEqual({ date: "2026-12-14", at: 1, v: 1, jokes: [], quotes: [{ q: "A clean quote about a garden.", a: "B" }] });
    expect(readSmileDay({ date: "nope", at: 1 })).toBeNull();
  });

  it("takes only a date within a day and a half of now (fails if any date could make the Worker pull)", () => {
    const now = Date.parse("2026-12-14T20:00:00Z");
    expect(dateKey("2026-12-14", now)).toBe("2026-12-14");
    expect(dateKey("2026-12-15", now)).toBe("2026-12-15");
    expect(dateKey("2026-12-17", now)).toBeNull();
    expect(dateKey("2026-02-31x", now)).toBeNull();
  });
});

const okAnswer = (jokes: unknown[], quotes: unknown[] = []) => () => new Response(JSON.stringify({ status: "ok", jokes, quotes }), { status: 200 });
function fakeWorker(answers: (() => Response)[]) {
  const calls: string[] = [];
  const fetchFn = (async (url: string) => {
    calls.push(url);
    await new Promise((r) => setTimeout(r, 20));
    const next = answers.shift();
    if (!next) throw new Error("offline");
    return next();
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

describe("the Pi's cache of the Worker's jokes and quotes", () => {
  it("asks once for two callers, and not again while the day is young (fails if every page draw reached the Worker)", async () => {
    let now = 1_000_000;
    const w = fakeWorker([okAnswer(["A joke about a duck."]), okAnswer(["A second joke."])]);
    const s = new WallSmiles({ baseUrl: "https://worker.example.com", clientId: "id", clientSecret: "secret", fetchFn: w.fetchFn, now: () => now });
    const [a, b] = await Promise.all([s.day("2026-12-14"), s.day("2026-12-14")]);
    expect(a).toEqual({ state: "ok", jokes: ["A joke about a duck."], quotes: [] });
    expect(b).toBe(a);
    now += ASK_MS - 1;
    await s.day("2026-12-14");
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0]).toBe("https://worker.example.com/app/smiles?date=2026-12-14");
    now += 2;
    expect((await s.day("2026-12-14")).jokes).toEqual(["A second joke."]);
  });

  it("keeps the last good answer when an ask fails, and tries again after RETRY_MS (fails if an outage blanked the card)", async () => {
    let now = 0;
    const w = fakeWorker([okAnswer([], [{ q: "A quote about patience.", a: "Anon" }])]);
    const s = new WallSmiles({ baseUrl: "https://worker.example.com", clientId: "id", clientSecret: "secret", fetchFn: w.fetchFn, now: () => now });
    await s.day("2026-12-14");
    const next = await s.day("2026-12-15");
    expect(next.quotes).toEqual([{ q: "A quote about patience.", a: "Anon" }]);
    await s.day("2026-12-15");
    expect(w.calls).toHaveLength(2);
    now += RETRY_MS;
    await s.day("2026-12-15");
    expect(w.calls).toHaveLength(3);
  });

  it("rebuilds the answer field by field and refuses a bad date without asking (fails if odd shapes or a stray date reached the page)", async () => {
    const w = fakeWorker([okAnswer(["ok joke here", 7, "x".repeat(201)], [{ q: "A fine quote.", a: 9 }, { a: "no quote" }])]);
    const s = new WallSmiles({ baseUrl: "https://worker.example.com", clientId: "id", clientSecret: "secret", fetchFn: w.fetchFn });
    expect(await s.day("../x")).toEqual({ state: "unavailable", jokes: [], quotes: [] });
    expect(w.calls).toHaveLength(0);
    expect(await s.day("2026-12-14")).toEqual({ state: "ok", jokes: ["ok joke here"], quotes: [{ q: "A fine quote.", a: "" }] });
  });
});

describe("the Jokes and Quotes switches", () => {
  it("empties only the kind switched off (fails if a switch did nothing or hid both)", () => {
    const day = { state: "ok" as const, jokes: ["J"], quotes: [{ q: "Q", a: "" }] };
    expect(forSettings(day, { jokes: false, quotes: true })).toEqual({ state: "ok", jokes: [], quotes: [{ q: "Q", a: "" }] });
    expect(forSettings(day, { jokes: true, quotes: false })).toEqual({ state: "ok", jokes: ["J"], quotes: [] });
  });
});

describe("the bundled, hand-picked jokes", () => {
  const data = JSON.parse(readFileSync("public/jokes/jokes.json", "utf8"));

  it("are all family-safe, short, and different (fails if a joke slipped past the filter or was listed twice)", () => {
    expect(data.jokes.length).toBeGreaterThanOrEqual(300);
    for (const j of data.jokes) {
      expect(familySafe(j), j).toBe(true);
      expect(j.length).toBeLessThanOrEqual(200);
    }
    expect(new Set(data.jokes).size).toBe(data.jokes.length);
  });

  it("gives four a day, the next four the next day, by the household's date (fails if the same jokes showed every day or the day turned at UTC midnight)", () => {
    const a = R.jokesForDay(data, new Date("2026-12-15T05:00:00Z"), "America/Los_Angeles");
    const b = R.jokesForDay(data, new Date("2026-12-15T20:00:00Z"), "America/Los_Angeles");
    expect(a).toHaveLength(R.JOKES_PER_DAY);
    expect(new Set([...a, ...b]).size).toBe(2 * R.JOKES_PER_DAY);
    expect(R.jokesForDay(data, new Date("2026-12-14T20:00:00Z"), "America/Los_Angeles")).toEqual(a);
    expect(R.jokesForDay({ jokes: ["one", "two", "three"] }, new Date("2026-12-15T20:00:00Z"), "UTC")).toHaveLength(3);
    expect(R.jokesForDay(null, new Date(), "UTC")).toEqual([]);
  });
});

describe("the corner card's turns", () => {
  const hist = [{ y: 1903, t: "The Wright brothers flew.", c: "Wikipedia, CC BY-SA 4.0" }, { y: 1843, t: "A Christmas Carol was published.", c: "Wikipedia, CC BY-SA 4.0" }];
  const at = (slot: number) => new Date(slot * R.HISTORY_ROTATE_MS);

  it("takes turns history, joke, quote, each going through its own items (fails if one kind hogged the card or items repeated early)", () => {
    const seen = [0, 1, 2, 3, 4, 5].map((n) => R.pickCornerItem(hist, ["J1", "J2"], [{ q: "Q1", a: "" }], at(n)));
    expect(seen.map((p: any) => p.kind)).toEqual(["history", "joke", "quote", "history", "joke", "quote"]);
    expect(seen[0].item.y).toBe(1903);
    expect(seen[3].item.y).toBe(1843);
    expect(seen[1].item).toBe("J1");
    expect(seen[4].item).toBe("J2");
  });

  it("leaves out a kind that has nothing or is switched off, and shows nothing with nothing (fails if an empty kind left a blank turn)", () => {
    expect([0, 1, 2].map((n) => R.pickCornerItem([], ["J1"], [{ q: "Q1", a: "" }], at(n)).kind)).toEqual(["joke", "quote", "joke"]);
    expect(R.pickCornerItem(hist, [], [], at(1)).kind).toBe("history");
    expect(R.pickCornerItem([], [], [], at(0))).toBeNull();
    expect(R.renderCorner(null)).toBe("");
  });

  it("escapes jokes, quotes and authors (fails if a joke could put markup on the wall)", () => {
    const j = R.renderCorner({ kind: "joke", item: "<img src=x onerror=1>" });
    expect(j).toContain("&lt;img");
    expect(j).not.toContain("<img");
    expect(j).toContain("A joke for today");
    const q = R.renderCorner({ kind: "quote", item: { q: "Be <b>bold</b>", a: "<i>Me</i>" } });
    expect(q).toContain("Quote of the day");
    expect(q).not.toContain("<b>");
    expect(q).not.toContain("<i>");
    expect(q).toContain("&mdash; &lt;i&gt;Me");
    expect(R.renderCorner({ kind: "quote", item: { q: "No author.", a: "" } })).not.toContain("hist-credit");
  });

  it("names the household's date, not the runtime's (fails if the joke day changed at UTC midnight)", () => {
    expect(R.dateKey(new Date("2026-12-15T05:00:00Z"), "America/Los_Angeles")).toBe("2026-12-14");
    expect(R.readSmiles({ jokes: ["a", "", 3], quotes: [{ q: "b", a: 1 }, { a: "c" }] })).toEqual({ jokes: ["a"], quotes: [{ q: "b", a: "" }] });
  });
});
