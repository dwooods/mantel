/**
 * Meal repeats through the Pi (library 1.28.0; David, 2026-11-20/21): the wall sends a rule with an
 * end date (required: default 3 months after the first day, at most a year after it; no open-ended
 * series and no "weekly" shorthand from the wall). The Pi passes it on in a closed shape and reads
 * the Worker's preview back the same way: the rule as it will be stored, the library's first dates
 * and last, and the skipped-months notice.
 */
import { describe, expect, it } from "vitest";
import { checkMealAdd, WorkerMealEditor } from "../src/meal-edits.js";

const BASE = "https://mantel.example.com";
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function recording(answer: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => { calls.push({ url: String(url), init }); return answer(); }) as unknown as typeof fetch;
  return { calls, fn };
}
const editor = (fetchFn: typeof fetch) => new WorkerMealEditor({ baseUrl: BASE, clientId: "your_client_id.access", clientSecret: "your_client_secret", fetchFn });

const MEAL = { title: "Soup", date: "2027-03-01", category: "Dinner" }; // a Monday
const RULE = { every: "week", interval: 2, weekdays: ["MO", "WE"], until: "2027-05-31" };

describe("a repeat from the wall", () => {
  it("keeps a whole rule with an end date, and nothing else", () => {
    expect(checkMealAdd({ ...MEAL, repeat: RULE })).toEqual({ ok: true, add: { ...MEAL, repeat: RULE } });
    const month = { every: "month", interval: 1, monthlyOn: "weekday", until: "2027-12-01" };
    expect(checkMealAdd({ ...MEAL, repeat: month })).toEqual({ ok: true, add: { ...MEAL, repeat: month } });
    const day = { every: "day", interval: 3, until: "2027-03-31" };
    expect(checkMealAdd({ ...MEAL, repeat: day })).toEqual({ ok: true, add: { ...MEAL, repeat: day } });
  });

  it("a monthly rule may have no end; a yearly rule has none (David, 2026-11-24)", () => {
    const month = { every: "month", interval: 1, monthlyOn: "date" };
    expect(checkMealAdd({ ...MEAL, repeat: month })).toEqual({ ok: true, add: { ...MEAL, repeat: month } });
    const year = { every: "year", interval: 1 };
    expect(checkMealAdd({ ...MEAL, repeat: year })).toEqual({ ok: true, add: { ...MEAL, repeat: year } });
  });

  it("allows an end up to a year after the first day, not a day more", () => {
    expect(checkMealAdd({ ...MEAL, repeat: { ...RULE, until: "2028-03-01" } }).ok).toBe(true);
    expect(checkMealAdd({ ...MEAL, repeat: { ...RULE, until: "2028-03-02" } })).toEqual({ ok: false, reason: "invalid_repeat" });
  });

  it.each([
    ["the open-ended weekly shorthand", "weekly"],
    ["no end", { every: "week", interval: 1 }],
    ["a null end", { every: "week", interval: 1, until: null }],
    ["a daily rule with no end", { every: "day", interval: 1 }],
    ["a null end on a monthly rule", { every: "month", interval: 1, until: null }],
    ["an end on a yearly rule", { every: "year", interval: 1, until: "2027-12-01" }],
    ["an end on the first day", { every: "week", interval: 1, until: "2027-03-01" }],
    ["an end before the first day", { every: "week", interval: 1, until: "2027-02-01" }],
    ["an end that is not a date", { every: "week", interval: 1, until: "soon" }],
    ["a unit Skylight does not have", { every: "fortnight", interval: 1, until: "2027-04-01" }],
    ["interval 0", { every: "week", interval: 0, until: "2027-04-01" }],
    ["interval 100", { every: "week", interval: 100, until: "2027-04-01" }],
    ["a fractional interval", { every: "week", interval: 1.5, until: "2027-04-01" }],
    ["no interval", { every: "week", until: "2027-04-01" }],
    ["weekdays on a monthly rule", { every: "month", interval: 1, weekdays: ["MO"], until: "2027-04-01" }],
    ["monthlyOn on a weekly rule", { every: "week", interval: 1, monthlyOn: "date", until: "2027-04-01" }],
    ["a weekday code that is not one", { every: "week", interval: 1, weekdays: ["XX"], until: "2027-04-01" }],
    ["no weekdays", { every: "week", interval: 1, weekdays: [], until: "2027-04-01" }],
    ["a weekday twice", { every: "week", interval: 1, weekdays: ["MO", "MO"], until: "2027-04-01" }],
    ["a count", { every: "week", interval: 1, times: 4 }],
    ["another key", { every: "week", interval: 1, until: "2027-04-01", id: "9" }],
    ["a list", []],
  ])("refuses %s before asking the Worker", async (_name, repeat) => {
    expect(checkMealAdd({ ...MEAL, repeat })).toEqual({ ok: false, reason: "invalid_repeat" });
    const r = recording(() => reply({ ok: true, data: {} }));
    expect(await editor(r.fn).previewAdd({ ...MEAL, repeat })).toEqual({ ok: false, reason: "invalid_repeat" });
    expect(r.calls).toEqual([]);
  });
});

