import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, readFile, rename, statfs, unlink } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fingerprint, PhotoLedger } from "./photo-ledger.js";
import { ORIGINALS_DIR, originalName, originalsWanted } from "./photo-originals.js";
import { imageMagickConverter, THUMBS_DIR, type Converter } from "./photo-sync.js";

/**
 * Photo uploads from a phone on the home Wi-Fi (David, 2026-11-29: anyone on the home Wi-Fi, no PIN).
 *
 * A separate listener from the wall's own server, which stays on 127.0.0.1. Properties this file keeps:
 * - It serves the upload page and the upload route, nothing else: no settings, calendar or other `/api/*`.
 * - Only images go in, judged by their first bytes, never by name or by the type the phone says.
 *   The decoder is named from those bytes (`heic:`), so a file cannot pick another one.
 * - Each photo is converted like a NAS photo (longest side 1920, rotation applied once, metadata including
 *   location removed) and lands as `upload-…jpg`, a name the hourly photo job never deletes.
 * - The photo as the phone sent it waits in `.originals/` for the NAS, where there is one (src/photo-originals.ts). It
 *   keeps its place and time: it goes to the family's own photo folder and is never served from here.
 * - Nothing half-written is ever visible: raw bytes and conversions go to hidden `.tmp-` names first.
 * - Uploads stop before the disk fills (a free-space floor), and one photo is converted at a time.
 * - A web page the family visits cannot upload through their browser: the route needs a custom header
 *   (a cross-site request with one needs a preflight this server never answers) and the Host must be one
 *   of the Pi's own addresses or its `.local` name (no DNS rebinding).
 */

export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
export const MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024;
export const UPLOAD_HEADER = "x-mantel-upload";
const MAX_EDGE = 1920;
const QUALITY = 85;
const THUMB_EDGE = 400;
const THUMB_QUALITY = 75;

export type ImageKind = "jpeg" | "png" | "heic";

const HEIF_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"]);

/** What an image's first bytes say it is, or null when it is not one we take. */
export function detectImage(head: Uint8Array): ImageKind | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (head.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => head[i] === b)) return "png";
  if (head.length >= 12) {
    const box = String.fromCharCode(...head.slice(4, 8));
    const brand = String.fromCharCode(...head.slice(8, 12));
    if (box === "ftyp" && HEIF_BRANDS.has(brand)) return "heic";
  }
  return null;
}

