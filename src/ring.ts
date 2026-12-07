/**
 * The Ring doorbell on the wall (David, 2026-12-06: "build it"; design in the project's ring-doorbell/design-2026-12-06.md).
 *
 * This is the part of the `mantel-ring` service that knows nothing about Ring itself: what the last ring was, its
 * picture, the token file, and the small server the wall page asks. src/ring-cli.ts joins it to ring-client-api.
 *
 * Rules kept here:
 * - The Ring token lives on the Pi only, in one file owned by the service's own user (mode 600). It is written whole
 *   and then renamed into place, so a crash never leaves half a token. It is never logged, returned or sent anywhere
 *   but Ring (by the library). This is the written exception to "credentials live in the Durable Object" (2026-12-02).
 * - Rings only, never motion.
 * - A picture is shown only if it was taken at or after the ring (a frame from live view, ring-cli.ts; Ring's cached
 *   snapshots of a battery doorbell are often older): an old picture is never shown as the person at the door.
 * - Pictures are kept in memory only, the latest ring's, and dropped KEEP_MS after the ring. Never on disk, never logged.
 * - The server answers only on 127.0.0.1, only to the wall page's origin (as src/screen.ts), and only reads.
 */
import { randomBytes } from "node:crypto";
import { chmod, open, readFile, rename, unlink } from "node:fs/promises";
import http from "node:http";
import path from "node:path";

/** Signed in and listening; no token yet; Ring refused the token; Ring or the network not reachable. */
export type DoorbellState = "ok" | "not_set_up" | "signed_out" | "unavailable";

export interface Picture {
  jpeg: Buffer;
  /** When the doorbell took it, ms since the epoch (Ring's own time). */
  takenAt: number;
}

export interface Ding {
  id: string;
  /** When the doorbell was pressed, ms since the epoch. */
  at: number;
  name: string;
  picture: "waiting" | "ready" | "none";
}

/** How long a ring and its picture are kept. */
export const KEEP_MS = 10 * 60_000;
/** A picture's own time may run a little behind ours (two clocks): this much before the ring still counts. */
export const CLOCK_SLACK_MS = 3_000;
/** Bigger than any doorbell picture (they are 50 to 300 KB); anything larger is refused. */
export const MAX_PICTURE_BYTES = 4 * 1024 * 1024;

/** Control and direction-changing characters out, one line, at most 40 characters. Empty becomes "Doorbell". */
export function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "Doorbell";
  const s = raw
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s ? Array.from(s).slice(0, 40).join("") : "Doorbell";
}

/** True for a whole JPEG no bigger than MAX_PICTURE_BYTES that was taken at or after the ring. */
export function pictureFits(p: Picture | null | undefined, dingAt: number): p is Picture {
  if (!p || !Buffer.isBuffer(p.jpeg)) return false;
  if (p.jpeg.length < 4 || p.jpeg.length > MAX_PICTURE_BYTES) return false;
  // A whole JPEG: its start mark and its end mark (a picture cut short is not shown).
  if (p.jpeg[0] !== 0xff || p.jpeg[1] !== 0xd8 || p.jpeg[p.jpeg.length - 2] !== 0xff || p.jpeg[p.jpeg.length - 1] !== 0xd9) return false;
  return Number.isFinite(p.takenAt) && p.takenAt >= dingAt - CLOCK_SLACK_MS;
}

export interface DoorbellOptions {
  now?: () => number;
  log?: (line: string) => void;
}

/** What the wall page sees: the state, and the latest ring while it is kept. */
export interface DoorbellStatus {
  state: DoorbellState;
  ding: Ding | null;
}

