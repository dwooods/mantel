import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, rm, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { imageMagickConverter, type Converter } from "./photo-sync.js";
import { fingerprint, PhotoLedger, type LedgerEntry } from "./photo-ledger.js";
import { detectImage, readHead, type PhotoAdder } from "./upload.js";
import type { StickPoint } from "./usb-windows.js";

export { fingerprint, LEDGER_NAME } from "./photo-ledger.js";

/**
 * Photos from a USB stick (David, 2026-11-29: option A, sticks mount read-only at `/media/<id>`; nothing pops up
 * when one goes in; a picker of thumbnails; chosen photos are copied in as `usb-…jpg`).
 *
 * Properties this file keeps:
 * - It never writes to a stick: it reads directory listings and file bytes, nothing else. Small copies for the
 *   picker go to a folder of its own (`thumbDir`, the service's private /tmp on the Pi).
 * - The wall never sees a path or a file name: a stick is a 16-hex key of its mount point, a photo a 16-hex key of
 *   its path on the stick, both looked up in the last listing and re-checked against the stick's real root (a
 *   symlink swapped in later cannot lead out of the stick).
 * - Only images go in, judged by their first bytes; each is converted exactly like a phone upload (src/upload.ts:
 *   longest side 1920, rotation applied, metadata removed, temp then rename, the free-space floor, one at a time).
 * - Listing is bounded (depth, count, size), so a stick full of files cannot stall the wall.
 * - A photo already on the wall is marked and refused (David, 2026-12-01): each import records a fingerprint of the
 *   stick's file in the photo ledger (src/photo-ledger.ts), shared with phone uploads since 2026-12-02, so a file
 *   that came in either way is known. Only stick files whose size matches an entry are read for it.
 */

export const USB_MAX_DEPTH = 8;
export const USB_MAX_PHOTOS = 5000;
export const USB_MAX_BYTES = 80 * 1024 * 1024;
const PICK_EDGE = 320;
const PICK_QUALITY = 70;
const EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".heic", ".heif"]);

export interface UsbStick {
  key: string;
  /** The stick's own name as the system mounted it (its label or id): display text, escaped by the page. */
  label: string;
}

export interface UsbPhoto {
  id: string;
  /** The file's date, ms. */
  at: number;
  /** Already copied in, and its wall photo is still there. */
  added: boolean;
}

interface Found {
  file: string;
  size: number;
  mtimeMs: number;
}

/** Unescapes a /proc/mounts field (`\040` is a space). */
function unescapeMount(s: string): string {
  return s.replace(/\\([0-7]{3})/g, (_m, o: string) => String.fromCharCode(parseInt(o, 8)));
}

/** Mount points directly under `root` (one level: `/media/<id>`), from /proc/self/mounts text. */
export function sticksIn(mounts: string, root: string): string[] {
  const base = path.resolve(root);
  const out: string[] = [];
  for (const line of mounts.split("\n")) {
    const fields = line.split(" ");
    if (fields.length < 4) continue;
    const point = unescapeMount(fields[1] ?? "");
    if (path.dirname(point) !== base || point === base) continue;
    if (!out.includes(point)) out.push(point);
  }
  return out.sort();
}

const key = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

function isInside(root: string, candidate: string): boolean {
  // A drive's root (`E:\`, Windows) already ends in the separator.
  return candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/** Walks a stick for photos: no hidden or system folders, no symlinks, bounded depth and count. */
export async function findPhotos(root: string): Promise<Found[]> {
  const out: Found[] = [];
  const pending: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  while (pending.length > 0 && out.length < USB_MAX_PHOTOS) {
    const { dir, depth } = pending.pop() as { dir: string; depth: number };
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      // Hidden files (macOS `._` copies included) and Windows' own folders ($RECYCLE.BIN, System Volume Information).
      if (entry.name.startsWith(".") || entry.name.startsWith("$") || entry.name === "System Volume Information") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < USB_MAX_DEPTH) pending.push({ dir: full, depth: depth + 1 });
        continue;
      }
      if (!entry.isFile() || !EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      try {
        const info = await stat(full);
        if (info.size === 0 || info.size > USB_MAX_BYTES) continue;
        out.push({ file: full, size: info.size, mtimeMs: info.mtimeMs });
      } catch {
        continue;
      }
      if (out.length >= USB_MAX_PHOTOS) break;
    }
  }
  return out;
}

export interface UsbOptions {
  /** Where sticks are mounted (`/media` on the Pi). */
  root: string;
  /** The wall's photo folder: where imports land and the ledger of what came in is kept. */
  dir: string;
  /** Where the picker's small copies go; never on a stick. */
  thumbDir: string;
  adder: PhotoAdder;
  convert?: Converter;
  /** Test hook: the mount table. */
  mounts?: () => Promise<string>;
  /**
   * The sticks in now, with their labels, in place of the mount table under `root` (Windows: removable drive
   * letters, src/usb-windows.ts). Absent: the Pi's way.
   */
  points?: () => Promise<StickPoint[]>;
  log?: (message: string) => void;
}

export type ImportResult = "added" | "already" | "busy" | "full" | "gone" | "not_a_photo" | "unreadable" | "failed";

export class UsbImport {
  /** The last listing of each stick: key to its real root and photos by id. */
  private listings = new Map<string, { root: string; photos: Map<string, Found> }>();
  private thumbQueue: Promise<unknown> = Promise.resolve();

