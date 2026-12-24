/**
 * The link viewer (src/viewer.ts) and its routes on the screen service (David, 2026-12-02): only an
 * allowlisted https link opens, one window at a time, closed by Close, by the screen going dark, or by
 * nobody touching the screen for the idle time. Chromium is faked; the real window is checked on the Pi.
 */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createScreenServer, ScreenService, type Power, type ScreenSwitch, type Target } from "../src/screen.js";
import { Viewer, viewerArgs, type ViewerProcess } from "../src/viewer.js";

const SITES = [{ host: "example.org", kind: "recipe" as const }, { host: "video.example.net", kind: "video" as const }];

class FakeProc implements ViewerProcess {
  private onExit: (() => void) | null = null;
  constructor(public pid: number | undefined) {}
  once(_e: "exit", l: () => void) { this.onExit = l; return this; }
  exit() { this.onExit?.(); }
}

function make(idleMs = 60_000) {
  let now = 1_000_000;
  let next = 100;
  const spawned: { url: string; profile: string; proc: FakeProc }[] = [];
  const kills: [number, string][] = [];
  const viewer = new Viewer({
    sites: () => SITES,
    profileDir: "/home/user/.config/mantel-viewer",
    idleMs,
    spawn: (url, profile) => { const proc = new FakeProc(next++); spawned.push({ url, profile, proc }); return proc; },
    kill: (pid, sig) => { kills.push([pid, sig]); },
    now: () => now,
  });
  return { viewer, spawned, kills, advance: (ms: number) => { now += ms; } };
}

afterEach(() => vi.useRealTimers());

