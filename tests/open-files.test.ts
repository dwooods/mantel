import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OpenFilesWatch, readPageFiles, type PageFiles } from "../src/open-files.js";
import { createScreenServer, ScreenService } from "../src/screen.js";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error the page's own module has no types
import * as R from "../public/panel-render.mjs";

const PROFILE = "/home/user/.config/mantel-kiosk";
const CHROMIUM = "/usr/lib/chromium/chromium";
const temps: string[] = [];
afterEach(() => { for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function fakeProc(procs: { pid: number; cmdline: string; files: number; limit?: number }[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "proc-"));
  temps.push(root);
  for (const p of procs) {
    const dir = path.join(root, String(p.pid));
    fs.mkdirSync(path.join(dir, "fd"), { recursive: true });
    fs.writeFileSync(path.join(dir, "cmdline"), p.cmdline);
    fs.writeFileSync(path.join(dir, "limits"), `Limit                     Soft Limit           Hard Limit           Units     \nMax open files            ${p.limit ?? 1024}                 524288               files     \n`);
    for (let i = 0; i < p.files; i++) fs.writeFileSync(path.join(dir, "fd", String(i)), "");
  }
  return root;
}
const page = (profile = PROFILE, type = "renderer") => `${CHROMIUM} --type=${type} --noerrdialogs --user-data-dir=${profile} --lang=en-US\0`;

describe("counting the wall page's open files", () => {
  it("takes the kiosk page process with the most open, written with spaces as Chromium does", () => {
    const root = fakeProc([
      { pid: 10, cmdline: page(), files: 5 },
      { pid: 11, cmdline: page(), files: 9 },
      { pid: 12, cmdline: page(PROFILE, "gpu-process"), files: 20 },
      { pid: 13, cmdline: page("/home/user/.config/mantel-ring-browser"), files: 30 },
      { pid: 14, cmdline: page(PROFILE + "-other"), files: 30 },
      { pid: 15, cmdline: `pgrep\0-f\0--type=renderer\0--user-data-dir=${PROFILE}\0`, files: 30 },
    ]);
    expect(readPageFiles(root, PROFILE)).toEqual({ pid: 11, open: 9, limit: 1024 });
  });
  it("is null with no page, or nothing to read", () => {
    expect(readPageFiles(fakeProc([]), PROFILE)).toBeNull();
    expect(readPageFiles("/no/such/proc", PROFILE)).toBeNull();
  });
  it.runIf(process.platform === "linux")("counts a real process through the real /proc", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bin-"));
    temps.push(dir);
    const bin = path.join(dir, "chromium");
    fs.copyFileSync(fs.realpathSync("/bin/bash"), bin);
    fs.chmodSync(bin, 0o755);
    const child = spawn(bin, ["-c", "exec 7</dev/null 8</dev/null; sleep 30; :", "--type=renderer", `--user-data-dir=${dir}`], { stdio: "ignore" });
    try {
      await new Promise((r) => setTimeout(r, 300));
      const got = readPageFiles("/proc", dir);
      expect(got?.pid).toBe(child.pid);
      expect(got?.open).toBeGreaterThanOrEqual(5);
      expect(got?.limit).toBeGreaterThan(0);
    } finally {
      child.kill("SIGKILL");
    }
  });
});

/** Ticks once a minute; `open` gives the count at a minute. */
function run(minutes: number, open: (minute: number) => number | PageFiles | null) {
  let at = 0;
  const lines: { minute: number; line: string }[] = [];
  const warnings: boolean[] = [];
  const watch = new OpenFilesWatch({
    now: () => at * 60_000,
    log: (line) => lines.push({ minute: at, line }),
    read: () => { const v = open(at); return typeof v === "number" ? { pid: 1, open: v, limit: 1024 } : v; },
  });
  for (at = 1; at <= minutes; at++) { watch.tick(); warnings[at] = watch.warning(); }
  return { lines, warnings, warned: lines.filter((l) => l.line.includes("WARNING")) };
}

describe("the warning", () => {
  it("the leak of 2026-12-21 (one a minute) warns once, at least ten hours before the page would die", () => {
    const r = run(960, (m) => 45 + m);
    expect(r.warned).toHaveLength(1);
    expect(r.warned[0]!.minute).toBeLessThanOrEqual(5 * 60);
    expect(1024 - 45 - r.warned[0]!.minute).toBeGreaterThan(600);
    expect(r.warnings[960]).toBe(true);
  });
  it("a level page, and one that is busy for hours but lets go again, never warn", () => {
    expect(run(24 * 60, () => 54).warned).toEqual([]);
    expect(run(24 * 60, (m) => 54 + (m % 60) * 5).warned).toEqual([]);
    // Busier each hour, back to level each time: the highest climbs, the lowest does not.
    expect(run(8 * 60, (m) => 54 + (m % 60) * Math.ceil(m / 60)).warned).toEqual([]);
  });
  it("a page that grows for two hours and then stays there does not warn", () => {
    expect(run(24 * 60, (m) => 54 + Math.min(m, 120)).warned).toEqual([]);
  });
  it("a fast leak warns at three quarters of the limit, without waiting for the hours", () => {
    const r = run(100, (m) => 54 + m * 9);
    expect(r.warned).toHaveLength(1);
    expect(r.warned[0]!.minute).toBe(80);
  });
  it("ends when the page reloads in the same process, or starts again as another", () => {
    const reload = run(400, (m) => (m < 360 ? 45 + m : 54));
    expect([reload.warnings[359], reload.warnings[360]]).toEqual([true, false]);
    const again = run(400, (m) => ({ pid: m < 360 ? 1 : 2, open: m < 360 ? 45 + m : 300, limit: 1024 }));
    expect([again.warnings[359], again.warnings[360]]).toEqual([true, false]);
  });
  it("logs one line an hour, and says so when there is no page to count", () => {
    expect(run(180, () => 54).lines.map((l) => l.line)).toEqual(Array(3).fill("page files: 54 to 54 open in the last hour (the limit is 1024)"));
    expect(run(60, () => null).lines.map((l) => l.line)).toEqual(["page files: no wall page to count"]);
  });
});

describe("on the wall", () => {
  it("GET /screen carries the warning only while there is one", async () => {
    let warn = false;
    const service = new ScreenService({ screen: { read: async () => "on", set: async () => undefined } as never, failSafeMs: 120_000 } as never);
    const server: http.Server = createScreenServer(service, { origin: "http://127.0.0.1:8787", port: 0, pageWarning: () => warn });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const { port } = server.address() as AddressInfo;
    const ask = () => new Promise<Record<string, unknown>>((resolve, reject) => {
      http.get({ port, host: "127.0.0.1", path: "/screen", headers: { host: "127.0.0.1:0" } }, (res) => { let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => resolve(JSON.parse(t))); }).on("error", reject);
    });
    try {
      expect(await ask()).not.toHaveProperty("pageWarning");
      warn = true;
      expect(await ask()).toMatchObject({ pageWarning: true, wakes: 0 });
    } finally {
      server.close();
    }
  });
  it("Settings says to restart the wall only while there is one", () => {
    const status = { week: {}, photos: 3, persistent: true };
    expect(R.renderSettings(DEFAULTS, status, "general")).not.toContain("Restart it today");
    expect(R.renderSettings(DEFAULTS, { ...status, pageWarning: true }, "general")).toContain("Restart it today");
  });
});
