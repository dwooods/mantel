/** The links the phone offers beside a meal's text (worker/meal-links.ts). */
import { describe, expect, it } from "vitest";
import * as R from "../public/panel-render.mjs";
import { linkButtons, linksIn, shownMealText } from "../worker/meal-links";

const hrefs = (...t: (string | null)[]) => linksIn(...t).map((u) => u.href);

describe("links in a meal's text", () => {
  it("finds https links in the instructions and the note, once each, three at most", () => {
    expect(hrefs("Brown it.\nhttps://a.example.com/x", "see https://a.example.com/x and https://b.example.com/")).toEqual(["https://a.example.com/x", "https://b.example.com/"]);
    expect(hrefs("https://a.example.com https://b.example.com https://c.example.com https://d.example.com")).toHaveLength(3);
    expect(hrefs(null, null)).toEqual([]);
  });

  it("leaves out the sentence's own punctuation, and keeps a bracket the address opened", () => {
    expect(hrefs("(from https://a.example.com/pie).")).toEqual(["https://a.example.com/pie"]);
    expect(hrefs("https://a.example.com/Pie_(dish)")).toEqual(["https://a.example.com/Pie_(dish)"]);
  });

  it("offers nothing that isn't a plain https site", () => {
    for (const t of ["http://a.example.com/", "javascript:alert(1)", "https://bank.example.com@evil.example.net/", "https://a.example.com:8443/", "https://localhost/", "https://", "data:text/html,x"]) expect(hrefs(t), t).toEqual([]);
  });

  it("names the real site, and the address can't leave its attribute", () => {
    const html = linkButtons("https://www.example.com/a'onclick=x&b=1");
    expect(html).toContain(">Open example.com</a>");
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toMatch(/&b=1/);
    expect(linkButtons("https://exаmple.com/")).toContain("Open xn--");
  });

  it("two links to one site say which is which; a site linked once has no number", () => {
    const says = (t: string) => [...linkButtons(t).matchAll(/>([^<]+)<\/a>/g)].map((m) => m[1]);
    expect(says("https://www.example.com/potatoes https://b.example.org/ https://example.com/salad")).toEqual(["Open example.com (1 of 2)", "Open b.example.org", "Open example.com (2 of 2)"]);
    expect(says("https://www.example.com/potatoes https://www.example.com/potatoes")).toEqual(["Open example.com"]);
  });
});

describe("Google Docs links are kept, not shown (David, 2026-12-24)", () => {
  const doc = "https://docs.google.com/document/d/abc123/edit?usp=sharing";
  const cases: [string, string][] = [
    [doc, ""],
    [`Recipe: ${doc}`, ""],
    [`Brown the beef.\nRecipe: ${doc}\nServe hot.`, "Brown the beef.\nServe hot."],
    [`Double the sauce (${doc}).`, "Double the sauce."],
    [`Mom's version ${doc}\nhttps://www.example.com/soup`, "Mom's version\nhttps://www.example.com/soup"],
    [`${doc}\r\n${doc}`, ""],
    ["Brown  it.\n\n(see) https://www.example.com/docs.google.com", "Brown  it.\n\n(see) https://www.example.com/docs.google.com"],
    ["https://docs.google.com.example.net/x", "https://docs.google.com.example.net/x"],
  ];
  it("leaves out the address and a line that only led up to it, the same on the phone and the kitchen screen", () => {
    for (const [text, shown] of cases) {
      expect(shownMealText(text), text).toBe(shown);
      expect(R.shownMealText(text), text).toBe(shown);
    }
    expect(shownMealText(null)).toBe("");
  });
  it("gives it no button, and doesn't count it among the three", () => {
    expect(linkButtons(doc)).toBe("");
    expect(hrefs(doc, `${doc}1 ${doc}2 https://a.example.com/x`)).toEqual(["https://a.example.com/x"]);
  });
  it("the kitchen screen's sheet has no trace of it, and a tap still finds the right link", () => {
    const sites = [{ host: "docs.google.com", kind: "doc" }, { host: "example.com", kind: "recipe" }];
    const text = `${doc}\nhttps://www.example.com/soup`;
    const meal = { dates: ["2026-12-02"], title: "Soup", category: "Dinner", recurring: false, profiles: [], description: text, note: `Recipe: ${doc}` };
    const html = R.renderMealSheet({ date: "2026-12-02", items: [meal], index: null, live: "loading", step: "view" }, [], sites, true);
    expect(html).not.toContain("docs.google");
    expect(html).not.toContain("<h3>Note</h3>");
    expect(html.match(/data-meal-link="/g)).toHaveLength(1);
    expect(R.nthLink(text, sites, 0)?.url).toBe("https://www.example.com/soup");
    const only = R.renderMealSheet({ date: "2026-12-02", items: [{ ...meal, description: doc, note: null }], index: null, live: "loading", step: "view" }, [], sites, true);
    expect(only).toContain("sheet-small");
  });
});