/** The Pi's IPv4 addresses on its network (not loopback, not link-local). */
export function lanAddresses(nets = os.networkInterfaces()): string[] {
  const out: string[] = [];
  for (const list of Object.values(nets)) {
    for (const a of list ?? []) {
      if (a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254.")) out.push(a.address);
    }
  }
  return out;
}

export interface UploadOptions {
  /** The folder the slideshow serves. */
  dir: string;
  /** The phone page, served at `/`. */
  pagePath: string;
  convert?: Converter;
  maxBytes?: number;
  minFreeBytes?: number;
  /** Test hook: free bytes where uploads land. */
  freeBytes?: (dir: string) => Promise<number>;
  /** Test hook: the names this Pi answers to (addresses and `name.local`). */
  hosts?: () => string[];
  now?: () => Date;
  /** Called after a photo is in place (the slideshow rescans). */
  onAdded?: () => void;
  /** The one converter lock, shared with USB imports (src/usb.ts). Made here when not given. */
  adder?: PhotoAdder;
  log?: (message: string) => void;
}

type Reply = { status: number; body: Record<string, unknown> };

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function defaultFree(dir: string): Promise<number> {
  const s = await statfs(dir);
  return Number(s.bavail) * Number(s.bsize);
}

export function defaultHosts(): string[] {
  return [...lanAddresses(), `${os.hostname().toLowerCase()}.local`];
}

function hostOnly(header: string | undefined): string {
  if (!header) return "";
  const h = header.toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  return h.split(":")[0] ?? "";
}

/**
 * Puts one photo into the wall's folder, converted. Shared by phone uploads and USB imports so both follow
 * the same rules and only one photo is converted at a time, whichever way it came (one `busy` for both).
 * `source` is read only; nothing is written next to it.
 */
export class PhotoAdder {
  private working = false;
  constructor(private readonly o: Pick<UploadOptions, "dir" | "convert" | "minFreeBytes" | "freeBytes" | "now" | "onAdded" | "log">) {}

  get busy(): boolean {
    return this.working;
  }

  /** Takes the lock, or false when another photo is being added. */
  claim(): boolean {
    if (this.working) return false;
    this.working = true;
    return true;
  }

  release(): void {
    this.working = false;
  }

  /** Free space where photos land is above the floor. */
  async roomLeft(floors = 1): Promise<boolean> {
    const free = await (this.o.freeBytes ?? defaultFree)(this.o.dir).catch(() => 0);
    return free >= floors * (this.o.minFreeBytes ?? MIN_FREE_BYTES);
  }

  /**
   * Keeps `raw` for the photo job to carry to the NAS. At twice the free-space floor it stops, so originals waiting for
   * a NAS that is away never stop new photos. Best effort: the photo is on the wall either way.
   */
  async keepOriginal(raw: string, kind: ImageKind, name: string): Promise<void> {
    try {
      if (kind === "png" || !(await originalsWanted(this.o.dir))) return;
      if (!(await this.roomLeft(2))) throw new Error("no room");
      const folder = path.join(this.o.dir, ORIGINALS_DIR);
      await mkdir(folder, { recursive: true });
      await rename(raw, path.join(folder, originalName(name, kind)));
    } catch {
      this.o.log?.(`upload: ${name} is on the wall, but its full size was not kept`);
    }
  }

  /**
   * Converts `source` (already judged to be `kind` by its bytes) into `<prefix>-<time>-<6 hex>.jpg` with its small
   * copy, through hidden temp names. The caller holds the lock. Returns the new name, or "unreadable".
   * `stillWanted` is asked before the photo goes in: a phone that pressed Stop (or dropped off the Wi-Fi) while
   * its photo was being converted gets "abandoned" and nothing is kept, so Stop means stop (2026-12-01).
   */
  async add(source: string, kind: ImageKind, prefix: "upload" | "usb", stillWanted: () => boolean = () => true): Promise<string | "unreadable" | "abandoned"> {
    const convert = this.o.convert ?? imageMagickConverter();
    const name = `${prefix}-${stamp((this.o.now ?? (() => new Date()))())}-${randomBytes(3).toString("hex")}.jpg`;
    const photoTemp = path.join(this.o.dir, `.tmp-${randomBytes(6).toString("hex")}.jpg`);
    const thumbs = path.join(this.o.dir, THUMBS_DIR);
    try {
      try {
        await convert(`${kind}:${source}`, photoTemp, { maxEdge: MAX_EDGE, quality: QUALITY });
      } catch {
        this.o.log?.(`${prefix}: a photo could not be converted`);
        return "unreadable";
      }
      // The thumbnail first, so the Photos grid has it when the photo appears. A failed one is not
      // a failed add: the grid falls back to the full picture.
      await this.makeThumb(photoTemp, name);
      if (!stillWanted()) {
        await unlink(path.join(thumbs, name)).catch(() => {});
        this.o.log?.(`${prefix}: a photo was stopped before it went in`);
        return "abandoned";
      }
      await rename(photoTemp, path.join(this.o.dir, name));
      this.o.log?.(`${prefix}: added ${name}`);
      this.o.onAdded?.();
      return name;
    } finally {
      await unlink(photoTemp).catch(() => {});
    }
  }

  /** The small copy of `photo` (a JPEG), under the name the photo has or will have. The caller holds the lock. */
  async makeThumb(photo: string, name: string): Promise<void> {
    const thumbs = path.join(this.o.dir, THUMBS_DIR);
    const temp = path.join(thumbs, `.tmp-${randomBytes(6).toString("hex")}.jpg`);
    try {
      await mkdir(thumbs, { recursive: true });
      await (this.o.convert ?? imageMagickConverter())(`jpeg:${photo}`, temp, { maxEdge: THUMB_EDGE, quality: THUMB_QUALITY });
      await rename(temp, path.join(thumbs, name));
    } catch {
      this.o.log?.(`${name.split("-")[0]}: no thumbnail for a photo`);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
}

export class Uploads {
  private readonly adder: PhotoAdder;
  private readonly ledger: PhotoLedger;
  constructor(private readonly o: UploadOptions) {
    this.adder = o.adder ?? new PhotoAdder(o);
    this.ledger = new PhotoLedger({ dir: o.dir, log: o.log });
  }

  /** Reads one photo from the request body and adds it. Never throws. */
  async accept(req: http.IncomingMessage): Promise<Reply> {
    const max = this.o.maxBytes ?? MAX_UPLOAD_BYTES;
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > max) return drain(req, { status: 413, body: { error: "too_big" } });
    if (!this.adder.claim()) return drain(req, { status: 503, body: { error: "busy" } });
    const raw = path.join(this.o.dir, `.tmp-up-${randomBytes(6).toString("hex")}`);
    try {
      if (!(await this.adder.roomLeft())) return drain(req, { status: 507, body: { error: "full" } });

      const size = await receive(req, raw, max);
      if (size === "too_big") return { status: 413, body: { error: "too_big" } };
      if (size === 0) return { status: 400, body: { error: "empty" } };

      const kind = detectImage(await readHead(raw));
      if (!kind) return { status: 415, body: { error: "not_a_photo" } };

      // The phone is still there to hear the answer: its connection is open.
      // The same file already came in (from a phone or a stick) and its photo is still on the wall: refused,
      // so the wall never shows it twice (David, 2026-12-01: same file only, by the bytes the phone sent).
      const fp = await fingerprint(raw, size);
      if ((await this.ledger.entries()).has(fp)) return { status: 409, body: { error: "already" } };

      const r = await this.adder.add(raw, kind, "upload", () => !req.socket.destroyed);
      if (r === "unreadable") return { status: 422, body: { error: "unreadable" } };
      if (r === "abandoned") return { status: 499, body: { error: "stopped" } };
      await this.ledger.record(fp, { name: r, size }, "upload");
      await this.adder.keepOriginal(raw, kind, r);
      return { status: 200, body: { added: 1 } };
    } catch {
      return { status: 500, body: { error: "failed" } };
    } finally {
      await unlink(raw).catch(() => {});
      this.adder.release();
    }
  }
}

/** The first 16 bytes of a file (fewer when it is shorter). */
export async function readHead(file: string): Promise<Uint8Array> {
  const handle = await open(file, "r");
  try {
    const head = Buffer.alloc(16);
    const { bytesRead } = await handle.read(head, 0, 16, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Streams the body to `file`; stops and reports "too_big" past `max` bytes. */
function receive(req: http.IncomingMessage, file: string, max: number): Promise<number | "too_big"> {
  return new Promise((resolve, reject) => {
    const out = createWriteStream(file, { flags: "wx", mode: 0o600 });
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => {
      if (over) return;
      size += chunk.length;
      if (size > max) {
        over = true;
        req.unpipe(out);
        req.resume(); // the rest is read and dropped
        out.destroy();
        resolve("too_big");
      }
    });
    req.on("error", (e) => (over ? undefined : reject(e)));
    out.on("error", (e) => (over ? undefined : reject(e)));
    out.on("finish", () => {
      if (!over) resolve(size);
    });
    req.pipe(out);
  });
}

/** Reads and discards the rest of a body we are refusing, so the phone gets the answer. */
function drain(req: http.IncomingMessage, reply: Reply): Reply {
  req.resume();
  return reply;
}

const FONTS: Record<string, string> = {
  "/font-400.woff2": "atkinson-hyperlegible-latin-400-normal.woff2",
  "/font-700.woff2": "atkinson-hyperlegible-latin-700-normal.woff2",
};

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob:; font-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export function createUploadServer(o: UploadOptions): http.Server {
  const uploads = new Uploads(o);
  const hosts = o.hosts ?? defaultHosts;
  return http.createServer(async (req, res) => {
    const json = (status: number, body: Record<string, unknown>) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(JSON.stringify(body));
    };
    const host = hostOnly(req.headers.host);
    if (!hosts().map((h) => h.toLowerCase()).includes(host)) {
      req.resume();
      res.writeHead(403, { "Content-Type": "text/plain" });
      return res.end("Forbidden host");
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/" && (req.method === "GET" || req.method === "HEAD")) {
      try {
        const page = await readFile(o.pagePath);
        res.writeHead(200, PAGE_HEADERS);
        return res.end(req.method === "HEAD" ? undefined : page);
      } catch {
        res.writeHead(503, { "Content-Type": "text/plain" });
        return res.end("Not available");
      }
    }
    // The wall's own font, so the phone page reads as the same product: two fixed files, nothing else.
    const font = Object.hasOwn(FONTS, url.pathname) ? FONTS[url.pathname] : undefined;
    if (font && req.method === "GET") {
      try {
        const body = await readFile(path.join(path.dirname(o.pagePath), "fonts", font));
        res.writeHead(200, { "Content-Type": "font/woff2", "Cache-Control": "max-age=604800", "X-Content-Type-Options": "nosniff" });
        return res.end(body);
      } catch {
        res.writeHead(404, { "Content-Type": "text/plain" });
        return res.end("Not found");
      }
    }
    if (url.pathname === "/upload" && req.method === "POST") {
      const origin = req.headers.origin;
      if (req.headers[UPLOAD_HEADER] !== "1" || (origin !== undefined && hostOnly(origin.replace(/^https?:\/\//, "")) !== host)) {
        req.resume();
        return json(403, { error: "forbidden" });
      }
      const reply = await uploads.accept(req);
      return json(reply.status, reply.body);
    }
    req.resume();
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  });
}
