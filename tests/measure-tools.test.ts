/**
 * Measuring the wall (2026-11-20): the tools that run on the Pi. The memory sampler reads /proc (here a
 * fake one), the report turns the results into pass or fail against lines set before measuring, and the
 * driver's plan clicks only from a fixed list that can never reach a write.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sampleOnce } from "../src/measure-memory.js";
import { summarize, PASS } from "../src/measure-report.js";
import { planRun, SAFE, guardSelector, parseArgs } from "../src/measure-drive.js";

let root: string;
afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });

async function proc(pids: Record<string, { comm: string; pss?: number }>, availKb: number, swapTotal = 0, swapFree = 0) {
  root = await mkdtemp(path.join(tmpdir(), "fakeproc-"));
  for (const [pid, p] of Object.entries(pids)) {
    await mkdir(path.join(root, pid));
    await writeFile(path.join(root, pid, "comm"), p.comm + "\n");
    if (p.pss !== undefined) await writeFile(path.join(root, pid, "smaps_rollup"), `55a0-7ffe ---p 00000000 00:00 0 [rollup]\nRss: 999 kB\nPss: ${p.pss} kB\nPss_Anon: 1 kB\n`);
  }
  await mkdir(path.join(root, "self"));
  await writeFile(path.join(root, "meminfo"), `MemTotal: 8000000 kB\nMemAvailable: ${availKb} kB\nSwapTotal: ${swapTotal} kB\nSwapFree: ${swapFree} kB\n`);
  return root;
}

describe("the memory sampler", () => {
  it("sums Pss over Chromium's processes only, and reads free memory and swap", async () => {
    const r = await proc({ "101": { comm: "chromium", pss: 200_000 }, "102": { comm: "chromium", pss: 50_000 }, "103": { comm: "node", pss: 90_000 }, "104": { comm: "chrome_crashpad", pss: 1_000 } }, 3_000_000, 100, 40);
    expect(await sampleOnce(r)).toEqual({ pssKb: 251_000, procs: 3, memAvailKb: 3_000_000, swapUsedKb: 60 });
  });
  it("skips a process it cannot read (another user's, or one that just ended)", async () => {
    const r = await proc({ "101": { comm: "chromium", pss: 100 }, "102": { comm: "chromium" } }, 1000);
    expect(await sampleOnce(r)).toMatchObject({ pssKb: 100, procs: 1 });
  });
});

const page = (frames: number[], clicks: number[], loaf: number[]) => [{ t: "2026-11-21T00:00:00.000Z", frames: [{ k: "swipe", d: frames }], events: clicks.map((d) => ({ n: "click", d })), loaf: loaf.map((d) => ({ d, b: 0 })) }];
const mem = (hours: number, startMb: number, mbPerHour: number, availMb = 2000) =>
  Array.from({ length: hours * 60 + 1 }, (_, i) => ({ t: Date.UTC(2026, 10, 21) + i * 60_000, pssKb: (startMb + (mbPerHour * i) / 60) * 1024, memAvailKb: availMb * 1024, swapUsedKb: 0 }));

describe("the report, against lines set before measuring", () => {
  it("passes a smooth run: frames on time, quick taps, no freezes, flat memory over 24 hours", () => {
    const r = summarize({ page: page(Array(100).fill(16.7), Array(40).fill(40), [80]), memory: mem(24, 400, 0.5), oomKills: 0 });
    expect(r.every((x) => x.pass)).toBe(true);
    expect(r.map((x) => x.name)).toEqual(["swipe frames", "tap to screen", "freezes", "free memory", "memory trend", "out-of-memory kills", "hours covered"]);
  });

  it("a frame counts as late only past one and a half frame times, since frame times wobble around 16.7 ms", () => {
    const wobble = Array.from({ length: 100 }, (_, i) => (i % 2 ? 16.4 : 17.0));
    expect(summarize({ page: page(wobble, [], []), memory: [], oomKills: 0 })[0]!.pass).toBe(true);
    const dropped = [...Array(90).fill(16.7), ...Array(10).fill(33.4)];
    expect(summarize({ page: page(dropped, [], []), memory: [], oomKills: 0 })[0]!.pass).toBe(false);
    expect(PASS.lateFrameMs).toBeCloseTo(25.05, 1);
  });

  it("fails each line on its own", () => {
    const slowTaps = summarize({ page: page(Array(100).fill(16.7), [...Array(90).fill(40), ...Array(10).fill(150)], []), memory: mem(24, 400, 0), oomKills: 0 });
    expect(slowTaps.find((x) => x.name === "tap to screen")!.pass).toBe(false);
    const freeze = summarize({ page: page([], [], [250]), memory: [], oomKills: 0 });
    expect(freeze.find((x) => x.name === "freezes")!.pass).toBe(false);
    const leak = summarize({ page: [], memory: mem(24, 400, 8), oomKills: 0 });
    expect(leak.find((x) => x.name === "memory trend")!.pass).toBe(false);
    const low = summarize({ page: [], memory: mem(24, 400, 0, 120), oomKills: 0 });
    expect(low.find((x) => x.name === "free memory")!.pass).toBe(false);
    expect(summarize({ page: [], memory: mem(24, 400, 0), oomKills: 1 }).find((x) => x.name === "out-of-memory kills")!.pass).toBe(false);
    expect(summarize({ page: [], memory: mem(6, 400, 0), oomKills: 0 }).find((x) => x.name === "hours covered")!.pass).toBe(false);
  });

  it("the trend is judged only over the full 24 hours: a few seconds of memory being freed is not a trend", () => {
    const short = summarize({ page: [], memory: mem(6, 400, 0), oomKills: 0 }).find((x) => x.name === "memory trend")!;
    expect(short.pass).toBe(false);
    expect(short.value).toMatch(/too short/);
    const freed = [{ t: 0, pssKb: 424_000, memAvailKb: 7e6, swapUsedKb: 0 }, { t: 7000, pssKb: 416_000, memAvailKb: 7e6, swapUsedKb: 0 }];
    expect(summarize({ page: [], memory: freed, oomKills: 0 }).find((x) => x.name === "memory trend")!.pass).toBe(false);
  });

  it("with nothing measured, nothing passes", () => {
    const r = summarize({ page: [], memory: [], oomKills: 0 });
    expect(r.filter((x) => x.name !== "out-of-memory kills").every((x) => x.pass === false)).toBe(true);
  });
});

describe("the driver clicks only from a fixed list", () => {
  it("its plan: 8 weeks forward and back, Today, each day, the meals line, the Meals screen, Photos", () => {
    const plan = planRun();
    const swipes = plan.filter((s) => s.do === "swipe");
    expect(swipes.filter((s) => s.dir === 1)).toHaveLength(8);
    expect(swipes.filter((s) => s.dir === -1)).toHaveLength(8);
    for (const s of plan) if (s.do === "click") expect(SAFE).toContain(s.sel);
    expect(plan.some((s) => s.do === "click" && s.sel === '#rail [data-view="photos"]')).toBe(true);
  });

  it("nothing on the list can add, save, change or delete", () => {
    for (const sel of SAFE) expect(sel).not.toMatch(/commit|preview|add|edit|delete|save|act="(?!close)/i);
  });

  it("refuses any selector not on the list, and any element whose data names a write", () => {
    expect(guardSelector('[data-meal-act="add-commit"]', {})).toBe(false);
    expect(guardSelector('#rail [data-view="meals"]', {})).toBe(true);
    expect(guardSelector('#rail [data-view="meals"]', { mealAct: "delete" })).toBe(false);
    expect(guardSelector('[data-day-act="close"]', { dayAct: "close" })).toBe(true);
  });
});

describe("the driver's arguments", () => {
  it("runs once on 9222 by default; takes the runs and the port it reaches Chrome on (a tunnel from the Mac)", () => {
    expect(parseArgs([])).toEqual({ runs: 1, port: 9222 });
    expect(parseArgs(["--runs", "3", "--port", "19222"])).toEqual({ runs: 3, port: 19222 });
  });
  it("refuses anything else", () => {
    for (const a of [["--runs", "0"], ["--runs", "x"], ["--port", "80"], ["--port", "70000"], ["--port", "9222;x"]]) expect(() => parseArgs(a)).toThrow();
  });
});
