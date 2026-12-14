/**
 * Today in history, pulled live (David, 2026-12-14). The parts that need no runtime: the family filter, the readers of
 * each source's answer, the Pi's cache of the Worker's answer, and the page's choice between live lines and the
 * snapshot. Each test names the change that would make it fail. Every source answer here is made up in the shape the
 * real one has; no network.
 */
import { describe, expect, it } from "vitest";
import { cleanText, familySafe, fromWikipedia, MAX_LINES, readDay, sources } from "../worker/history-lines";
import { ASK_MS, RETRY_MS, WallHistory } from "../src/history-live";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

describe("the family filter", () => {
  it("drops violence, death, disaster, crime, religion and party politics (fails if a blocked word got through)", () => {
    for (const t of [
      "A mass shooting at Sandy Hook Elementary School in Newtown, Connecticut, left 28 people dead.",
      "Acclaimed Irish actor Peter O'Toole dies at 81.",
      "The Battle of Fredericksburg began in Virginia.",
      "An earthquake damaged Constantinople, cracking the dome of the Hagia Sophia.",
      "Pope John VIII was elected following the death of Hadrian II.",
      "The Apollo 1 crew were killed in a cabin fire.",
      "The country held its first multi-party election.",
      "Nazi Germany occupied the city.",
      "The ship sank in the North Atlantic.",
      // Seen live 2026-12-14: a politics line that got past the first word list.
      "Arab–Israeli conflict: Israel's Knesset ratified the Golan Heights Law, extending Israeli law to the area.",
      // Seen in the full list for Dec 15 (2026-12-14).
      "The Second Optional Protocol, aiming at the abolition of capital punishment, was adopted by the UN.",
      "The American Psychiatric Association votes 13–0 to remove homosexuality from its list of disorders.",
      "Anarchist insurrection suppressed in Zaragoza, Spain.",
      "The town council votes to rename the old harbour.",
      // Seen Dec 16 and 17 (2026-12-14): an editor pick, and full-list lines.
      "Adolf Hitler instituted the Cross of Honour of the German Mother.",
      "An American general is abducted by the Red Brigades in Verona.",
      "A Pokémon episode caused seizures in 685 children in Japan.",
      "The last reactor at the Chernobyl plant was shut down.",
      "The F-22 Raptor fighter jet entered service with the US Air Force.",
    ]) expect(familySafe(t), t).toBe(false);
  });

  it("keeps firsts, science, exploration and the arts, including words that only start like a blocked one (fails if the filter matched inside words)", () => {
    for (const t of [
      "Roald Amundsen's expedition became the first to reach the South Pole.",
      "Robert Goddard launched the first liquid-fuelled rocket.",
      "The explorer reached the source of the river.",
      "The first Christmas card was sent in London.",
      "The Hangzhou Bay Bridge opened to traffic.",
      "The Soviet Union launched Sputnik 1, the first artificial satellite.",
      "The Wright brothers made the first powered flight.",
      "The firstborn panda cub at the zoo was named.",
    ]) expect(familySafe(t), t).toBe(true);
  });
});

