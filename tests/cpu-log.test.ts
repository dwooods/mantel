/**
 * The CPU log (deploy/pi/mantel-cpu-log.sh) runs the real script with bash against a made-up /proc and /sys. The
 * fake sleep swaps in the second /proc snapshot, so the interval's deltas are known. What matters:
 * - per-process shares are of one core over the interval (a video renderer shows ~133 %, as top does), and the
 *   machine figure is the busy share of all cores;
 * - Chromium processes are told apart by --type and by profile folder, found through the parents when the child's own
 *   command line lacks it, so the viewer's renderer is not confused with the wall's;
 * - wayvnc's share is its own field, so a Pi Connect screen share can be told from load at the wall;
 * - the log rotates by size and the summary reads across rotated files.
 * Nothing here ran on the Pi; the real /proc layout and vcgencmd output are unverified until it does.
 */
import { execFileSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = path.resolve("deploy/pi/mantel-cpu-log.sh");
let base: string;
let proc: string;
let sys: string;
let logs: string;
let bin: string;

type P = { pid: number; ppid: number; comm: string; cmd: string[]; ticks: number };

// 4 CPUs, 100 jiffies a second each; a 30 s interval is 12000 jiffies across all CPUs.
async function writeProc(dir: string, total: number, idle: number, procs: P[]): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  // cpu user nice system idle iowait irq softirq steal: idle in field 5, iowait 0.
  const busy = total - idle;
  const line = (n: string) => `${n} ${busy} 0 0 ${idle} 0 0 0 0 0 0`;
  await writeFile(path.join(dir, "stat"), [line("cpu "), line("cpu0"), line("cpu1"), line("cpu2"), line("cpu3")].join("\n") + "\n");
  await writeFile(path.join(dir, "loadavg"), "4.52 3.10 2.01 3/412 9999\n");
  await writeFile(path.join(dir, "meminfo"), "MemTotal: 8000000 kB\nMemAvailable: 2048000 kB\n");
  for (const p of procs) {
    const d = path.join(dir, String(p.pid));
    await mkdir(d);
    // pid (comm) state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime ...
    const utime = Math.floor(p.ticks / 2);
    const stime = p.ticks - utime;
    await writeFile(path.join(d, "stat"), `${p.pid} (${p.comm}) S ${p.ppid} 1 1 0 -1 0 0 0 0 0 ${utime} ${stime} 0 0 20 0 1 0\n`);
    await writeFile(path.join(d, "comm"), `${p.comm}\n`);
    await writeFile(path.join(d, "cmdline"), p.cmd.join("\0") + "\0");
  }
}

const browser = (ticks: number): P => ({
  pid: 100, ppid: 1, comm: "chromium",
  cmd: ["/usr/lib/chromium/chromium", "--kiosk", "--user-data-dir=/home/pi/.config/mantel-viewer"], ticks,
});
const zygote = (ticks: number): P => ({ pid: 101, ppid: 100, comm: "chromium", cmd: ["/usr/lib/chromium/chromium", "--type=zygote"], ticks });
const renderer = (ticks: number): P => ({
  pid: 102, ppid: 101, comm: "chromium", cmd: ["/usr/lib/chromium/chromium", "--type=renderer", "--lang=en-US"], ticks,
});
const wallGpu = (ticks: number): P => ({
  pid: 200, ppid: 1, comm: "chromium",
  cmd: ["/usr/lib/chromium/chromium", "--type=gpu-process", "--user-data-dir=/home/pi/.config/chromium/"], ticks,
});
const wayvnc = (ticks: number): P => ({ pid: 300, ppid: 1, comm: "wayvnc", cmd: ["wayvnc"], ticks });
const odd = (ticks: number): P => ({ pid: 400, ppid: 1, comm: "Web (x) y", cmd: ["odd"], ticks });

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "cpu-log-"));
  proc = path.join(base, "proc");
  sys = path.join(base, "sys");
  logs = path.join(base, "logs");
  bin = path.join(base, "bin");
  await mkdir(path.join(sys, "class/thermal/thermal_zone0"), { recursive: true });
  await mkdir(path.join(sys, "devices/system/cpu/cpu0/cpufreq"), { recursive: true });
  await writeFile(path.join(sys, "class/thermal/thermal_zone0/temp"), "71234\n");
  await writeFile(path.join(sys, "devices/system/cpu/cpu0/cpufreq/scaling_cur_freq"), "2400000\n");
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, "vcgencmd"), "#!/bin/bash\necho throttled=0x0\n");
  await chmod(path.join(bin, "vcgencmd"), 0o755);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

