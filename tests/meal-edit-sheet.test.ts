/**
 * Meal Edit and Delete on the wall's meal sheet (step 3, David 2026-11-19): what the sheet shows and
 * what the page sends. The page's wiring is in panel.mjs; these are the pure parts it calls.
 *
 * Each test names the production change that would make it fail.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const DAY = "2026-11-12";
const SHOWN = { dates: [DAY], title: "Tacos", category: "Dinner", recurring: false, description: null, note: null, profiles: ["Alex"] };
const LIVE = { id: "801", date: DAY, version: "0123456789abcdef", title: "Tacos", category: "Dinner", recurring: false, detached: false, description: null, note: null, profiles: ["Alex"] };
const SERIES = { ...LIVE, id: "802", title: "Oatmeal", category: "Breakfast", recurring: true };
const sheet = (extra: object = {}) => ({ date: DAY, items: [SHOWN], index: null, live: [LIVE], step: "view", error: null, busy: false, ...extra });

describe("which fresh meal a shown meal stands for", () => {
  it("the one with the same title, kind and repeat; none when the read names it twice or not at all", () => {
    expect(R.liveFor(SHOWN, [SERIES, LIVE])).toBe(LIVE);
    expect(R.liveFor(SHOWN, [LIVE, { ...LIVE, id: "803" }])).toBeNull();
    expect(R.liveFor(SHOWN, [{ ...LIVE, title: "Pizza" }])).toBeNull();
    expect(R.liveFor(SHOWN, [{ ...LIVE, category: "Lunch" }])).toBeNull();
    expect(R.liveFor(SHOWN, [{ ...LIVE, recurring: true }])).toBeNull();
    expect(R.liveFor(SHOWN, "loading")).toBeNull();
  });

  it("asks which days only for a repeating meal not already edited on its own", () => {
    expect(R.needsScope(SERIES)).toBe(true);
    expect(R.needsScope({ ...SERIES, detached: true })).toBe(false);
    expect(R.needsScope(LIVE)).toBe(false);
  });
});

describe("the sheet's buttons", () => {
  it("Edit and Delete show once the fresh read names the meal, and never carry its id or version", () => {
    const html = R.renderMealSheet(sheet());
    expect(html).toContain('data-meal-act="edit"');
    expect(html).toContain('data-meal-act="delete"');
    expect(html).not.toMatch(/801|0123456789abcdef/);
  });

  it("no buttons while reading; a note, not buttons, when the read failed or cannot tell which meal", () => {
    expect(R.renderMealSheet(sheet({ live: "loading" }))).not.toMatch(/data-meal-act="(edit|delete)"|can't be changed/);
    for (const live of ["failed", [LIVE, { ...LIVE, id: "803" }]]) {
      const html = R.renderMealSheet(sheet({ live }));
      expect(html).not.toMatch(/data-meal-act="(edit|delete)"/);
      expect(html).toContain("can't be changed from here");
    }
  });

  it("a repeating meal asks which days, with all three choices", () => {
    const html = R.renderMealSheet(sheet({ items: [{ ...SHOWN, title: "Oatmeal", category: "Breakfast", recurring: true }], live: [SERIES], step: "scope", action: "delete" }));
    expect(html).toContain("Delete which days?");
    for (const c of ["one", "future", "all"]) expect(html).toContain(`data-meal-scope="${c}"`);
  });
});

describe("the edit form and what it sends", () => {
  const editing = (values: object, scope?: string) => {
    const form = R.mealEditStart(LIVE);
    form.values = { ...form.values, ...values };
    return { ...sheet(), step: "form", action: "edit", target: LIVE, scope, form };
  };

  it("starts from the fresh meal: its name, kind and people", () => {
    expect(R.mealEditStart(LIVE).values).toEqual({ title: "Tacos", category: "Dinner", text: "", people: ["Alex"] });
  });

  it("sends the ref, the person's scope and only what changed; nothing when nothing changed", () => {
    expect(R.mealEditRequest(editing({ title: " Fish tacos " }))).toEqual({ ok: true, body: { ref: { id: "801", date: DAY, version: "0123456789abcdef" }, changes: { title: "Fish tacos" } } });
    expect(R.mealEditRequest(editing({ category: "Lunch", people: [] }, "future"))).toEqual({
      ok: true, body: { ref: { id: "801", date: DAY, version: "0123456789abcdef" }, scope: "future", changes: { category: "Lunch", people: [] } },
    });
    expect(R.mealEditRequest(editing({ category: "dinner", people: ["Alex"] }))).toEqual({ ok: false, reason: "nothing_changed" });
    expect(R.mealEditRequest({ ...editing({ title: "x" }), target: null })).toEqual({ ok: false, reason: "stale" });
  });

  it("a delete sends the ref and the scope only", () => {
    expect(R.mealRemoveRequest({ target: SERIES, scope: "one" })).toEqual({ ok: true, body: { ref: { id: "802", date: DAY, version: "0123456789abcdef" }, scope: "one" } });
    expect(R.mealRemoveRequest({ target: LIVE })).toEqual({ ok: true, body: { ref: { id: "801", date: DAY, version: "0123456789abcdef" } } });
  });

  it("people can be toggled only among the names Skylight lists", () => {
    const v = { title: "Tacos", category: "Dinner", people: ["Alex"] };
    expect(R.toggleMealPerson(v, "Sam", ["Alex", "Sam"]).people).toEqual(["Alex", "Sam"]);
    expect(R.toggleMealPerson(v, "Alex", ["Alex", "Sam"]).people).toEqual([]);
    expect(R.toggleMealPerson(v, "Nobody", ["Alex", "Sam"])).toBe(v);
  });

  it("the form shows the kinds with the current one pressed, the people, a keyboard, and escapes what was typed", () => {
    const html = R.renderMealSheet(editing({ title: "<b>Tacos</b>" }, "one"), ["Alex", "Sam"]);
    expect(html).toContain('data-meal-kind="Dinner" aria-pressed="true"');
    expect(html).toContain('data-meal-kind="Lunch" aria-pressed="false"');
    expect(html).toContain('data-meal-person="Sam" aria-pressed="false"');
    expect(html).toContain('data-key="q"');
    expect(html).toContain("&lt;b&gt;Tacos&lt;/b&gt;");
    expect(html).not.toContain("<b>Tacos");
    expect(html).toContain("Changing only Thu, Nov 12. It becomes its own meal.");
  });
});

describe("preview and confirm", () => {
  it("a change shows was and now for each changed field, and the scope in the page's own words", () => {
    const html = R.renderMealSheet({ ...sheet(), step: "preview", scope: "all", preview: { before: { title: "Tacos", category: "Dinner", profiles: ["Alex"] }, after: { title: "Fish", profiles: [] } } });
    expect(html).toContain("Save this change?");
    expect(html).toMatch(/Meal<\/dt><dd><span class="was">Tacos<\/span> &rarr; Fish/);
    expect(html).toMatch(/For<\/dt><dd><span class="was">Alex<\/span> &rarr; none/);
    expect(html).not.toContain("Kind</dt>");
    expect(html).toContain("Changing all repeats of this meal.");
    expect(html).toContain('data-meal-act="save"');
  });

  it("a delete asks to confirm, names the meal and day, and says what the scope reaches", () => {
    const html = R.renderMealSheet({ ...sheet(), step: "confirm", scope: "future", preview: { before: { title: "Oatmeal", category: "Breakfast", profiles: [] } } });
    expect(html).toContain("Delete this meal?");
    expect(html).toContain("Oatmeal");
    expect(html).toContain("Nov 12 and later repeats will be deleted.");
    expect(html).toContain('class="btn btn-danger" data-meal-act="delete-commit"');
  });

  it("a refusal reads in plain words, and an unknown reason reads as can't reach", () => {
    expect(R.mealProblem("stale")).toMatch(/changed since it was opened/);
    expect(R.mealProblem("outcome_unknown")).toMatch(/Check the meals before trying again/);
    expect(R.mealProblem("something new")).toBe(R.mealProblem("unavailable"));
    expect(R.renderMealSheet(sheet({ error: "stale" }))).toContain("changed since it was opened");
  });
});

describe("the instructions (David, 2026-12-24: edited in the kitchen too)", () => {
  const TEXT = "1. Bake the potatoes.\n2. Rest 10 min.\nhttps://example.net/a?b=1_2";
  const editing = (text: string, original = TEXT, extra: object = {}) => {
    const live = { ...LIVE, description: original };
    const form = R.mealEditStart(live);
    form.values = { ...form.values, text };
    return { ...sheet({ live: [live] }), step: "text", action: "edit", target: live, form, ...extra };
  };
  const at = (text: string, caret: number) => ({ values: { text }, caret });

  it("the form starts with the whole text, a Google Docs link included, and shows its first line", () => {
    const f = R.mealEditStart({ ...LIVE, description: "Plan: https://docs.google.com/document/d/abc\r\nSalt" });
    expect(f.values.text).toBe("Plan: https://docs.google.com/document/d/abc\nSalt");
    expect(f.caret).toBe(f.values.text.length);
    expect(R.renderMealSheet(editing(TEXT, TEXT, { step: "form" }))).toMatch(/data-meal-act="text"><span class="field-label">Instructions<\/span><span class="field-text">1\. Bake the potatoes\.</);
    expect(R.renderMealSheet({ ...editing("", ""), step: "form" })).toMatch(/Instructions<\/span><span class="field-text">Add</);
  });

  it("sends the text only when it changed, and an empty one to clear it", () => {
    expect(R.mealEditRequest(editing(TEXT + "\n"))).toEqual({ ok: false, reason: "nothing_changed" });
    expect(R.mealEditRequest(editing(TEXT + "\nServe.")).body.changes).toEqual({ description: TEXT + "\nServe." });
    expect(R.mealEditRequest(editing("")).body.changes).toEqual({ description: "" });
  });

  it("text that may have been cut at the limit can't be opened or sent", () => {
    const m = { ...editing("short", "x".repeat(5000)), step: "form" };
    expect(R.renderMealSheet(m)).toMatch(/data-meal-act="text" disabled>.*Too long to change here/);
    expect(R.mealEditRequest(m)).toEqual({ ok: false, reason: "nothing_changed" });
  });

  it("types, deletes and moves at the cursor, not at the end", () => {
    expect(R.editText(at("135F", 2), "back", false)).toEqual({ text: "15F", caret: 1 });
    expect(R.editText(at("15F", 1), "3", false)).toEqual({ text: "135F", caret: 2 });
    expect(R.editText(at("ab", 1), "enter", false)).toEqual({ text: "a\nb", caret: 2 });
    expect(R.editText(at("ab", 1), "c", true)).toEqual({ text: "aCb", caret: 2 });
    expect(R.editText(at("ab", 0), "back", false)).toEqual({ text: "ab", caret: 0 });
    expect(R.editText(at("ab", 0), "left", false).caret).toBe(0);
    expect(R.editText(at("ab", 2), "right", false).caret).toBe(2);
    // An emoji is two units and goes, or is stepped over, whole.
    expect(R.editText(at("a\u{1F35D}b", 3), "back", false)).toEqual({ text: "ab", caret: 1 });
    expect(R.editText(at("a\u{1F35D}b", 1), "right", false).caret).toBe(3);
    expect(R.editText(at("x".repeat(5000), 0), "y", false).text).toHaveLength(5000);
  });

  it("Remove line takes the cursor's line and nothing else", () => {
    expect(R.removeTextLine(at("a\nbb\nc", 3))).toEqual({ text: "a\nc", caret: 2 });
    expect(R.removeTextLine(at("a\nbb\nc", 6))).toEqual({ text: "a\nbb", caret: 4 });
    expect(R.removeTextLine(at("a\nbb", 0))).toEqual({ text: "bb", caret: 0 });
    expect(R.removeTextLine(at("a\nbb", 1))).toEqual({ text: "bb", caret: 0 });
    expect(R.removeTextLine(at("only", 2))).toEqual({ text: "", caret: 0 });
    expect(R.removeTextLine(at("\nb", 0))).toEqual({ text: "b", caret: 0 });
    expect(R.removeTextLine(at("a\n\nb", 2))).toEqual({ text: "a\nb", caret: 2 });
  });

  it("the page shows the text escaped around the cursor, with Return, arrows, symbols, Remove line and Preview", () => {
    const m = editing("<b>hi</b>");
    m.form.caret = 3;
    const html = R.renderMealSheet(m);
    expect(html).toContain('data-meal-text>&lt;b&gt;<span class="caret"></span>hi&lt;/b&gt;<br>');
    expect(html).not.toContain("<b>hi");
    for (const k of ["left", "right", "enter", "sym"]) expect(html).toContain(`data-key-act="${k}"`);
    expect(html).toContain('data-meal-act="text-line"');
    expect(html).toContain('data-meal-act="preview"');
    // The other keyboards are as they were.
    expect(R.renderMealSheet({ ...m, step: "form" })).not.toMatch(/data-key-act="(left|right|enter|sym)"/);
  });

  it("the preview lists only the changed lines, says which go and which come, and counts the rest", () => {
    const after = "1. Bake the <i>potatoes</i>.\n2. Rest 10 min.";
    const preview = (d: string | null) => R.renderMealSheet({ ...editing(after), step: "preview", preview: { before: { title: "Tacos", category: "Dinner", profiles: [] }, after: { description: d } } });
    expect(R.lineChanges(TEXT, after)).toEqual([{ gone: "1. Bake the potatoes." }, { added: "1. Bake the <i>potatoes</i>." }, { gone: "https://example.net/a?b=1_2" }]);
    const html = preview(after);
    expect(html).toMatch(/Remove<\/span><span class="text-words was">https:\/\/example\.net/);
    expect(html).toMatch(/Add<\/span><span class="text-words">1\. Bake the &lt;i&gt;potatoes/);
    expect(html).not.toContain("Rest 10 min");
    expect(preview(null).match(/text-words was/g)).toHaveLength(3);
    expect(preview(Array.from({ length: 30 }, (_v, i) => `new ${i}`).join("\n"))).toContain("and 28 more lines");
  });
});
