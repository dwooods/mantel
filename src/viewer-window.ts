/**
 * Music behind the wall (David, 2026-12-07: "music keeps on, wall comes back"): the desktop side of it.
 *
 * - Whether the viewer is making sound: PipeWire's own list (`pw-dump`) of audio output streams that are running,
 *   each with the process that opened it. A stream counts when that process is the viewer's browser or one of its
 *   children (Chromium plays sound from a helper process under the browser).
 * - Dropping the window behind the wall and bringing it back: `wlrctl` (Debian package wlrctl) over the
 *   compositor's foreign-toplevel protocol, matched by the window's exact app id, so the Ring browser (also a
 *   Chromium app window, kept minimised) is never touched. Each move is checked with `wlrctl toplevel find`.
 * - Turning the music down for the door chime and back up: `wpctl` (WirePlumber) on the viewer's own output
 *   streams, by their PipeWire ids, down to a quarter of what each had, then back up to full (David, 2026-12-08:
 *   "go back playing the music at high volume"). In volume scope "music" (src/volume.ts) it comes back to the
 *   family's level instead, and that level is set on the same streams (`streamLevel`, `setStreamLevel`).
 * - Pause and Play from the wall's Playing sheet (David, 2026-12-20): MPRIS over the session bus (`dbus-send`).
 *   Chromium registers each browser as org.mpris.MediaPlayer2.chromium.instance<pid>; only a name whose pid is the
 *   viewer or descends from it is ever sent to, so the Ring window (another Chromium) is never paused.
 *
 * Chromium names an app window "chrome-" + host + "_" + path, with "/" as "_", + "-" + the profile folder's name,
 * which is "Default" with --user-data-dir (deploy/pi/labwc-rc.xml): https://open.spotify.com/ is
 * "chrome-open.spotify.com__-Default".
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import type { ViewerMusic } from "./viewer.js";

/** The app id Chromium gives an app window opened on `url`; null for an address it cannot be. */
export function appIdFor(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const name = `${u.host}_${u.pathname}`.replace(/\//g, "_");
  // Only what an app id can hold: a match key must not carry a space or a colon into wlrctl's arguments.
  return /^[A-Za-z0-9._~%-]+$/.test(name) ? `chrome-${name}-Default` : null;
}

/** One PipeWire object from `pw-dump`, as far as it is read here. */
interface PwObject {
  info?: { state?: unknown; props?: Record<string, unknown> } | null;
}

/** The processes with an audio output stream that is running now, from `pw-dump`'s JSON. Never throws. */
export function playingPids(pwDumpJson: string): number[] {
  let list: unknown;
  try {
    list = JSON.parse(pwDumpJson);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: number[] = [];
  for (const o of list as PwObject[]) {
    const props = o && o.info && o.info.props;
    if (!props || props["media.class"] !== "Stream/Output/Audio" || o.info!.state !== "running") continue;
    const pid = Number(props["application.process.id"]);
    if (Number.isInteger(pid) && pid > 1) out.push(pid);
  }
  return out;
}

/** The ids of every audio output stream (running or not) and the process that opened it, from `pw-dump`'s JSON. */
export function outputStreams(pwDumpJson: string): { id: number; pid: number }[] {
  let list: unknown;
  try {
    list = JSON.parse(pwDumpJson);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: { id: number; pid: number }[] = [];
  for (const o of list as (PwObject & { id?: unknown })[]) {
    const props = o && o.info && o.info.props;
    if (!props || props["media.class"] !== "Stream/Output/Audio") continue;
    const pid = Number(props["application.process.id"]);
    const id = Number(o.id);
    if (Number.isInteger(pid) && pid > 1 && Number.isInteger(id) && id > 0) out.push({ id, pid });
  }
  return out;
}

/** The volume in `wpctl get-volume`'s answer ("Volume: 0.85", maybe " [MUTED]"); null when it can't be read. */
export function readVolume(text: string): number | null {
  const m = /^Volume:\s*([0-9]+(?:\.[0-9]+)?)/.exec(text.trim());
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) && v >= 0 && v <= 4 ? v : null;
}

/** How far the music goes down for the chime: a quarter of what it was. */
export const DUCK = 0.25;
/** Where it comes back to: full (1.0 is PipeWire's 100%; more than that would distort). */
export const FULL = 1;

/** The Chromium players on the session bus, from `dbus-send ... ListNames --print-reply`: each name and its pid. */
export function mprisPlayers(listNamesReply: string): { name: string; pid: number }[] {
  const out: { name: string; pid: number }[] = [];
  for (const m of listNamesReply.matchAll(/"(org\.mpris\.MediaPlayer2\.chromium\.instance(\d{1,9}))"/g)) {
    const pid = Number(m[2]);
    if (pid > 1) out.push({ name: m[1]!, pid });
  }
  return out;
}

/** The parent of `pid`, read from /proc; null when the process is gone. */
export function parentOf(pid: number, read: (p: string) => string = (p) => fs.readFileSync(p, "utf8")): number | null {
  try {
    const stat = read(`/proc/${pid}/stat`);
    // "pid (comm) state ppid ...": comm may hold spaces and brackets, so read after the last ")".
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const ppid = Number(rest[1]);
    return Number.isInteger(ppid) ? ppid : null;
  } catch {
    return null;
  }
}

/** True when `pid` is `root` or descends from it (at most 32 steps up). */
export function descendsFrom(pid: number, root: number, parent: (pid: number) => number | null = (p) => parentOf(p)): boolean {
  let p: number | null = pid;
  for (let i = 0; i < 32 && p !== null && p > 1; i++) {
    if (p === root) return true;
    p = parent(p);
  }
  return false;
}

type Run = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }>;

const run: Run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : -1) : 0;
      resolve({ code, stdout: typeof stdout === "string" ? stdout : "" });
    });
  });