describe("reading the sources", () => {
  it("takes only Wikipedia's selected anniversaries, filtered, deduplicated and capped (fails if the full list were used or the cap broke)", () => {
    const body = {
      selected: [
        { year: 1911, text: "Roald Amundsen became the first person to reach the South Pole (pictured)." },
        { year: 2012, text: "A shooting at a school left 28 people dead." },
        ...Array.from({ length: 30 }, (_, i) => ({ year: 1900 + i, text: `A harmless first number ${i} happened today.` })),
      ],
      events: [{ year: 1850, text: "A full-list line that must never show." }],
    };
    const lines = fromWikipedia(body);
    expect(lines[0]).toEqual({ y: 1911, t: "Roald Amundsen became the first person to reach the South Pole." });
    expect(lines.some((l) => l.t.includes("shooting") || l.y === 1850)).toBe(false);
    expect(lines.length).toBe(MAX_LINES);
    expect(fromWikipedia({ events: [{ year: 1850, text: "A full-list line that must never show." }] })).toEqual([]);
  });

  it("ignores junk: missing years, year zero, non-strings, hidden characters (fails if junk reached the wall)", () => {
    const lines = fromWikipedia({ selected: [{ text: "No year here at all, sadly." }, { year: 0, text: "Year zero does not exist." }, { year: 1950, text: 42 }, { year: 1969, text: "Apollo 11 ‮landed‬ on the Moon." }] });
    expect(lines).toEqual([{ y: 1969, t: "Apollo 11 landed on the Moon." }]);
    expect(fromWikipedia(null)).toEqual([]);
    expect(fromWikipedia({ selected: "nope" })).toEqual([]);
  });

  it("asks Wikipedia first and its gateway second, and nothing else (fails if the order changed or the unpicked ZenQuotes list came back)", () => {
    expect(sources("03-07").map((s) => s.url)).toEqual([
      "https://en.wikipedia.org/api/rest_v1/feed/onthisday/all/03/07",
      "https://api.wikimedia.org/feed/v1/wikipedia/en/onthisday/all/03/07",
    ]);
  });

  it("does not read back a day kept from ZenQuotes, so its unpicked lines are never shown again (fails if a kept ZenQuotes day were served)", () => {
    expect(readDay({ source: "zenquotes", at: 1, v: 3, lines: [{ y: 1911, t: "Roald Amundsen's team reached the South Pole." }] })).toBeNull();
    expect(readDay({ source: "wikipedia", at: 1, v: 3, lines: [{ y: 1911, t: "Roald Amundsen's team reached the South Pole." }] })?.lines).toHaveLength(1);
  });

  it("drops the two Dec 18 lines flagged on 2026-12-14 (fails if 'controversial' or 'Jew' got through)", () => {
    expect(familySafe("The Oakland school board passed a controversial resolution on a dialect.")).toBe(false);
    expect(familySafe("The silent film The Jew's Christmas was released.")).toBe(false);
    expect(familySafe("The Tale of Peter Rabbit was first published privately.")).toBe(true);
    // Jan 6 and Jan 8 editor picks that got through on 2026-12-14.
    expect(familySafe("A skater was hit on the leg with a baton by an assailant.")).toBe(false);
    expect(familySafe("A brawl broke out between hockey players and fans.")).toBe(false);
    expect(familySafe("Women were ordered to remove their hijabs in public.")).toBe(false);
    expect(familySafe("Police cleared the town square at noon.")).toBe(false);
  });

  it("keeps one line per year, so one event told twice shows once (fails if both 1972 lines showed, as seen live 2026-12-14)", () => {
    const lines = fromWikipedia({
      selected: [{ year: 1972, text: "Apollo 17 astronaut Gene Cernan became the last person to walk on the Moon." }, { year: 1972, text: "Gene Cernan was the last person to leave the surface of the Moon, ending Apollo 17's moonwalks." }, { year: 1903, text: "The Wright brothers made their first try at powered flight." }],
    });
    expect(lines.map((l) => l.y)).toEqual([1972, 1903]);
    expect(lines[0]!.t).toContain("last person to walk");
  });

  it("removes picture notes however they are worded (fails if '(poster pictured)' stayed, as seen live 2026-12-14)", () => {
    expect(cleanText("Wozzeck, the first atonal opera (poster pictured), premiered in Berlin.")).toBe("Wozzeck, the first atonal opera, premiered in Berlin.");
    expect(cleanText("The first comic strip (example shown) appeared in a newspaper.")).toBe("The first comic strip appeared in a newspaper.");
    expect(cleanText("The (very first) public library opened its doors today.")).toBe("The (very first) public library opened its doors today.");
  });

  it("drops over-long and too-short lines (fails if the card could overflow)", () => {
    expect(cleanText("x".repeat(201))).toBeNull();
    expect(cleanText("short")).toBeNull();
    expect(cleanText("  A fine   line of history.  ")).toBe("A fine line of history.");
  });

  it("rebuilds a kept day from storage field by field (fails if an unknown source or bad line was trusted)", () => {
    expect(readDay({ source: "elsewhere", at: 1, lines: [] })).toBeNull();
    expect(readDay({ source: "wikipedia", at: 1, lines: [{ y: 1901, t: "A fine kept line." }, { y: "x", t: "bad year line here" }] })).toEqual({ source: "wikipedia", at: 1, lines: [{ y: 1901, t: "A fine kept line." }] });
  });

  it("filters a kept day again, so a filter fix reaches days pulled before it (fails if old kept lines were trusted)", () => {
    const kept = readDay({ source: "wikipedia", at: 1, lines: [
      { y: 1981, t: "Arab–Israeli conflict: Israel's Knesset ratified the Golan Heights Law." },
      { y: 1925, t: "Wozzeck, the first atonal opera (poster pictured), premiered in Berlin." },
      { y: 1972, t: "Gene Cernan became the last person to walk on the Moon." },
      { y: 1972, t: "Gene Cernan was the last person to leave the Moon." },
    ] });
    expect(kept!.lines).toEqual([
      { y: 1925, t: "Wozzeck, the first atonal opera, premiered in Berlin." },
      { y: 1972, t: "Gene Cernan became the last person to walk on the Moon." },
    ]);
  });
});

