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
 * back every minute, so a compositor restart or a display tool that resets the output is undone.
 *
 * Touch: labwc's `<touch mapToOutput>` alone does NOT follow a turned screen. labwc maps a touch onto the output's
 * box in the layout but never applies the output's transform (only its tablet code does), so on the wall the
 * picture turned and every tap still landed where it would in landscape (seen 2026-12-18). So after each turn this
 * also writes the matching libinput calibration matrix into labwc's rc.xml (`<libinput><device category="touch">`,
 * deploy/pi/labwc-rc.xml) and reloads labwc, which applies it to the devices already plugged in.
 *
 * The link viewer's window (Chromium app windows, labwc's `chrome-*` window rule) is sized by that same rc.xml, at
 * landscape's 1920x960 under the wall's 120 px Close bar. In portrait that window would run off the screen, so the
 * same rewrite also sets the rule's size for the orientation (VIEWER_SIZE). labwc applies a window rule when a window
 * opens, so a viewer already open keeps its size until it is closed and opened again.
 *
 * A tilt sensor may come later (David, 2026-12-18): it would ask for the same three values through the same route.
 *
 * SEEN ON THE PI 2026-12-18 (David's photo): transform 90 puts the picture's top at the screen's left, as "left"
 * should.
 */
import { execFile } from "node:child_process";
import { readFile, rename, writeFile } from "node:fs/promises";

export type Orientation = "landscape" | "left" | "right";
export const ORIENTATIONS: readonly Orientation[] = ["landscape", "left", "right"];
export const isOrientation = (v: unknown): v is Orientation => typeof v === "string" && (ORIENTATIONS as readonly string[]).includes(v);

/** wlr-randr's transform for each orientation. 90 = the picture's top at the screen's left (seen on the wall). */
export const TRANSFORM: Record<Orientation, string> = { landscape: "normal", left: "90", right: "270" };

/**
 * libinput calibration matrix (its first two rows, a b c d e f) for each orientation: it takes a touch in the
 * unturned panel's 0..1 coordinates (x, y) to the turned picture's (u, v).
 * - left (picture's top at the panel's left, its left at the panel's bottom): u = 1 - y, v = x.
 * - right (top at the panel's right, left at the panel's top): u = y, v = 1 - x.
 */
export const TOUCH_MATRIX: Record<Orientation, string> = {
  landscape: "1 0 0 0 1 0",
  left: "0 -1 1 1 0 0",
  right: "0 1 0 -1 0 1",
};

/**
 * The link viewer's window size for each orientation: the whole width, and the height under the wall's 120 px Close
 * bar (deploy/pi/labwc-rc.xml's MoveTo puts it 120 px down in both). The screen is 1920x1080, as in landscape.
 */
export const VIEWER_SIZE: Record<Orientation, { width: number; height: number }> = {
  landscape: { width: 1920, height: 960 },
  left: { width: 1080, height: 1800 },
  right: { width: 1080, height: 1800 },
};

/** Where a touch at (x, y) on the unturned panel lands in the turned picture, by the matrix. Used by the tests. */
export function applyMatrix(matrix: string, x: number, y: number): [number, number] {
  const [a, b, c, d, e, f] = matrix.split(" ").map(Number) as [number, number, number, number, number, number];
  return [a * x + b * y + c, d * x + e * y + f];
}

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

/** Turns the compositor's settings (touch calibration, the viewer's window size) to an orientation. Faked in tests. */
export interface TouchControl {
  turn(o: Orientation): Promise<void>;
}

const CAL = /<calibrationMatrix>[^<]*<\/calibrationMatrix>/;
/** The ResizeTo of the viewer's rule (`chrome-*`, the first window rule). */
const VIEWER = /(<windowRule identifier="chrome-\*"[^>]*>[\s\S]*?<action name="ResizeTo" )width="\d+" height="\d+"/;

/**
 * Writes the orientation's touch matrix (the one `<calibrationMatrix>` element deploy/pi/labwc-rc.xml installs) and
 * the viewer rule's size into labwc's rc.xml, then reloads labwc. Nothing is written, and labwc is not reloaded, when
 * the file already holds both. Throws when the file has no matrix (labwc settings older than the touch fix: rerun
 * deploy/pi/labwc-install.sh). A file without the viewer rule still gets its matrix.
 */
export function labwcTouch(rcPath: string, run: Run = runFile): TouchControl {
  return {
    async turn(o) {
      const text = await readFile(rcPath, "utf8");
      if (!CAL.test(text)) throw new Error("no calibrationMatrix in " + rcPath);
      const { width, height } = VIEWER_SIZE[o];
      const next = text
        .replace(CAL, `<calibrationMatrix>${TOUCH_MATRIX[o]}</calibrationMatrix>`)
        .replace(VIEWER, `$1width="${width}" height="${height}"`);
      if (next === text) return;
      const tmp = rcPath + ".mantel-tmp";
      await writeFile(tmp, next);
      await rename(tmp, rcPath);
      await run("pkill", ["-HUP", "-x", "labwc"]);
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
  /** The orientation whose touch matrix was last written; null until one is. */
  private touchFor: Orientation | null = null;
  constructor(private readonly opts: { control: OutputControl; touch?: TouchControl; log?: (line: string) => void }) {}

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

  /** Touch follows what the screen shows (not what was asked), once per change; a failure is retried next time. */
  private async syncTouch(log: (line: string) => void): Promise<void> {
    const touch = this.opts.touch;
    const now = this.actual;
    if (!touch || now === null || now === this.touchFor) return;
    try {
      await touch.turn(now);
      this.touchFor = now;
    } catch (e) {
      log(`orientation: touch not turned (${e instanceof Error ? e.message : String(e)})`);
    }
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
        await this.syncTouch(log);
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
      await this.syncTouch(log);
      return this.status();
    };
    const next = (this.busy ?? Promise.resolve(this.status())).catch(() => this.status()).then(run);
    this.busy = next;
    return next;
  }
}
