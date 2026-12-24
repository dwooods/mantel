/**
 * The wall's volume (David, 2026-12-20). The property that matters most: the family's level holds. A new sound
 * output starts at full (WirePlumber, deploy/pi/wireplumber-mantel-volume.conf) and the next check brings it back
 * down; the door chime's dip still works and, in scope "music", comes back up to the level, not to full; and the
 * level is 10 to 100, never 0. The desktop (wpctl, pw-dump, dbus-send) is faked, with delays, so races show.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createScreenServer, ScreenService, type Power, type ScreenSwitch, type Target } from "../src/screen.js";
import { applyPatch, DEFAULTS } from "../src/settings.js";
import { desktopMusic, mprisPlayers } from "../src/viewer-window.js";
import { ASKED_TRUST_MS, Viewer, type ViewerMusic, type ViewerProcess } from "../src/viewer.js";
import { isVolumeLevel, sinkTarget, VolumeService, type VolumeTarget } from "../src/volume.js";
// @ts-expect-error: plain JS module
import * as R from "../public/panel-render.mjs";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A sound output: its level, and what was set on it. */
function fakeSink(start = 1) {
  const sets: number[] = [];
  const s = { level: start as number | null, held: false, failSet: false };
  const target: VolumeTarget = {
    read: async () => { await delay(3); return s.level; },
    set: async (v) => { await delay(3); if (s.failSet) return false; sets.push(v); s.level = Math.round(v * 100) / 100; return true; },
    held: () => s.held,
  };
  return { s, sets, target };
}

describe("the volume service (src/volume.ts)", () => {
  it("sets the level asked for and reads it back", async () => {
    const k = fakeSink(1);
    const v = new VolumeService({ scope: "wall", target: k.target });
    const r = await v.request(60);
    expect(r).toEqual({ ok: true, status: { want: 60, actual: 60, scope: "wall" } });
    expect(k.sets).toEqual([0.6]);
  });

  it("a new output that starts at full is brought back down to the family's level by the next check", async () => {
    const k = fakeSink(1);
    const v = new VolumeService({ scope: "wall", target: k.target });
    await v.request(40);
    // The monitor reconnects: WirePlumber starts the new output at 1.0.
    k.s.level = 1;
    await v.check();
    expect(k.s.level).toBe(0.4);
    expect(v.status().actual).toBe(40);
  });

  it("leaves a level that is already right alone (no set every 10 seconds)", async () => {
    const k = fakeSink(0.6);
    const v = new VolumeService({ scope: "wall", target: k.target });
    await v.request(60);
    await v.check();
    await v.check();
    expect(k.sets).toEqual([]);
  });

  it("does nothing until the wall has asked", async () => {
    const k = fakeSink(0.3);
    const v = new VolumeService({ scope: "wall", target: k.target });
    await v.check();
    expect(k.sets).toEqual([]);
    expect(v.status().want).toBeNull();
  });

  it("refuses 0, 5, 105 and anything not a step of 10", async () => {
    const k = fakeSink(1);
    const v = new VolumeService({ scope: "wall", target: k.target });
    for (const bad of [0, 5, 55, 105, -10, 1.5, NaN]) expect((await v.request(bad)).ok).toBe(false);
    expect(k.sets).toEqual([]);
    expect([10, 50, 100].every(isVolumeLevel)).toBe(true);
    expect([0, 5, 110, "50", null].some(isVolumeLevel)).toBe(false);
  });

  it("two quick asks: both run in turn and the newest wins", async () => {
    const k = fakeSink(1);
    const v = new VolumeService({ scope: "wall", target: k.target });
    const a = v.request(90);
    const b = v.request(80);
    await Promise.all([a, b]);
    expect(k.s.level).toBe(0.8);
    expect(v.status()).toMatchObject({ want: 80, actual: 80 });
  });

  it("a set that does not take is reported, not hidden", async () => {
    const k = fakeSink(1);
    k.s.failSet = true;
    const v = new VolumeService({ scope: "wall", target: k.target });
    const r = await v.request(50);
    expect(r.ok).toBe(false);
    expect(r.status.actual).toBe(100);
  });

  it("scope wall: an output that can't be read is a failure; scope music: no music playing waits, and is ok", async () => {
    const wall = fakeSink(null as unknown as number);
    wall.s.level = null;
    expect((await new VolumeService({ scope: "wall", target: wall.target }).request(50)).ok).toBe(false);
    const music = fakeSink(1);
    music.s.level = null;
    const m = new VolumeService({ scope: "music", target: music.target });
    expect(await m.request(50)).toEqual({ ok: true, status: { want: 50, actual: null, scope: "music" } });
    // The music starts, at full: the next check sets it.
    music.s.level = 1;
    await m.check();
    expect(music.s.level).toBe(0.5);
  });

  it("while the chime's dip holds the music, the check leaves it alone", async () => {
    const k = fakeSink(0.5);
    const v = new VolumeService({ scope: "music", target: k.target });
    await v.request(50);
    k.s.held = true;
    k.s.level = 0.125;
    await v.check();
    expect(k.s.level).toBe(0.125);
    expect(k.sets).toEqual([]);
  });

  it("the wall's output is WirePlumber's default sink, set with two decimals", async () => {
    const calls: string[] = [];
    const t = sinkTarget(async (cmd, args) => {
      calls.push([cmd, ...args].join(" "));
      return { code: 0, stdout: args[0] === "get-volume" ? "Volume: 0.40\n" : "" };
    });
    expect(await t.read()).toBe(0.4);
    expect(await t.set(0.7)).toBe(true);
    expect(calls).toEqual(["wpctl get-volume @DEFAULT_AUDIO_SINK@", "wpctl set-volume @DEFAULT_AUDIO_SINK@ 0.70"]);
    const gone = sinkTarget(async () => ({ code: 1, stdout: "" }));
    expect(await gone.read()).toBeNull();
  });
});