export class Doorbell {
  private state: DoorbellState = "not_set_up";
  private last: { ding: Ding; jpeg: Buffer | null } | null = null;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(opts: DoorbellOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => undefined);
  }

  setState(state: DoorbellState): void {
    if (state !== this.state) this.log(`ring: ${state}`);
    this.state = state;
  }

  /**
   * A ring. The picture is fetched by `getPicture`, which may take a while and may fail; the ring shows at once.
   * A newer ring replaces this one, and a picture that arrives for a replaced ring is dropped.
   */
  ring(rawName: unknown, at: number, getPicture: () => Promise<Picture | null>): Ding {
    const ding: Ding = { id: randomBytes(8).toString("hex"), at, name: cleanName(rawName), picture: "waiting" };
    const entry = { ding, jpeg: null as Buffer | null };
    this.last = entry;
    this.log(`ring: ${ding.name} rang`);
    void getPicture()
      .catch(() => null)
      .then((p) => {
        if (this.last !== entry) return;
        if (pictureFits(p, at)) {
          entry.jpeg = p.jpeg;
          ding.picture = "ready";
        } else {
          ding.picture = "none";
          this.log(p ? "ring: the picture was older than the ring; not shown" : "ring: no picture");
        }
      });
    return ding;
  }

  private current(): { ding: Ding; jpeg: Buffer | null } | null {
    if (this.last && this.now() - this.last.ding.at > KEEP_MS) this.last = null;
    return this.last;
  }

  status(): DoorbellStatus {
    const c = this.current();
    return { state: this.state, ding: c ? { ...c.ding } : null };
  }

  /** The latest ring's picture, by its id; null once replaced, dropped, or when there is none. */
  picture(id: string): Buffer | null {
    const c = this.current();
    return c && c.ding.id === id && c.ding.picture === "ready" ? c.jpeg : null;
  }
}

/** The token, or null when the file is missing or empty. */
export async function readToken(file: string): Promise<string | null> {
  try {
    const t = (await readFile(file, "utf8")).trim();
    return t ? t : null;
  } catch {
    return null;
  }
}

/** Writes the token whole, mode 600, then renames it into place. */
export async function saveToken(file: string, token: string): Promise<void> {
  if (typeof token !== "string" || !token.trim() || /[\r\n]/.test(token)) throw new Error("not a token");
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(4).toString("hex")}`);
  const fh = await open(tmp, "wx", 0o600);
  try {
    await fh.writeFile(token + "\n", "utf8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await chmod(tmp, 0o600);
    await rename(tmp, file);
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
}

/** True when Ring refused the token itself (sign in again), not when Ring or the network is down. */
export function isSignedOutError(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e);
  return /refresh token is not valid|2-factor authentication|verify that your (refresh token|email and password)/i.test(m);
}

export interface RingServerOptions {
  /** The wall page's origin, e.g. http://127.0.0.1:8787. Nothing else may call. */
  origin: string;
  port: number;
}

export function hostAllowed(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

export function createRingServer(doorbell: Doorbell, opts: RingServerOptions): http.Server {
  return http.createServer((req, res) => {
    req.resume();
    const headers: Record<string, string> = { "Cache-Control": "no-store", Vary: "Origin", "X-Content-Type-Options": "nosniff" };
    if (req.headers.origin === opts.origin) headers["Access-Control-Allow-Origin"] = opts.origin;
    const send = (code: number, body?: unknown) => {
      if (body !== undefined) headers["Content-Type"] = "application/json";
      res.writeHead(code, headers);
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (!hostAllowed(req.headers.host, opts.port)) return send(403);
    // A page from anywhere else may not call. A request with no Origin (an <img> from the wall page sends none
    // for a same-site load, and curl on the Pi) may only read, which is all there is.
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== opts.origin) return send(403);
    if (req.method !== "GET") return send(405);
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${opts.port}`);
    if (url.pathname === "/ding") return send(200, doorbell.status());
    const pic = /^\/ding\/([0-9a-f]{16})\.jpg$/.exec(url.pathname);
    if (pic) {
      const jpeg = doorbell.picture(pic[1]!);
      if (!jpeg) return send(404);
      headers["Content-Type"] = "image/jpeg";
      res.writeHead(200, headers);
      res.end(jpeg);
      return;
    }
    return send(404);
  });
}
