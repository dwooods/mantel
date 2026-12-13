/**
 * The optional extra trivia bucket (worker/trivia-extra.ts), with a fake bucket. What matters: a bad, missing, too big
 * or broken bucket means no extra questions and never an error; every question is checked as it is read; chunk 0 is
 * read first and a later chunk only when chunk 0 is running out of unasked questions; Everything reads two
 * categories; the credit line comes along only when questions do. The wall's credit line is escaped.
 */
import { describe, expect, it } from "vitest";
import { EXTRA_INDEX, FRESH_WANTED, loadExtra, MAX_CHUNK_BYTES, readIndex, readQuestion, type ExtraBucket } from "../worker/trivia-extra";
import * as R from "../public/panel-render.mjs";

const q = (id: string, c = "science", extra: Record<string, unknown> = {}) => ({ id, c, q: `Question ${id}?`, r: `Right ${id}`, w: [`A ${id}`, `B ${id}`, `C ${id}`], ...extra });
const many = (prefix: string, n: number, c = "science") => Array.from({ length: n }, (_, i) => q(`x${prefix}${String(i).padStart(4, "0")}`, c));

function bucket(files: Record<string, unknown>, opts: { delay?: number; throwOn?: string; sizes?: Record<string, number> } = {}) {
  const reads: string[] = [];
  const b: ExtraBucket = {
    async get(key) {
      reads.push(key);
      if (opts.delay) await new Promise((r) => setTimeout(r, opts.delay));
      if (opts.throwOn === key) throw new Error("bucket down");
      if (!(key in files)) return null;
      const v = files[key];
      const text = typeof v === "string" ? v : JSON.stringify(v);
      return { size: opts.sizes?.[key] ?? text.length, text: async () => text };
    },
  };
  return { b, reads };
}

const index = (chunks: Record<string, number>, credit = "Extra set, CC BY-SA 4.0") => ({ v: 1, credit, chunks });

describe("reading a question", () => {
  it("keeps a good one and refuses each kind of bad one", () => {
    expect(readQuestion(q("xabcd1"), "science")).toEqual(q("xabcd1"));
    expect(readQuestion(q("abcd12"), "science")).toBeNull(); // not an extra id
    expect(readQuestion(q("xabcd1", "history"), "science")).toBeNull(); // wrong category for its chunk
    expect(readQuestion(q("xabcd1", "science", { q: "x".repeat(201) }), "science")).toBeNull();
    expect(readQuestion(q("xabcd1", "science", { r: "x".repeat(61) }), "science")).toBeNull();
    expect(readQuestion(q("xabcd1", "science", { w: ["a", "b"] }), "science")).toBeNull();
    expect(readQuestion(q("xabcd1", "science", { w: ["Right xabcd1", "b", "c"] }), "science")).toBeNull(); // answer twice
    expect(readQuestion(q("xabcd1", "science", { w: ["RIGHT XABCD1", "b", "c"] }), "science")).toBeNull(); // twice, any case
    expect(readQuestion(q("xabcd1", "science", { q: "Hidden‮text?" }), "science")).toBeNull();
    expect(readQuestion(q("xabcd1", "science", { r: "" }), "science")).toBeNull();
  });

  it("reads an index and refuses a wrong version or no usable category", () => {
    expect(readIndex(index({ science: 2 }))).toEqual({ credit: "Extra set, CC BY-SA 4.0", chunks: { science: 2 } });
    expect(readIndex({ ...index({ science: 2 }), v: 2 })).toBeNull();
    expect(readIndex(index({ "Bad Cat": 2, science: 0 }))).toBeNull();
    expect(readIndex(index({ science: 2 }, "x".repeat(101)))?.credit).toBeNull();
  });
});

describe("loading extra questions", () => {
  it("has none with no bucket, no index, a broken index, a bucket that throws, or a chunk too big", async () => {
    expect(await loadExtra(undefined, "science", new Set())).toEqual({ questions: [], credit: null });
    expect(await loadExtra(bucket({}).b, "science", new Set())).toEqual({ questions: [], credit: null });
    expect((await loadExtra(bucket({ [EXTRA_INDEX]: "{not json" }).b, "science", new Set())).questions).toEqual([]);
    const files = { [EXTRA_INDEX]: index({ science: 1 }), "trivia/science-0.json": many("a", 5) };
    expect((await loadExtra(bucket(files, { throwOn: "trivia/science-0.json" }).b, "science", new Set())).questions).toEqual([]);
    expect((await loadExtra(bucket(files, { sizes: { "trivia/science-0.json": MAX_CHUNK_BYTES + 1 } }).b, "science", new Set())).questions).toEqual([]);
  });

  it("skips bad rows and keeps the good ones, with the credit", async () => {
    const files = { [EXTRA_INDEX]: index({ science: 1 }), "trivia/science-0.json": [q("xgood01"), q("bad01"), q("xgood02", "history"), q("xgood03")] };
    const got = await loadExtra(bucket(files, { delay: 5 }).b, "science", new Set());
    expect(got.questions.map((x) => x.id)).toEqual(["xgood01", "xgood03"]);
    expect(got.credit).toBe("Extra set, CC BY-SA 4.0");
  });

  it("reads only chunk 0 while it still has enough unasked questions, and a later one once it runs low", async () => {
    const files = { [EXTRA_INDEX]: index({ science: 3 }), "trivia/science-0.json": many("a", 100), "trivia/science-1.json": many("b", 10), "trivia/science-2.json": many("c", 10) };
    const fresh = bucket(files);
    const one = await loadExtra(fresh.b, "science", new Set(), () => 1);
    expect(fresh.reads).toEqual([EXTRA_INDEX, "trivia/science-0.json"]);
    expect(one.questions).toHaveLength(100);

    // All but FRESH_WANTED - 1 of chunk 0 asked lately: one later chunk is read too, the one `pick` names.
    const seen = new Set(many("a", 100 - (FRESH_WANTED - 1)).map((x) => x.id));
    const low = bucket(files);
    const two = await loadExtra(low.b, "science", seen, () => 1);
    expect(low.reads).toEqual([EXTRA_INDEX, "trivia/science-0.json", "trivia/science-2.json"]);
    expect(two.questions).toHaveLength(110);
  });

  it("reads two categories for Everything and none for a category the bucket lacks", async () => {
    const files = { [EXTRA_INDEX]: index({ history: 1, science: 1 }), "trivia/history-0.json": many("h", 3, "history"), "trivia/science-0.json": many("s", 3) };
    let n = 0;
    const mix = await loadExtra(bucket(files).b, "mix", new Set(), () => n++ % 2);
    expect(new Set(mix.questions.map((x) => x.c))).toEqual(new Set(["history", "science"]));
    expect(await loadExtra(bucket(files).b, "music", new Set())).toEqual({ questions: [], credit: null });
  });
});

describe("the wall's credit line", () => {
  it("shows the built-in credit alone, adds the extra line when sent, and escapes it", () => {
    expect(R.triviaCredit(null)).toBe("Questions from the Open Trivia Database (opentdb.com), CC BY-SA 4.0.");
    expect(R.triviaCredit({ credit: "Set <b>B</b>" })).toBe("Questions from the Open Trivia Database (opentdb.com), CC BY-SA 4.0. Also: Set &lt;b&gt;B&lt;/b&gt;.");
  });
});
