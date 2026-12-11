/**
 * Restarts the wall's browsers after Chromium has been updated on disk (2026-12-11).
 *
 * An apt upgrade (by hand or by unattended-upgrades) replaces Chromium's files, but a browser that is already running
 * keeps the old program in memory until it restarts. The kiosk only reloads its page at night, and the hidden ring.com
 * window never restarts on its own, so both could run a version with known holes for weeks. Linux shows the sign:
 * once the program file is replaced, `/proc/<pid>/exe` of the running browser ends in " (deleted)".
 *
 * Properties this file keeps:
 * - It acts only in the quiet window (from 3 AM to before 5 AM by the Pi's clock), only while the screen reads off,
 *   and only while the link viewer is closed, so nobody is using the wall when it restarts.
 * - It restarts each browser at most once a night. If a browser still runs the old program afterwards it only logs.
 * - The kiosk restarts through the same command as the browser watchdog (deploy/pi/mantel-kiosk-restart.sh). The
 *   ring.com window is only asked to quit: the ring-alerts service starts it again within seconds.
 * - It never looks at, or touches, a Chromium it did not start for the wall: only the main process of the kiosk's
 *   or the Ring window's own profile, and only processes this user owns (it reads /proc, it cannot signal others).
 */
import fs from "node:fs";
import path from "node:path";

export type WallBrowser = "kiosk" | "ring";

export interface RunningBrowser {
  kind: WallBrowser;
  pid: number;
  /** The program file was replaced after this browser started. */
  stale: boolean;
}

/** Arguments split from /proc/<pid>/cmdline. */
function args(raw: string): string[] {
  return raw.split("\0").filter((a) => a !== "");
}

/**
 * The wall's own main browser processes, found in `procRoot` (normally /proc). A Chromium helper process (renderer,
 * GPU, zygote) carries `--type=`; only the main process has none, and only it can be restarted cleanly.
 */
export function findWallBrowsers(procRoot: string, profiles: Record<WallBrowser, string>): RunningBrowser[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(procRoot);
  } catch {
    return [];
  }
  const found: RunningBrowser[] = [];
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const dir = path.join(procRoot, name);
    let argv: string[];
    let exe: string;
    try {
      argv = args(fs.readFileSync(path.join(dir, "cmdline"), "utf8"));
      exe = fs.readlinkSync(path.join(dir, "exe"));
    } catch {
      continue; // gone, or not ours to read
    }
    if (argv.length === 0 || !/chromium/.test(path.basename(argv[0] ?? ""))) continue;
    if (argv.some((a) => a.startsWith("--type="))) continue;
    for (const kind of Object.keys(profiles) as WallBrowser[]) {
      if (argv.includes(`--user-data-dir=${profiles[kind]}`)) {
        found.push({ kind, pid: Number(name), stale: exe.endsWith(" (deleted)") });
      }
    }
  }
  return found.sort((a, b) => a.pid - b.pid);
}

export interface BrowserUpdateOptions {
  /** The wall's browsers as they run now. */
  browsers: () => RunningBrowser[];
  /** The screen reads off (from the screen service). */
  dark: () => boolean;
  /** The link viewer is open (it closes when the wall goes dark, so this is rare). */
  viewerOpen: () => boolean;
  /** Restarts the kiosk (the watchdog's command). Null: not set up, so only log. */
  restartKiosk: (() => Promise<void>) | null;
  /** Asks one process to quit (SIGTERM). */
  stop: (pid: number) => void;
  now?: () => Date;
  log?: (line: string) => void;
}

/** The quiet window, by the Pi's own clock: from FROM_HOUR:00 to before TO_HOUR:00. */
export const FROM_HOUR = 3;
export const TO_HOUR = 5;

export type UpdateResult = "current" | "waiting" | "restarted" | "failed";

export class BrowserUpdate {
  /** The night (local date) each browser was last restarted for an update. */
  private done: Partial<Record<WallBrowser, string>> = {};
  private told: Partial<Record<WallBrowser, string>> = {};
  private readonly o: BrowserUpdateOptions;
  private readonly now: () => Date;
  private readonly log: (line: string) => void;

  constructor(o: BrowserUpdateOptions) {
    this.o = o;
    this.now = o.now ?? (() => new Date());
    this.log = o.log ?? (() => undefined);
  }

  async tick(): Promise<UpdateResult> {
    const stale = this.o.browsers().filter((b) => b.stale);
    if (stale.length === 0) return "current";
    const now = this.now();
    const hour = now.getHours();
    if (hour < FROM_HOUR || hour >= TO_HOUR || !this.o.dark() || this.o.viewerOpen()) return "waiting";
    const night = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    let result: UpdateResult = "waiting";
    for (const kind of new Set(stale.map((b) => b.kind))) {
      if (this.done[kind] === night) {
        if (this.told[kind] !== night) this.log(`browser update: the ${kind} browser still runs the old Chromium after its restart; leaving it until tomorrow night`);
        this.told[kind] = night;
        continue;
      }
      this.done[kind] = night;
      if (kind === "kiosk") {
        if (this.o.restartKiosk === null) {
          this.log("browser update: Chromium was updated, but no kiosk restart command is set; the wall runs the old one until a reboot");
          continue;
        }
        this.log("browser update: Chromium was updated; restarting the wall's browser");
        try {
          await this.o.restartKiosk();
          result = "restarted";
        } catch (err) {
          this.log(`browser update: restarting the wall's browser failed (${err instanceof Error ? err.message : String(err)})`);
          result = "failed";
        }
      } else {
        this.log("browser update: Chromium was updated; asking the Ring window to quit (the ring-alerts service starts it again)");
        try {
          for (const b of stale.filter((s) => s.kind === kind)) this.o.stop(b.pid);
          if (result !== "failed") result = "restarted";
        } catch (err) {
          this.log(`browser update: stopping the Ring window failed (${err instanceof Error ? err.message : String(err)})`);
          result = "failed";
        }
      }
    }
    return result;
  }
}