describe("the viewer", () => {
  it("opens only an allowlisted https link, and shows the site without www or path", () => {
    const { viewer, spawned } = make();
    for (const bad of ["http://example.org/r", "https://example.com/r", "https://user@example.org/r", "https://example.org:8443/r", "javascript:alert(1)", 42, null, "https://example.org.evil.example/r"]) {
      expect(viewer.open(bad)).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(spawned).toHaveLength(0);
    expect(viewer.open("https://www.example.org/sliders?x=1")).toEqual({ ok: true });
    expect(spawned.map((s) => s.url)).toEqual(["https://www.example.org/sliders?x=1"]);
    expect(viewer.status()).toEqual({ open: true, host: "example.org", hidden: false, app: null, music: false, held: false, sound: false });
  });

  it("keeps one window: a new link closes the old one first", () => {
    const { viewer, spawned, kills } = make();
    viewer.open("https://example.org/a");
    viewer.open("https://video.example.net/watch?v=1");
    expect(spawned).toHaveLength(2);
    expect(kills).toEqual([[100, "SIGTERM"]]);
    expect(viewer.status()).toEqual({ open: true, host: "video.example.net", hidden: false, app: null, music: false, held: false, sound: false });
    // The old window's exit arriving late must not clear the new one.
    spawned[0].proc.exit();
    expect(viewer.status().open).toBe(true);
    spawned[1].proc.exit();
    expect(viewer.status()).toEqual({ open: false, host: null, hidden: false, app: null, music: false, held: false, sound: false });
  });

  it("closes after the idle time with no touch, and a touch restarts the count", async () => {
    const { viewer, kills, advance } = make(60_000);
    viewer.open("https://example.org/a");
    advance(50_000);
    await viewer.tick();
    viewer.touched();
    advance(50_000);
    await viewer.tick();
    expect(kills).toEqual([]);
    advance(10_000);
    await viewer.tick();
    expect(kills).toEqual([[100, "SIGTERM"]]);
    expect(viewer.status().open).toBe(false);
  });

  it("ends a window that ignores SIGTERM with SIGKILL after three seconds", () => {
    vi.useFakeTimers();
    const { viewer, kills } = make();
    viewer.open("https://example.org/a");
    viewer.close("test");
    vi.advanceTimersByTime(2_999);
    expect(kills).toEqual([[100, "SIGTERM"]]);
    vi.advanceTimersByTime(1);
    expect(kills).toEqual([[100, "SIGTERM"], [100, "SIGKILL"]]);
  });

  it("a spawn that throws reports failed and leaves nothing open", () => {
    const viewer = new Viewer({ sites: () => SITES, profileDir: "/p", idleMs: 1000, spawn: () => { throw new Error("no chromium"); } });
    expect(viewer.open("https://example.org/a")).toEqual({ ok: false, reason: "failed" });
    expect(viewer.status().open).toBe(false);
  });

  it("runs Chromium in its own profile, as an app window, with no flag that weakens the browser", () => {
    const args = viewerArgs("https://example.org/a", "/p");
    expect(args).toContain("--app=https://example.org/a");
    expect(args).toContain("--user-data-dir=/p");
    for (const a of args) expect(a).not.toMatch(/no-sandbox|disable-web-security|ignore-certificate|remote-debugging|allow-running-insecure|disable-site-isolation|user-agent/);
  });

  it("turns off web notifications, so no site's popup can cover the Close bar (YouTube did, 2026-12-03)", () => {
    expect(viewerArgs("https://example.org/a", "/p")).toContain("--disable-notifications");
    expect(viewerArgs("https://example.org/a", "/p", ["/g"], "UA")).toContain("--disable-notifications");
  });
});

describe("who may play sound without a new tap (Pandora stopped after one song, David 2026-12-22)", () => {
  const policy = (args: string[]) => args.filter((a) => a.startsWith("--autoplay-policy="));

  it("a music app needs one tap in all; anything else needs a tap for every play", () => {
    expect(policy(viewerArgs("https://music.example.com/", "/p", [], undefined, true))).toEqual(["--autoplay-policy=document-user-activation-required"]);
    expect(policy(viewerArgs("https://example.org/a", "/p"))).toEqual(["--autoplay-policy=user-gesture-required"]);
  });

  it("the viewer says music for a music app's tile only, not for a video app, a link or a link after the music", () => {
    const spawned: [string, boolean | undefined][] = [];
    const viewer = new Viewer({
      sites: () => SITES,
      web: () => [
        { title: "Music", url: "https://music.example.com/", hosts: ["music.example.com"], music: true },
        { title: "Films", url: "https://films.example.com/", hosts: ["films.example.com"] },
      ] as never,
      profileDir: "/p",
      idleMs: 60_000,
      spawn: (url, _profile, _ext, _ua, music) => { spawned.push([url, music]); return new FakeProc(spawned.length + 1); },
      kill: () => undefined,
    });
    viewer.openWeb(0);
    viewer.open("https://example.org/a");
    viewer.openWeb(1);
    expect(spawned).toEqual([["https://music.example.com/", true], ["https://example.org/a", false], ["https://films.example.com/", false]]);
  });
});

describe("the viewer's window rule (deploy/pi/labwc-rc.xml)", () => {
  const rule = fs.readFileSync(new URL("../deploy/pi/labwc-rc.xml", import.meta.url), "utf8");
  const kiosk = fs.readFileSync(new URL("../deploy/pi/mantel-kiosk.sh", import.meta.url), "utf8");

  it("is well-formed: labwc ignores a file it cannot parse (two hyphens in a comment are enough)", () => {
    for (const c of rule.match(/<!--([\s\S]*?)-->/g) ?? []) expect(c.slice(4, -3)).not.toContain("--");
    expect(rule.trim().endsWith("</labwc_config>")).toBe(true);
  });

  it("catches Chromium app windows, which is what the viewer opens", () => {
    expect(rule).toMatch(/<windowRule identifier="chrome-\*"/);
    expect(viewerArgs("https://example.org/a", "/p")[0]).toBe("--app=https://example.org/a");
  });

  it("leaves the viewer visible to wlrctl: skipTaskbar on chrome-* would drop its toplevel handle (seen on the Pi)", () => {
    const viewerRule = rule.match(/<windowRule identifier="chrome-\*"[^>]*>/)?.[0] ?? "";
    expect(viewerRule).not.toBe("");
    expect(viewerRule).not.toMatch(/skipTaskbar/);
    expect(rule).toMatch(/<windowRule identifier="chrome-account\.ring\.com__\*" skipTaskbar="yes">/);
  });

  it("never catches the kiosk: it is a --kiosk window, not an app window", () => {
    expect(kiosk).toMatch(/chromium --kiosk/);
    expect(kiosk).not.toMatch(/--app[= ]/);
  });

  it("lets the kiosk play the doorbell chime with no touch since the page loaded", () => {
    expect(kiosk).toMatch(/exec chromium --kiosk[\s\S]*--autoplay-policy=no-user-gesture-required/);
  });

  it("leaves the wall's Close bar visible: the bar is the top 120 px and the window starts below it, so the Pi's keyboard (from the bottom) never covers it", () => {
    expect(rule).toMatch(/<action name="MoveTo" x="0" y="120" \/>/);
    expect(rule).toMatch(/<action name="ResizeTo" width="1920" height="960" \/>/);
    expect(rule).toMatch(/serverDecoration="no"/);
    expect(rule).toMatch(/ToggleAlwaysOnTop/);
    const css = fs.readFileSync(new URL("../public/panel.css", import.meta.url), "utf8");
    expect(css).toMatch(/#viewerbar \{[^}]*height: var\(--viewer-bar, 120px\)/);
    expect(css).toMatch(/#viewerbar \{[^}]*top: 0;/);
    expect(css).not.toMatch(/#viewerbar \{[^}]*bottom: 0;/);
  });
});

class StillScreen implements ScreenSwitch {
  actual: Target = "on";
  async read(): Promise<Power> { return this.actual; }
  async set(t: Target): Promise<void> { this.actual = t; }
}

describe("the viewer's routes on the screen service", () => {
  const servers: http.Server[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));

  async function start(withViewer = true) {
    const service = new ScreenService({ screen: new StillScreen(), failSafeMs: 120_000 });
    await service.start();
    const m = make();
    const server = createScreenServer(service, { origin: "http://127.0.0.1:8787", port: 0, viewer: withViewer ? m.viewer : undefined });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    return { ...m, port: (server.address() as AddressInfo).port };
  }

  function call(port: number, method: string, p: string, headers: Record<string, string>, body?: string) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  const host = "127.0.0.1:0";
  const wall = { host, origin: "http://127.0.0.1:8787", "content-type": "text/plain" };

  it("the wall page opens and closes a link; another page or curl cannot open one", async () => {
    const { port, spawned, kills } = await start();
    const link = JSON.stringify({ url: "https://example.org/sliders" });
    expect((await call(port, "POST", "/viewer/open", { ...wall, origin: "https://evil.example" }, link)).status).toBe(403);
    expect((await call(port, "POST", "/viewer/open", { host }, link)).status).toBe(403);
    expect(spawned).toHaveLength(0);

    expect((await call(port, "POST", "/viewer/open", wall, JSON.stringify({ url: "https://example.com/x" }))).status).toBe(403);
    expect((await call(port, "POST", "/viewer/open", wall, "not json")).status).toBe(403);
    expect((await call(port, "POST", "/viewer/open", wall, JSON.stringify({ url: "https://example.org/" + "a".repeat(5000) }))).status).toBe(403);
    expect(spawned).toHaveLength(0);

    const opened = await call(port, "POST", "/viewer/open", wall, link);
    expect(opened.status).toBe(200);
    expect(JSON.parse(opened.body)).toEqual({ open: true, host: "example.org", hidden: false, app: null, music: false, held: false, sound: false });
    expect(JSON.parse((await call(port, "GET", "/viewer", { host })).body)).toEqual({ open: true, host: "example.org", hidden: false, app: null, music: false, held: false, sound: false });

    expect((await call(port, "POST", "/viewer/close", { host, origin: "https://evil.example" })).status).toBe(403);
    expect(kills).toEqual([]);
    expect((await call(port, "POST", "/viewer/close", wall)).status).toBe(200);
    expect(kills).toEqual([[100, "SIGTERM"]]);
  });

  it("the screen going dark closes the viewer", async () => {
    const { port, kills } = await start();
    await call(port, "POST", "/viewer/open", wall, JSON.stringify({ url: "https://example.org/a" }));
    expect((await call(port, "POST", "/screen/off?seen=0", wall)).status).toBe(200);
    expect(kills).toEqual([[100, "SIGTERM"]]);
  });

  it("with no viewer configured the routes answer 404", async () => {
    const { port } = await start(false);
    expect((await call(port, "GET", "/viewer", { host })).status).toBe(404);
    expect((await call(port, "POST", "/viewer/open", wall, "{}")).status).toBe(404);
  });
});

describe("the window rule survives Raspberry Pi OS's autotouch", () => {
  // /usr/bin/autotouch rewrites ~/.config/labwc/rc.xml at each login with xmlstarlet, adding a <touch> element with
  // mouse emulation under /openbox_config. A labwc_config root gives it nothing to change; mouse emulation would turn a
  // finger swipe into a mouse drag in every window.
  const rule = fs.readFileSync(new URL("../deploy/pi/labwc-rc.xml", import.meta.url), "utf8");
  it("uses the labwc_config root, not openbox_config", () => {
    expect(rule).toMatch(/<labwc_config>/);
    expect(rule).not.toMatch(/openbox_config/);
    expect(rule).not.toMatch(/mouseEmulation/);
  });
});
