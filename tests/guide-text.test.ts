/**
 * Bold, headings and links in the house guide (2026-12-27): the rules in worker/guide-text.ts and the kitchen page's copy of
 * them, and that the two agree. The phone's editor is checked in Chrome (scripts/phone-sizes-chrome.mjs).
 */
import { describe, expect, it } from "vitest";
import { guideHtml, guideLines } from "../worker/guide-text";
// @ts-expect-error: the page's own module, plain JavaScript.
import * as R from "../public/panel-render.mjs";

const CASES = [
  "", "Plain", "One\n\nTwo", "# Dog\nOne scoop", "#1 rule", "#", "# ", "Not # here", "# Dog **food**",
  "**Vet** 555-0123", "a**b**c**d**", "** not **", "**", "****", "2 ** 3 ** 4", "**open", "**two\nlines**",
  "See https://example.com/a_(b).", "(www.example.com/x)", "**https://example.com/a**", "**go https://example.com/a now**", "https://example.com/a**b**",
  "http://example.com", "https://user:pw@example.com", "https://example.com:8080/x", "https://localhost/x", "javascript:alert(1)", "www.", "https://", "WWW.Example.com", "<b>x</b> https://example.com/\"onx=1",
];

describe("the marks", () => {
  it("mean the same on the phone, in the Google Doc and in the kitchen", () => {
    for (const c of CASES) expect(R.guideLines(c), c).toEqual(guideLines(c));
  });

  it("never lose a word", () => {
    for (const c of CASES) {
      const bare = (s: string) => s.replace(/^# +/gm, "").replace(/\*/g, "");
      expect(bare(guideLines(c).map((l) => l.pieces.map((p) => p.text).join("")).join("\n")), c).toBe(bare(c));
    }
  });

  it("read as they look", () => {
    expect(guideLines("# Dog **food**")).toEqual([{ heading: true, pieces: [{ text: "Dog food" }] }]);
    expect(guideLines("#1 rule")[0]!.heading).toBe(false);
    expect(guideLines("a **b c** d")[0]!.pieces).toEqual([{ text: "a " }, { text: "b c", bold: true }, { text: " d" }]);
    expect(guideLines("2 ** 3 ** 4")[0]!.pieces).toEqual([{ text: "2 ** 3 ** 4" }]);
  });

  it("make a link only of a plain https address, without what ends the sentence", () => {
    const urls = (t: string) => guideLines(t).flatMap((l) => l.pieces).flatMap((p) => (p.url ? [[p.text, p.url]] : []));
    expect(urls("See https://example.com/a_(b), then (www.example.com/x).")).toEqual([["https://example.com/a_(b)", "https://example.com/a_(b)"], ["www.example.com/x", "https://www.example.com/x"]]);
    expect(urls("http://example.com https://user:pw@example.com https://example.com:8080/x https://localhost/x javascript:alert(1)")).toEqual([]);
  });

  it("are escaped whatever they hold", () => {
    expect(guideHtml('# <img src=x>\n**<b>** https://example.com/"onx=1')).not.toMatch(/<img|<b><b>|"onx/);
    expect(guideHtml("One\n\nTwo\n\n")).toBe('<p class="g-text">One\n\nTwo</p>');
  });
});