describe("the Worker's preview of a repeat", () => {
  const PREVIEW = {
    title: "Soup", date: "2027-03-01", category: "Dinner", profiles: [],
    repeat: RULE,
    occurrences: { first: ["2027-03-01", "2027-03-03", "2027-03-15", "2027-03-17", "2027-03-29"], last: "2027-05-26" },
    notices: [{ code: "skips_months", months: [2, 4] }, { code: "something_new" }],
  };

  it("sends the rule and hands back the rule, the library's dates and the known notices", async () => {
    const r = recording(() => reply({ ok: true, data: PREVIEW }));
    const p = await editor(r.fn).previewAdd({ ...MEAL, repeat: RULE });
    expect(JSON.parse(String(r.calls[0]!.init.body))).toEqual({ action: "create", ...MEAL, repeat: RULE });
    expect(p).toEqual({ ok: true, meal: { title: "Soup", date: "2027-03-01", category: "Dinner", profiles: [], repeat: RULE, occurrences: PREVIEW.occurrences, notices: [{ code: "skips_months", months: [2, 4] }] } });
  });

  it("a one-off has no rule, no dates and no notices", async () => {
    const r = recording(() => reply({ ok: true, data: { ...PREVIEW, repeat: null, occurrences: null, notices: [] } }));
    expect(await editor(r.fn).previewAdd(MEAL)).toEqual({ ok: true, meal: { title: "Soup", date: "2027-03-01", category: "Dinner", profiles: [], repeat: null, occurrences: null, notices: [] } });
  });

  it.each([
    ["no rule back", { ...PREVIEW, repeat: null }],
    ["an unreadable rule", { ...PREVIEW, repeat: { every: "week" } }],
    ["no dates", { ...PREVIEW, occurrences: null }],
    ["dates that are not dates", { ...PREVIEW, occurrences: { first: ["soon"], last: "2027-05-26" } }],
    ["no last date", { ...PREVIEW, occurrences: { first: ["2027-03-01"] } }],
  ])("a repeat whose preview cannot be shown whole (%s) is unavailable, never a guess", async (_name, data) => {
    const r = recording(() => reply({ ok: true, data }));
    expect(await editor(r.fn).previewAdd({ ...MEAL, repeat: RULE })).toEqual({ ok: false, reason: "unavailable" });
  });

  it("keeps only real month numbers in a notice, and at most five first dates", async () => {
    const data = { ...PREVIEW, occurrences: { first: [...PREVIEW.occurrences.first, "2027-03-31"], last: "2027-05-26" }, notices: [{ code: "skips_months", months: [2, 13, 0, "4", 6] }] };
    const r = recording(() => reply({ ok: true, data }));
    const p = await editor(r.fn).previewAdd({ ...MEAL, repeat: RULE });
    expect(p.ok && p.meal.occurrences?.first).toHaveLength(5);
    expect(p.ok && p.meal.notices).toEqual([{ code: "skips_months", months: [2, 6] }]);
  });
});
