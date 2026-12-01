/**
 * Previews and confirmations are easy to read (David, 2026-11-22, after the first repeating-meal
 * test): the values are in plain weight, only the name of the meal or event is bold, and the
 * first dates of a repeat are one to a line instead of run together with dots.
 *
 * Each test names the production change that would make it fail.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const css = readFileSync(new URL("../public/panel.css", import.meta.url), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  return at === -1 ? "" : css.slice(at, css.indexOf("}", at) + 1);
};
const bolds = (html: string) => [...html.matchAll(/<dt>([^<]*)<\/dt><dd class="check-name">/g)].map((m) => m[1]);

const MEAL = {
  step: "add-preview", busy: false, error: null,
  preview: {
    title: "Soup", date: "2027-03-01", category: "Dinner", profiles: ["Alex"],
    repeat: { every: "week", interval: 2, weekdays: ["MO", "WE"], until: "2027-03-31" },
    occurrences: { first: ["2027-03-01", "2027-03-03", "2027-03-15", "2027-03-17", "2027-03-29"], last: "2027-03-31" },
    notices: [],
  },
};
const EVENT = { title: "Book club", start: "2026-11-13T19:00:00-08:00", end: "2026-11-13T20:00:00-08:00", allDay: false, location: "Library", profiles: ["Alex"], calendar: "Our calendar" };

describe("the add-meal preview", () => {
  const html = R.renderMealSheet(MEAL) as string;

  it("bolds only the meal's name (fails if every value stayed bold, or the name lost its weight)", () => {
    expect(bolds(html)).toEqual(["Meal"]);
    expect(html).toContain('<dt>Meal</dt><dd class="check-name">Soup</dd>');
    expect(html).toMatch(/<dt>Kind<\/dt><dd>Dinner<\/dd>/);
    expect(html).toMatch(/<dt>For<\/dt><dd>Alex<\/dd>/);
  });

  it("puts each of the first dates on its own line (fails if they were joined with dots again)", () => {
    for (const d of ["Mon, Mar 1", "Wed, Mar 3", "Mon, Mar 15", "Wed, Mar 17", "Mon, Mar 29"]) {
      expect(html, d).toContain(`<span class="check-line">${d}</span>`);
    }
    expect(html).not.toContain(" · ");
    const first = /<dt>First<\/dt><dd>([\s\S]*?)<\/dd>/.exec(html)![1]!;
    expect(first.match(/<span class="check-line">/g)?.length).toBe(5);
  });

  it("shows the last date the same way, with its year", () => {
    expect(html).toMatch(/<dt>Last<\/dt><dd><span class="check-line">Wed, Mar 31, 2027<\/span><\/dd>/);
  });

  it("still shows no more than the first five dates, and escapes what it draws", () => {
    const many = { ...MEAL, preview: { ...MEAL.preview, title: "<i>Soup</i>", occurrences: { ...MEAL.preview.occurrences, first: [...MEAL.preview.occurrences.first, "2027-03-31"] } } };
    const out = R.renderMealSheet(many) as string;
    expect(out.match(/<span class="check-line">/g)?.length).toBe(6);
    expect(out).toContain("&lt;i&gt;Soup&lt;/i&gt;");
    expect(out).not.toContain("<i>Soup");
  });

  it("a one-off has no First or Last, and its name is still the only bold value", () => {
    const one = R.renderMealSheet({ ...MEAL, preview: { ...MEAL.preview, repeat: null, occurrences: null } }) as string;
    expect(one).not.toMatch(/First|Last|check-line/);
    expect(bolds(one)).toEqual(["Meal"]);
  });
});

describe("the other previews", () => {
  it("the add-event preview bolds only the title", () => {
    const n = R.newAdd("2026-11-12", 600);
    n.step = "preview";
    n.preview = EVENT;
    const html = R.renderAdd(n, TZ) as string;
    expect(bolds(html)).toEqual(["Title"]);
    expect(html).toMatch(/<dt>When<\/dt><dd>/);
    expect(html).toMatch(/<dt>Calendar<\/dt><dd>Our calendar<\/dd>/);
  });

  it("both delete confirmations bold only the name", () => {
    const item = { id: "1", date: "2026-11-12", version: "0123456789abcdef", ...EVENT, allDay: false, recurring: false, editable: true };
    const ev = R.renderDay({ date: "2026-11-12", step: "confirm", action: "delete", scope: "one", items: [item], index: 0, preview: { before: item, scope: "one" } }, TZ) as string;
    expect(bolds(ev)).toEqual(["Title"]);
    const meal = R.renderMealSheet({ date: "2026-11-12", items: [{ dates: ["2026-11-12"], title: "Tacos", category: "Dinner", recurring: false }], index: 0, step: "confirm", scope: "one", preview: { before: { title: "Tacos", category: "Dinner", profiles: [] } } }) as string;
    expect(bolds(meal)).toEqual(["Meal"]);
  });
});

describe("the style", () => {
  it("values are plain weight, the name is bold, and a date line is a block (fails if the old bold rule came back)", () => {
    expect(rule(".check dd")).not.toMatch(/font-weight:\s*(600|700|bold)/);
    expect(rule(".check dd.check-name")).toMatch(/font-weight:\s*600/);
    expect(rule(".check .check-line")).toMatch(/display:\s*block/);
  });
});