// Snapshots: before[], after[] of /proc; the fake sleep copies the next one into place.
async function setSnapshots(snaps: { total: number; idle: number; procs: P[] }[]): Promise<void> {
  for (const [i, s] of snaps.entries()) await writeProc(path.join(base, `snap${i}`), s.total, s.idle, s.procs);
  await cp(path.join(base, "snap0"), proc, { recursive: true });
  await writeFile(path.join(base, "next"), "1");
  await writeFile(
    path.join(bin, "fakesleep"),
    `#!/bin/bash\nB=${JSON.stringify(base)}\nn=$(cat "$B/next")\nrm -rf "$B/proc"; cp -r "$B/snap$n" "$B/proc"\necho $((n + 1)) > "$B/next"\n`,
  );
  await chmod(path.join(bin, "fakesleep"), 0o755);
}

function run(args: string[] = [], env: Record<string, string> = {}): string {
  return execFileSync("bash", [SCRIPT, ...args], {
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      CL_PROC: proc,
      CL_SYS: sys,
      CL_DIR: logs,
      CL_SLEEP: path.join(bin, "fakesleep"),
      CL_SAMPLES: "1",
      CL_NOW: "2026-12-12T07:15:30-0800",
      ...env,
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}
const log = () => readFile(path.join(logs, "cpu.log"), "utf8");

describe("deploy/pi/mantel-cpu-log.sh", () => {
  it("logs machine busy share, per-process share of one core, and the Pi's vitals", async () => {
    // 12000 jiffies elapse across 4 CPUs; 3000 idle => 75 % busy. Renderer gets 3990 ticks => 133 % of one core.
    await setSnapshots([
      { total: 100000, idle: 50000, procs: [browser(1000), zygote(10), renderer(5000), wallGpu(2000), wayvnc(50)] },
      { total: 112000, idle: 53000, procs: [browser(1300), zygote(10), renderer(8990), wallGpu(3200), wayvnc(50)] },
    ]);
    run();
    const line = (await log()).trim();
    expect(line.startsWith("2026-12-12T07:15:30-0800 cpu=75% load=4.52,3.10,2.01 temp=71.2C freq=2400MHz throttled=0x0 memavail=2000MB vnc=0.0% top=")).toBe(true);
    const top = line.split(" top=")[1].split(" ");
    expect(top[0]).toBe("chromium[renderer,mantel-viewer]:133.0%");
    expect(top[1]).toBe("chromium[gpu-process,chromium]:40.0%");
    expect(top[2]).toBe("chromium[browser,mantel-viewer]:10.0%");
    expect(top).toHaveLength(3); // zygote and wayvnc used nothing
  });

  it("reports wayvnc's share separately, keeps to CL_TOP entries, and survives odd names and vanished processes", async () => {
    const snaps = [
      { total: 0, idle: 0, procs: [renderer(0), wallGpu(0), wayvnc(0), odd(0), browser(0)] },
      // browser (pid 100) is gone in the second snapshot; renderer's parent chain then ends without a profile.
      { total: 12000, idle: 6000, procs: [renderer(600), wallGpu(300), wayvnc(900), odd(30)] },
    ];
    await setSnapshots(snaps);
    run([], { CL_TOP: "2" });
    const line = (await log()).trim();
    expect(line).toContain(" vnc=30.0% ");
    expect(line.split(" top=")[1]).toBe("wayvnc:30.0% chromium[renderer]:20.0%");
    await setSnapshots(snaps);
    run([], { CL_TOP: "9" });
    expect((await log()).trim().split("\n")[1]).toContain("Web__x__y:1.0%");
  });

  it("rotates by size, keeping CL_KEEP old files", async () => {
    await setSnapshots(
      Array.from({ length: 8 }, (_, i) => ({ total: i * 12000, idle: i * 6000, procs: [wayvnc(i * 10)] })),
    );
    // Each line is ~150 bytes; a 100-byte cap rotates after every line.
    run([], { CL_SAMPLES: "7", CL_MAX_BYTES: "100", CL_KEEP: "2" });
    const { readdir } = await import("node:fs/promises");
    expect((await readdir(logs)).sort()).toEqual(["cpu.log.1", "cpu.log.2"]);
  });

  it("summarises across rotated files: average, peak, hot minutes, throttling and screen share", async () => {
    await mkdir(logs, { recursive: true });
    const l = (t: string, cpu: number, load: string, vnc: number, thr: string, top: string) =>
      `2026-12-12T${t}-0800 cpu=${cpu}% load=${load},1.00,1.00 temp=70.0C freq=2400MHz throttled=${thr} memavail=2000MB vnc=${vnc}% top=${top}\n`;
    await writeFile(path.join(logs, "cpu.log.1"), l("06:00:00", 20, "1.20", 0, "0x0", "a:10.0%") + l("06:00:30", 90, "4.50", 0, "0x0", "a:130.0% b:20.0%"));
    await writeFile(path.join(logs, "cpu.log"), l("06:01:00", 85, "3.00", 25, "0x50000", "a:100.0% wayvnc:25.0%") + l("06:01:30", 5, "0.50", 0, "0x0", "none"));
    // An old line before the cutoff is ignored.
    await writeFile(path.join(logs, "cpu.log.2"), l("01:00:00", 100, "9.00", 0, "0x0", "old:400.0%"));
    const out = run(["summary", "3"], { CL_SINCE: "2026-12-12T05:00:00-0800", CL_INTERVAL: "60" });
    expect(out).toContain("4 samples, 2026-12-12T06:00:00-0800 to 2026-12-12T06:01:30-0800");
    expect(out).toContain("average 50%, peak 90% at 2026-12-12T06:00:30-0800");
    expect(out).toContain("At or above 80%: about 2 min");
    expect(out).toContain("Peak load (1 min): 4.50 at 2026-12-12T06:00:30-0800");
    expect(out).toContain("THROTTLED in 1 samples (last flags 0x50000)");
    expect(out).toContain("Screen share (wayvnc above 2%): about 1 min");
    const procs = out.split("top lists only):\n")[1].trim().split("\n").map((s) => s.trim());
    expect(procs[0]).toBe("60.0%  a");
    expect(out).not.toContain("old");
  });

  it("refuses bad settings without logging", async () => {
    await setSnapshots([{ total: 0, idle: 0, procs: [] }, { total: 1, idle: 1, procs: [] }]);
    expect(() => run([], { CL_INTERVAL: "ten" })).toThrow();
    await expect(log()).rejects.toThrow();
  });
});

describe("deploy/pi/mantel-cpu-log.service", () => {
  it("runs the installed script at the lowest priority with no network and its own user", async () => {
    const s = await readFile(path.resolve("deploy/pi/mantel-cpu-log.service"), "utf8");
    expect(s).toMatch(/^ExecStart=\/usr\/local\/sbin\/mantel-cpu-log$/m);
    expect(s).toMatch(/^DynamicUser=yes$/m);
    expect(s).toMatch(/^LogsDirectory=mantel-cpu$/m);
    expect(s).toMatch(/^Nice=19$/m);
    expect(s).toMatch(/^PrivateNetwork=yes$/m);
    expect(s).toMatch(/^EnvironmentFile=-\/etc\/mantel-cpu-log\.env$/m);
  });
});
