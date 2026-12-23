import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdir,
  readdir,
  rename,
  rmdir,
  stat,
  unlink,
  utimes,
} from "node:fs/promises";
import path from "node:path";
import { writeDeleteRequests, type DeleteRequest } from "./delete-requests.js";
import { hiddenKey, pruneHidden, readHidden } from "./hidden-photos.js";
import { ORIGINALS_DIR, wallNameOf, type MirrorIndex } from "./photo-originals.js";

/**
 * Mirrors a read-only photo folder (the NAS share, mounted on the Pi) into a
 * local cache of screen-sized JPEGs that the screensaver serves.
 *
 * Properties this file exists to keep:
 * - Only images go in. Videos (Live Photo .MOV clips), sidecars and NAS
 *   metadata folders never reach the cache.
 * - The cache keeps working when the NAS is off: an unreachable or unlistable
 *   source changes nothing.
 * - A photo deleted at the source disappears from the cache, but never because
 *   a listing came back wrong (unmounted share, half-read folder, empty source).
 * - The frame never sees a half-written file.
 * - The job deletes only what it made. Other writers share the folder (phone uploads
 *   `upload-…`, USB imports `usb-…`, both at the top level); the job never lists them
 *   as strays, never counts them against the "source lists no photos" guard, and never
 *   removes their thumbnails.
 * - Photos hidden on the wall (`.hidden-photos.json`, see src/hidden-photos.ts) are not mirrored, so a photo
 *   deleted on the wall stays gone. Their names are dropped from the list once the source photo is gone.
 * - A photo added on a phone shows once: when its full-size original comes back through the mirror
 *   (src/photo-originals.ts), the wall keeps its own `upload-…` copy. Without that copy (a rebuilt Pi) the original is
 *   mirrored like any NAS photo. Deleting the wall's copy asks the NAS to delete the original too.
 */

export interface ConvertOptions {
  maxEdge: number;
  quality: number;
}

/** Writes a screen-sized JPEG of `input` to `output`. Must throw on failure. */
export type Converter = (
  input: string,
  output: string,
  options: ConvertOptions,
) => Promise<void>;

export interface SyncOptions {
  source: string;
  dest: string;
  maxEdge?: number;
  quality?: number;
  convert?: Converter;
  /** Allow deleting the whole cache when the source lists no images. */
  allowEmpty?: boolean;
  log?: (message: string) => void;
  /**
   * A folder the NAS reads to delete the originals of hidden photos (src/delete-requests.ts). Unset: no requests
   * are written and a hidden NAS photo stays on the NAS.
   */
  requestsDir?: string;
  /** Hidden names to keep although the source has no such photo yet (src/photo-originals.ts). */
  keepHidden?: Set<string>;
  /** Test hook: how folders are listed. */
  readDir?: typeof readdir;
}

export interface SyncResult {
  /** The source could not be read; nothing was changed. */
  unavailable: boolean;
  /** The source listed no images while the cache had some; nothing was deleted. */
  refusedEmpty: boolean;
  converted: number;
  skipped: number;
  removed: number;
  failed: number;
  /** Small copies for the Photos grid that were made this run. */
  thumbnails: number;
}

/** Folder inside the cache that holds the small copies. Hidden, so the slideshow never lists it. */
export const THUMBS_DIR = ".thumbs";
const THUMB_EDGE = 400;
const THUMB_QUALITY = 75;

/** Coder prefix per extension: the file's own bytes never pick the decoder. */
const CODERS: Record<string, string> = {
  ".jpg": "jpeg",
  ".jpeg": "jpeg",
  ".png": "png",
  ".webp": "webp",
  ".heic": "heic",
  ".heif": "heic",
};

/** Folders Synology creates beside photos. Never photos. */
const SKIP_DIRS = new Set(["@eaDir", "#recycle", "#snapshot"]);

/** Name prefixes, at the top of the cache, that belong to other writers (uploads, USB imports). */
export const FOREIGN_PREFIXES = ["upload-", "usb-"];

