/**
 * The `mantel-ring` service (deploy/pi/mantel-ring.service): listens for the Ring doorbell and tells the wall page.
 * Runs as its own system user, so the wall's server (user `mantel`) never sees the Ring token.
 *
 *   MANTEL_RING_TOKEN     default /var/lib/mantel-ring/token (written by dist/ring-signin.js; mode 600)
 *   MANTEL_RING_MODULES   default /opt/mantel/ring/node_modules (ring-client-api, installed from ring/package-lock.json)
 *   MANTEL_RING_PORT      default 8790 (on 127.0.0.1 only)
 *   MANTEL_RING_ORIGIN    default http://127.0.0.1:8787 (the wall page)
 *   MANTEL_RING_FFMPEG    default /usr/bin/ffmpeg (turns one frame of live view into the picture)
 *
 * ring-client-api is loaded from its own folder, not bundled: the wall's server has no npm dependencies on the Pi and
 * keeps none. Only the doorbell's rings are listened to; motion is ignored.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cleanName, createRingServer, Doorbell, isSignedOutError, readToken, saveToken, type Picture } from "./ring.js";

/** The exact ring-client-api this was written and checked against (ring/package.json pins the same). */
export const RING_CLIENT_VERSION = "14.3.0";
/** Shown in the Ring app under Control Center > Authorized Client Devices. Removing it there signs the wall out. */
export const DEVICE_NAME = "Mantel wall";

/** The little of ring-client-api this uses. Anything else it offers is not touched. */
export interface RingCameraLike {
  name: string;
  isDoorbot: boolean;
  onDoorbellPressed: { subscribe(fn: (n: unknown) => void): unknown };
  /** Every alert Ring sends for this device (rings and motion), used only to log that one came. */
  onNewNotification?: { subscribe(fn: (n: unknown) => void): unknown };
  startLiveCall(): Promise<LiveCallLike>;
}
export interface RingApiLike {
  onRefreshTokenUpdated: { subscribe(fn: (u: { newRefreshToken: string }) => void): unknown };
  getCameras(): Promise<RingCameraLike[]>;
  getProfile(): Promise<unknown>;
  disconnect(): void;
}
export interface RingModule {
  RingApi: new (opts: Record<string, unknown>) => RingApiLike;
  /** ring-client-api's own logger switch (lib/util.js). Unset, its errors go nowhere. */
  useLogger?: (logger: { logInfo: (...m: unknown[]) => void; logError: (m: unknown) => void }) => void;
}

export async function loadRingModule(modulesDir: string): Promise<RingModule> {
  const dir = path.join(modulesDir, "ring-client-api");
  const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { version?: string };
  if (pkg.version !== RING_CLIENT_VERSION) throw new Error(`ring-client-api ${String(pkg.version)} found; ${RING_CLIENT_VERSION} is the one Mantel was checked with`);
  const lib = (await import(pathToFileURL(path.join(dir, "lib", "index.js")).href)) as RingModule;
  const util = (await import(pathToFileURL(path.join(dir, "lib", "util.js")).href)) as Pick<RingModule, "useLogger">;
  return { RingApi: lib.RingApi, useLogger: util.useLogger };
}

/**
 * One line of ring-client-api's own log, made safe for the journal (2026-12-06: its default logger prints nothing,
 * so a failed push setup was invisible). Colour codes and control characters go; any long run of token-like
 * characters is cut out, since a message could carry a token or key; at most 300 characters.
 */
export function libraryLine(message: unknown): string {
  const text = message instanceof Error ? message.message : typeof message === "string" ? message : JSON.stringify(message) ?? String(message);
  const clean = text
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ")
    .replace(/[A-Za-z0-9+/_=.-]{32,}/g, "[cut]")
    .trim();
  return `ring-client-api: ${clean.length > 300 ? `${clean.slice(0, 299)}…` : clean}`;
}

/** The live view, as much as this uses of it. */
export interface LiveCallLike {
  onCallEnded: { subscribe(fn: () => void): unknown };
  startTranscoding(opts: { audio?: string[]; video?: string[]; output: string[]; stdoutCallback?: (data: Buffer) => void }): Promise<void>;
  requestKeyFrame(): void;
  stop(): void;
}

/**
 * One frame from live view (David's card, 2026-12-06: his doorbell runs on battery with no Ring Protect, so it has no
 * picture of the ring itself). Opens live view, has ffmpeg turn the first whole frame into a JPEG on its standard
 * output, and ends the call. No sound is taken. Null if no frame came within `timeoutMs`. The call always ends.
 */