/** A fake Worker for the Pi's side: answers in turn, with a delay so two callers overlap, and counts calls. */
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
const ok = (lines: unknown[], credit = "Wikipedia, CC BY-SA 4.0") => () => new Response(JSON.stringify({ status: "ok", lines, credit }), { status: 200 });

describe("the Pi's cache of the Worker's answer", () => {
  it("asks once for two callers at the same moment, and not again while the day is young (fails if every page draw reached the Worker)", async () => {
    let now = 1_000_000;
    const w = fakeWorker([ok([{ y: 1901, t: "Marconi heard the first transatlantic radio signal." }])]);
    const h = new WallHistory({ baseUrl: "https://worker.example.com", clientId: "id", clientSecret: "secret", fetchFn: w.fetchFn, now: () => now });
    const [a, b] = await Promise.all([h.day("12-12"), h.day("12-12")]);
    expect(w.calls.length).toBe(1);
    expect(w.calls[0]).toBe("https://worker.example.com/app/history?day=12-12");
    expect(a).toEqual(b);
    expect(a.lines.length).toBe(1);
    now += ASK_MS - 1;
    await h.day("12-12");
    expect(w.calls.length).toBe(1);
  });

  it("keeps the last good lines when the Worker cannot be reached, and tries again after RETRY_MS (fails if an outage blanked the card)", async () => {
    let now = 1_000_000;
    const w = fakeWorker([ok([{ y: 1969, t: "Apollo 11 landed on the Moon." }])]);
    const h = new WallHistory({ baseUrl: "https://worker.example.com", clientId: "id", clientSecret: "secret", fetchFn: w.fetchFn, now: () => now });
    await h.day("07-20");
    now += ASK_MS;
    const after = await h.day("07-20");
    expect(w.calls.length).toBe(2);
    expect(after.lines[0]!.y).toBe(1969);
    now += RETRY_MS - 1;
    await h.day("07-20");
    expect(w.calls.length).toBe(2);
    now += 1;
    await h.day("07-20");
    expect(w.calls.length).toBe(3);
  });

  it("refuses a bad day without asking, and treats a redirect as not allowed (fails if the key reached the URL unchecked)", async () => {
    const w = fakeWorker([() => new Response("", { status: 302, headers: { Location: "https://elsewhere.example.com" } })]);
    const h = new WallHistory({ baseUrl: "https://worker.example.com", clientId: "id", clientSecret: "secret", fetchFn: w.fetchFn });
    expect((await h.day("13-40")).state).toBe("unavailable");
    expect((await h.day("../x")).state).toBe("unavailable");
    expect(w.calls.length).toBe(0);
    expect((await h.day("01-01")).state).toBe("not_allowed");
  });

  it("rebuilds lines and drops the credit when there are none (fails if junk or a stray credit got through)", async () => {
    const w = fakeWorker([ok([{ y: 1901, t: "fine line of text" }, { y: 1.5, t: "bad year" }, { y: 1902, t: "x".repeat(500) }]), ok([], "Somebody")]);
    const h = new WallHistory({ baseUrl: "https://worker.example.com", clientId: "id", clientSecret: "secret", fetchFn: w.fetchFn });
    expect((await h.day("01-02")).lines).toEqual([{ y: 1901, t: "fine line of text" }]);
    expect((await h.day("01-03")).credit).toBeNull();
  });
});

