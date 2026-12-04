/**
 * The viewer's guard (src/viewer-guard.ts): written from the allowlist, loaded into the viewer only.
 * Whether Chromium enforces it is checked by scripts/viewer-guard-chrome.mjs and on the Pi.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { guardRules, writeGuard } from "../src/viewer-guard.js";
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