export async function frameFromLiveView(camera: RingCameraLike, opts: { timeoutMs?: number; now?: () => number } = {}): Promise<Picture | null> {
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? LIVE_FRAME_TIMEOUT_MS;
  let call: LiveCallLike | null = null;
  let timer: NodeJS.Timeout | undefined;
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    const frame = new Promise<Buffer | null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      void camera
        .startLiveCall()
        .then((c) => {
          call = c;
          // ffmpeg's last bytes can come after the call ends: the picture is done at the JPEG's end mark, not then.
          c.onCallEnded.subscribe(() => setTimeout(() => resolve(null), 1_000));
          c.requestKeyFrame();
          return c.startTranscoding({
            audio: ["-an"],
            video: ["-frames:v", "1", "-c:v", "mjpeg", "-q:v", "4", "-f", "image2"],
            output: ["pipe:1"],
            stdoutCallback: (data: Buffer) => {
              size += data.length;
              if (size > MAX_FRAME_BYTES) return resolve(null);
              chunks.push(data);
              const all = Buffer.concat(chunks);
              if (all.length >= 4 && all[all.length - 2] === 0xff && all[all.length - 1] === 0xd9) resolve(all);
            },
          });
        })
        .catch(() => resolve(null));
    });
    const jpeg = await frame;
    if (!jpeg) return null;
    return { jpeg, takenAt: now() };
  } finally {
    clearTimeout(timer);
    // Live view uses the doorbell's battery: never leave it open.
    try {
      (call as LiveCallLike | null)?.stop();
    } catch {
      // Already ended.
    }
  }
}

/** How long to wait for a live frame before saying there is no picture. */
export const LIVE_FRAME_TIMEOUT_MS = 25_000;
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

/** The kind of a Ring alert ("com.ring.pn.live-event.ding", "...motion"), cleaned for the log; never its contents. */
export function alertKind(n: unknown): string {
  const c = n && typeof n === "object" ? (n as { android_config?: { category?: unknown } }).android_config?.category : undefined;
  return typeof c === "string" && /^[\w.\-]{1,80}$/.test(c) ? c : "unknown kind";
}

