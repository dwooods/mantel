import { createHash } from "node:crypto";
import { readdir, realpath, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { addHidden } from "./hidden-photos.js";
import { originalsKnown } from "./photo-originals.js";

export type MediaType = "image" | "video";

export interface MediaItem {
  id: string;
  type: MediaType;
  /** Absolute path under the (real) media root. Never sent to clients. */
  file: string;
  size: number;
  mime: string;
  /** When the picture was taken or last changed, as the photo job stamped it. */
  mtimeMs: number;
  /** Where it came from: the NAS (the photo job), a phone upload or a USB import (top-level name prefix). */
  source: MediaSource;
}

export type MediaSource = "nas" | "upload" | "usb";

/** The source of a file by its path relative to the media root (the names src/photo-sync.ts reserves). */
export function sourceOf(relative: string): MediaSource {
  if (relative.includes("/") || relative.includes(path.sep)) return "nas";
  if (relative.startsWith("upload-")) return "upload";
  if (relative.startsWith("usb-")) return "usb";
  return "nas";
}

/** Folder of small copies the photo job keeps inside the media root. */
const THUMBS_DIR = ".thumbs";

const TYPES: Record<string, { type: MediaType; mime: string }> = {
  ".jpg": { type: "image", mime: "image/jpeg" },
  ".jpeg": { type: "image", mime: "image/jpeg" },
  ".png": { type: "image", mime: "image/png" },
  ".webp": { type: "image", mime: "image/webp" },
  ".mp4": { type: "video", mime: "video/mp4" },
  ".m4v": { type: "video", mime: "video/mp4" },
  ".webm": { type: "video", mime: "video/webm" },
};

function isInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep);
}

/**
 * Walks the media folder. Hidden entries and symlinks are skipped (the root
 * itself may be a symlink or mount), so nothing outside the root is ever listed.
 */
export async function scanMedia(root: string): Promise<MediaItem[]> {
  const realRoot = await realpath(root);
  const items: MediaItem[] = [];
  const pending = [realRoot];

  while (pending.length > 0) {
    const dir = pending.pop() as string;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        pending.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const kind = TYPES[path.extname(entry.name).toLowerCase()];
      if (!kind) continue;
      let size: number;
      let mtimeMs: number;
      try {
        const info = await stat(full);
        size = info.size;
        mtimeMs = info.mtimeMs;
      } catch {
        continue;
      }
      if (size === 0) continue;
      const relative = path.relative(realRoot, full);
      const id = createHash("sha1").update(relative).digest("hex").slice(0, 16);
      items.push({ id, type: kind.type, mime: kind.mime, file: full, size, mtimeMs, source: sourceOf(relative) });
    }
  }
  return items.sort((a, b) => a.file.localeCompare(b.file));
}

export class MediaLibrary {
  private items = new Map<string, MediaItem>();
  private realRoot: string | null = null;

  constructor(private readonly root: string) {}

  async refresh(): Promise<number> {
    this.realRoot = await realpath(this.root);
    const found = await scanMedia(this.root);
    this.items = new Map(found.map((i) => [i.id, i]));
    return found.length;
  }

  list(): MediaItem[] {
    return [...this.items.values()];
  }

  /**
   * Resolves an id to a file, re-checking the real path at serve time so a file
   * swapped for a symlink after the scan still cannot escape the root.
   */
  async resolve(id: string): Promise<MediaItem | null> {
    const item = this.items.get(id);
    if (!item || !this.realRoot) return null;
    try {
      const real = await realpath(item.file);
      if (!isInside(this.realRoot, real)) return null;
      return { ...item, file: real };
    } catch {
      return null;
    }
  }

  /**
   * Deletes a photo from the wall, and its small copy. By id only: the path is the one the scan made,
   * re-resolved under the real root now, so a swapped symlink cannot lead anywhere else, and only an image.
   * A phone upload or a USB import (a top-level `upload-` or `usb-` file) is removed for good; an upload is put on the
   * hidden list too where full-size photos go to the NAS, so the job stops or deletes its original. A NAS photo's
   * home is the NAS and the photo job would copy it straight back, so it is first put on the hidden list
   * (src/hidden-photos.ts) that the job skips; the original stays on the NAS. If the list cannot be written the
   * photo is left alone: a hide that would not hold must not be reported. Returns why not when it does nothing.
   */
  async remove(id: string): Promise<"removed" | "not_found" | "not_deletable" | "failed"> {
    const item = this.items.get(id);
    if (!item || !this.realRoot) return "not_found";
    let real: string;
    try {
      real = await realpath(item.file);
    } catch {
      this.items.delete(id);
      return "not_found";
    }
    const relative = path.relative(this.realRoot, real);
    if (!isInside(this.realRoot, real) || relative === "" || item.type !== "image") return "not_deletable";
    const from = sourceOf(relative);
    if (from === "nas" || (from === "upload" && (await originalsKnown(this.realRoot)))) {
      try {
        await addHidden(this.realRoot, relative);
      } catch {
        return "failed";
      }
    }
    try {
      await unlink(real);
    } catch {
      return "failed";
    }
    // The small copy is best effort: the photo is already gone from the wall.
    await unlink(path.join(this.realRoot, THUMBS_DIR, relative)).catch(() => undefined);
    this.items.delete(id);
    return "removed";
  }

  /**
   * The small copy of an image for the Photos grid, or the image itself when there is none.
   * The same real-path check applies, so a thumbnail can never lead outside the root.
   */
  async thumb(id: string): Promise<MediaItem | null> {
    const item = await this.resolve(id);
    if (!item || !this.realRoot || item.type !== "image") return null;
    const small = path.join(this.realRoot, THUMBS_DIR, path.relative(this.realRoot, item.file));
    try {
      const real = await realpath(small);
      const info = await stat(real);
      if (isInside(this.realRoot, real) && info.isFile() && info.size > 0) {
        return { ...item, file: real, size: info.size, mime: "image/jpeg" };
      }
    } catch {
      // No thumbnail yet.
    }
    return item;
  }
}
