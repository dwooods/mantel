import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserUpdate, findWallBrowsers, type RunningBrowser } from "../src/browser-update.js";

const PROFILES = { kiosk: "/home/user/.config/mantel-kiosk", ring: "/home/user/.config/mantel-ring-browser" };

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A fake /proc: one folder per process with its cmdline and exe link. */
function fakeProc(procs: { pid: number; argv: string[]; exe: string }[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "proc-"));
  temps.push(root);
  fs.mkdirSync(path.join(root, "self"));
  for (const p of procs) {
    const dir = path.join(root, String(p.pid));
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "cmdline"), p.argv.join("\0") + "\0");
    fs.symlinkSync(p.exe, path.join(dir, "exe"));
  }
  return root;
}

const CHROMIUM = "/usr/lib/chromium/chromium";

describe("finding the wall's browsers", () => {
  it("finds the kiosk and Ring main processes and says which run a replaced program", () => {
    const root = fakeProc([
      { pid: 100, argv: [CHROMIUM, "--kiosk", `--user-data-dir=${PROFILES.kiosk}`, "http://127.0.0.1:8787"], exe: `${CHROMIUM} (deleted)` },
      { pid: 200, argv: [CHROMIUM, `--user-data-dir=${PROFILES.ring}`, "--app=https://account.ring.com/"], exe: CHROMIUM },
    ]);
    expect(findWallBrowsers(root, PROFILES)).toEqual([
      { kind: "kiosk", pid: 100, stale: true },
      { kind: "ring", pid: 200, stale: false },
    ]);
  });

  it("skips helper processes, other profiles and other programs", () => {
    const root = fakeProc([
      { pid: 101, argv: [CHROMIUM, "--type=renderer", `--user-data-dir=${PROFILES.kiosk}`], exe: `${CHROMIUM} (deleted)` },
      { pid: 102, argv: [CHROMIUM, "--user-data-dir=/home/user/.config/mantel-viewer"], exe: `${CHROMIUM} (deleted)` },
      { pid: 103, argv: [CHROMIUM, "--user-data-dir=/home/user/.config/mantel-kiosk-other"], exe: `${CHROMIUM} (deleted)` },
      { pid: 104, argv: ["/usr/bin/node", `--user-data-dir=${PROFILES.kiosk}`], exe: "/usr/bin/node (deleted)" },
    ]);
    expect(findWallBrowsers(root, PROFILES)).toEqual([]);
  });

  it("returns nothing when the folder cannot be read", () => {
    expect(findWallBrowsers("/no/such/proc", PROFILES)).toEqual([]);
  });

  // The property everything rests on, against the real kernel: replacing a running program's file shows as " (deleted)".
  it.runIf(process.platform === "linux")("sees a running program whose file was replaced, through the real /proc", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bin-"));
    temps.push(dir);
    const bin = path.join(dir, "chromium");
    // A copy of bash stands in for Chromium: with -c, the arguments after the script are not read as options.
    fs.copyFileSync(fs.realpathSync("/bin/bash"), bin);
    fs.chmodSync(bin, 0o755);
    const profiles = { kiosk: path.join(dir, "kiosk-profile"), ring: path.join(dir, "ring-profile") };
    const child = spawn(bin, ["-c", "sleep 30; :", `--user-data-dir=${profiles.kiosk}`], { stdio: "ignore" });
    try {
      await new Promise((r) => setTimeout(r, 200));
      const before = findWallBrowsers("/proc", profiles).filter((b) => b.pid === child.pid);
      expect(before).toEqual([{ kind: "kiosk", pid: child.pid, stale: false }]);
      // What dpkg does: write the new file beside it, then rename over the old one.
      fs.copyFileSync(fs.realpathSync("/bin/bash"), bin + ".new");
      fs.renameSync(bin + ".new", bin);
      const after = findWallBrowsers("/proc", profiles).filter((b) => b.pid === child.pid);
      expect(after).toEqual([{ kind: "kiosk", pid: child.pid, stale: true }]);
    } finally {
      child.kill("SIGKILL");
    }
  });
});

