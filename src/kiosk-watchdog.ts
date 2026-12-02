/**
 * Restarts the wall's browser when the wall page has gone silent (2026-12-01).
 *
 * The wall page asks the screen service about the screen every few seconds, lit or dark (src/screen.ts,
 * `asked`). On 2026-12-01 the page's renderer died and Chromium was left showing a white window for
 * hours: the browser was alive, so nothing restarted it, and the page was gone, so it could not reload
 * itself. The one outside sign was that the questions stopped. This watches for that and runs a restart
 * command (deploy/pi/mantel-kiosk-restart.sh).
 *
 * It never restarts in a tight loop: after a restart it waits `backoffMs`, doubling each time the page
 * still has not come back, up to `maxBackoffMs`. With no command set it only logs, once.
 */
export interface KioskWatchdogOptions {
  /** No question from the wall page for this long means the page is gone. */
  silentMs: number;
  /** The wait after a restart before another one; doubles while the page stays away. */
  backoffMs: number;
  maxBackoffMs: number;
  /** Restarts the browser. Null: not set up, so only log. */
  restart: (() => Promise<void>) | null;
  now?: () => number;
  log?: (line: string) => void;
}

export type WatchdogResult = "ok" | "waiting" | "restarted" | "failed" | "disabled";

export class KioskWatchdog {
  /** Restarts in a row with no word from the page in between. */
  private streak = 0;
  private lastRestart = -Infinity;
  private told = false;
  private readonly opts: KioskWatchdogOptions;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(opts: KioskWatchdogOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => undefined);
  }

  /** Called every few seconds with the time the wall page last asked about the screen. */
  async tick(lastAsked: number): Promise<WatchdogResult> {
    const now = this.now();
    if (this.streak > 0 && lastAsked > this.lastRestart) {
      this.streak = 0;
      this.log("kiosk: the wall page is asking again");
    }
    const silent = now - lastAsked;
    if (silent < this.opts.silentMs) return "ok";
    if (this.opts.restart === null) {
      if (!this.told) this.log(`kiosk: the wall page has been silent for ${Math.round(silent / 1000)} s; no restart command is set`);
      this.told = true;
      return "disabled";
    }
    const wait = this.streak === 0 ? this.opts.backoffMs : Math.min(this.opts.backoffMs * 2 ** (this.streak - 1), this.opts.maxBackoffMs);
    if (now - this.lastRestart < wait) return "waiting";
    // Set before the command runs, so a tick that lands while it is still running waits like any other.
    this.streak += 1;
    this.lastRestart = now;
    this.log(`kiosk: the wall page has been silent for ${Math.round(silent / 1000)} s; restarting the browser (try ${this.streak})`);
    try {
      await this.opts.restart();
      return "restarted";
    } catch (err) {
      this.log(`kiosk: restart failed (${err instanceof Error ? err.message : String(err)})`);
      return "failed";
    }
  }
}
