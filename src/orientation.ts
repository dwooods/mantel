/**
 * Portrait or landscape (David, 2026-12-18): the wall's screen can be turned on its mount, and a switch in
 * Settings > Display says which way it stands. This turns the Pi's picture to match. It runs in the screen
 * service (src/screen.ts), in the desktop user's session, because only that session can reach the compositor.
 *
 * - "landscape": the picture as the screen shows it unturned.
 * - "left": portrait, the screen's top turned to the left. "right": its top turned to the right.
 *   Both are offered because the mount can turn either way (David, 2026-12-18).
 *
 * The page asks for an orientation (on load, and when the setting changes); this service remembers it and puts it
 * back every minute, so a compositor restart or a display tool that resets the output is undone. Touch follows the
 * picture through labwc's `<touch mapToOutput>` (deploy/pi/labwc-rc.xml), not through anything here.
 *
 * A tilt sensor may come later (David, 2026-12-18): it would ask for the same three values through the same route.
 *
 * NOT YET SEEN ON THE PI: which wlr-randr transform turns the picture the right way for "left" and "right"
 * (TRANSFORM below). If the picture comes out upside down for both, swap the two values.
 */
import { execFile } from "node:child_process";

export type Orientation = "landscape" | "left" | "right";
export const ORIENTATIONS: readonly Orientation[] = ["landscape", "left", "right"];
export const isOrientation = (v: unknown): v is Orientation => typeof v === "string" && (ORIENTATIONS as readonly string[]).includes(v);

/** wlr-randr's transform for each orientation. Unverified on the wall: see the file comment. */
export const TRANSFORM: Record<Orientation, string> = { landscape: "normal", left: "90", right: "270" };

export function orientationOf(transform: string): Orientation | null {
  for (const o of ORIENTATIONS) if (TRANSFORM[o] === transform) return o;
  return null;
}

export interface OutputState {
  name: string;
  enabled: boolean;
  transform: string;
}

/**
 * `wlr-randr` with no arguments prints each output as a line with its name at the start, then indented lines,
 * among them `Enabled: yes` and `Transform: 90`.
 */
export function parseWlrRandr(out: string): OutputState[] {
  const outputs: OutputState[] = [];
  let cur: OutputState | null = null;
  for (const line of out.split("\n")) {
    if (line.trim() === "") continue;
    if (!/^\s/.test(line)) {
      const name = line.trim().split(/\s+/)[0] ?? "";
      const next: OutputState = { name, enabled: false, transform: "normal" };
      cur = next;
      outputs.push(next);
      continue;
    }
    if (!cur) continue;
    const m = /^\s+(Enabled|Transform):\s*(\S+)/.exec(line);
    if (!m) continue;
    if (m[1] === "Enabled") cur.enabled = m[2] === "yes";
    else cur.transform = m[2] ?? "normal";
  }
  return outputs;
}

/** The one thing that touches the compositor. Faked in tests. */
export interface OutputControl {
  read(): Promise<OutputState[]>;
  setTransform(output: string, transform: string): Promise<void>;
}

type Run = (cmd: string, args: string[]) => Promise<string>;

const runFile: Run = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 10_000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });

export function wlrRandr(run: Run = runFile): OutputControl {
  return {
    async read() {
      return parseWlrRandr(await run("wlr-randr", []));
    },
    async setTransform(output, transform) {
      await run("wlr-randr", ["--output", output, "--transform", transform]);
    },
  };
}

export interface OrientationStatus {
  /** What the page last asked for; null until it asks. */
  want: Orientation | null;
  /** What the screen reads now: null when it cannot be read or matches none of the three. */
  actual: Orientation | null;
}

/** How often the asked-for orientation is put back if something reset it. */
export const REASSERT_MS = 60_000;

export class OrientationService {
  private want: Orientation | null = null;
  private actual: Orientation | null = null;
  private busy: Promise<OrientationStatus> | null = null;
  constructor(private readonly opts: { control: OutputControl; log?: (line: string) => void }) {}

  status(): OrientationStatus {
    return { want: this.want, actual: this.actual };
  }

  /** Turn every enabled output to `o`, then read back. The result says what the screen reads after. */
  async request(o: Orientation): Promise<{ ok: boolean; status: OrientationStatus }> {
    this.want = o;
    const status = await this.apply();
    return { ok: status.actual === o, status };
  }

  /** Called every REASSERT_MS: puts the asked-for orientation back if the screen no longer shows it. */
  async check(): Promise<void> {
    if (this.want === null) return;
    await this.apply(true);
  }

  private apply(quietIfSame = false): Promise<OrientationStatus> {
    // One switch at a time: a second ask waits for the first and then applies the newest wish.
    const run = async (): Promise<OrientationStatus> => {
      const log = this.opts.log ?? (() => undefined);
      const want = this.want;
      if (want === null) return this.status();
      let outputs: OutputState[] = [];
      try {
        outputs = (await this.opts.control.read()).filter((x) => x.enabled);
      } catch {
        this.actual = null;
        log("orientation: cannot read the outputs");
        return this.status();
      }
      const target = TRANSFORM[want];
      const off = outputs.filter((x) => x.transform !== target);
      if (off.length === 0) {
        this.actual = outputs.length > 0 ? want : null;
        return this.status();
      }
      for (const x of off) {
        try {
          await this.opts.control.setTransform(x.name, target);
        } catch {
          // The read below decides.
        }
      }
      try {
        const after = (await this.opts.control.read()).filter((x) => x.enabled);
        const seen = after.map((x) => orientationOf(x.transform));
        this.actual = after.length > 0 && seen.every((s) => s === seen[0]) ? (seen[0] ?? null) : null;
      } catch {
        this.actual = null;
      }
      if (!quietIfSame || this.actual !== want) log(`orientation: asked ${want}, reads ${this.actual ?? "unknown"}`);
      else log(`orientation: put back to ${want}`);
      return this.status();
    };
    const next = (this.busy ?? Promise.resolve(this.status())).catch(() => this.status()).then(run);
    this.busy = next;
    return next;
  }
}
