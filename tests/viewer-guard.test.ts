/**
 * The viewer's guard (src/viewer-guard.ts): written from the allowlist, loaded into the viewer only.
 * Whether Chromium enforces it is checked by scripts/viewer-guard-chrome.mjs and on the Pi.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GUARD_FULL_BAR, GUARD_MANIFEST, GUARD_PAGE_LIMITS, guardBackground, guardOrigin, guardPageLimits, guardRules, writeGuard } from "../src/viewer-guard.js";
import { createScreenServer } from "../src/screen.js";
import { VolumeService } from "../src/volume.js";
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
  it("writes the five files, owner-only, and replaces old rules", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-"));
    const g = path.join(dir, "guard");
    writeGuard(g, [{ host: "example.org", kind: "recipe" }]);
    writeGuard(g, [{ host: "example.net", kind: "recipe" }]);
    expect(fs.readdirSync(g).sort()).toEqual([expect.stringMatching(/^background-[0-9a-f]{12}\.js$/), "full-bar.js", "manifest.json", "page-limits.js", "rules.json"]);
    expect(fs.readFileSync(path.join(g, "rules.json"), "utf8")).toContain("example.net");
    expect(fs.readFileSync(path.join(g, "rules.json"), "utf8")).not.toContain("example.org");
    expect(fs.statSync(path.join(g, "rules.json")).mode & 0o077).toBe(0);
    const m = JSON.parse(fs.readFileSync(path.join(g, "manifest.json"), "utf8"));
    expect(m.manifest_version).toBe(3);
    expect(m.content_scripts[0]).toMatchObject({ run_at: "document_start", all_frames: true, world: "MAIN" });
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("the guard's version and background script name (Chromium keeps the old script in a kept profile until both change)", () => {
  const read = (g: string) => {
    const m = JSON.parse(fs.readFileSync(path.join(g, "manifest.json"), "utf8"));
    expect(fs.readdirSync(g).filter((f) => f.startsWith("background"))).toEqual([m.background.service_worker]);
    for (const n of m.version.split(".")) expect(Number(n)).toBeLessThan(65536);
    return { version: m.version as string, script: m.background.service_worker as string };
  };
  it("both stay for the same guard, and both change when any part of it does", () => {
    const g = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "guard-")), "guard");
    fs.mkdirSync(g);
    fs.writeFileSync(path.join(g, "background.js"), "// from before the names changed");
    const a = read(writeGuard(g, [{ host: "example.org", kind: "recipe" }]));
    expect(read(writeGuard(g, [{ host: "example.org", kind: "recipe" }]))).toEqual(a);
    const others = [
      read(writeGuard(g, [{ host: "example.net", kind: "recipe" }])),
      read(writeGuard(g, [{ host: "example.org", kind: "recipe" }], undefined, false, [], "http://127.0.0.1:9999")),
      read(writeGuard(g, [{ host: "example.org", kind: "recipe" }], undefined, false, ["apps.example"])),
    ];
    for (const o of others) { expect(o.version).not.toBe(a.version); expect(o.script).not.toBe(a.script); }
    fs.rmSync(path.dirname(g), { recursive: true, force: true });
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
    const done: { files: string[]; world?: string; target: unknown }[] = [];
    const woken: (() => Promise<void>)[] = [];
    const wake = { addListener: (f: () => Promise<void>) => woken.push(f) };
    const on = { addListener: () => undefined };
    const chrome = {
      tabs: { onCreated: on, query: async () => [{ id: 7 }] },
      downloads: { onCreated: on },
      runtime: { onInstalled: wake, onStartup: wake, onMessage: on },
      scripting: { executeScript: async (x: (typeof done)[number]) => { done.push(x); } },
    };
    new Function("chrome", guardBackground())(chrome);
    expect(woken).toHaveLength(2);
    return woken[1]!().then(() => {
      expect(done.map((d) => [d.files[0], d.world])).toEqual([["page-limits.js", "MAIN"], ["full-bar.js", undefined]]);
      expect(GUARD_MANIFEST.permissions).toContain("scripting");
      let listeners = 0;
      const win = { addEventListener: () => { listeners++; } };
      const doc = { addEventListener: () => { listeners++; } };
      const scope: Record<string, unknown> = {};
      const run = () => new Function("window", "document", "globalThis", GUARD_FULL_BAR)(win, doc, scope);
      run();
      const once = listeners;
      run();
      expect(once).toBeGreaterThan(0);
      expect(listeners).toBe(once);
      // The limits too: window.open is replaced once, not again.
      const page: Record<string, unknown> = {};
      page.top = page;
      const limit = () => new Function("window", "document", "location", "Element", "Document", script)(page, { addEventListener: () => { listeners++; } }, new URL("https://www.youtube.com/"), class {}, class {});
      limit();
      const first = listeners;
      limit();
      expect(listeners).toBe(first);
    });
  });
});

describe("the bar over a full-screen video asks the screen service (David, 2026-12-24)", () => {
  const WALL = "http://127.0.0.1:8787";
  const GUARD = "chrome-extension://" + "a".repeat(32);
  async function setup(guard: string | undefined, run: (ask: (path: string, origin?: string, method?: string) => Promise<{ status: number; body: any }>, sets: number[], viewer: Viewer) => Promise<void>) {
    const sets: number[] = [];
    let now = 1;
    const volume = new VolumeService({ scope: "wall", target: { read: async () => now, set: async (v: number) => { now = v; sets.push(Math.round(v * 100)); return true; } } as never });
    const viewer = new Viewer({ sites: () => [], web: () => [{ title: "YouTube", url: "https://www.youtube.com/", hosts: ["youtube.com"] }], profileDir: "/p", idleMs: 60_000, spawn: () => ({ pid: undefined, once: () => undefined }), kill: () => undefined });
    viewer.openWeb(0);
    await volume.request(70);
    const server = createScreenServer({} as never, { origin: WALL, port: 8788, viewer, volume, guardOrigin: guard });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const ask = (p: string, origin?: string, method = "POST") => new Promise<{ status: number; body: any }>((resolve, reject) => {
      const q = http.request({ host: "127.0.0.1", port, path: p, method, headers: { host: "127.0.0.1:8788", ...(origin ? { origin } : {}) } }, (r) => {
        let t = "";
        r.on("data", (c) => (t += c));
        r.on("end", () => resolve({ status: r.statusCode!, body: t ? JSON.parse(t) : null }));
      });
      q.on("error", reject);
      q.end();
    });
    try { await run(ask, sets, viewer); } finally { await new Promise((r) => server.close(r)); }
  }
  it("says what is open and how loud, sets the volume, and tells the wall until the wall has it", () => setup(GUARD, async (ask, sets) => {
    expect((await ask("/viewer/bar", GUARD)).body).toEqual({ host: "YouTube", volume: 70 });
    expect((await ask("/viewer", WALL, "GET")).body).not.toHaveProperty("barVolume");
    expect((await ask("/viewer/bar?do=volume&level=60", GUARD)).body).toEqual({ host: "YouTube", volume: 60 });
    expect(sets.at(-1)).toBe(60);
    expect((await ask("/viewer", WALL, "GET")).body.barVolume).toBe(60);
    // The wall's own ask with the old level must not undo it.
    await ask("/volume?level=70", WALL);
    expect(sets.at(-1)).toBe(60);
    // The wall takes it: from then on the wall's level counts again.
    await ask("/volume?level=60", WALL);
    expect((await ask("/viewer", WALL, "GET")).body).not.toHaveProperty("barVolume");
    await ask("/volume?level=70", WALL);
    expect(sets.at(-1)).toBe(70);
  }));
  it("Close closes the viewer; with nothing open there is no bar to answer", () => setup(GUARD, async (ask, _sets, viewer) => {
    expect((await ask("/viewer/bar?do=close", GUARD)).status).toBe(200);
    expect(viewer.status().open).toBe(false);
    expect((await ask("/viewer/bar?do=volume&level=60", GUARD)).status).toBe(404);
  }));
  it("only the guard may ask, only this route, and only a level the wall allows", () => setup(GUARD, async (ask, sets) => {
    for (const o of [undefined, WALL, "https://www.youtube.com", "chrome-extension://" + "b".repeat(32)]) expect((await ask("/viewer/bar?do=close", o)).status).toBe(403);
    for (const p of ["/viewer/close", "/volume?level=20", "/viewer/open", "/screen/off"]) expect((await ask(p, GUARD)).status).toBe(403);
    for (const l of ["0", "5", "55", "110", "x", ""]) expect((await ask(`/viewer/bar?do=volume&level=${l}`, GUARD)).status).toBe(400);
    expect(sets.at(-1)).toBe(70);
  }));
  it("without a guard, nobody may", () => setup(undefined, async (ask) => {
    for (const o of [undefined, WALL, GUARD]) expect((await ask("/viewer/bar", o)).status).toBe(403);
  }));
  it("the guard's origin has the form Chromium gives an unpacked extension", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-"));
    expect(guardOrigin(dir)).toMatch(/^chrome-extension:\/\/[a-p]{32}$/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