/**
 * True for a cache name that is not the job's to touch: a top-level file starting with a
 * foreign prefix. A NAS folder called `upload-trip` is still the job's: only the top level counts.
 */
export function isForeign(name: string): boolean {
  return !name.includes(path.sep) && FOREIGN_PREFIXES.some((p) => name.startsWith(p));
}

const STALE_TEMP_MS = 60 * 60 * 1000;

function isHidden(name: string): boolean {
  return name.startsWith(".");
}

/** Cache name for a source file. The original extension stays in the name, so
 * `a.HEIC` and `a.jpg` cannot collide. */
export function cacheName(relative: string): string {
  return `${relative}.jpg`;
}

interface Wanted {
  source: string;
  mtimeMs: number;
  coder: string;
}

class ListingError extends Error {}

/** The full-size originals of added photos in the source, by file name. Throws when the source can't be read whole. */
export async function originalsIn(root: string): Promise<MirrorIndex> {
  if (!(await stat(root)).isDirectory()) throw new ListingError("source is not a folder");
  const out: MirrorIndex = new Map();
  for (const item of (await listSource(root, readdir)).values()) {
    const name = path.basename(item.source);
    if (wallNameOf(name)) out.set(name, [...(out.get(name) ?? []), item.source]);
  }
  return out;
}

async function listSource(
  root: string,
  readDir: typeof readdir,
): Promise<Map<string, Wanted>> {
  const wanted = new Map<string, Wanted>();
  const pending = [""];
  while (pending.length > 0) {
    const rel = pending.pop() as string;
    let entries;
    try {
      entries = await readDir(path.join(root, rel), { withFileTypes: true });
    } catch {
      // A folder we cannot read must not look like a folder with no photos.
      throw new ListingError("source folder unreadable");
    }
    for (const entry of entries) {
      if (isHidden(entry.name)) continue;
      const childRel = rel === "" ? entry.name : path.join(rel, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) pending.push(childRel);
        continue;
      }
      if (!entry.isFile()) continue; // symlinks and anything else
      const coder = CODERS[path.extname(entry.name).toLowerCase()];
      if (!coder) continue;
      const full = path.join(root, childRel);
      let info;
      try {
        info = await stat(full);
      } catch {
        throw new ListingError("source file unreadable");
      }
      if (info.size === 0) continue;
      wanted.set(cacheName(childRel), {
        source: full,
        mtimeMs: info.mtimeMs,
        coder,
      });
    }
  }
  return wanted;
}

interface CacheEntry {
  full: string;
  mtimeMs: number;
}

async function listCache(root: string): Promise<{
  files: Map<string, CacheEntry>;
  staleTemps: string[];
  dirs: string[];
}> {
  const files = new Map<string, CacheEntry>();
  const staleTemps: string[] = [];
  const dirs: string[] = [];
  const pending = [""];
  while (pending.length > 0) {
    const rel = pending.pop() as string;
    let entries;
    try {
      entries = await readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const childRel = rel === "" ? entry.name : path.join(rel, entry.name);
      const full = path.join(root, childRel);
      if (entry.isDirectory()) {
        // The thumbnail folder is managed separately; its files are not photos.
        if (rel === "" && entry.name === THUMBS_DIR) continue;
        // Full-size photos on their way to the NAS (src/photo-originals.ts): not the mirror's to clear.
        if (rel === "" && entry.name === ORIGINALS_DIR) continue;
        dirs.push(childRel);
        pending.push(childRel);
        continue;
      }
      if (!entry.isFile()) continue;
      let info;
      try {
        info = await stat(full);
      } catch {
        continue;
      }
      if (isHidden(entry.name)) {
        if (
          entry.name.startsWith(".tmp-") &&
          Date.now() - info.mtimeMs > STALE_TEMP_MS
        ) {
          staleTemps.push(full);
        }
        continue;
      }
      files.set(childRel, { full, mtimeMs: info.mtimeMs });
    }
  }
  return { files, staleTemps, dirs };
}