  private readonly ledger: PhotoLedger;

  constructor(private readonly o: UsbOptions) {
    this.ledger = new PhotoLedger({ dir: o.dir, log: o.log });
  }

  /** Whether a stick file is already on the wall; reads it only when its size matches an entry. */
  private async isAdded(f: Found, ledger: Map<string, LedgerEntry>, sizes: Set<number>): Promise<boolean> {
    if (!sizes.has(f.size)) return false;
    try {
      return ledger.has(await fingerprint(f.file, f.size));
    } catch {
      return false;
    }
  }

  private async labelled(): Promise<StickPoint[]> {
    if (this.o.points) return this.o.points().catch(() => []);
    const text = await (this.o.mounts ?? (() => readFile("/proc/self/mounts", "utf8")))().catch(() => "");
    return sticksIn(text, this.o.root).map((point) => ({ point, label: path.basename(point) }));
  }

  private async mountPoints(): Promise<string[]> {
    return (await this.labelled()).map((p) => p.point);
  }

  /** The sticks in the wall now. */
  async sticks(): Promise<UsbStick[]> {
    return (await this.labelled()).map((p) => ({ key: key(p.point), label: p.label }));
  }

  /** The stick's photos, newest first; null when the stick is gone. Replaces the stick's last listing. */
  async photos(stick: string): Promise<UsbPhoto[] | null> {
    const point = (await this.mountPoints()).find((p) => key(p) === stick);
    if (!point) return null;
    let root: string;
    try {
      root = await realpath(point);
    } catch {
      return null;
    }
    const found = await findPhotos(root);
    const photos = new Map<string, Found>();
    for (const f of found) photos.set(key(path.relative(root, f.file)), f);
    this.listings.set(stick, { root, photos });
    const ledger = await this.ledger.entries();
    const sizes = new Set([...ledger.values()].map((e) => e.size));
    const out: UsbPhoto[] = [];
    for (const [id, f] of [...photos.entries()].sort((a, b) => b[1].mtimeMs - a[1].mtimeMs || a[1].file.localeCompare(b[1].file))) {
      out.push({ id, at: Math.round(f.mtimeMs), added: await this.isAdded(f, ledger, sizes) });
    }
    return out;
  }

  /** The real path of a listed photo, still inside its stick, or null. */
  private async resolve(stick: string, id: string): Promise<Found | null> {
    const listing = this.listings.get(stick);
    const f = listing?.photos.get(id);
    if (!listing || !f) return null;
    // The stick must still be mounted where it was listed.
    if (!(await this.mountPoints()).some((p) => key(p) === stick)) return null;
    try {
      const real = await realpath(f.file);
      const info = await stat(real);
      if (!isInside(listing.root, real) || !info.isFile() || info.size === 0 || info.size > USB_MAX_BYTES) return null;
      return { ...f, file: real };
    } catch {
      return null;
    }
  }

  /**
   * A small JPEG of a listed photo for the picker, made once and kept in `thumbDir`; null when it cannot be made.
   * One at a time, after any before it, so a page of tiles does not start a dozen conversions at once.
   */
  async thumb(stick: string, id: string): Promise<string | null> {
    const run = this.thumbQueue.then(() => this.makeThumb(stick, id));
    this.thumbQueue = run.catch(() => undefined);
    return run;
  }

  private async makeThumb(stick: string, id: string): Promise<string | null> {
    const f = await this.resolve(stick, id);
    if (!f) return null;
    const out = path.join(this.o.thumbDir, `${key(`${stick}:${id}:${f.size}:${Math.round(f.mtimeMs)}`)}.jpg`);
    try {
      if ((await stat(out)).size > 0) return out;
    } catch {
      // Not made yet.
    }
    const kind = detectImage(await readHead(f.file).catch(() => new Uint8Array()));
    if (!kind) return null;
    const temp = path.join(this.o.thumbDir, `.tmp-${randomBytes(6).toString("hex")}.jpg`);
    try {
      await mkdir(this.o.thumbDir, { recursive: true });
      await (this.o.convert ?? imageMagickConverter())(`${kind}:${f.file}`, temp, { maxEdge: PICK_EDGE, quality: PICK_QUALITY });
      await rename(temp, out);
      return out;
    } catch {
      return null;
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  }

  /** Copies one listed photo into the wall's folder as `usb-…jpg`. Never throws. */
  async importOne(stick: string, id: string): Promise<ImportResult> {
    if (!this.o.adder.claim()) return "busy";
    try {
      const f = await this.resolve(stick, id);
      if (!f) return "gone";
      if (!(await this.o.adder.roomLeft())) return "full";
      const fp = await fingerprint(f.file, f.size);
      if ((await this.ledger.entries()).has(fp)) return "already";
      const kind = detectImage(await readHead(f.file));
      if (!kind) return "not_a_photo";
      const r = await this.o.adder.add(f.file, kind, "usb");
      if (r === "unreadable") return "unreadable";
      if (r === "abandoned") return "failed";
      await this.ledger.record(fp, { name: r, size: f.size }, "usb");
      return "added";
    } catch {
      return "failed";
    } finally {
      this.o.adder.release();
    }
  }

  /** Empties the picker's small copies (at start, so they do not pile up across sticks). */
  async clearThumbs(): Promise<void> {
    await rm(this.o.thumbDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
