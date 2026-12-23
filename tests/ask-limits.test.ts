/** Ask Mantel's limits and what may be sent, as plain functions (worker/ask-limits.ts, worker/ask-words.ts). */
import { describe, expect, it } from "vitest";
import { costMicro, HOLD_MICRO, HOUSE_A_DAY, MAX_CALLS, MAX_LOOKED_UP, MAX_TOKENS, MONTH_MICRO, PERSON_A_DAY, take, useOn, type AskUse } from "../worker/ask-limits";
import { sendable, SYSTEM, TOOLS, untag, type AskLink } from "../worker/ask-words";

const fresh = useOn(undefined, "2026-12-23");
const askMany = (use: AskUse, sub: string, n: number): AskUse => {
  for (let i = 0; i < n; i++) {
    const got = take(use, sub);
    if (!got.ok) throw new Error(`refused at ${i}: ${got.code}`);
    use = { ...got.use, micro: 0 };
  }
  return use;
};

describe("limits", () => {
  it("are the ones David approved", () => {
    expect([PERSON_A_DAY, HOUSE_A_DAY, MAX_CALLS, MONTH_MICRO]).toEqual([20, 40, 5, 40_000_000]);
  });

  it("stops a person at 20 a day, the household at 40, and starts again the next day", () => {
    const one = askMany(fresh, "a", 20);
    expect(take(one, "a")).toEqual({ ok: false, code: "person_day" });
    const two = askMany(one, "b", 20);
    expect(take(two, "c")).toEqual({ ok: false, code: "house_day" });
    expect(take(useOn(two, "2026-12-24"), "a")).toMatchObject({ ok: true, left: 19 });
  });

  it("never starts a question that could pass the month's limit, and starts again next month", () => {
    const near = { ...fresh, micro: MONTH_MICRO - HOLD_MICRO };
    expect(take(near, "a")).toMatchObject({ ok: true, use: { micro: MONTH_MICRO } });
    const over = { ...fresh, micro: MONTH_MICRO - HOLD_MICRO + 1 };
    expect(take(over, "a")).toEqual({ ok: false, code: "month" });
    expect(take(useOn(over, "2026-12-31"), "a")).toEqual({ ok: false, code: "month" });
    expect(take(useOn(over, "2027-01-01"), "a").ok).toBe(true);
  });

  it("counts each kind of token at its price", () => {
    expect(costMicro({ input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 400, cache_read_input_tokens: 2000 })).toBe(2000 + 1000 + 1000 + 200);
    expect(costMicro({ input_tokens: 10, output_tokens: 0, cache_creation_input_tokens: null })).toBe(20);
  });

  it("sets aside at least the dearest question: every call full, nothing from the cache", () => {
    const fixed = Math.ceil((SYSTEM.length + JSON.stringify(TOOLS).length + 1000) / 2.5);
    let worst = 0;
    for (let call = 0; call < MAX_CALLS; call++) worst += costMicro({ input_tokens: 0, cache_creation_input_tokens: fixed + MAX_LOOKED_UP / 2.5 + call * MAX_TOKENS, output_tokens: MAX_TOKENS });
    expect(HOLD_MICRO).toBeGreaterThanOrEqual(worst);
  });
});

describe("family text on its way out", () => {
  it("loses email addresses, links beyond the site's name, and hidden characters", () => {
    expect(sendable("Call person.one@example.com, then https://user:pw@meet.example.com/j/123?pwd=secret now", 200)).toBe("Call (email address), then (link to meet.example.com) now");
    expect(sendable("webcal://feeds.example.com/private/abc123.ics", 200)).toBe("(link)");
    expect(sendable("https://example.org/tacos\nBeef, 1 lb", 200)).toBe("(link to example.org)\nBeef, 1 lb");
    expect(sendable("mailto:person.one@example.com", 200)).not.toContain("example.com");
    expect(sendable("a\u202eb\u200bc", 200)).toBe("a b c");
    expect(sendable("x".repeat(500), 10)).toBe(`${"x".repeat(10)}…`);
    expect(sendable(null, 10)).toBe("");
  });
});

describe("tags in an answer", () => {
  const link = (day: string): AskLink => ({ kind: "meal", day, meal: {} as never });
  const found = new Map([["e1", link("1")], ["m2", link("2")]]);
  it("become links once each, in order, and unknown ones vanish", () => {
    expect(untag("Swim is Tuesday [e1]. Tacos too [m2, e1] [e99].", found)).toEqual({ text: "Swim is Tuesday. Tacos too.", links: [link("1"), link("2")] });
  });
  it("leaves other brackets alone and drops bold marks", () => {
    expect(untag("**Milk** [2 cups]\n- eggs", found)).toEqual({ text: "Milk [2 cups]\n- eggs", links: [] });
  });
});
