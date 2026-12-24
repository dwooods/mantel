/**
 * Music behind the wall (David, 2026-12-07: "music keeps on, wall comes back"). An Apps web app that is still
 * playing drops behind the wall instead of closing, its tile brings it back, and it closes once it falls silent.
 * The desktop (PipeWire's stream list, the compositor's minimise) is faked, with delays, so races show.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createScreenServer, ScreenService, type Power, type ScreenSwitch, type Target } from "../src/screen.js";
import { appIdFor, descendsFrom, desktopMusic, outputStreams, parentOf, playingPids, readVolume } from "../src/viewer-window.js";
import { Viewer, type ViewerMusic, type ViewerProcess } from "../src/viewer.js";

class FakeProc implements ViewerProcess {
  private onExit: (() => void) | null = null;
  constructor(public pid: number | undefined) {}
  once(_e: "exit", l: () => void) { this.onExit = l; return this; }
  exit() { this.onExit?.(); }
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MIN = 60_000;
const WEB = [
  { title: "Spotify", url: "https://open.spotify.com/", hosts: ["spotify.com"], music: true as const },
  { title: "Plex", url: "https://app.plex.tv/desktop/", hosts: ["plex.tv"] },
];

function make({ idleMs = 60 * MIN, hideOk = true, showOk = true, duckMs = 3 * MIN } = {}) {
  let now = 1_000_000;
  let next = 100;
  const kills: [number, string][] = [];
  const moves: string[] = [];
  const sound = { on: true };
  const music: ViewerMusic = {
    playing: async (pid) => { await delay(5); return sound.on && pid >= 100; },
    hide: async (url) => { await delay(5); moves.push(`hide ${url}`); return hideOk; },
    show: async (url) => { await delay(5); moves.push(`show ${url}`); return showOk; },
    quiet: async (pid, on) => { await delay(5); moves.push(`quiet ${pid} ${on}`); return true; },
  };
  const viewer = new Viewer({
    sites: () => [{ host: "example.org", kind: "recipe" as const }],
    web: () => WEB,
    profileDir: "/p",
    idleMs,
    duckMs,
    music,
    spawn: () => new FakeProc(next++),
    kill: (pid, sig) => { kills.push([pid, sig]); },
    now: () => now,
  });
  return { viewer, kills, moves, sound, advance: (ms: number) => { now += ms; } };
}

describe("an app playing with nobody touching drops behind the wall", () => {
  it("after 5 minutes, still playing: behind the wall, not closed; the status says which app", async () => {
    const m = make();
    m.viewer.openWeb(0);
    m.advance(4 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status().hidden).toBe(false);
    m.advance(MIN);
    await m.viewer.tick();
    expect(m.viewer.status()).toEqual({ open: true, host: "Spotify", hidden: true, app: 0, music: true, held: false, sound: true });
    expect(m.moves).toEqual(["hide https://open.spotify.com/"]);
    expect(m.kills).toEqual([]);
  });

  it("silent (paused): it stays over the wall until the idle time, then closes as before", async () => {
    const m = make();
    m.sound.on = false;
    m.viewer.openWeb(0);
    m.advance(30 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status()).toMatchObject({ open: true, hidden: false });
    m.advance(30 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status().open).toBe(false);
    expect(m.moves).toEqual([]);
  });

  it("a recipe link or video never goes behind the wall: it closes at the idle time even with sound", async () => {
    const m = make({ idleMs: 30 * MIN });
    m.viewer.open("https://example.org/r");
    m.advance(10 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status().hidden).toBe(false);
    m.advance(20 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status().open).toBe(false);
    expect(m.moves).toEqual([]);
  });

  it("behind the wall it plays on for hours, and closes 10 minutes after it falls silent", async () => {
    const m = make();
    m.viewer.openWeb(0);
    m.advance(5 * MIN);
    await m.viewer.tick();
    for (let i = 0; i < 12; i++) { m.advance(15 * MIN); await m.viewer.tick(); }
    expect(m.viewer.status().hidden).toBe(true);
    m.sound.on = false;
    m.advance(9 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status().open).toBe(true);
    m.advance(MIN);
    await m.viewer.tick();
    expect(m.viewer.status().open).toBe(false);
    expect(m.kills).toEqual([[100, "SIGTERM"]]);
  });

  it("touches on the wall while it is behind do not keep a silent player alive", async () => {
    const m = make();
    m.viewer.openWeb(0);
    m.advance(5 * MIN);
    await m.viewer.tick();
    m.sound.on = false;
    for (let i = 0; i < 10; i++) { m.advance(MIN); m.viewer.touched(); }
    await m.viewer.tick();
    expect(m.viewer.status().open).toBe(false);
  });

  it("a window that will not drop behind the wall closes, so it never covers the wall for good", async () => {
    const m = make({ hideOk: false });
    m.viewer.openWeb(0);
    m.advance(5 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status().open).toBe(false);
  });
});

describe("its tile brings it back", () => {
  it("back over the wall, counted from now; a window that will not come back is closed", async () => {
    const m = make();
    m.viewer.openWeb(0);
    expect(await m.viewer.unhide()).toBe(false);
    m.advance(5 * MIN);
    await m.viewer.tick();
    expect(await m.viewer.unhide()).toBe(true);
    expect(m.viewer.status()).toMatchObject({ open: true, hidden: false });
    m.advance(4 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status().hidden).toBe(false);

    const n = make({ showOk: false });
    n.viewer.openWeb(0);
    n.advance(5 * MIN);
    await n.viewer.tick();
    expect(await n.viewer.unhide()).toBe(false);
    expect(n.viewer.status().open).toBe(false);
  });
});

describe("the wall moving on (slideshow, a ring, a timer)", () => {
  it("a playing app goes behind; a silent one and a link close", async () => {
    const m = make();
    m.viewer.openWeb(0);
    await m.viewer.away("slideshow");
    expect(m.viewer.status().hidden).toBe(true);

    const s = make();
    s.sound.on = false;
    s.viewer.openWeb(0);
    await s.viewer.away("slideshow");
    expect(s.viewer.status().open).toBe(false);

    const l = make();
    l.viewer.open("https://example.org/r");
    await l.viewer.away("slideshow");
    expect(l.viewer.status().open).toBe(false);
  });

  it("closed while the sound was being checked: nothing is hidden or reopened", async () => {
    const m = make();
    m.viewer.openWeb(0);
    const going = m.viewer.away("slideshow");
    m.viewer.close("Close tapped");
    await going;
    expect(m.viewer.status()).toEqual({ open: false, host: null, hidden: false, app: null, music: false, held: false, sound: false });
    expect(m.moves).toEqual([]);
  });
});

class StillScreen implements ScreenSwitch {
  actual: Target = "on";
  async read(): Promise<Power> { return this.actual; }
  async set(t: Target): Promise<void> { this.actual = t; }
}

describe("music apps only (David, 2026-12-07: a film on Plex, Prime, YouTube or YouTube TV must not play on behind the wall)", () => {
  it("a video app playing with nobody touching never hides: it stays up, then closes at the idle time", async () => {
    const m = make({ idleMs: 30 * MIN });
    m.viewer.openWeb(1);
    expect(m.viewer.status()).toMatchObject({ open: true, host: "Plex", music: false });
    m.advance(10 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status()).toMatchObject({ open: true, hidden: false });
    m.advance(20 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status().open).toBe(false);
    expect(m.moves).toEqual([]);
  });

  it("the wall moving on (slideshow, ring, timer) closes a video app even while it plays", async () => {
    const m = make();
    m.viewer.openWeb(1);
    await m.viewer.away("the wall moved on");
    expect(m.viewer.status().open).toBe(false);
    expect(m.moves).toEqual([]);
  });

  it("Back to Mantel hides a music app at once, even paused, and refuses a video app or a link", async () => {
    const m = make();
    m.sound.on = false;
    m.viewer.openWeb(0);
    expect(await m.viewer.backToWall()).toBe(true);
    expect(m.viewer.status()).toMatchObject({ open: true, hidden: true, app: 0, music: true });
    // Paused behind the wall: it closes after the quiet time, as any music behind the wall.
    m.advance(10 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status().open).toBe(false);
    m.viewer.openWeb(1);
    expect(await m.viewer.backToWall()).toBe(false);
    expect(m.viewer.status()).toMatchObject({ open: true, hidden: false });
    m.viewer.open("https://example.org/r");
    expect(await m.viewer.backToWall()).toBe(false);
    expect(m.viewer.status()).toMatchObject({ open: true, hidden: false, music: false });
    expect(m.moves).toEqual(["hide https://open.spotify.com/"]);
  });

  it("Back to Mantel on a window that will not move closes it rather than leave it over the wall", async () => {
    const m = make({ hideOk: false });
    m.viewer.openWeb(0);
    expect(await m.viewer.backToWall()).toBe(false);
    expect(m.viewer.status().open).toBe(false);
  });
});

describe("a ring at the door turns a music app down (David, 2026-12-07)", () => {
  it("down for a music app, back up after; a video app or a link is never touched", async () => {
    const m = make();
    m.viewer.openWeb(0);
    expect(await m.viewer.duck(true)).toBe(true);
    expect(await m.viewer.duck(false)).toBe(true);
    expect(m.moves).toEqual(["quiet 100 true", "quiet 100 false"]);
    m.viewer.openWeb(1);
    expect(await m.viewer.duck(true)).toBe(false);
    m.viewer.open("https://example.org/r");
    expect(await m.viewer.duck(true)).toBe(false);
    m.viewer.close("test");
    expect(await m.viewer.duck(true)).toBe(false);
    expect(m.moves).toHaveLength(2);
  });

  it("comes back up by itself if the wall never says the ring ended, and not twice if it does", async () => {
    const m = make({ duckMs: 30 });
    m.viewer.openWeb(0);
    await m.viewer.duck(true);
    await delay(80);
    expect(m.moves).toEqual(["quiet 100 true", "quiet 100 false"]);
    await m.viewer.duck(true);
    await m.viewer.duck(false);
    await delay(80);
    expect(m.moves).toEqual(["quiet 100 true", "quiet 100 false", "quiet 100 true", "quiet 100 false"]);
  });

  it("a window closed while turned down leaves no timer to touch the next one", async () => {
    const m = make({ duckMs: 30 });
    m.viewer.openWeb(0);
    await m.viewer.duck(true);
    m.viewer.close("Close tapped");
    m.viewer.openWeb(0);
    await delay(80);
    expect(m.moves).toEqual(["quiet 100 true"]);
  });
});

describe("the routes", () => {
  const servers: http.Server[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));
  const host = "127.0.0.1:0";
  const wall = { host, origin: "http://127.0.0.1:8787" };
  const call = (port: number, p: string, headers: Record<string, string>) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method: "POST", path: p, headers }, (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
      });
      req.on("error", reject);
      req.end();
    });

  it("/viewer/away and /viewer/show answer the wall page only, with the status", async () => {
    const service = new ScreenService({ screen: new StillScreen(), failSafeMs: 120_000 });
    await service.start();
    const m = make();
    const server = createScreenServer(service, { origin: "http://127.0.0.1:8787", port: 0, viewer: m.viewer });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    m.viewer.openWeb(0);
    for (const p of ["/viewer/away", "/viewer/show", "/viewer/back"]) {
      expect((await call(port, p, { host, origin: "https://evil.example" })).status).toBe(403);
      expect((await call(port, p, { host })).status).toBe(403);
    }
    expect(m.viewer.status().hidden).toBe(false);
    const away = await call(port, "/viewer/away", wall);
    expect([away.status, JSON.parse(away.body)]).toEqual([200, { open: true, host: "Spotify", hidden: true, app: 0, music: true, held: false, sound: true }]);
    const back = await call(port, "/viewer/show", wall);
    expect([back.status, JSON.parse(back.body).hidden]).toEqual([200, false]);
    m.sound.on = false;
    const backToWall = await call(port, "/viewer/back", wall);
    expect([backToWall.status, JSON.parse(backToWall.body)]).toEqual([200, { open: true, host: "Spotify", hidden: true, app: 0, music: true, held: false, sound: true }]);
    expect((await call(port, "/viewer/quiet?on=1", { host, origin: "https://evil.example" })).status).toBe(403);
    expect((await call(port, "/viewer/quiet?on=yes", wall)).status).toBe(400);
    expect(JSON.parse((await call(port, "/viewer/quiet?on=1", wall)).body)).toEqual({ quiet: true });
    expect(JSON.parse((await call(port, "/viewer/quiet?on=0", wall)).body)).toEqual({ quiet: false });
    expect(m.moves.slice(-2)).toEqual(["quiet 100 true", "quiet 100 false"]);
  });
});

describe("a timer going off holds a recipe behind the wall (David, 2026-12-08: yes)", () => {
  const PLAYER = "http://127.0.0.1:8787/player.html";
  it("for a timer, a recipe drops behind the wall, held, not closed; Show brings it back as it was", async () => {
    const m = make();
    m.viewer.open("https://example.org/r");
    await m.viewer.away("the wall moved on", true);
    expect(m.viewer.status()).toEqual({ open: true, host: "example.org", hidden: true, app: null, music: false, held: true, sound: false });
    expect(m.moves).toEqual(["hide https://example.org/r"]);
    expect(m.kills).toEqual([]);
    expect(await m.viewer.unhide()).toBe(true);
    expect(m.viewer.status()).toEqual({ open: true, host: "example.org", hidden: false, app: null, music: false, held: false, sound: false });
    expect(m.moves).toEqual(["hide https://example.org/r", "show https://example.org/r"]);
  });

  it("the slideshow or a ring still closes a recipe; a timer still closes a video app or a link's video", async () => {
    const m = make();
    m.viewer.open("https://example.org/r");
    await m.viewer.away("slideshow");
    expect(m.viewer.status().open).toBe(false);

    const v = make();
    v.viewer.openWeb(1);
    await v.viewer.away("the wall moved on", true);
    expect(v.viewer.status().open).toBe(false);
    expect(v.moves).toEqual([]);
  });

  it("held, it is not killed for being silent; it closes only after 20 minutes if nobody brings it back", async () => {
    const m = make();
    m.viewer.open("https://example.org/r");
    await m.viewer.away("the wall moved on", true);
    m.advance(15 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status()).toMatchObject({ open: true, hidden: true, held: true });
    m.advance(5 * MIN);
    await m.viewer.tick();
    expect(m.viewer.status().open).toBe(false);
  });

  it("a recipe that will not drop behind the wall closes, as before; without the desktop's window moves it closes too", async () => {
    const m = make({ hideOk: false });
    m.viewer.open("https://example.org/r");
    await m.viewer.away("the wall moved on", true);
    expect(m.viewer.status().open).toBe(false);

    const bare = new Viewer({ sites: () => [{ host: "example.org", kind: "recipe" as const }], profileDir: "/p", idleMs: 60 * MIN, spawn: () => new FakeProc(7), kill: () => undefined });
    bare.open("https://example.org/r");
    await bare.away("the wall moved on", true);
    expect(bare.status().open).toBe(false);
  });

  it("a YouTube link (the wall's player page) is a video: a timer closes it", async () => {
    const kills: number[] = [];
    const moves: string[] = [];
    const music: ViewerMusic = { playing: async () => false, hide: async (u) => { moves.push(u); return true; }, show: async () => true };
    const v = new Viewer({ sites: () => [{ host: "youtube.com", kind: "video" as const }], profileDir: "/p", idleMs: 60 * MIN, music, playerPage: PLAYER, spawn: () => new FakeProc(9), kill: (pid) => { kills.push(pid); } });
    expect(v.open("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toEqual({ ok: true });
    await v.away("the wall moved on", true);
    expect(v.status().open).toBe(false);
    expect(moves).toEqual([]);
  });

  it("the route: /viewer/away?for=timer holds a recipe; plain /viewer/away closes one", async () => {
    const service = new ScreenService({ screen: new StillScreen(), failSafeMs: 120_000 });
    await service.start();
    const m = make();
    const server = createScreenServer(service, { origin: "http://127.0.0.1:8787", port: 0, viewer: m.viewer });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const post = (p: string) => new Promise<string>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method: "POST", path: p, headers: { host: "127.0.0.1:0", origin: "http://127.0.0.1:8787" } }, (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => resolve(b));
      });
      req.on("error", reject);
      req.end();
    });
    try {
      m.viewer.open("https://example.org/r");
      expect(JSON.parse(await post("/viewer/away?for=timer"))).toMatchObject({ open: true, hidden: true, held: true });
      expect(JSON.parse(await post("/viewer/show"))).toMatchObject({ open: true, hidden: false, held: false });
      expect(JSON.parse(await post("/viewer/away"))).toMatchObject({ open: false });
    } finally {
      server.close();
    }
  });
});

describe("the desktop side (src/viewer-window.ts)", () => {
  it("names the window as Chromium does, and nothing that could carry another argument", () => {
    expect(appIdFor("https://open.spotify.com/")).toBe("chrome-open.spotify.com__-Default");
    expect(appIdFor("https://www.pandora.com/")).toBe("chrome-www.pandora.com__-Default");
    expect(appIdFor("https://app.plex.tv/desktop/")).toBe("chrome-app.plex.tv__desktop_-Default");
    expect(appIdFor("https://app.plex.tv:8443/")).toBeNull();
    expect(appIdFor("not a url")).toBeNull();
    expect(appIdFor("file:///etc/passwd")).toBeNull();
  });

  it("counts only running audio output streams, and only the viewer's own processes", () => {
    const dump = JSON.stringify([
      { info: { state: "running", props: { "media.class": "Stream/Output/Audio", "application.process.id": 205 } } },
      { info: { state: "idle", props: { "media.class": "Stream/Output/Audio", "application.process.id": 206 } } },
      { info: { state: "running", props: { "media.class": "Stream/Input/Audio", "application.process.id": 207 } } },
      { info: { state: "running", props: { "media.class": "Audio/Sink" } } },
      { type: "PipeWire:Interface:Link" },
    ]);
    expect(playingPids(dump)).toEqual([205]);
    expect(playingPids("not json")).toEqual([]);
    const parents: Record<number, number> = { 205: 150, 150: 100, 100: 1, 300: 1 };
    expect(descendsFrom(205, 100, (p) => parents[p] ?? null)).toBe(true);
    expect(descendsFrom(300, 100, (p) => parents[p] ?? null)).toBe(false);
    expect(parentOf(42, () => "42 (Chrome Audio (x)) S 17 42 42 0")).toBe(17);
    expect(parentOf(42, () => { throw new Error("gone"); })).toBeNull();
  });

  it("checks each move, and says once that wlrctl is missing", async () => {
    const calls: string[][] = [];
    const lines: string[] = [];
    let found = 0;
    const music = desktopMusic((l) => lines.push(l), async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === "pw-dump") return { code: 0, stdout: JSON.stringify([{ info: { state: "running", props: { "media.class": "Stream/Output/Audio", "application.process.id": 205 } } }]) };
      if (args[1] === "find") return { code: found, stdout: "" };
      return { code: 0, stdout: "" };
    }, (p) => ({ 205: 150, 150: 100 } as Record<number, number>)[p] ?? null);
    expect(await music.playing(100)).toBe(true);
    expect(await music.playing(999)).toBe(false);
    expect(await music.hide("https://open.spotify.com/")).toBe(true);
    expect(calls.slice(-2)).toEqual([
      ["wlrctl", "toplevel", "minimize", "app_id:chrome-open.spotify.com__-Default"],
      ["wlrctl", "toplevel", "find", "app_id:chrome-open.spotify.com__-Default", "state:minimized"],
    ]);
    found = 1;
    expect(await music.show("https://open.spotify.com/")).toBe(false);
    expect(calls.at(-2)).toEqual(["wlrctl", "toplevel", "focus", "app_id:chrome-open.spotify.com__-Default"]);

    const gone = desktopMusic((l) => lines.push(l), async () => ({ code: -1, stdout: "" }));
    expect(await gone.quiet!(100, true)).toBe(false);
    expect(await gone.hide("https://open.spotify.com/")).toBe(false);
    expect(await gone.hide("https://open.spotify.com/")).toBe(false);
    expect(lines.filter((l) => l.includes("not available"))).toHaveLength(1);
  });

  it("turns down only the viewer's own streams, to a quarter, and brings each back to full (David, 2026-12-08)", async () => {
    expect(readVolume("Volume: 0.85")).toBe(0.85);
    expect(readVolume("Volume: 1.00 [MUTED]")).toBe(1);
    expect(readVolume("nope")).toBeNull();
    const dump = JSON.stringify([
      { id: 61, info: { state: "running", props: { "media.class": "Stream/Output/Audio", "application.process.id": 205 } } },
      { id: 62, info: { state: "idle", props: { "media.class": "Stream/Output/Audio", "application.process.id": 206 } } },
      { id: 70, info: { state: "running", props: { "media.class": "Stream/Output/Audio", "application.process.id": 300 } } },
      { id: 80, info: { state: "running", props: { "media.class": "Stream/Input/Audio", "application.process.id": 205 } } },
    ]);
    expect(outputStreams(dump)).toEqual([{ id: 61, pid: 205 }, { id: 62, pid: 206 }, { id: 70, pid: 300 }]);
    const sets: string[] = [];
    const vol: Record<string, string> = { "61": "Volume: 0.80", "62": "Volume: 1.00", "70": "Volume: 1.00" };
    const music = desktopMusic(() => undefined, async (cmd, args) => {
      await delay(2);
      if (cmd === "pw-dump") return { code: 0, stdout: dump };
      if (args[0] === "get-volume") return { code: 0, stdout: vol[args[1]!] ?? "" };
      if (args[0] === "set-volume") { sets.push(`${args[1]}=${args[2]}`); vol[args[1]!] = `Volume: ${args[2]}`; return { code: 0, stdout: "" }; }
      return { code: 1, stdout: "" };
    }, (p) => ({ 205: 150, 206: 150, 150: 100, 300: 1 } as Record<number, number>)[p] ?? null);
    expect(await music.quiet!(100, true)).toBe(true);
    expect(sets).toEqual(["61=0.200", "62=0.250"]);
    // A second ring while still down keeps the volume from before the first.
    expect(await music.quiet!(100, true)).toBe(true);
    expect(sets.slice(2)).toEqual(["61=0.200", "62=0.250"]);
    expect(await music.quiet!(100, false)).toBe(true);
    expect(sets.slice(4)).toEqual(["61=1.000", "62=1.000"]);
    // Back up once: a second "back up" touches nothing.
    expect(await music.quiet!(100, false)).toBe(true);
    expect(sets).toHaveLength(6);
    // The kiosk's own chime (pid 300) is never touched.
    expect(sets.some((s) => s.startsWith("70="))).toBe(false);
  });
});

describe("a recipe opened over the music (David, 2026-12-20: opening a recipe stopped the music)", () => {
  function setup() {
    let now = 1_000_000;
    let next = 100;
    const procs = new Map<number, FakeProc>();
    const spawns: { url: string; profile: string; pid: number }[] = [];
    const kills: [number, string][] = [];
    const moves: string[] = [];
    const playing = new Set<number>();
    const music: ViewerMusic = {
      playing: async (pid) => { await delay(5); return playing.has(pid); },
      hide: async (url) => { await delay(5); moves.push(`hide ${url}`); return true; },
      show: async (url) => { await delay(5); moves.push(`show ${url}`); return true; },
      quiet: async (pid, on) => { await delay(5); moves.push(`quiet ${pid} ${on}`); return true; },
      pause: async (pid, on) => { await delay(5); moves.push(`play ${pid} ${on}`); return true; },
    };
    const viewer = new Viewer({
      sites: () => [{ host: "example.org", kind: "recipe" as const }, { host: "youtube.com", kind: "video" as const }],
      web: () => WEB,
      profileDir: "/p",
      idleMs: 60 * MIN,
      music,
      spawn: (url, profile) => { const p = new FakeProc(next++); procs.set(p.pid!, p); spawns.push({ url, profile, pid: p.pid! }); return p; },
      kill: (pid, sig) => { kills.push([pid, sig]); },
      now: () => now,
    });
    return { viewer, spawns, kills, moves, playing, procs, advance: (ms: number) => { now += ms; } };
  }

  /** Spotify playing behind the wall (pid 100). */
  async function spotifyBehind() {
    const t = setup();
    t.viewer.openWeb(0);
    t.playing.add(100);
    await t.viewer.backToWall();
    expect(t.viewer.status()).toMatchObject({ hidden: true, music: true });
    t.moves.length = 0;
    return t;
  }

  it("the recipe opens in its own profile and the music's browser is not ended", async () => {
    const t = await spotifyBehind();
    expect(t.viewer.open("https://example.org/r").ok).toBe(true);
    expect(t.spawns[1]).toEqual({ url: "https://example.org/r", profile: "/p-links", pid: 101 });
    expect(t.kills).toEqual([]);
    expect(t.viewer.status()).toEqual({ open: true, host: "example.org", hidden: false, app: null, music: false, held: false, sound: false });
    // The music is still the music: volume, chime dip and Pause reach Spotify, not the recipe.
    expect(t.viewer.musicPid()).toBe(100);
    await t.viewer.duck(true);
    expect(await t.viewer.play(false)).toBe(false);
    expect(t.moves).toEqual(["quiet 100 true", "play 100 false"]);
  });

  it("Close on the recipe: the music is behind the wall again, still playing; the Apps tile brings it back", async () => {
    const t = await spotifyBehind();
    t.viewer.open("https://example.org/r");
    t.viewer.closeShown("Close tapped");
    expect(t.kills).toEqual([[101, "SIGTERM"]]);
    expect(t.viewer.status()).toEqual({ open: true, host: "Spotify", hidden: true, app: 0, music: true, held: false, sound: true });
    expect(await t.viewer.unhide()).toBe(true);
    expect(t.moves).toEqual(["show https://open.spotify.com/"]);
  });

  it("the recipe closing by itself (crash, idle) also leaves the music behind the wall", async () => {
    const t = await spotifyBehind();
    t.viewer.open("https://example.org/r");
    t.advance(60 * MIN);
    await t.viewer.tick();
    expect(t.kills).toEqual([[101, "SIGTERM"]]);
    t.procs.get(101)!.exit();
    expect(t.viewer.status()).toMatchObject({ open: true, host: "Spotify", hidden: true, music: true });
  });

  it("music shown over the wall goes behind it for the recipe instead of closing", async () => {
    const t = setup();
    t.viewer.openWeb(0);
    t.playing.add(100);
    t.viewer.open("https://example.org/r");
    await delay(20);
    expect(t.moves).toEqual(["hide https://open.spotify.com/"]);
    expect(t.kills).toEqual([]);
  });

  it("a second recipe replaces the first; the music stays", async () => {
    const t = await spotifyBehind();
    t.viewer.open("https://example.org/r");
    t.viewer.open("https://example.org/s");
    expect(t.kills).toEqual([[101, "SIGTERM"]]);
    expect(t.viewer.musicPid()).toBe(100);
    t.viewer.closeShown("Close tapped");
    expect(t.viewer.status()).toMatchObject({ host: "Spotify", hidden: true });
  });

  it("a YouTube link (sound of its own) still closes the music, as before", async () => {
    const t = await spotifyBehind();
    t.viewer.open("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(t.kills).toEqual([[100, "SIGTERM"]]);
    expect(t.spawns[1]!.profile).toBe("/p");
    expect(t.viewer.musicPid()).toBe(null);
  });

  it("the screen going off ends both: nothing plays behind a dark screen", async () => {
    const t = await spotifyBehind();
    t.viewer.open("https://example.org/r");
    t.viewer.close("the screen went off");
    expect(t.kills.map((k) => k[0]).sort()).toEqual([100, 101]);
    expect(t.viewer.status().open).toBe(false);
    expect(t.viewer.musicPid()).toBe(null);
  });

  it("music that falls silent behind the recipe closes after 10 minutes; the recipe stays", async () => {
    const t = await spotifyBehind();
    t.viewer.open("https://example.org/r");
    t.playing.delete(100);
    t.advance(9 * MIN);
    await t.viewer.tick();
    expect(t.kills).toEqual([]);
    t.advance(2 * MIN);
    await t.viewer.tick();
    expect(t.kills).toEqual([[100, "SIGTERM"]]);
    expect(t.viewer.status()).toMatchObject({ open: true, host: "example.org" });
    t.viewer.closeShown("Close tapped");
    expect(t.viewer.status().open).toBe(false);
  });

  it("opening another app from Apps ends the music and the recipe", async () => {
    const t = await spotifyBehind();
    t.viewer.open("https://example.org/r");
    t.viewer.openWeb(1);
    expect(t.kills.map((k) => k[0]).sort()).toEqual([100, 101]);
    expect(t.viewer.musicPid()).toBe(null);
  });
});