const sameTime = (a: number, b: number) => Math.round(a) === Math.round(b);

export async function syncPhotos(options: SyncOptions): Promise<SyncResult> {
  const log = options.log ?? (() => {});
  const maxEdge = options.maxEdge ?? 1920;
  const quality = options.quality ?? 85;
  const convert = options.convert ?? imageMagickConverter();
  const result: SyncResult = {
    unavailable: false,
    refusedEmpty: false,
    converted: 0,
    skipped: 0,
    removed: 0,
    failed: 0,
    thumbnails: 0,
  };

  // A small copy for the Photos grid, made from the cached JPEG. A failure here is not a
  // failed photo: the grid falls back to the full picture.
  const thumbPath = (name: string): string => path.join(options.dest, THUMBS_DIR, name);
  const makeThumb = async (name: string): Promise<void> => {
    const out = thumbPath(name);
    const temp = path.join(path.dirname(out), `.tmp-${randomBytes(6).toString("hex")}.jpg`);
    try {
      await mkdir(path.dirname(out), { recursive: true });
      await convert(`jpeg:${path.join(options.dest, name)}`, temp, { maxEdge: THUMB_EDGE, quality: THUMB_QUALITY });
      await rename(temp, out);
      result.thumbnails += 1;
    } catch {
      await unlink(temp).catch(() => {});
      log(`could not make a thumbnail for ${name}`);
    }
  };

  let wanted: Map<string, Wanted>;
  try {
    const root = await stat(options.source);
    if (!root.isDirectory()) throw new ListingError("source is not a folder");
    wanted = await listSource(options.source, options.readDir ?? readdir);
  } catch {
    log("source unavailable; cache left as it is");
    result.unavailable = true;
    return result;
  }

  // What the source lists, before the wall's hidden photos are taken out: the empty-source guard below is about
  // the listing (an unmounted share), not about how many photos were hidden.
  const listed = new Set([...wanted.keys()].map(hiddenKey));
  const hidden = await readHidden(options.dest);
  const requests: DeleteRequest[] = [];
  const request = (name: string, item: Wanted): void => {
    wanted.delete(name);
    // The cache name is the source path plus ".jpg" (cacheName), which is what the NAS has to delete.
    requests.push({ path: hiddenKey(name).slice(0, -".jpg".length), mtimeSeconds: Math.floor(item.mtimeMs / 1000) });
  };

  // Originals of photos added on a phone, known by their file name wherever the family keeps them.
  const present = new Set([...listed, ...(options.keepHidden ?? [])]);
  for (const [name, item] of [...wanted]) {
    const wall = wallNameOf(path.basename(item.source));
    if (!wall) continue;
    present.add(wall);
    if (hidden.has(wall)) request(name, item);
    else if (await stat(path.join(options.dest, wall)).then((i) => i.isFile(), () => false)) wanted.delete(name);
  }

  // A NAS photo at the top level whose cache name would land in another writer's namespace is
  // not mirrored: it could overwrite one of theirs, and its copy could never be removed.
  for (const name of [...wanted.keys()]) {
    if (isForeign(name)) {
      wanted.delete(name);
      log(`skipped ${name}: its cache name belongs to uploads or USB imports`);
    }
  }

  for (const [name, item] of [...wanted]) if (hidden.has(hiddenKey(name))) request(name, item);

  await mkdir(options.dest, { recursive: true });
  const cache = await listCache(options.dest);

  const orphans = [...cache.files.keys()].filter((name) => !wanted.has(name) && !isForeign(name));
  if (listed.size === 0 && orphans.length > 0 && !options.allowEmpty) {
    log("source lists no photos but the cache has some; nothing deleted");
    result.refusedEmpty = true;
    return result;
  }

  for (const [name, item] of [...wanted].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const existing = cache.files.get(name);
    if (existing && sameTime(existing.mtimeMs, item.mtimeMs)) {
      result.skipped += 1;
      if (!(await stat(thumbPath(name)).then((i) => i.isFile(), () => false))) await makeThumb(name);
      continue;
    }
    const target = path.join(options.dest, name);
    await mkdir(path.dirname(target), { recursive: true });
    // Hidden temp name: the screensaver's scan skips dotfiles, so the frame can
    // never pick up a half-written photo.
    const temp = path.join(
      path.dirname(target),
      `.tmp-${randomBytes(6).toString("hex")}.jpg`,
    );
    try {
      await convert(`${item.coder}:${item.source}`, temp, { maxEdge, quality });
      const seconds = item.mtimeMs / 1000;
      await utimes(temp, seconds, seconds);
      await rename(temp, target);
      result.converted += 1;
      await makeThumb(name);
    } catch {
      await unlink(temp).catch(() => {});
      result.failed += 1;
      log(`could not convert ${name}; previous copy, if any, kept`);
    }
  }

  for (const name of orphans) {
    const entry = cache.files.get(name);
    if (!entry) continue;
    await unlink(entry.full).catch(() => {});
    result.removed += 1;
  }
  // Thumbnails whose photo is gone: removed photos, and leftovers from a run that was cut short.
  const thumbs = await listCache(path.join(options.dest, THUMBS_DIR));
  for (const [name, entry] of thumbs.files) {
    if (!wanted.has(name) && !isForeign(name)) await unlink(entry.full).catch(() => {});
  }
  for (const stale of thumbs.staleTemps) await unlink(stale).catch(() => {});
  for (const dir of thumbs.dirs.sort((a, b) => b.length - a.length)) {
    await rmdir(path.join(options.dest, THUMBS_DIR, dir)).catch(() => {});
  }
  for (const stale of cache.staleTemps) await unlink(stale).catch(() => {});

  // Deepest first; rmdir refuses a folder that still has anything in it.
  for (const dir of cache.dirs.sort((a, b) => b.length - a.length)) {
    await rmdir(path.join(options.dest, dir)).catch(() => {});
  }

  // Ask the NAS to delete the originals of the hidden photos that are still on it. Only with a real listing: an
  // empty one would clear requests that are still wanted.
  if (options.requestsDir && listed.size > 0) {
    const outcome = await writeDeleteRequests(options.requestsDir, requests);
    if (outcome === "no-share") log("delete requests not written: the requests share is not mounted");
    else if (outcome === "failed") log("delete requests could not be written");
    else if (requests.length > 0) log(`asked the NAS to delete ${requests.length} hidden photo(s)`);
  }

  // Hidden names whose source photo is gone. Only with a real listing: an empty one proves nothing.
  if (listed.size > 0) {
    const dropped = await pruneHidden(options.dest, present).catch(() => 0);
    if (dropped > 0) log(`${dropped} hidden photo(s) no longer on the source; dropped from the hidden list`);
  }

  log(
    `converted ${result.converted}, unchanged ${result.skipped}, removed ${result.removed}, failed ${result.failed}`,
  );
  return result;
}

/**
 * ImageMagick converter. The input carries a coder prefix (`heic:/path`) so
 * the file's contents cannot choose another decoder. The first frame only, the
 * orientation applied once, metadata (including location) stripped.
 */
export function imageMagickConverter(
  binary = process.env.PHOTO_CONVERT_BIN ?? "convert",
): Converter {
  return (input, output, { maxEdge, quality }) =>
    new Promise((resolve, reject) => {
      execFile(
        binary,
        [
          "-limit",
          "memory",
          "384MiB",
          "-limit",
          "map",
          "768MiB",
          `${input}[0]`,
          "-auto-orient",
          "-resize",
          `${maxEdge}x${maxEdge}>`,
          "-background",
          "white",
          "-alpha",
          "remove",
          "-alpha",
          "off",
          "-strip",
          "-quality",
          String(quality),
          `jpeg:${output}`,
        ],
        { timeout: 120_000 },
        (error) => (error ? reject(error) : resolve()),
      );
    });
}
