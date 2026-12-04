/**
 * Links in family text (David, 2026-12-02): only an https link whose host is on the Pi's allowlist
 * opens on the wall, as a button naming the site and never an <a>; everything else stays plain,
 * escaped text. The Pi's rule (src/link-sites.ts) and the page's (public/panel-render.mjs) must agree.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadLinkSites, matchLink, parseLinkSites } from "../src/link-sites.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const SITES = [{ host: "recipes.example.com", kind: "recipe" as const }, { host: "example.org", kind: "recipe" as const }];

describe("the allowlist file", () => {
  it("keeps good entries, lower-cases hosts, drops the rest with a reason", () => {
    const { sites, problems } = parseLinkSites(JSON.stringify([
      { host: "Example.org", kind: "recipe" },
      { host: "example.org", kind: "recipe" },
      { host: "video.example.net", kind: "video" },
      { host: "192.168.1.50", kind: "recipe" },
      { host: "localhost", kind: "recipe" },
      { host: "https://example.com/", kind: "recipe" },
      { host: "docs.example.com", kind: "doc" },
      { host: "shop.example.com", kind: "shop" },
      "example.com",
    ]));
    expect(sites).toEqual([{ host: "example.org", kind: "recipe" }, { host: "video.example.net", kind: "video" }, { host: "docs.example.com", kind: "doc" }]);
    expect(problems).toHaveLength(6);
    expect(problems.join("\n")).toContain('shop.example.com has kind "shop"');
  });
  it("fails closed: not JSON, not a list, a missing file or no file set all mean no sites", () => {
    expect(parseLinkSites("{").sites).toEqual([]);
    expect(parseLinkSites('{"host":"example.org","kind":"recipe"}').sites).toEqual([]);
    const lines: string[] = [];
    expect(loadLinkSites("/nonexistent/link-sites.json", (l) => lines.push(l))).toEqual([]);
    expect(lines.join("\n")).toMatch(/cannot be read/);
    expect(loadLinkSites(null)).toEqual([]);
  });
  it("reads a real file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "links-"));
    const file = path.join(dir, "link-sites.json");
    fs.writeFileSync(file, JSON.stringify([{ host: "example.org", kind: "recipe" }]));
    expect(loadLinkSites(file)).toEqual([{ host: "example.org", kind: "recipe" }]);
  });
});

// Every case is checked by the Pi's rule and the page's rule, and they must give the same answer.
const CASES: [string, boolean][] = [
  ["https://recipes.example.com/pasta", true],
  ["https://example.org/a?b=c#d", true],
  ["https://www.example.org/x", true],
  ["https://EXAMPLE.ORG/x", true],
  ["http://example.org/x", false],
  ["https://example.org:8443/x", false],
  ["https://user@example.org/x", false],
  ["https://example.org@evil.example.net/x", false],
  ["https://example.org.evil.example.net/x", false],
  ["https://notexample.org/x", false],
  ["https://example.com/x", false],
  ["https://other.example.com/x", false],
  ["https://exämple.org/x", false],
  ["javascript:alert(1)//example.org", false],
  ["https://example.org./x", false],
];

describe("which links open", () => {
  for (const [link, opens] of CASES) {
    it(`${link} ${opens ? "opens" : "stays text"} on the Pi and on the page alike`, () => {
      expect(matchLink(link, SITES) !== null).toBe(opens);
      expect(R.linkSite(link, SITES) !== null).toBe(opens);
    });
  }
  it("no sites, no links", () => {
    expect(R.linkSite("https://example.org/x", [])).toBeNull();
    expect(matchLink("https://example.org/x", [])).toBeNull();
  });
});

describe("text with links", () => {
  const text = "Bake it (see https://example.org/ziti).\nAlso http://example.org/x and https://example.com/y.";
  it("splits out only the openable link, leaving the full stop and bracket as text", () => {
    expect(R.linkPieces(text, SITES)).toEqual([
      { text: "Bake it (see " },
      { url: "https://example.org/ziti", host: "example.org", kind: "recipe" },
      { text: ").\nAlso http://example.org/x and https://example.com/y." },
    ]);
  });
  it("finds the nth link again from the text", () => {
    const two = "https://example.org/a then https://evil.example.net/b then https://www.example.org/c";
    expect(R.nthLink(two, SITES, 0).url).toBe("https://example.org/a");
    expect(R.nthLink(two, SITES, 1).url).toBe("https://www.example.org/c");
    expect(R.nthLink(two, SITES, 2)).toBeNull();
    expect(R.nthLink(two, SITES, -1)).toBeNull();
  });
  it("a link becomes a button naming the site; its address is not in the markup", () => {
    const html = R.linkedText("Recipe: https://www.example.org/ziti?x=<b>", SITES, "description");
    expect(html).toBe('Recipe: <button type="button" class="link-chip" data-meal-link="0" data-meal-link-field="description">Recipe on example.org &rsaquo;</button>&lt;b&gt;');
    expect(html).not.toContain("https://");
    expect(html).not.toMatch(/<a\b/);
  });
  it("text around a link is escaped, and a link-shaped trick stays text", () => {
    const html = R.linkedText('<img src=x onerror=alert(1)> https://example.org/"onmouseover="x https://example.org@evil.example.net/', SITES, "note");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain("https://example.org@evil.example.net/");
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).not.toContain('"onmouseover');
  });
});

describe("the meal sheet", () => {
  const meal = { dates: ["2026-12-02"], title: "Sliders", category: "Dinner", recurring: false, profiles: [],
    description: "Make these: https://example.org/sliders", note: "Or https://example.com/other" };
  const open = (sites: object[]) => R.renderMealSheet({ date: "2026-12-02", items: [meal], index: null, live: "loading", step: "view" }, [], sites);
  it("shows an allowlisted link as a button and leaves others as text", () => {
    const html = open(SITES);
    expect(html).toContain('data-meal-link="0" data-meal-link-field="description"');
    expect(html).toContain("Or https://example.com/other");
    expect(html).not.toMatch(/<a\b/);
  });
  it("with no allowlist every link is text, as before", () => {
    expect(open([])).not.toContain("link-chip");
  });
  it("each kind of site names itself on the button", () => {
    const sites = [{ host: "example.org", kind: "recipe" }, { host: "video.example.net", kind: "video" }, { host: "docs.example.com", kind: "doc" }];
    const html = R.linkedText("a https://www.example.org/x b https://video.example.net/w?v=1 c https://docs.example.com/d", sites, "note");
    expect(html).toContain("Recipe on example.org");
    expect(html).toContain("Video on video.example.net");
    expect(html).toContain("Doc on docs.example.com");
  });
  it("the meal sheet no longer has a recipe view of its own", () => {
    const html = R.renderMealSheet({ date: "2026-12-02", items: [meal], index: null, live: "loading", step: "view", viewer: { status: "ok" } }, [], SITES);
    expect(html).toContain("Sliders");
    expect(R.renderRecipeView).toBeUndefined();
  });
});

describe("the viewer's Close bar", () => {
  it("names the site, never the path, and always has Close", () => {
    for (const status of ["opening", "open", "failed"]) {
      const html = R.renderViewerBar({ status, host: "example.org" });
      expect(html).toContain('data-viewer="close"');
      expect(html).toContain("example.org");
    }
    expect(R.renderViewerBar({ status: "open", host: "example.org" })).toContain("Showing example.org");
    expect(R.renderViewerBar(null)).toBe("");
  });
  it("escapes the host", () => {
    expect(R.renderViewerBar({ status: "open", host: "<b>x" })).toContain("&lt;b&gt;x");
  });
});