describe("the page", () => {
  it("asks once per day, and again only after the retry time while it has nothing (fails if the page asked on every draw)", () => {
    expect(R.historyAskDue(null, 0, false, "12-14", 5)).toBe(true);
    expect(R.historyAskDue("12-13", 1000, true, "12-14", 2000)).toBe(true);
    expect(R.historyAskDue("12-14", 1000, true, "12-14", 1000 + 10 * R.HISTORY_RETRY_MS)).toBe(false);
    expect(R.historyAskDue("12-14", 1000, false, "12-14", 1000 + R.HISTORY_RETRY_MS - 1)).toBe(false);
    expect(R.historyAskDue("12-14", 1000, false, "12-14", 1000 + R.HISTORY_RETRY_MS)).toBe(true);
  });

  it("tops a short live day up from the hand-read snapshot, each line with its own credit (fails if a short day showed only one or two lines, or credits were mixed up)", () => {
    const now = new Date("2026-12-17T18:00:00Z");
    const data = { days: { "12-17": [{ y: 1903, t: "The Wright brothers flew." }, { y: 1969, t: "A snapshot line from 1969." }, { y: 1843, t: "A Christmas Carol was published." }] } };
    const live = { lines: [{ y: 1969, t: "A live line from 1969." }], credit: "Wikipedia, CC BY-SA 4.0" };
    expect(R.historyDayLines(live, data, now, "UTC")).toEqual([
      { y: 1969, t: "A live line from 1969.", c: "Wikipedia, CC BY-SA 4.0" },
      { y: 1903, t: "The Wright brothers flew.", c: R.SNAPSHOT_CREDIT },
      { y: 1843, t: "A Christmas Carol was published.", c: R.SNAPSHOT_CREDIT },
    ]);
    const full = { lines: [1, 2, 3].map((i) => ({ y: 1900 + i, t: `Live line ${i}` })), credit: "Wikipedia, CC BY-SA 4.0" };
    expect(R.historyDayLines(full, data, now, "UTC").length).toBe(3);
    expect(R.historyDayLines(null, data, now, "UTC").every((x: any) => x.c === R.SNAPSHOT_CREDIT)).toBe(true);
    expect(R.historyDayLines(null, null, now, "UTC")).toEqual([]);
  });

  it("shows the credit under the line, escaped (fails if the credit were drawn as markup or went missing)", () => {
    const html = R.renderHistory({ y: 1911, t: "South Pole reached." }, "<b>Wikipedia</b>");
    expect(html).toContain('<span class="hist-credit">&lt;b&gt;Wikipedia&lt;/b&gt;</span>');
    expect(R.renderHistory({ y: 1911, t: "x" })).not.toContain("hist-credit");
  });

  it("keeps a credit only with lines, and whole lines only (fails if a credit showed with nothing to credit)", () => {
    expect(R.readLiveHistory({ lines: [], credit: "Wikipedia" })).toEqual({ lines: [], credit: null });
    expect(R.readLiveHistory({ lines: [{ y: 1901, t: "ok" }, { y: "x", t: "no" }], credit: "Wikipedia" })).toEqual({ lines: [{ y: 1901, t: "ok" }], credit: "Wikipedia" });
    expect(R.readLiveHistory(null)).toEqual({ lines: [], credit: null });
  });
});
