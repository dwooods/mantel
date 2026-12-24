/**
 * The viewer's guard (src/viewer-guard.ts): written from the allowlist, loaded into the viewer only.
 * Whether Chromium enforces it is checked by scripts/viewer-guard-chrome.mjs and on the Pi.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GUARD_BACKGROUND, GUARD_MANIFEST, GUARD_PAGE_LIMITS, guardPageLimits, guardRules, writeGuard } from "../src/viewer-guard.js";
import { Viewer, viewerArgs } from "../src/viewer.js";
import { viewerUrl } from "../src/link-sites.js";

describe("the guard's rules", () => {
  it("block every top-level page except the listed hosts", () => {
    const rules = guardRules([{ host: "example.org", kind: "recipe" }, { host: "video.example.net", kind: "video" }, { host: "example.org", kind: "recipe" }]) as Array<Record<string, any>>;
    expect(rules[0]).toEqual({ id: 1, priority: 1, action: { type: "block" }, condition: { resourceTypes: ["main_frame"] } });
    expect(rules[1].action).toEqual({ type: "allow" });
    expect(rules[1].priority).toBeGreaterThan(rules[0].priority);
    expect(rules[1].condition).toEqual({ requestDomains: ["example.org", "video.example.net"], resourceTypes: ["main_frame"] });
  });
  it("with no sites, block everything (no empty allow rule)", () => {
    expect(guardRules([])).toHaveLength(1);
  });
});

describe("writing the guard", () => {
  it("writes the four files, owner-only, and replaces old rules", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-"));
    const g = path.join(dir, "guard");
    writeGuard(g, [{ host: "example.org", kind: "recipe" }]);
    writeGuard(g, [{ host: "example.net", kind: "recipe" }]);
    expect(fs.readdirSync(g).sort()).toEqual(["background.js", "manifest.json", "page-limits.js", "rules.json"]);
    expect(fs.readFileSync(path.join(g, "rules.json"), "utf8")).toContain("example.net");
    expect(fs.readFileSync(path.join(g, "rules.json"), "utf8")).not.toContain("example.org");
    expect(fs.statSync(path.join(g, "rules.json")).mode & 0o077).toBe(0);
    const m = JSON.parse(fs.readFileSync(path.join(g, "manifest.json"), "utf8"));
    expect(m.manifest_version).toBe(3);
    expect(m.content_scripts[0]).toMatchObject({ run_at: "document_start", all_frames: true, world: "MAIN" });
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("loading extensions into the viewer", () => {
  it("loads only the given absolute folders, and nothing else", () => {
    const args = viewerArgs("https://example.org/a", "/p", ["/g", "/a"]);
    expect(args).toContain("--load-extension=/g,/a");
    expect(args).toContain("--disable-extensions-except=/g,/a");
  });
  it("drops a relative path or one with a comma", () => {
    const args = viewerArgs("https://example.org/a", "/p", ["/g", "rel", "/x,/y"]);
    expect(args).toContain("--load-extension=/g");
  });
  it("no folders, no extension flags", () => {
    expect(viewerArgs("https://example.org/a", "/p").some((a) => a.includes("extension"))).toBe(false);
  });
});

describe("YouTube opens only the video's player (David, 2026-12-02)", () => {
  const ID = "abcDEF12_-x";
  const PLAYER = "http://127.0.0.1:8787/player.html";
  it("turns every form of a video link into the wall's own player page", () => {
    for (const link of [`https://www.youtube.com/watch?v=${ID}&list=x`, `https://youtu.be/${ID}`, `https://m.youtube.com/watch?v=${ID}`, `https://www.youtube.com/shorts/${ID}`, `https://www.youtube.com/live/${ID}`, `https://www.youtube.com/embed/${ID}`]) {
      expect(viewerUrl(new URL(link))).toBe(`${PLAYER}?v=${ID}`);
    }
    expect(viewerUrl(new URL(`https://youtu.be/${ID}?t=90`))).toBe(`${PLAYER}?v=${ID}&start=90`);
    expect(viewerUrl(new URL(`https://youtu.be/${ID}`), "http://127.0.0.1:9000/player.html")).toBe(`http://127.0.0.1:9000/player.html?v=${ID}`);
  });
  it("refuses YouTube pages that are not one video", () => {
    for (const link of ["https://www.youtube.com/", "https://www.youtube.com/@somechannel", "https://www.youtube.com/results?search_query=x", "https://www.youtube.com/watch?v=short", `https://www.youtube.com/watch?v=${ID}x`, "https://youtu.be/"]) {
      expect(viewerUrl(new URL(link))).toBeNull();
    }
  });
  it("leaves other sites as linked", () => {
    expect(viewerUrl(new URL("https://www.example.org/r?x=1"))).toBe("https://www.example.org/r?x=1");
  });
  it("the guard lets no YouTube page load at the top, only the wall's player page", () => {
    const rules = guardRules([{ host: "example.org", kind: "recipe" }, { host: "youtube.com", kind: "video" }, { host: "youtu.be", kind: "video" }]) as Array<Record<string, any>>;
    expect(rules[1].condition.requestDomains).toEqual(["example.org"]);
    const re = new RegExp(rules[2].condition.regexFilter);
    expect(re.test(`${PLAYER}?v=${ID}`)).toBe(true);
    expect(re.test(`${PLAYER}?v=${ID}&start=90`)).toBe(true);
    for (const u of ["https://www.youtube.com/", `https://www.youtube.com/watch?v=${ID}`, `https://www.youtube.com/embed/${ID}`, `${PLAYER}?v=${ID}&next=https://example.net`, `http://127.0.0.1:8787/?v=${ID}`, `http://127.0.0.1x8787/player.html?v=${ID}`, `http://127.0.0.1:8787/playerxhtml?v=${ID}`]) expect(re.test(u)).toBe(false);
  });
  it("the viewer opens the player, and refuses a YouTube page that is not a video", () => {
    const spawned: string[] = [];
    const v = new Viewer({ sites: () => [{ host: "youtube.com", kind: "video" }], profileDir: "/p", idleMs: 1000, spawn: (u) => { spawned.push(u); return { pid: 1, once: () => undefined }; }, kill: () => undefined });
    expect(v.open(`https://www.youtube.com/watch?v=${ID}`)).toEqual({ ok: true });
    expect(v.open("https://www.youtube.com/")).toEqual({ ok: false, reason: "not_allowed" });
    expect(spawned).toEqual([`http://127.0.0.1:8787/player.html?v=${ID}`]);
  });
});

describe("a Google Doc opens read-only (David, 2026-12-03: 'most the time we are not editing, just viewing')", () => {
  const u = (s: string) => viewerUrl(new URL(s));
  it("opens a doc, sheet or slides link at its /preview page, whatever the link ends with", () => {
    expect(u("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp_q-rs/edit")).toBe("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp_q-rs/preview");
    expect(u("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp_q-rs/edit?usp=sharing#heading=h.x")).toBe("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp_q-rs/preview");
    expect(u("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp_q-rs/edit#gid=0")).toBe("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp_q-rs/preview");
    expect(u("https://docs.google.com/presentation/d/1AbCdEfGhIjKlMnOp_q-rs")).toBe("https://docs.google.com/presentation/d/1AbCdEfGhIjKlMnOp_q-rs/preview");
  });
  it("leaves other docs.google.com pages and other sites as linked", () => {
    expect(u("https://docs.google.com/forms/d/e/abc/viewform")).toBe("https://docs.google.com/forms/d/e/abc/viewform");
    expect(u("https://example.org/document/d/1AbCdEfGhIjKlMnOp_q-rs/edit")).toBe("https://example.org/document/d/1AbCdEfGhIjKlMnOp_q-rs/edit");
  });
  it("only the exact host: a look-alike is not rewritten", () => {
    expect(u("https://docs.google.com.example.org/document/d/1AbCdEfGhIjKlMnOp_q-rs/edit")).toBe("https://docs.google.com.example.org/document/d/1AbCdEfGhIjKlMnOp_q-rs/edit");
  });
});

describe("full screen (David, 2026-12-24: \"is there a way to enable full screen?\")", () => {
  /** Runs the page script on `url`; says whether the page may go full screen. */
  function allowed(script: string, url: string, top = true): boolean {
    class Element {}
    class Document {}
    const real = () => Promise.resolve();
    Object.defineProperty(Element.prototype, "requestFullscreen", { value: real, configurable: true });
    const win: Record<string, unknown> = { addEventListener: () => undefined };
    win.top = top ? win : {};
    const doc = { addEventListener: () => undefined, exitFullscreen: () => Promise.resolve() };
    new Function("window", "document", "location", "Element", "Document", script)(win, doc, new URL(url), Element, Document);
    return (Element.prototype as unknown as { requestFullscreen: unknown }).requestFullscreen === real;
  }
  const script = guardPageLimits(["youtube.com", "192.168.1.50"]);
  it("is on for an Apps host and its subdomains, at the top of the window", () => {
    expect(allowed(script, "https://www.youtube.com/watch?v=x")).toBe(true);
    expect(allowed(script, "http://192.168.1.50:32400/web")).toBe(true);
  });
  it("is off everywhere else: a recipe, a look-alike host, YouTube's player in a frame, no Apps", () => {
    expect(allowed(script, "https://example.org/recipe")).toBe(false);
    expect(allowed(script, "https://notyoutube.com/")).toBe(false);
    expect(allowed(script, "https://youtube.com.example.net/")).toBe(false);
    expect(allowed(script, "https://www.youtube.com/embed/x", false)).toBe(false);
    expect(allowed(GUARD_PAGE_LIMITS, "https://www.youtube.com/")).toBe(false);
  });
  it("the guard on the Pi gets the Apps' web hosts, never the link list's", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-"));
    writeGuard(dir, [{ host: "example.org", kind: "recipe" }], undefined, false, ["youtube.com"]);
    const written = fs.readFileSync(path.join(dir, "page-limits.js"), "utf8");
    expect(allowed(written, "https://www.youtube.com/")).toBe(true);
    expect(allowed(written, "https://example.org/")).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("the guard also goes into a page that loaded before it did, and only once", () => {
    // Chromium can load the first page before the extension (seen under labwc, 2026-12-24): then nothing on it was
    // limited, and full screen had no way out.
    const done: { target: unknown; files: string[]; world: string }[] = [];
    const woken: (() => Promise<void>)[] = [];
    const on = { addListener: () => undefined };
    const chrome = {
      tabs: { onCreated: on, query: async () => [{ id: 7 }] },
      downloads: { onCreated: on },
      runtime: { onInstalled: { addListener: (f: () => Promise<void>) => woken.push(f) }, onStartup: { addListener: (f: () => Promise<void>) => woken.push(f) } },
      scripting: { executeScript: async (x: (typeof done)[number]) => { done.push(x); } },
    };
    new Function("chrome", GUARD_BACKGROUND)(chrome);
    expect(woken).toHaveLength(2);
    return woken[1]!().then(() => {
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ target: { tabId: 7, allFrames: true }, files: ["page-limits.js"], world: "MAIN" });
      expect(GUARD_MANIFEST.permissions).toContain("scripting");
      let listeners = 0;
      const win: Record<string, unknown> = { addEventListener: () => { listeners++; } };
      win.top = win;
      const doc = { addEventListener: () => { listeners++; }, exitFullscreen: () => Promise.resolve() };
      const run = () => new Function("window", "document", "location", "Element", "Document", script)(win, doc, new URL("https://www.youtube.com/"), class {}, class {});
      run();
      const once = listeners;
      run();
      expect(once).toBeGreaterThan(0);
      expect(listeners).toBe(once);
    });
  });
});
