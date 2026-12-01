/**
 * Measuring the wall: the report (2026-11-20). Reads what the page and the memory sampler wrote and
 * gives pass or fail against lines set before measuring (David, 2026-11-19; the frame and trend
 * details 2026-11-20):
 *
 *   node dist/measure-report.js measure-results/<date>
 *
 * Swipe frames: at least 95% on time. A frame is late only past 1.5 frame times (25 ms at 60 Hz): frame
 *   times wobble around 16.7 ms, so a frame at 17.0 ms is not a dropped frame, one at 33 ms is.
 * Tap to screen: the 95th percentile of the browser's own click and key times under 100 ms. The browser
 *   reports only interactions of 16 ms or more, so this leans slow, never fast.
 * Freezes: no long animation frame over 200 ms, except in the minute after the kiosk service started
 *   (fetch saves those times in starts.txt): Chromium's first page load after a boot is slow
 *   (470 ms, 20 s after a reboot, in the 2026-11-21 run) and says nothing about the wall in use.
 * Memory over 24 hours: free memory never under 150 MB; Chromium's memory growing less than 5 MB an
 *   hour (a straight-line fit); no out-of-memory kills; at least 24 hours covered. The kill check says
 *   "not checked" and fails when oom.txt is missing or holds anything but kill lines (2026-11-21: a sudo
 *   prompt in the file was counted as a kill, and an absent file counted as none).
 */
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { Batch } from "./measure.js";

export const PASS = {
  lateFrameMs: 16.7 * 1.5,
  framesOnTime: 0.95,
  tapP95Ms: 100,
  freezeMs: 200,
  minFreeKb: 150 * 1024,
  trendMbPerHour: 5,
  hours: 24,
  startupGraceMs: 60_000,
};

export interface PageRow extends Batch { t: string }
export interface MemoryRow { t: number; pssKb: number; memAvailKb: number; swapUsedKb: number }
export interface Line { name: string; pass: boolean; value: string; line: string }

function p95(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(0.95 * s.length) - 1)]!;
}

/** Least-squares slope of Chromium's memory, in MB per hour. */
function slope(rows: MemoryRow[]): number {
  const xs = rows.map((r) => (r.t - rows[0]!.t) / 3_600_000);
  const ys = rows.map((r) => r.pssKb / 1024);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let den = 0;
  for (let i = 0; i < xs.length; i++) { num += (xs[i]! - mx) * (ys[i]! - my); den += (xs[i]! - mx) ** 2; }
  return den === 0 ? 0 : num / den;
}

