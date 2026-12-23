/** The links the phone offers beside a meal's text (worker/meal-links.ts). */
import { describe, expect, it } from "vitest";
import { linkButtons, linksIn } from "../worker/meal-links";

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
});