/** pw-dump with the viewer's stream (pid 101 under viewer 100) and the Ring window's (pid 201 under 200). */
const DUMP = JSON.stringify([
  { id: 55, info: { state: "running", props: { "media.class": "Stream/Output/Audio", "application.process.id": 101 } } },
  { id: 77, info: { state: "running", props: { "media.class": "Stream/Output/Audio", "application.process.id": 201 } } },
]);
const PARENT: Record<number, number> = { 101: 100, 100: 1, 201: 200, 200: 1 };
const parent = (p: number) => PARENT[p] ?? null;

function desktop(restore?: () => number) {
  const calls: string[] = [];
  const vols: Record<string, number> = { "55": 0.8, "77": 1 };
  const runner = async (cmd: string, args: string[]) => {
    await delay(2);
    calls.push([cmd, ...args].join(" "));
    if (cmd === "pw-dump") return { code: 0, stdout: DUMP };
    if (cmd === "wpctl" && args[0] === "get-volume") return { code: 0, stdout: `Volume: ${vols[args[1]!]!.toFixed(2)}` };
    if (cmd === "wpctl" && args[0] === "set-volume") { vols[args[1]!] = Number(args[2]); return { code: 0, stdout: "" }; }
    if (cmd === "dbus-send" && args.includes("org.freedesktop.DBus.ListNames")) {
      return { code: 0, stdout: 'method return\n   array [\n      string "org.freedesktop.DBus"\n      string "org.mpris.MediaPlayer2.chromium.instance100"\n      string "org.mpris.MediaPlayer2.chromium.instance200"\n   ]\n' };
    }
    return { code: 0, stdout: "" };
  };
  return { calls, vols, music: desktopMusic(() => undefined, runner, parent, restore) };
}

describe("the desktop side for the volume (src/viewer-window.ts)", () => {
  it("the chime's dip comes back up to `restoreTo`: full by default, the family's level in scope music", async () => {
    const full = desktop();
    await full.music.quiet!(100, true);
    expect(full.vols["55"]).toBeCloseTo(0.2);
    expect(full.music.ducked()).toBe(true);
    await full.music.quiet!(100, false);
    expect(full.vols["55"]).toBe(1);
    expect(full.music.ducked()).toBe(false);

    const level = desktop(() => 0.5);
    await level.music.quiet!(100, true);
    await level.music.quiet!(100, false);
    expect(level.vols["55"]).toBe(0.5);
    // The Ring window's stream is never touched.
    expect(level.vols["77"]).toBe(1);
  });

  it("the music's own level reads and sets only the viewer's streams", async () => {
    const d = desktop();
    expect(await d.music.streamLevel(100)).toBe(0.8);
    expect(await d.music.setStreamLevel(100, 0.3)).toBe(true);
    expect(d.vols).toEqual({ "55": 0.3, "77": 1 });
    expect(await d.music.streamLevel(999)).toBeNull();
    expect(await d.music.setStreamLevel(999, 0.3)).toBe(false);
  });

  it("Pause goes over MPRIS to the viewer's Chromium only, never to the Ring window's", async () => {
    const d = desktop();
    expect(await d.music.pause!(100, false)).toBe(true);
    const sent = d.calls.filter((c) => c.includes("--type=method_call"));
    expect(sent).toEqual(["dbus-send --session --type=method_call --dest=org.mpris.MediaPlayer2.chromium.instance100 /org/mpris/MediaPlayer2 org.mpris.MediaPlayer2.Player.Pause"]);
    expect(await d.music.pause!(100, true)).toBe(true);
    expect(d.calls.at(-1)).toContain("Player.Play");
    expect(d.calls.at(-1)).not.toContain("instance200");
  });

  it("reads Chromium's player names, and nothing that only looks like one", () => {
    expect(mprisPlayers('string "org.mpris.MediaPlayer2.chromium.instance4242"\nstring "org.mpris.MediaPlayer2.vlc"\nstring "org.mpris.MediaPlayer2.chromium.instance1"')).toEqual([
      { name: "org.mpris.MediaPlayer2.chromium.instance4242", pid: 4242 },
    ]);
  });
});