function int(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number between ${min} and ${max}`);
  return n;
}

export interface RunOptions {
  doorbell: Doorbell;
  tokenFile: string;
  load: () => Promise<RingModule>;
  log: (line: string) => void;
  /** Ms to wait before trying again after Ring or the network failed. */
  retryMs?: number;
  /** Ms between checks that Ring still accepts the wall, once it is listening. */
  checkMs?: number;
  /** The system's ffmpeg (apt install ffmpeg), which turns live view into one picture. */
  ffmpegPath: string;
  /** Writes a token (tests slow it down). Default saveToken. */
  save?: (file: string, token: string) => Promise<void>;
  /** Tests stop the loop with this. */
  stop?: () => boolean;
  /** The doorbells, each time they are read (empty when signed out or unreachable): a ring from the browser takes its picture from these. */
  onDoorbells?: (cameras: RingCameraLike[]) => void;
}

/**
 * The doorbell a browser ring came from, to take its picture: the one with that name, else the only doorbell there
 * is. Null when it can't be told (then the ring shows with no picture rather than another door's).
 */
export function doorbellFor(name: string, cameras: RingCameraLike[]): RingCameraLike | null {
  return cameras.find((c) => cleanName(c.name) === name) ?? (cameras.length === 1 ? cameras[0]! : null);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Signs in with the saved token and listens. Every new token Ring hands out is saved before anything else is done
 * with it; the old one stops working soon after. No token: not set up (checked again every minute, so a sign-in
 * needs no restart). A refused token: signed out, until a new one is saved.
 */
export async function run(opts: RunOptions): Promise<void> {
  const { doorbell, tokenFile, log } = opts;
  const retryMs = opts.retryMs ?? 60_000;
  const checkMs = opts.checkMs ?? 30 * 60_000;
  const stop = opts.stop ?? (() => false);
  const save = opts.save ?? saveToken;
  let saving: Promise<void> = Promise.resolve();
  let refused: string | null = null;
  while (!stop()) {
    const token = await readToken(tokenFile);
    if (!token) doorbell.setState("not_set_up");
    else if (token === refused) doorbell.setState("signed_out");
    else {
      let api: RingApiLike | null = null;
      try {
        const { RingApi, useLogger } = await opts.load();
        // Its default logger prints nothing: a push setup that fails must show in the journal.
        useLogger?.({ logInfo: (...m: unknown[]) => log(libraryLine(m.length === 1 ? m[0] : m.map(String).join(" "))), logError: (m: unknown) => log(libraryLine(m)) });
        api = new RingApi({ refreshToken: token, controlCenterDisplayName: DEVICE_NAME, ffmpegPath: opts.ffmpegPath, cameraStatusPollingSeconds: 0, locationModePollingSeconds: 0 });
        // Saves run one after another, in the order Ring handed the tokens out: a new sign-in token and the push
        // credentials come seconds apart, and two overlapping saves could leave the older one on disk.
        api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => {
          saving = saving.then(() => save(tokenFile, newRefreshToken)).catch(() => log("ring: could not save the new token; the wall will need signing in again after a restart"));
        });
        const all = await api.getCameras();
        // One log line for every alert that reaches the Pi, whatever its kind (2026-12-06: the first real ring
        // showed nothing on the wall; this tells "nothing arrives" from "it arrives but is not a ring").
        for (const camera of all) camera.onNewNotification?.subscribe((n) => log(`ring: alert from ${cleanName(camera.name)}: ${alertKind(n)}`));
        const cameras = all.filter((c) => c.isDoorbot);
        for (const camera of cameras) {
          // Ring sends this library nothing today (2026-12-07; rings come from the browser, src/ring-alerts.ts). Kept in
          // case it starts again: ringOnce makes the two reports of one ring a single popup.
          camera.onDoorbellPressed.subscribe(() => {
            const at = Date.now();
            doorbell.ringOnce(camera.name, at, () => frameFromLiveView(camera));
          });
        }
        opts.onDoorbells?.(cameras);
        doorbell.setState("ok");
        log(`ring: listening to ${cameras.length} doorbell${cameras.length === 1 ? "" : "s"}`);
        // The library keeps the push connection and reconnects by itself. Now and then, check that Ring still
        // accepts the wall (the device can be removed in the Ring app): a refusal must not leave "Working" showing.
        for (;;) {
          await sleep(checkMs);
          if (stop()) return;
          try {
            await api.getProfile();
            doorbell.setState("ok");
          } catch (e) {
            if (isSignedOutError(e)) throw e;
            doorbell.setState("unavailable");
          }
        }
      } catch (e) {
        opts.onDoorbells?.([]);
        api?.disconnect();
        if (isSignedOutError(e)) {
          refused = token;
          doorbell.setState("signed_out");
        } else {
          doorbell.setState("unavailable");
          log("ring: could not reach Ring; trying again in a minute");
        }
      }
    }
    await sleep(retryMs);
  }
}

async function main() {
  const tokenFile = process.env.MANTEL_RING_TOKEN || "/var/lib/mantel-ring/token";
  const modules = process.env.MANTEL_RING_MODULES || "/opt/mantel/ring/node_modules";
  const port = int(process.env.MANTEL_RING_PORT, 8790, 1024, 65535, "MANTEL_RING_PORT");
  const origin = process.env.MANTEL_RING_ORIGIN || "http://127.0.0.1:8787";
  if (!tokenFile.startsWith("/") || !modules.startsWith("/")) throw new Error("MANTEL_RING_TOKEN and MANTEL_RING_MODULES must be absolute paths");
  const ffmpegPath = process.env.MANTEL_RING_FFMPEG || "/usr/bin/ffmpeg";
  if (!ffmpegPath.startsWith("/")) throw new Error("MANTEL_RING_FFMPEG must be an absolute path");
  const log = (line: string) => console.log(line);
  if (!existsSync(ffmpegPath)) log(`ring: no ffmpeg at ${ffmpegPath}; rings show with no picture (sudo apt install ffmpeg)`);
  const doorbell = new Doorbell({ log });
  let doorbells: RingCameraLike[] = [];
  // A ring from the Ring browser (src/ring-alerts-cli.ts). The picture needs this service signed in; without it the
  // ring still shows, with no picture.
  const onAlert = (name: string) => {
    const camera = doorbellFor(name, doorbells);
    doorbell.ringOnce(name, Date.now(), camera ? () => frameFromLiveView(camera) : async () => null);
  };
  createRingServer(doorbell, { origin, port, onAlert }).listen(port, "127.0.0.1", () => log(`ring: answering the wall page on 127.0.0.1:${port}`));
  await run({ doorbell, tokenFile, load: () => loadRingModule(modules), log, ffmpegPath, onDoorbells: (c) => (doorbells = c) });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((e: unknown) => {
    console.error(`ring: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
