/**
 * Watches how many files the wall page holds open, and warns when the number keeps climbing (2026-12-22).
 *
 * Chromium allows a page 1,024 open files, and a page that reaches that dies: the wall goes white. On 2026-12-21 it did,
 * after gaining one a minute for about 16 hours, and nothing had said so. A healthy page stays about level (54 on the
 * Pi). The page's nightly reload starts the count again.
 *
 * It only reads /proc and only reports: a line in the log every hour, and a warning in the log and on the wall
 * (Settings > General > Status, through GET /screen). It never restarts anything; the watchdog does that.
 */
import fs from "node:fs";
import path from "node:path";

export interface PageFiles {
  pid: number;
  open: number;
  /** The most this process may hold open. */
  limit: number;
}

/**
 * The page process (Chromium's "renderer") of `profile` with the most files open; null when there is none to read.
 * Chromium rewrites a helper's command line as one string with spaces, so it is split on both.
 */
export function readPageFiles(procRoot: string, profile: string): PageFiles | null {
  let names: string[];
  try {
    names = fs.readdirSync(procRoot);
  } catch {
    return null;
  }
  let most: PageFiles | null = null;
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const dir = path.join(procRoot, name);
    try {
      const words = fs.readFileSync(path.join(dir, "cmdline"), "utf8").split(/[\0 ]/);
      if (!/chromium/.test(path.basename(words[0] ?? ""))) continue;
      if (!words.includes("--type=renderer") || !words.includes(`--user-data-dir=${profile}`)) continue;
      const limit = Number(/^Max open files\s+(\d+)/m.exec(fs.readFileSync(path.join(dir, "limits"), "utf8"))?.[1]);
      const open = fs.readdirSync(path.join(dir, "fd")).length;
      if (!(limit > 0)) continue;
      if (most === null || open > most.open) most = { pid: Number(name), open, limit };
    } catch {
      continue; // gone, or not ours to read
    }
  }
  return most;
}

/** Each hour's lowest count must be this much above the hour before to count as climbing: about what it takes to
 *  reach the limit between two nightly reloads. The lowest, so a busy screen that lets go again does not count. */
export const CLIMB_PER_HOUR = 30;
/** Climbing for this many hours in a row warns. */
export const CLIMB_HOURS = 3;
/** This share of the limit warns at once, however it got there. */
export const NEAR_LIMIT = 0.75;
const HOUR_MS = 3_600_000;

export interface OpenFilesOptions {
  read: () => PageFiles | null;
  now?: () => number;
  log?: (line: string) => void;
}

export class OpenFilesWatch {
  private readonly read: () => PageFiles | null;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private pid: number | null = null;
  private hourStart: number;
  private low: number | null = null;
  private high = 0;
  private lastLow: number | null = null;
  private climbs = 0;
  /** The highest count since the warning began; null while there is none. */
  private warnedPeak: number | null = null;

  constructor(o: OpenFilesOptions) {
    this.read = o.read;
    this.now = o.now ?? Date.now;
    this.log = o.log ?? (() => undefined);
    this.hourStart = this.now();
  }

  /** The page is heading for the limit: shown on the wall. */
  warning(): boolean {
    return this.warnedPeak !== null;
  }

  /** Called about once a minute. */
  tick(): void {
    const page = this.read();
    if (page !== null) this.count(page);
    if (this.now() - this.hourStart >= HOUR_MS) this.endHour(page);
  }

  private count(page: PageFiles): void {
    // A new page process, or a count that fell by half (a reload keeps the process): the climb is over.
    const fresh = this.pid !== null && page.pid !== this.pid;
    if (this.warnedPeak !== null && (fresh || page.open < this.warnedPeak / 2)) {
      this.warnedPeak = null;
      this.climbs = 0;
      this.log(`page files: back to ${page.open} open; the warning is over`);
    }
    if (fresh) {
      this.lastLow = null;
      this.low = null;
      this.high = 0;
      this.climbs = 0;
    }
    this.pid = page.pid;
    this.low = this.low === null ? page.open : Math.min(this.low, page.open);
    this.high = Math.max(this.high, page.open);
    if (this.warnedPeak !== null) this.warnedPeak = Math.max(this.warnedPeak, page.open);
    else if (page.open >= page.limit * NEAR_LIMIT) this.warn(page, "close to the limit");
  }

  private endHour(page: PageFiles | null): void {
    this.hourStart = this.now();
    if (this.low === null || page === null) {
      this.log("page files: no wall page to count");
    } else {
      this.log(`page files: ${this.low} to ${this.high} open in the last hour (the limit is ${page.limit})`);
      this.climbs = this.lastLow !== null && this.low - this.lastLow >= CLIMB_PER_HOUR ? this.climbs + 1 : 0;
      if (this.climbs >= CLIMB_HOURS && this.warnedPeak === null) this.warn(page, `climbing for ${this.climbs} hours`);
    }
    this.lastLow = this.low;
    this.low = null;
    this.high = 0;
  }

  private warn(page: PageFiles, why: string): void {
    this.warnedPeak = page.open;
    this.log(`page files: WARNING, ${page.open} of ${page.limit} open, ${why}; at the limit the wall goes white (docs/runbook.md, "The wall is white")`);
  }
}
