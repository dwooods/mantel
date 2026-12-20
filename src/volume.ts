/**
 * The wall's volume (David, 2026-12-20: "is there a way to control the monitor volume when playing music without the
 * remote or using the app volume"). A − level + control in the music player's Close bar, in the Playing sheet, and on
 * the phone; this is the screen service's side of it, in the desktop user's session, where PipeWire can be reached.
 *
 * - The level is a whole percent, 10 to 100 in steps of 10. Never 0: a slip of the finger must not silence the
 *   doorbell chime or the timer alarm for good. 100 is PipeWire's 1.0 (full, no software gain); more would clip.
 * - Where it acts is the scope (MANTEL_VOLUME_SCOPE): "wall" (the default) sets the wall's sound output itself, so it
 *   turns down everything the wall plays, as a TV remote does; "music" sets only the music app's own sound, and the
 *   alarm, the chime and video stay at full. One switch, so David's choice is a deploy setting, not a rewrite.
 * - The page owns the number (it is a wall setting, saved on the Pi, so it survives a reboot) and asks for it on load
 *   and on every change; this service remembers the last ask and puts it back every REASSERT_VOLUME_MS when something
 *   else changed it. That is what keeps a new sound output from playing at full: WirePlumber starts an output it has
 *   never seen at 1.0 (deploy/pi/wireplumber-mantel-volume.conf, 2026-12-12), and the next check brings it down to
 *   the family's level.
 * - The door chime's brief dip of the music (src/viewer-window.ts `quiet`) still works on top of it: in "wall" scope it
 *   acts on the music's own stream, below this level; in "music" scope this leaves the stream alone while the dip
 *   holds it, and the dip comes back up to this level, not to full.
 *
 * wpctl's numbers are its cubic volume (what `wpctl get-volume` prints), so 50% sounds about half as loud, not a
 * whisper.
 */
import { execFile } from "node:child_process";
import { readVolume } from "./viewer-window.js";

export type VolumeScope = "wall" | "music";
export const VOLUME_SCOPES: readonly VolumeScope[] = ["wall", "music"];
export const isVolumeScope = (v: unknown): v is VolumeScope => typeof v === "string" && (VOLUME_SCOPES as readonly string[]).includes(v);

export const VOLUME_MIN = 10;
export const VOLUME_MAX = 100;
export const VOLUME_STEP = 10;

/** A level the wall may ask for: a whole percent from 10 to 100, in steps of 10. */
export const isVolumeLevel = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= VOLUME_MIN && v <= VOLUME_MAX && v % VOLUME_STEP === 0;

/** How often the asked-for level is put back if something else changed it (a new output starts at full). */
export const REASSERT_VOLUME_MS = 10_000;

/** What the level is set on. Faked in tests. */
export interface VolumeTarget {
  /** The level now, as wpctl reads it (1.0 is full); null when there is nothing to read (no output, no music playing). */
  read(): Promise<number | null>;
  /** Sets it; false when that failed. */
  set(v: number): Promise<boolean>;
  /** True while something else holds the level for a moment (the chime's dip of the music): leave it alone then. */
  held?(): boolean;
}

type Run = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }>;

const run: Run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000 }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : -1) : 0;
      resolve({ code, stdout: typeof stdout === "string" ? stdout : "" });
    });
  });

/** The wall's sound output (scope "wall"): WirePlumber's default sink, whichever HDMI port it is today. */
export function sinkTarget(runner: Run = run): VolumeTarget {
  const SINK = "@DEFAULT_AUDIO_SINK@";
  return {
    async read() {
      const r = await runner("wpctl", ["get-volume", SINK]);
      return r.code === 0 ? readVolume(r.stdout) : null;
    },
    async set(v) {
      return (await runner("wpctl", ["set-volume", SINK, v.toFixed(2)])).code === 0;
    },
  };
}

export interface VolumeStatus {
  /** The level the wall last asked for, in percent; null until it asks. */
  want: number | null;
  /** The level read after the last set or check, in percent; null when it can't be read or nothing is playing. */
  actual: number | null;
  scope: VolumeScope;
}

/** A read this close to the wanted level counts as there (wpctl prints two decimals). */
const CLOSE = 0.006;

export class VolumeService {
  private want: number | null = null;
  private actual: number | null = null;
  private busy: Promise<VolumeStatus> | null = null;
  /** The last read failed outright (scope "wall"), as opposed to "nothing to read" (scope "music", no music). */
  private unreadable = false;
  private readonly log: (line: string) => void;

  constructor(private readonly opts: { scope: VolumeScope; target: VolumeTarget; log?: (line: string) => void }) {
    this.log = opts.log ?? (() => undefined);
  }

  status(): VolumeStatus {
    return { want: this.want, actual: this.actual, scope: this.opts.scope };
  }

  /**
   * Set the level and read it back. ok when the read matches, or when there is nothing to set yet (scope "music" with
   * no music playing: the level waits and is set when the music starts).
   */
  async request(level: number): Promise<{ ok: boolean; status: VolumeStatus }> {
    if (!isVolumeLevel(level)) return { ok: false, status: this.status() };
    const changed = this.want !== level;
    this.want = level;
    const status = await this.apply(changed);
    return { ok: status.actual === null ? !this.unreadable : status.actual === level, status };
  }

  /** Called every REASSERT_VOLUME_MS: puts the asked-for level back if it was changed. */
  async check(): Promise<void> {
    if (this.want === null) return;
    await this.apply(false);
  }

  private apply(announce: boolean): Promise<VolumeStatus> {
    // One at a time: a second ask waits for the first, then applies the newest wish.
    const go = async (): Promise<VolumeStatus> => {
      const want = this.want;
      if (want === null) return this.status();
      const target = this.opts.target;
      if (target.held?.()) return this.status();
      let now: number | null;
      try {
        now = await target.read();
      } catch {
        now = null;
      }
      this.unreadable = false;
      if (now === null) {
        // Scope "wall": no output to read is a fault. Scope "music": nothing playing, nothing to set.
        this.actual = null;
        if (this.opts.scope === "wall") {
          this.unreadable = true;
          if (announce) this.log(`volume: asked ${want}%, the sound output can't be read`);
        }
        return this.status();
      }
      if (Math.abs(now - want / 100) < CLOSE) {
        this.actual = want;
        if (announce) this.log(`volume: ${want}%`);
        return this.status();
      }
      const ok = await target.set(want / 100).catch(() => false);
      let after: number | null = null;
      try {
        after = await target.read();
      } catch {
        after = null;
      }
      this.actual = after === null ? null : Math.round(after * 100);
      if (!ok || this.actual !== want) this.log(`volume: asked ${want}%, reads ${this.actual ?? "unknown"}`);
      else if (announce) this.log(`volume: ${want}%`);
      else this.log(`volume: put back to ${want}% (it read ${Math.round(now * 100)}%)`);
      return this.status();
    };
    const next = (this.busy ?? Promise.resolve(this.status())).catch(() => this.status()).then(go);
    this.busy = next;
    return next;
  }
}
