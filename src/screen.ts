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
 *
 * When the wall goes to sleep and Connect reports a screen-sharing session, the service restarts the desktop
 * user's `rpi-connect-wayvnc.service` (a user unit: no sudo), which ends the viewer's session, and then
 * switches and reads once more (David, 2026-12-03). The off's own result cannot decide this: on the Pi,
 * `wlopm --off` exits cleanly while the session holds the screen and the lit screen reads "off". At most
 * once per try, never on an on. Connect stays installed and enabled; the viewer can connect again.
 */
import { execFile } from "node:child_process";
import { createReadStream, type ReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import type { Viewer } from "./viewer.js";
import type { OsKeyboard } from "./os-keyboard.js";
import { isOrientation, type OrientationService } from "./orientation.js";
import { isVolumeLevel, type VolumeService } from "./volume.js";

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

/**
 * Raspberry Pi Connect's screen sharing, as far as this service needs it. Faked in tests.
 */
export interface ScreenShare {
  /** Screen-sharing sessions open now, or null when that cannot be read. */
  sessions(): Promise<number | null>;
  /** Restarts the desktop user's wayvnc, which ends every screen-sharing session. */
  restart(): Promise<void>;
}

/** `rpi-connect status` prints, among other lines, `Screen sharing: allowed (1 session active)`. */
export function parseConnectStatus(out: string): number | null {
  const m = /^\s*Screen sharing:.*\((\d+) sessions? active\)/im.exec(out);
  return m ? Number(m[1]) : null;
}

export function rpiConnectShare(run: Run = runFile): ScreenShare {
  return {
    async sessions() {
      try {
        return parseConnectStatus(await run("rpi-connect", ["status"]));
      } catch {
        return null;
      }
    },
    async restart() {
      await run("systemctl", ["--user", "restart", "rpi-connect-wayvnc.service"]);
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

/** After wayvnc restarts, this long before the screen is read and switched again. */
export const SHARE_SETTLE_MS = 3000;

/** Touches this soon after the page turned the screen off are the finger that pressed Sleep, lifting. */
export const TOUCH_SETTLE_MS = 1500;

export interface ScreenServiceOptions {
  screen: ScreenSwitch;
  /** No question from the wall page for this long, with the screen off, turns it on. */
  failSafeMs: number;
  now?: () => number;
  log?: (line: string) => void;
  /** Raspberry Pi Connect's screen sharing. Absent: a failed off is only bounded, never helped. */
  share?: ScreenShare;
  /** Wait after restarting wayvnc; SHARE_SETTLE_MS by default. */
  shareSettleMs?: number;
  /** How to wait; a timer by default. Faked in tests. */
  sleep?: (ms: number) => Promise<void>;
}

export class ScreenService {
  private power: Power = "unknown";
  private wakes = 0;
  private lastAsked: number;
  private offAt = -Infinity;
  /** The last switch that did not take: what, when, and how many times in a row. */
  private failed: { target: Target; at: number; count: number } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /**
   * The last attempt(): whether it switched (false: it only read, inside RETRY_MS), and whether its own
   * last `wlopm` switch to the target was refused. A refused off that then reads "off" is what a Connect
   * screen-sharing session looks like: the lit screen lists as off and cannot be switched.
   */
  private last = { switched: false, refused: false };
  private readonly screen: ScreenSwitch;
  private readonly share: ScreenShare | null;
  private readonly shareSettleMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly failSafeMs: number;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(opts: ScreenServiceOptions) {
    this.screen = opts.screen;
    this.failSafeMs = opts.failSafeMs;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => undefined);
    this.share = opts.share ?? null;
    this.shareSettleMs = opts.shareSettleMs ?? SHARE_SETTLE_MS;
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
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
      // Every off that switched asks Connect (2026-12-03, seen on the Pi): while a session holds the screen,
      // `wlopm --off` exits cleanly and the lit screen reads "off", so a failed off looks like one that took.
      if (target === "off" && this.last.switched) await this.endScreenShare();
      if (target === "off") this.offAt = this.now();
      // A refused off that reads "off" did not take (see `last`).
      const ok = this.power === target && !(target === "off" && this.failed?.target === "off");
      if (ok) this.log(`screen: ${target}`);
      return { ok, status: this.status() };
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
      this.last = { switched: false, refused: false };
      this.adopt(await this.screen.read());
      return this.power;
    }
    let refused = false;
    const watched: ScreenSwitch = {
      read: () => this.screen.read(),
      set: async (t) => {
        try {
          await this.screen.set(t);
          if (t === target) refused = false;
        } catch (err) {
          if (t === target) refused = true;
          throw err;
        }
      },
    };
    const result = await setVerified(watched, target, this.log, { opposite: f === null });
    this.last = { switched: true, refused };
    this.power = result;
    // A refused off counts as failed even when it reads "off", so its repeats are bounded too.
    const took = result === target && !(target === "off" && refused);
    this.failed = took ? null : { target, at: this.now(), count: (f?.count ?? 0) + 1 };
    return result;
  }

  /**
   * An off was just tried. If Connect reports a screen-sharing session, that session holds the screen's
   * power control, whatever the off reported: restart wayvnc to end it, wait, then switch and read once more. Nothing else
   * changes the RETRY_MS bound: a later repeat inside it still only reads.
   */
  private async endScreenShare(): Promise<void> {
    if (!this.share) return;
    const open = await this.share.sessions();
    if (open === null) {
      this.log("screen: could not read rpi-connect status at sleep, so wayvnc is left alone");
      return;
    }
    if (open < 1) return;
    this.log(`screen: going dark with ${open} Connect screen-sharing session(s) open; restarting wayvnc`);
    try {
      await this.share.restart();
    } catch (err) {
      this.log(`screen: restarting wayvnc failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    await this.sleep(this.shareSettleMs);
    // Switch once, then read. A read alone is not enough: if a session is still open it reads "off" while lit.
    let refused = false;
    try {
      await this.screen.set("off");
    } catch {
      refused = true;
    }
    const now = await this.screen.read();
    this.adopt(now);
    if (now === "off" && !refused) {
      this.failed = null;
      this.log("screen: off after wayvnc restarted");
    } else {
      this.log(`screen: asked off after wayvnc restarted, reads ${now}${refused ? " (refused)" : ""}`);
    }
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
  /** The link viewer (src/viewer.ts). Absent: the /viewer routes answer 404. */
  viewer?: Viewer;
  /**
   * Reads the sites added on the kitchen screen (src/added-sites.ts) again. Asked only when a link's site is not
   * known yet; the link is then tried once more.
   */
  readSites?: () => Promise<void>;
  /** The Pi's own on-screen keyboard (src/os-keyboard.ts): Close puts it away. Absent: nothing to put away. */
  keyboard?: OsKeyboard;
  /** Portrait or landscape (src/orientation.ts). Absent: the /orientation routes answer 404. */
  orientation?: OrientationService;
  /** The wall's volume (src/volume.ts). Absent: the /volume routes answer 404. */
  volume?: VolumeService;
  /** The wall page is running out of open files (src/open-files.ts). True adds `pageWarning` to GET /screen. */
  pageWarning?: () => boolean;
  /**
   * The viewer guard's origin (src/viewer-guard.ts guardOrigin): its bar over a full-screen video may ask /viewer/bar,
   * and nothing else. Absent: only the wall page may call.
   */
  guardOrigin?: string;
}

/** How long a level set from the full-screen bar waits for the wall page to take and save it. */
const BAR_LEVEL_MS = 15_000;

export function createScreenServer(service: ScreenService, opts: ScreenServerOptions): http.Server {
  // The level last set from the bar over a full-screen video, until the wall page (which keeps the setting) has it.
  let barLevel: { level: number; at: number } | null = null;
  const barWants = (): number | null => {
    if (barLevel && Date.now() - barLevel.at > BAR_LEVEL_MS) barLevel = null;
    return barLevel?.level ?? null;
  };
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
    // The guard's bar over a full-screen video (David, 2026-12-24): this one route, from the guard only.
    if (req.method === "POST" && (req.url ?? "").split("?")[0] === "/viewer/bar") {
      req.resume();
      if (!opts.guardOrigin || origin !== opts.guardOrigin) return send(403);
      const v = opts.viewer;
      if (!v || !v.status().open) return send(404);
      const vol = opts.volume;
      const say = () => send(200, { host: v.status().host, volume: vol ? (barWants() ?? vol.status().want) : null });
      const q = new URL(req.url!, `http://127.0.0.1:${opts.port}`).searchParams;
      const what = q.get("do");
      if (what === null) return say();
      if (what === "close") {
        v.closeShown("Close tapped, full screen");
        void opts.keyboard?.setVisible(false);
        return send(200, { host: null, volume: null });
      }
      const raw = q.get("level");
      const level = raw !== null && /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
      if (what !== "volume" || !vol || !isVolumeLevel(level)) return send(400);
      barLevel = { level, at: Date.now() };
      void vol.request(level).then(say, say);
      return;
    }
    // A page from anywhere else may not call. A request with no Origin (curl on the Pi) may only read.
    if (origin !== undefined && origin !== opts.origin) return send(403);
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${opts.port}`);
    if (req.method === "GET" && url.pathname === "/screen") return send(200, opts.pageWarning?.() ? { ...service.asked(), pageWarning: true } : service.asked());
    // The link viewer (src/viewer.ts). The page sends the link as text/plain JSON, so no preflight is needed;
    // the Origin check above and below is what keeps other pages out.
    const viewer = opts.viewer;
    if (url.pathname === "/viewer" && req.method === "GET") {
      if (!viewer) return send(404);
      const bar = barWants();
      return send(200, bar === null ? viewer.status() : { ...viewer.status(), barVolume: bar });
    }
    if (url.pathname === "/viewer/open" && req.method === "POST") {
      if (!viewer) { req.resume(); return send(404); }
      if (origin !== opts.origin) { req.resume(); return send(403); }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (c: Buffer) => { size += c.length; if (size <= 4096) chunks.push(c); });
      req.on("end", () => {
        let body: { url?: unknown; youtube?: unknown; app?: unknown } | null = null;
        try {
          body = size <= 4096 ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { url?: unknown; youtube?: unknown; app?: unknown }) : null;
        } catch {
          body = null;
        }
        // A link from family text ({url}), Apps > YouTube's pick by its place in the list ({youtube: n}), or an
        // Apps web app by its place ({app: n}).
        const b = body && typeof body === "object" && !Array.isArray(body) ? body : null;
        const say = (r: ReturnType<Viewer["open"]>) => send(r.ok ? 200 : r.reason === "not_allowed" ? 403 : 500, r.ok ? viewer.status() : { error: r.reason });
        if (b && "youtube" in b) return say(viewer.openPick(b.youtube));
        if (b && "app" in b) return say(viewer.openWeb(b.app));
        const link = b ? b.url : null;
        const r = viewer.open(link);
        if (r.ok || r.reason !== "not_allowed" || !opts.readSites) return say(r);
        // The site may have been added on a meal since the list was last read (David, 2026-12-24).
        const again = () => say(viewer.open(link));
        void opts.readSites().then(again, again);
      });
      return;
    }
    if (url.pathname === "/viewer/close" && req.method === "POST") {
      req.resume();
      if (!viewer) return send(404);
      if (origin !== opts.origin) return send(403);
      viewer.closeShown("Close tapped");
      // The keyboard a page in the viewer brought up would stay over the wall.
      void opts.keyboard?.setVisible(false);
      return send(200, viewer.status());
    }
    // Music behind the wall (David, 2026-12-07). The wall going to the slideshow, a ring or a timer sends the viewer
    // away: an app that is playing drops behind the wall, anything else closes. A playing app's tile brings it back.
    // Back to wall (David, 2026-12-07): a music app's bar button sends it behind the wall at once.
    // A timer going off (?for=timer, David 2026-12-08): a recipe page waits behind the wall; /viewer/show brings it back.
    if ((url.pathname === "/viewer/away" || url.pathname === "/viewer/show" || url.pathname === "/viewer/back") && req.method === "POST") {
      req.resume();
      if (!viewer) return send(404);
      if (origin !== opts.origin) return send(403);
      const away = url.pathname !== "/viewer/show";
      const done = url.pathname === "/viewer/away" ? viewer.away("the wall moved on", url.searchParams.get("for") === "timer") : away ? viewer.backToWall() : viewer.unhide();
      void done
        .then(() => {
          // A keyboard a page brought up would stay over the wall.
          if (away) void opts.keyboard?.setVisible(false);
          send(200, viewer.status());
        })
        .catch(() => send(500, viewer.status()));
      return;
    }
    // The door chime (David, 2026-12-08): a music app dips while the chime sounds (?on=1) and comes back to full (?on=0).
    if (url.pathname === "/viewer/quiet" && req.method === "POST") {
      req.resume();
      if (!viewer) return send(404);
      if (origin !== opts.origin) return send(403);
      const on = url.searchParams.get("on");
      if (on !== "1" && on !== "0") return send(400);
      void viewer
        .duck(on === "1")
        .then((ok) => send(200, { quiet: ok && on === "1" }))
        .catch(() => send(500));
      return;
    }
    // Pause and Play from the Playing sheet (David, 2026-12-20): a music app only. GET reads whether it is playing now.
    if (url.pathname === "/viewer/play") {
      req.resume();
      if (!viewer) return send(404);
      if (req.method === "GET") {
        void viewer.soundNow().then((p) => send(200, { playing: p })).catch(() => send(500));
        return;
      }
      if (req.method !== "POST") return send(405);
      if (origin !== opts.origin) return send(403);
      const to = url.searchParams.get("to");
      if (to !== "play" && to !== "pause") return send(400);
      void viewer
        .play(to === "play")
        .then((p) => (p === null ? send(409, { playing: null }) : send(200, { playing: p })))
        .catch(() => send(500));
      return;
    }
    // The wall's volume (David, 2026-12-20): the page asks on load and on every − or +; GET reads what is set.
    if (url.pathname === "/volume") {
      req.resume();
      const vol = opts.volume;
      if (!vol) return send(404);
      if (req.method === "GET") return send(200, vol.status());
      if (req.method !== "POST") return send(405);
      if (origin !== opts.origin) return send(403);
      const raw = url.searchParams.get("level");
      const level = raw !== null && /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
      if (!isVolumeLevel(level)) return send(400);
      // The page's own minute-by-minute ask must not undo a level it has not heard of yet.
      const bar = barWants();
      if (bar !== null && bar !== level) return send(200, vol.status());
      barLevel = null;
      vol
        .request(level)
        .then((r) => send(r.ok ? 200 : 409, r.status))
        .catch(() => send(500, vol.status()));
      return;
    }
    // Portrait or landscape (David, 2026-12-18): the page asks on load and when Settings > Display changes.
    if (url.pathname === "/orientation") {
      req.resume();
      const turn = opts.orientation;
      if (!turn) return send(404);
      if (req.method === "GET") return send(200, turn.status());
      if (req.method !== "POST") return send(405);
      if (origin !== opts.origin) return send(403);
      const to = url.searchParams.get("to");
      if (!isOrientation(to)) return send(400);
      turn
        .request(to)
        .then((r) => send(r.ok ? 200 : 409, r.status))
        .catch(() => send(500, turn.status()));
      return;
    }
    const act = /^\/screen\/(on|off)$/.exec(url.pathname);
    if (req.method === "POST" && act) {
      if (origin !== opts.origin) return send(403);
      // Going dark closes the viewer: nothing plays behind a dark screen.
      if (act[1] === "off") viewer?.close("the screen went off");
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
