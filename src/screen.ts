/**
 * Turns the wall's screen off and on for real (David, 2026-11-27), instead of only drawing a black page.
 *
 * This runs as its own small service in the desktop user's session (`mantel-screen`), not in Mantel's
 * server: the server runs as the locked-down `mantel` user and cannot reach the screen. It:
 * - powers the HDMI output down and up with `wlopm`, and reads the state back after every switch,
 *   trying once more through the opposite state when they disagree (seen on the Pi on 11-27: `wlopm`
 *   reported "off" while the screen was on, and refused to turn it off);
 * - watches the touchscreen itself, below the browser, and turns the screen on at a touch while it is off;
 * - turns the screen on if the wall page stops asking about it for a while (the page crashed or is gone),
 *   so a fault leaves the screen on, never stuck off;
 * - answers only on 127.0.0.1, only to the wall page's own origin;
 * - tells the browser watchdog (src/kiosk-watchdog.ts) when the page last asked, so a dead page gets its
 *   browser restarted.
 *
 * Raspberry Pi Connect's screen sharing (`wayvnc`) holds the screen's power control while someone is
 * watching (found 2026-12-01). `wlopm` then lists the lit screen as "off" (it never hears the screen's state
 * and prints its default) and cannot switch it, until about a minute after the viewer leaves. Nothing on the
 * Pi tells that apart from a real off (`wlr-randr` says "enabled" either way), so failed switches are
 * bounded instead: see RETRY_MS.
 */
import { execFile } from "node:child_process";
import { createReadStream, type ReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import http from "node:http";
import path from "node:path";

export type Power = "on" | "off" | "unknown";
export type Target = "on" | "off";

/** The one thing that touches the hardware. Faked in tests. */
export interface ScreenSwitch {
  read(): Promise<Power>;
  set(target: Target): Promise<void>;
}

/** `wlopm` with no arguments prints one line per output: `HDMI-A-1 on`. */
export function parseWlopm(out: string): Power {
  const states = out
    .split("\n")
    .map((l) => l.trim().split(/\s+/).pop())
    .filter((s): s is string => s === "on" || s === "off");
  if (states.length === 0) return "unknown";
  if (states.every((s) => s === "off")) return "off";
  if (states.every((s) => s === "on")) return "on";
  return "unknown";
}

type Run = (cmd: string, args: string[]) => Promise<string>;

const runFile: Run = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 10_000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });

export function wlopmSwitch(run: Run = runFile): ScreenSwitch {
  return {
    async read() {
      try {
        return parseWlopm(await run("wlopm", []));
      } catch {
        return "unknown";
      }
    },
    async set(target) {
      await run("wlopm", [target === "on" ? "--on" : "--off", "*"]);
    },
  };
}

const other = (t: Target): Target => (t === "on" ? "off" : "on");

/**
 * Switch, read back, and if they disagree go through the opposite state once and try again (`opposite`
 * false skips that: a repeat of a switch that already failed only tries the switch itself).
 * Returns what the screen reports at the end; the caller compares it with what it asked for.
 */
export async function setVerified(
  sw: ScreenSwitch,
  target: Target,
  log: (line: string) => void = () => undefined,
  opts: { opposite?: boolean } = {},
): Promise<Power> {
  try {
    await sw.set(target);
  } catch {
    // Read below decides; a refusal is often a stale state (see the file comment).
  }
  const first = await sw.read();
  if (first === target) return first;
  if (opts.opposite === false) {
    log(`screen: asked ${target}, still reads ${first}`);
    return first;
  }
  log(`screen: asked ${target}, reads ${first}; trying once more`);
  try {
    await sw.set(other(target));
  } catch {
    // Only to bring the state back in step.
  }
  try {
    await sw.set(target);
  } catch {
    // Read below decides.
  }
  const second = await sw.read();
  if (second !== target) log(`screen: asked ${target}, still reads ${second}`);
  return second;
}

export interface ScreenStatus {
  power: Power;
  /** Times the screen was turned on by this service on its own (a touch, or the fail-safe). */
  wakes: number;
}

