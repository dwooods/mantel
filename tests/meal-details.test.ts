/**
 * Step 2 of the meal sheet (David, 2026-11-19; library 1.27.0): each meal's instructions, note and
 * people. Free text a person wrote: escaped, line breaks kept, links shown as text and never made
 * into links (a tapped link would strand the kiosk on another site).
 */
import { describe, expect, it } from "vitest";
import { parseWeek } from "../src/week.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const base = (meals: object[]) => ({
  generatedAt: "", timezone: "America/Los_Angeles", today: "2026-11-19", range: { from: "2026-11-15", to: "2026-11-28" },
  sources: { skylight: "ok", google: "ok" }, profiles: { status: "ok", items: [] }, events: { status: "ok", items: [] }, meals: { status: "ok", items: meals },
});

describe("the Pi keeps the new meal fields, capped", () => {
  it("keeps description, note and people; drops anything else", () => {
    const w = parseWeek(base([{ dates: ["2026-11-19"], title: "Ziti", category: "Dinner", recurring: false, description: "Step 1\nStep 2", note: "Eat by 5:45", profiles: ["Alex", "Sam"], id: "701", version: "x" }]))!;
    expect(w.meals.items[0]).toEqual({ dates: ["2026-11-19"], title: "Ziti", category: "Dinner", recurring: false, description: "Step 1\nStep 2", note: "Eat by 5:45", profiles: ["Alex", "Sam"], repeat: null });
  });
  it("caps the text at 5,000 characters and treats a missing field as none", () => {
    const w = parseWeek(base([{ dates: ["2026-11-19"], title: "Ziti", category: "Dinner", description: "x".repeat(6000) }]))!;
    expect(w.meals.items[0]!.description).toHaveLength(5000);
    expect(w.meals.items[0]!.note).toBeNull();
    expect(w.meals.items[0]!.profiles).toEqual([]);
  });
});

describe("the meal sheet shows them", () => {
  const meal = { dates: ["2026-11-19"], title: "Tofu baked ziti", category: "Dinner", recurring: true, profiles: ["Alex"],
    description: "Baked ziti with tofu\nhttps://www.example.com/recipe\n<script>alert(1)</script>", note: "Eat by 5:45." };
  const html = R.renderMealSheet({ date: "2026-11-19", items: [meal], index: null });

  it("who it is for, the instructions and the note, each under a plain heading", () => {
    expect(html).toContain("For Alex");
    expect(html).toMatch(/<h3>Instructions<\/h3><p class="meal-text-block">Baked ziti with tofu/);
    expect(html).toMatch(/<h3>Note<\/h3><p class="meal-text-block">Eat by 5:45\.<\/p>/);
  });
  it("escapes the text and never makes a link", () => {
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toMatch(/<a\b/);
    expect(html).toContain("https://www.example.com/recipe");
  });
  it("keeps line breaks (the CSS shows them; the text is not split into markup)", () => {
    expect(html).toContain("Baked ziti with tofu\nhttps://");
  });
  it("leaves out what is empty: no heading for a missing note or instructions, no 'For' when unassigned", () => {
    const bare = R.renderMealSheet({ date: "2026-11-19", items: [{ ...meal, description: null, note: null, profiles: [] }], index: null });
    expect(bare).not.toContain("Instructions");
    expect(bare).not.toContain("<h3>Note");
    expect(bare).not.toContain("For ");
  });
});

describe("a meal with instructions or a note gets the wide sheet (David, 2026-11-20: a long recipe should not scroll)", () => {
  const base = { dates: ["2026-11-20"], title: "Grilled ribeye", category: "Dinner", recurring: false, profiles: [] };
  const open = (m: object) => R.renderMealSheet({ date: "2026-11-20", items: [m], index: null, live: "loading", step: "view" });
  it("wide when there is text to read; narrow when there is none", () => {
    expect(open({ ...base, description: "Reverse sear.\nStep 2", note: null })).toMatch(/^<div class="sheet sheet-meal">/);
    expect(open({ ...base, description: null, note: "Out tonight" })).toMatch(/^<div class="sheet sheet-meal">/);
    expect(open({ ...base, description: null, note: null })).toMatch(/^<div class="sheet sheet-small">/);
    expect(open({ ...base, description: "  ", note: "" })).toMatch(/^<div class="sheet sheet-small">/);
  });
  it("the sheet's other steps keep their own sizes", () => {
    const live = [{ id: "1", date: "2026-11-20", version: "0123456789abcdef", ...base, detached: false, description: "x", note: null }];
    expect(R.renderMealSheet({ date: "2026-11-20", items: [{ ...base, description: "x" }], index: null, live, step: "confirm", preview: { before: { title: "Grilled ribeye", category: "Dinner" } } })).toMatch(/^<div class="sheet sheet-small">/);
  });
});

describe("ratings on the open meal (David, 2026-12-24: rated on phones, shown here)", () => {
  const item = { dates: ["2026-11-19"], title: "Ziti", category: "Dinner", recurring: false, detached: false, description: null, note: null, profiles: [] };
  const sheet = (rating?: object) => R.renderMealSheet({ date: "2026-11-19", items: [item], index: null, live: [{ ...item, id: "1", date: "2026-11-19", version: "0123abcd", ...(rating ? { rating } : {}) }] });
  it("names who liked it and who didn't, escaped, and says nothing on an unrated meal", () => {
    const html = sheet({ up: ["Alex", "<b>Sam"], down: ["Jo"] });
    expect(html).toContain("Liked by Alex, &lt;b&gt;Sam");
    expect(html).toContain("Not liked by Jo");
    expect(sheet({ up: ["Alex"], down: [] })).not.toContain("Not liked by");
    expect(sheet()).not.toMatch(/liked by/i);
  });
});

describe("the dish's photo on the open meal (David, 2026-12-24)", () => {
  const item = { dates: ["2026-11-19"], title: "Ziti", category: "Dinner", recurring: false, detached: false, description: null, note: null, profiles: [] };
  const sheet = (photo?: string) => R.renderMealSheet({ date: "2026-11-19", items: [item], index: null, live: [{ ...item, id: "1", date: "2026-11-19", version: "0123abcd", ...(photo ? { photo } : {}) }] });
  it("shows it from the Pi in the wide sheet; no photo, or a name that isn't one, shows none", () => {
    const name = `${"0f".repeat(16)}.jpg`;
    expect(sheet(name)).toContain(`src="/api/meals/photo/${name}"`);
    expect(sheet(name)).toMatch(/^<div class="sheet sheet-meal">/);
    for (const no of [undefined, "https://example.com/a.jpg", `"><b>.jpg`]) {
      expect(sheet(no)).not.toContain("<img");
      expect(sheet(no)).toMatch(/^<div class="sheet sheet-small">/);
    }
  });
});