export function summarize(input: { page: PageRow[]; memory: MemoryRow[]; oomKills: number | null; starts?: number[] }): Line[] {
  const { page, memory, oomKills, starts = [] } = input;
  const frames = page.flatMap((r) => r.frames.filter((g) => g.k === "swipe").flatMap((g) => g.d));
  const taps = page.flatMap((r) => r.events.filter((e) => e.n === "click" || e.n === "keydown").map((e) => e.d));
  const afterStart = (t: number) => starts.some((s) => t >= s && t <= s + PASS.startupGraceMs);
  const loaf = page.flatMap((r) => (afterStart(Date.parse(r.t)) ? [] : r.loaf.map((l) => l.d)));
  const onTime = frames.length ? frames.filter((d) => d <= PASS.lateFrameMs).length / frames.length : 0;
  const tap = taps.length ? p95(taps) : null;
  const worst = loaf.length ? Math.max(...loaf) : 0;
  const minFree = memory.length ? Math.min(...memory.map((r) => r.memAvailKb)) : null;
  const trend = memory.length >= 2 ? slope(memory) : null;
  const hours = memory.length >= 2 ? (memory[memory.length - 1]!.t - memory[0]!.t) / 3_600_000 : 0;
  const full = hours >= PASS.hours - 0.1;
  return [
    { name: "swipe frames", pass: frames.length > 0 && onTime >= PASS.framesOnTime, value: frames.length ? `${(onTime * 100).toFixed(1)}% of ${frames.length} on time` : "none measured", line: `at least 95% within ${PASS.lateFrameMs.toFixed(1)} ms` },
    { name: "tap to screen", pass: tap !== null && tap < PASS.tapP95Ms, value: tap === null ? "none measured" : `95th percentile ${tap.toFixed(0)} ms over ${taps.length}`, line: "95th percentile under 100 ms" },
    { name: "freezes", pass: page.length > 0 && worst <= PASS.freezeMs, value: page.length ? `longest ${worst.toFixed(0)} ms` : "none measured", line: "none over 200 ms" },
    { name: "free memory", pass: minFree !== null && minFree >= PASS.minFreeKb, value: minFree === null ? "none measured" : `lowest ${(minFree / 1024).toFixed(0)} MB`, line: "never under 150 MB" },
    // A straight line through a short run only extrapolates noise (a browser freeing 8 MB in seconds
    // reads as thousands of MB an hour), so the trend is judged only over the full 24 hours.
    { name: "memory trend", pass: trend !== null && full && trend < PASS.trendMbPerHour, value: trend === null ? "none measured" : full ? `${trend.toFixed(2)} MB an hour` : `too short to judge (${hours.toFixed(1)} h)`, line: "under 5 MB an hour over 24 hours" },
    { name: "out-of-memory kills", pass: oomKills === 0, value: oomKills === null ? "not checked" : String(oomKills), line: "none" },
    { name: "hours covered", pass: full, value: `${hours.toFixed(1)} h`, line: "24 hours" },
  ];
}

const KILL_LINE = /out of memory|oom-kill|killed process/i;

/** The results folder's files: page-*.jsonl, memory.csv, oom.txt (one line per kill) and starts.txt. */
export async function readResults(dir: string) {
  const files = await readdir(dir);
  const page: PageRow[] = [];
  for (const f of files.filter((f) => /^page-.*\.jsonl$/.test(f)).sort()) {
    for (const line of (await readFile(path.join(dir, f), "utf8")).split("\n")) {
      if (line.trim()) page.push(JSON.parse(line) as PageRow);
    }
  }
  const memory: MemoryRow[] = [];
  if (files.includes("memory.csv")) {
    for (const line of (await readFile(path.join(dir, "memory.csv"), "utf8")).split("\n").slice(1)) {
      const [t, pss, , avail, swap] = line.split(",");
      if (t && pss) memory.push({ t: Date.parse(t), pssKb: Number(pss), memAvailKb: Number(avail), swapUsedKb: Number(swap) });
    }
  }
  let oomKills: number | null = null;
  if (files.includes("oom.txt")) {
    const lines = (await readFile(path.join(dir, "oom.txt"), "utf8")).split("\n").filter((l) => l.trim());
    if (lines.every((l) => KILL_LINE.test(l))) oomKills = lines.length;
  }
  // journalctl -o short-unix: "<seconds>.<micro> host unit[pid]: Started ..."
  const starts: number[] = [];
  if (files.includes("starts.txt")) {
    for (const line of (await readFile(path.join(dir, "starts.txt"), "utf8")).split("\n")) {
      const sec = Number(line.split(" ")[0]);
      if (/ Started /.test(line) && Number.isFinite(sec) && sec > 0) starts.push(Math.round(sec * 1000));
    }
  }
  return { page, memory, oomKills, starts };
}

async function main() {
  const dir = process.argv[2];
  if (!dir) throw new Error("usage: node dist/measure-report.js <results folder>");
  const lines = summarize(await readResults(dir));
  console.log("| Measure | Result | Pass line | |\n|---|---|---|---|");
  for (const l of lines) console.log(`| ${l.name} | ${l.value} | ${l.line} | ${l.pass ? "pass" : "FAIL"} |`);
  console.log(lines.every((l) => l.pass) ? "\nAll pass." : "\nNot all pass.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