/**
 * A switch that did not take is not tried again sooner than this (2026-12-01): retried every 5 seconds,
 * each try switching the output off and on, it ran about 1,000 times in 83 minutes, and the wall page's
 * renderer died at about that count (the white screen). Inside this time a repeat ask only reads.
 */
export const RETRY_MS = 60_000;

/** Touches this soon after the page turned the screen off are the finger that pressed Sleep, lifting. */
export const TOUCH_SETTLE_MS = 1500;

export interface ScreenServiceOptions {
  screen: ScreenSwitch;
  /** No question from the wall page for this long, with the screen off, turns it on. */
  failSafeMs: number;
  now?: () => number;
  log?: (line: string) => void;
}

export class ScreenService {
  private power: Power = "unknown";
  private wakes = 0;
  private lastAsked: number;
  private offAt = -Infinity;
  /** The last switch that did not take: what, when, and how many times in a row. */
  private failed: { target: Target; at: number; count: number } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly screen: ScreenSwitch;
  private readonly failSafeMs: number;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(opts: ScreenServiceOptions) {
    this.screen = opts.screen;
    this.failSafeMs = opts.failSafeMs;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => undefined);
    this.lastAsked = this.now();
  }

  /** One switch at a time: a touch and the page must never interleave their commands. */
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  async start(): Promise<void> {
    await this.serial(async () => {
      this.power = await this.screen.read();
    });
  }

  status(): ScreenStatus {
    return { power: this.power, wakes: this.wakes };
  }

  /** When the wall page last asked or requested anything; the service's start before it ever has. */
  lastAskedAt(): number {
    return this.lastAsked;
  }

  /** Adopts a fresh reading, logging a change once (not every 5 seconds). */
  private adopt(now: Power): void {
    if (now === this.power) return;
    this.log(`screen: reads ${now} (was ${this.power})`);
    this.power = now;
  }

  /** The wall page asked about the screen: it is alive. */
  asked(): ScreenStatus {
    this.lastAsked = this.now();
    return this.status();
  }

  /**
   * The wall page asks for the screen on or off. An off is refused when the screen was woken after the
   * page last looked (`seen` is the wakes count the page knows): otherwise a touch could be undone by an
   * off that was already on its way.
   */
  request(target: Target, seen?: number): Promise<{ ok: boolean; status: ScreenStatus }> {
    this.lastAsked = this.now();
    return this.serial(async () => {
      if (target === "off" && seen !== undefined && seen < this.wakes) return { ok: false, status: this.status() };
      await this.attempt(target, false);
      if (target === "off") this.offAt = this.now();
      if (this.power === target) this.log(`screen: ${target}`);
      return { ok: this.power === target, status: this.status() };
    });
  }

  /** Any touch on the screen. Only does something while the screen is off. */
  touched(): Promise<void> {
    const at = this.now();
    return this.serial(async () => {
      if (this.power !== "off") return;
      if (at - this.offAt < TOUCH_SETTLE_MS) return;
      await this.wake("touch");
    });
  }

  /**
   * Called every few seconds. First reads the screen again: a reading is never trusted for long (2026-11-28:
   * after a restart the service read "off" while the screen was on, kept that, and so never turned the
   * screen off when sleep hours asked, because it thought it already was). A change is logged, so the log
   * shows when something other than this service switched the screen. Then the fail-safe: the screen is
   * off and the page has not asked for a while.
   */
  check(): Promise<void> {
    return this.serial(async () => {
      this.adopt(await this.screen.read());
      if (this.power !== "off") return;
      if (this.now() - this.lastAsked < this.failSafeMs) return;
      await this.wake("no word from the wall page");
    });
  }

  /**
   * One switch, bounded. A repeat of a switch that failed less than RETRY_MS ago only reads (unless a
   * person touched the screen); a later repeat tries the switch alone, not through the opposite state.
   * Sets and returns the screen's reading.
   */
  private async attempt(target: Target, byTouch: boolean): Promise<Power> {
    const f = this.failed !== null && this.failed.target === target ? this.failed : null;
    if (f && !byTouch && this.now() - f.at < RETRY_MS) {
      this.adopt(await this.screen.read());
      return this.power;
    }
    const result = await setVerified(this.screen, target, this.log, { opposite: f === null });
    this.power = result;
    this.failed = result === target ? null : { target, at: this.now(), count: (f?.count ?? 0) + 1 };
    return result;
  }

  private async wake(why: string): Promise<void> {
    await this.attempt("on", why === "touch");
    if (this.power === "on") {
      this.wakes += 1;
      this.log(`screen: on (${why})`);
    }
  }
}