class FakeProc implements ViewerProcess {
  constructor(public pid: number | undefined) {}
  once() { return this; }
}
class StillScreen implements ScreenSwitch {
  async read(): Promise<Power> { return "on"; }
  async set(_t: Target) {}
}
const WEB = [
  { title: "Spotify", url: "https://open.spotify.com/", hosts: ["spotify.com"], music: true as const },
  { title: "Plex", url: "https://app.plex.tv/desktop/", hosts: ["plex.tv"] },
];

describe("Pause and Play on the viewer", () => {
  function make() {
    const sound = { on: true };
    const sent: string[] = [];
    const music: ViewerMusic = {
      playing: async () => { await delay(3); return sound.on; },
      hide: async () => true,
      show: async () => true,
      pause: async (pid, play) => { await delay(3); sent.push(`${pid} ${play ? "play" : "pause"}`); sound.on = play; return true; },
    };
    const viewer = new Viewer({ sites: () => [], web: () => WEB, profileDir: "/p", idleMs: 3_600_000, music, spawn: () => new FakeProc(100), kill: () => undefined });
    return { viewer, sound, sent };
  }

  it("pauses a music app and reads back that it stopped", async () => {
    const m = make();
    m.viewer.openWeb(0);
    expect(await m.viewer.play(false)).toBe(false);
    expect(m.sent).toEqual(["100 pause"]);
    expect(await m.viewer.play(true)).toBe(true);
  });

  it("says Paused at once although the stream lingers, then trusts the stream again", async () => {
    let now = 1_000_000;
    const sound = { on: true };
    const music: ViewerMusic = {
      playing: async () => { await delay(3); return sound.on; },
      hide: async () => true,
      show: async () => true,
      pause: async () => { await delay(3); return true; }, // Chromium keeps its stream: sound.on stays true
    };
    const viewer = new Viewer({ sites: () => [], web: () => WEB, profileDir: "/p", idleMs: 3_600_000, music, spawn: () => new FakeProc(100), kill: () => undefined, now: () => now });
    viewer.openWeb(0);
    expect(await viewer.play(false)).toBe(false);
    expect(await viewer.soundNow()).toBe(false);
    now += ASKED_TRUST_MS + 1;
    expect(await viewer.soundNow()).toBe(true);
  });

  it("sends nothing for a video app or with nothing open", async () => {
    const m = make();
    expect(await m.viewer.play(false)).toBeNull();
    m.viewer.openWeb(1);
    expect(await m.viewer.play(false)).toBeNull();
    expect(m.sent).toEqual([]);
    expect(m.viewer.musicPid()).toBeNull();
  });
});