/** What desktopMusic adds for the volume control (src/volume.ts, scope "music"). */
export interface DesktopMusic extends ViewerMusic {
  /** The volume of the viewer's first audio stream (1.0 full); null when it has none or it can't be read. */
  streamLevel(pid: number): Promise<number | null>;
  /** Sets every audio stream of the viewer to `v`. False when there was none, or a set failed. */
  setStreamLevel(pid: number, v: number): Promise<boolean>;
  /** True while the chime's dip holds the music down. */
  ducked(): boolean;
}

/**
 * The desktop's sound and window control for the viewer. `runner` and `parent` are faked in tests. `restoreTo` is
 * where the music comes back to after the chime's dip: full (scope "wall"), or the family's level (scope "music").
 */
export function desktopMusic(log: (line: string) => void = () => undefined, runner: Run = run, parent?: (pid: number) => number | null, restoreTo: () => number = () => FULL): DesktopMusic {
  let warned = false;
  /** Each turned-down stream's volume before the chime, by PipeWire id (the dip is a quarter of it). */
  const before = new Map<number, number>();
  const missing = (what: string) => {
    if (!warned) log(`viewer: ${what} is not available; apps close after the idle time instead of playing on behind the wall`);
    warned = true;
  };
  const move = async (url: string, action: "minimize" | "focus"): Promise<boolean> => {
    const id = appIdFor(url);
    if (!id) return false;
    const r = await runner("wlrctl", ["toplevel", action, `app_id:${id}`]);
    if (r.code === -1) { missing("wlrctl"); return false; }
    // Checked, not assumed: the window must now be in the state asked for.
    const want = action === "minimize" ? "state:minimized" : "state:unminimized";
    return (await runner("wlrctl", ["toplevel", "find", `app_id:${id}`, want])).code === 0;
  };
  const mine = async (pid: number) => {
    const r = await runner("pw-dump", []);
    return r.code === 0 ? outputStreams(r.stdout).filter((s) => descendsFrom(s.pid, pid, parent)) : null;
  };
  return {
    ducked: () => before.size > 0,
    async streamLevel(pid) {
      const streams = await mine(pid);
      if (!streams || !streams.length) return null;
      return readVolume((await runner("wpctl", ["get-volume", String(streams[0]!.id)])).stdout);
    },
    async setStreamLevel(pid, v) {
      const streams = await mine(pid);
      if (!streams || !streams.length) return false;
      let all = true;
      for (const s of streams) if ((await runner("wpctl", ["set-volume", String(s.id), v.toFixed(2)])).code !== 0) all = false;
      return all;
    },
    async pause(pid, play) {
      const r = await runner("dbus-send", ["--session", "--print-reply", "--dest=org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus.ListNames"]);
      if (r.code === -1) { log("viewer: dbus-send is not available; Pause does nothing"); return false; }
      if (r.code !== 0) return false;
      const players = mprisPlayers(r.stdout).filter((p) => descendsFrom(p.pid, pid, parent));
      let any = false;
      for (const p of players) {
        const sent = await runner("dbus-send", ["--session", "--type=method_call", `--dest=${p.name}`, "/org/mpris/MediaPlayer2", `org.mpris.MediaPlayer2.Player.${play ? "Play" : "Pause"}`]);
        if (sent.code === 0) any = true;
      }
      return any;
    },
    async playing(pid) {
      const r = await runner("pw-dump", []);
      if (r.code !== 0) { if (r.code === -1) missing("pw-dump"); return false; }
      return playingPids(r.stdout).some((p) => descendsFrom(p, pid, parent));
    },
    hide: (url) => move(url, "minimize"),
    show: (url) => move(url, "focus"),
    async quiet(pid, on) {
      const r = await runner("pw-dump", []);
      if (r.code !== 0) return false;
      const mine = outputStreams(r.stdout).filter((s) => descendsFrom(s.pid, pid, parent));
      if (on) {
        let any = false;
        for (const s of mine) {
          // Already turned down (a second ring): keep the volume it had before the first.
          if (!before.has(s.id)) {
            const v = readVolume((await runner("wpctl", ["get-volume", String(s.id)])).stdout);
            if (v === null) continue;
            before.set(s.id, v);
          }
          const set = await runner("wpctl", ["set-volume", String(s.id), (before.get(s.id)! * DUCK).toFixed(3)]);
          if (set.code === -1) { log("viewer: wpctl is not available; music is not turned down for the door"); return false; }
          if (set.code === 0) any = true;
        }
        return any;
      }
      let all = true;
      for (const s of mine) {
        if (!before.has(s.id)) continue;
        if ((await runner("wpctl", ["set-volume", String(s.id), restoreTo().toFixed(3)])).code !== 0) all = false;
      }
      before.clear();
      return all;
    },
  };
}
