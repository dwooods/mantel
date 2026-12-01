/**
 * Measuring the wall (2026-11-21): the first 24 hour report failed on "out-of-memory kills: 1" when no
 * kill had happened. fetch ran `ssh -t ... sudo journalctl ... > oom.txt`; ssh -t merges the Pi's sudo
 * password prompt into stdout, so the prompt became the file and the report counted it as a kill. The
 * 470 ms "freeze" was Chromium's first page load 20 s after the Pi booted. These tests pin both.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readResults, summarize } from "../src/measure-report.js";

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(path.join(tmpdir(), p)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const fake = (bin: string, name: string, body: string) => { const f = path.join(bin, name); writeFileSync(f, `#!/bin/sh\n${body}\n`); chmodSync(f, 0o755); };

function fetch(ssh: string, scp: string) {
  const bin = tmp("fakebin-");
  const results = tmp("results-");
  fake(bin, "ssh", ssh);
  fake(bin, "scp", scp);
  const r = spawnSync("bash", [path.resolve("scripts/measure-pi.sh"), "fetch"], {
    env: { PATH: `${bin}:/usr/bin:/bin`, MANTEL_PI_HOST: "pi-test.invalid", MANTEL_MEASURE_RESULTS: results },
    encoding: "utf8",
  });
  const dest = readdirSync(results).map((d) => path.join(results, d))[0]!;
  return { ...r, dest };
}

describe("fetch and the out-of-memory check", () => {
  it("a sudo prompt that comes back on stdout never becomes oom.txt, and fetch says the check failed", () => {
    // ssh prints the prompt and fails; scp has nothing to copy.
    const r = fetch('echo "[sudo] password for dave:"; exit 1', "exit 1");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/out-of-memory check/);
    expect(existsSync(path.join(r.dest, "oom.txt"))).toBe(false);
  });
  it("a good run copies the Pi's oom.txt back and exits 0", () => {
    const r = fetch("exit 0", 'last=; for a in "$@"; do last=$a; done; case "$*" in *mantel-oom.txt*) printf "Out of memory: Killed process 1 (chromium)\\n" > "$last";; esac; exit 0');
    expect(r.status).toBe(0);
    expect(readFileSync(path.join(r.dest, "oom.txt"), "utf8")).toMatch(/Out of memory/);
  });
  it("never sends ssh -t output into a file", () => {
    const script = readFileSync("scripts/measure-pi.sh", "utf8");
    for (const line of script.split("\n").filter((l) => /ssh -t/.test(l) && />\s*"?\$dest/.test(l))) throw new Error(`ssh -t into a file: ${line}`);
  });
});

async function results(files: Record<string, string>) {
  const dir = tmp("res-");
  for (const [n, c] of Object.entries(files)) writeFileSync(path.join(dir, n), c);
  return readResults(dir);
}
const KILL = "Nov 20 03:12:01 raspberrypi kernel: Out of memory: Killed process 4242 (chromium)";
const oomLine = (r: ReturnType<typeof summarize>) => r.find((x) => x.name === "out-of-memory kills")!;

describe("the report reads oom.txt strictly", () => {
  it("an empty file is zero kills; kill lines are counted", async () => {
    expect((await results({ "oom.txt": "" })).oomKills).toBe(0);
    expect((await results({ "oom.txt": `${KILL}\n${KILL}\n` })).oomKills).toBe(2);
  });
  it("a missing file, or one holding anything but kill lines, is not checked (null), never zero", async () => {
    expect((await results({})).oomKills).toBeNull();
    expect((await results({ "oom.txt": "[sudo] password for dave:" })).oomKills).toBeNull();
    expect((await results({ "oom.txt": `${KILL}\n[sudo] password for dave:\n` })).oomKills).toBeNull();
  });
  it("not checked fails the line and says so; zero passes; a kill fails", () => {
    const base = { page: [], memory: [] };
    expect(oomLine(summarize({ ...base, oomKills: null }))).toMatchObject({ pass: false, value: "not checked" });
    expect(oomLine(summarize({ ...base, oomKills: 0 })).pass).toBe(true);
    expect(oomLine(summarize({ ...base, oomKills: 1 })).pass).toBe(false);
  });
});

describe("the report excuses long frames only in the minute after a service start", () => {
  const T0 = Date.UTC(2026, 10, 21, 4, 44, 35);
  const row = (t: number, d: number) => ({ t: new Date(t).toISOString(), frames: [], events: [], loaf: [{ d, b: 0 }] });
  const freeze = (rows: ReturnType<typeof row>[], starts?: number[]) => summarize({ page: rows, memory: [], oomKills: 0, starts }).find((x) => x.name === "freezes")!;
  it("a 470 ms frame 20 s after a start passes; the same frame with no start listed fails", () => {
    expect(freeze([row(T0 + 20_000, 470)], [T0]).pass).toBe(true);
    expect(freeze([row(T0 + 20_000, 470)]).pass).toBe(false);
  });
  it("a long frame 5 minutes after a start, or before one, fails", () => {
    expect(freeze([row(T0 + 300_000, 300)], [T0]).pass).toBe(false);
    expect(freeze([row(T0 - 5_000, 300)], [T0]).pass).toBe(false);
  });
  it("the longest frame reported is the longest that counts", () => {
    const f = freeze([row(T0 + 20_000, 470), row(T0 + 900_000, 185)], [T0]);
    expect(f).toMatchObject({ pass: true, value: "longest 185 ms" });
  });
  it("starts.txt (journalctl short-unix lines) is read; lines that are not a start are ignored", async () => {
    const r = await results({ "starts.txt": "1763700275.123456 raspberrypi systemd[1]: Started mantel-screensaver.service\n1763700300.5 raspberrypi systemd[1]: Stopped mantel-screensaver.service\nnot a line\n" });
    expect(r.starts).toEqual([1763700275123]);
  });
});