/** Only the wall page, only on this Pi. */
export function hostAllowed(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

export interface ScreenServerOptions {
  /** The wall page's origin, e.g. http://127.0.0.1:8787. Nothing else may call. */
  origin: string;
  port: number;
}

export function createScreenServer(service: ScreenService, opts: ScreenServerOptions): http.Server {
  return http.createServer((req, res) => {
    const send = (code: number, body?: unknown) => {
      const headers: Record<string, string> = { "Cache-Control": "no-store", Vary: "Origin" };
      if (req.headers.origin === opts.origin) headers["Access-Control-Allow-Origin"] = opts.origin;
      if (body !== undefined) headers["Content-Type"] = "application/json";
      res.writeHead(code, headers);
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (!hostAllowed(req.headers.host, opts.port)) return send(403);
    const origin = req.headers.origin;
    // A page from anywhere else may not call. A request with no Origin (curl on the Pi) may only read.
    if (origin !== undefined && origin !== opts.origin) return send(403);
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${opts.port}`);
    if (req.method === "GET" && url.pathname === "/screen") return send(200, service.asked());
    const act = /^\/screen\/(on|off)$/.exec(url.pathname);
    if (req.method === "POST" && act) {
      if (origin !== opts.origin) return send(403);
      const seenRaw = url.searchParams.get("seen");
      const seen = seenRaw !== null && /^\d{1,9}$/.test(seenRaw) ? Number(seenRaw) : undefined;
      req.resume();
      service
        .request(act[1] as Target, seen)
        .then((r) => send(r.ok ? 200 : 409, r.status))
        .catch(() => send(500, service.status()));
      return;
    }
    return send(404);
  });
}

/** The touchscreen's event files: `/dev/input/by-id/*-event-*`. Each read of any of them is a touch. */
export function isInputEvent(name: string): boolean {
  return /-event-/.test(name);
}

export interface InputWatchOptions {
  dir: string;
  onInput: () => void;
  rescanMs?: number;
  open?: (file: string) => ReadStream | NodeJS.ReadableStream;
  list?: (dir: string) => Promise<string[]>;
  log?: (line: string) => void;
}

/** Watches every input event file in `dir`, and picks up one plugged in later. Returns a stop function. */
export function watchInputs(opts: InputWatchOptions): { scan: () => Promise<void>; stop: () => void } {
  const open = opts.open ?? ((f: string) => createReadStream(f));
  const list = opts.list ?? ((d: string) => readdir(d));
  const log = opts.log ?? (() => undefined);
  const watching = new Map<string, NodeJS.ReadableStream>();
  const scan = async () => {
    let names: string[] = [];
    try {
      names = await list(opts.dir);
    } catch {
      return;
    }
    for (const name of names.filter(isInputEvent)) {
      const file = path.join(opts.dir, name);
      if (watching.has(file)) continue;
      let stream: NodeJS.ReadableStream;
      try {
        stream = open(file);
      } catch {
        continue;
      }
      watching.set(file, stream);
      log(`screen: watching ${name}`);
      stream.on("data", () => opts.onInput());
      const drop = () => watching.delete(file);
      stream.on("error", drop);
      stream.on("close", drop);
      stream.on("end", drop);
    }
  };
  const timer = setInterval(() => void scan(), opts.rescanMs ?? 30_000);
  timer.unref?.();
  return {
    scan,
    stop: () => {
      clearInterval(timer);
      for (const s of watching.values()) (s as ReadStream).destroy?.();
      watching.clear();
    },
  };
}