describe("the routes", () => {
  const servers: http.Server[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));
  const host = "127.0.0.1:0";
  const wall = { host, origin: "http://127.0.0.1:8787" };
  const call = (port: number, method: string, p: string, headers: Record<string, string>) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
      });
      req.on("error", reject);
      req.end();
    });

  it("/volume: the wall page sets it, anyone on the Pi may read it, nothing else may set it", async () => {
    const service = new ScreenService({ screen: new StillScreen(), failSafeMs: 120_000 });
    await service.start();
    const k = fakeSink(1);
    const volume = new VolumeService({ scope: "wall", target: k.target });
    const server = createScreenServer(service, { origin: "http://127.0.0.1:8787", port: 0, volume });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    expect((await call(port, "POST", "/volume?level=50", { host, origin: "https://evil.example" })).status).toBe(403);
    expect((await call(port, "POST", "/volume?level=50", { host })).status).toBe(403);
    for (const bad of ["0", "55", "110", "abc", ""]) expect((await call(port, "POST", `/volume?level=${bad}`, wall)).status).toBe(400);
    expect(k.sets).toEqual([]);
    const ok = await call(port, "POST", "/volume?level=50", wall);
    expect([ok.status, JSON.parse(ok.body)]).toEqual([200, { want: 50, actual: 50, scope: "wall" }]);
    expect(JSON.parse((await call(port, "GET", "/volume", { host })).body)).toEqual({ want: 50, actual: 50, scope: "wall" });
    k.s.failSet = true;
    expect((await call(port, "POST", "/volume?level=70", wall)).status).toBe(409);
  });

  it("/volume answers 404 on a screen service without it", async () => {
    const service = new ScreenService({ screen: new StillScreen(), failSafeMs: 120_000 });
    await service.start();
    const server = createScreenServer(service, { origin: "http://127.0.0.1:8787", port: 0 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    expect((await call(port, "POST", "/volume?level=50", wall)).status).toBe(404);
  });
});

describe("the wall setting", () => {
  it("is full by default, and holds 10 to 100 in steps of 10 only", () => {
    expect(DEFAULTS.volume).toBe(100);
    expect(applyPatch(DEFAULTS, { volume: 30 })).toMatchObject({ ok: true, settings: { volume: 30 } });
    for (const bad of [0, 5, 35, 110, "50", null, 50.5]) expect(applyPatch(DEFAULTS, { volume: bad }).ok).toBe(false);
  });
});

describe("the wall's controls (public/panel-render.mjs)", () => {
  it("− and + step by 10 and stop at 10 and 100; an unknown saved value reads as full", () => {
    expect(R.volumeStep(50, 1)).toBe(60);
    expect(R.volumeStep(50, -1)).toBe(40);
    expect(R.volumeStep(10, -1)).toBe(10);
    expect(R.volumeStep(100, 1)).toBe(100);
    expect(R.volumeLevel(undefined)).toBe(100);
    expect(R.volumeLevel(0)).toBe(100);
  });

  it("the Close bar has the volume for whatever plays (an app, a video), never a recipe, with the ends disabled, not hidden", () => {
    const music = R.renderViewerBar({ status: "open", host: "Spotify", music: true }, 10) as string;
    expect(music).toContain('data-viewer="vol-up"');
    expect(music).toMatch(/data-viewer="vol-down" aria-label="Quieter" disabled/);
    expect(music).toContain("10%");
    expect(R.renderViewerBar({ status: "open", host: "Spotify", music: true }, 100)).toMatch(/data-viewer="vol-up" aria-label="Louder" disabled/);
    // David, 2026-12-24: "YouTube app doesn't have volume + -".
    const video = R.renderViewerBar({ status: "open", host: "YouTube", sound: true }, 50) as string;
    expect(video).toContain('data-viewer="vol-up"');
    expect(video).toContain('data-viewer="vol-down"');
    expect(video).not.toContain('data-viewer="back"');
    for (const v of [{ status: "open", host: "example.org", sound: false }, { status: "opening", host: "YouTube", sound: true }, { status: "failed", host: "YouTube", sound: true }, { status: "opening", host: "Spotify", music: true }, { status: "open", host: "example.org" }]) {
      expect(R.renderViewerBar(v, 50)).not.toContain("vol-");
    }
  });

  it("the Playing sheet: Pause while playing, Play and the note when paused, Pause greyed until known; names escaped", () => {
    const v = { status: "open", host: "<b>Spotify", music: true, hidden: true };
    const playing = R.renderPlayingSheet(v, 60, { playing: true, busy: false }) as string;
    expect(playing).toContain('data-playing="pause"');
    expect(playing).toContain("&lt;b&gt;Spotify");
    expect(playing).not.toContain("<b>");
    const paused = R.renderPlayingSheet(v, 60, { playing: false, busy: false }) as string;
    expect(paused).toContain('data-playing="play"');
    expect(paused).toContain("closes after 10 minutes paused");
    expect(R.renderPlayingSheet(v, 60, { playing: null, busy: false })).toContain('<button type="button" class="btn" disabled>Pause</button>');
    expect(R.renderPlayingSheet(null, 60, null)).toBe("");
  });
});