function setup(o: { browsers?: RunningBrowser[]; at?: string; dark?: boolean; viewer?: boolean; restart?: null | (() => Promise<void>) } = {}) {
  const state = {
    browsers: o.browsers ?? [{ kind: "kiosk", pid: 100, stale: true }, { kind: "ring", pid: 200, stale: true }] as RunningBrowser[],
    now: new Date(o.at ?? "2026-12-12T03:10:00"),
    dark: o.dark ?? true,
    viewer: o.viewer ?? false,
  };
  const restarts: number[] = [];
  const stopped: number[] = [];
  const lines: string[] = [];
  const update = new BrowserUpdate({
    browsers: () => state.browsers,
    dark: () => state.dark,
    viewerOpen: () => state.viewer,
    restartKiosk: o.restart === undefined ? async () => void restarts.push(1) : o.restart,
    stop: (pid) => void stopped.push(pid),
    now: () => state.now,
    log: (l) => lines.push(l),
  });
  return { state, update, restarts, stopped, lines };
}

describe("restarting after a Chromium update", () => {
  it("restarts the kiosk and stops the Ring window once, in the quiet hours, while dark", async () => {
    const s = setup();
    expect(await s.update.tick()).toBe("restarted");
    expect(s.restarts.length).toBe(1);
    expect(s.stopped).toEqual([200]);
  });

  it("does nothing while every browser runs the current program", async () => {
    const s = setup({ browsers: [{ kind: "kiosk", pid: 100, stale: false }, { kind: "ring", pid: 200, stale: false }] });
    expect(await s.update.tick()).toBe("current");
    expect(s.restarts.length + s.stopped.length).toBe(0);
  });

  it.each(["2026-12-12T02:59:59", "2026-12-12T05:00:00", "2026-12-12T14:00:00", "2026-12-12T23:30:00"])("waits outside the quiet window (%s)", async (at) => {
    const s = setup({ at });
    expect(await s.update.tick()).toBe("waiting");
    expect(s.restarts.length + s.stopped.length).toBe(0);
  });

  it("waits while the screen is lit, even in the quiet window", async () => {
    const s = setup({ dark: false });
    expect(await s.update.tick()).toBe("waiting");
    expect(s.restarts.length + s.stopped.length).toBe(0);
  });

  it("waits while the link viewer is open", async () => {
    const s = setup({ viewer: true });
    expect(await s.update.tick()).toBe("waiting");
    expect(s.restarts.length + s.stopped.length).toBe(0);
  });

  it("restarts each browser at most once a night, even if it still runs the old program", async () => {
    const s = setup();
    for (let i = 0; i < 60; i += 1) {
      await s.update.tick();
      s.state.now = new Date(s.state.now.getTime() + 60_000);
    }
    expect(s.restarts.length).toBe(1);
    expect(s.stopped).toEqual([200]);
    expect(s.lines.filter((l) => l.includes("still runs the old Chromium")).length).toBe(2);
    // The next night it tries again.
    s.state.now = new Date("2026-12-13T03:01:00");
    await s.update.tick();
    expect(s.restarts.length).toBe(2);
    expect(s.stopped).toEqual([200, 200]);
  });

  it("restarts only the browser that is out of date", async () => {
    const s = setup({ browsers: [{ kind: "kiosk", pid: 100, stale: false }, { kind: "ring", pid: 200, stale: true }] });
    await s.update.tick();
    expect(s.restarts.length).toBe(0);
    expect(s.stopped).toEqual([200]);
  });

  it("with no restart command only logs for the kiosk, once a night", async () => {
    const s = setup({ restart: null, browsers: [{ kind: "kiosk", pid: 100, stale: true }] });
    await s.update.tick();
    await s.update.tick();
    expect(s.lines.filter((l) => l.includes("no kiosk restart command")).length).toBe(1);
  });

  it("reports a failed restart and does not retry it the same night", async () => {
    let calls = 0;
    const s = setup({ restart: async () => { calls += 1; throw new Error("boom"); }, browsers: [{ kind: "kiosk", pid: 100, stale: true }] });
    expect(await s.update.tick()).toBe("failed");
    expect(await s.update.tick()).toBe("waiting");
    expect(calls).toBe(1);
  });
});
