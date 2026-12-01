import { randomBytes } from "node:crypto";
import { copyFile, readdir, rename, stat, unlink, utimes } from "node:fs/promises";
import path from "node:path";
import { BACKUP_MARKER } from "./photo-backup.js";

/**
 * Puts phone uploads and USB imports back from the NAS backup (src/photo-backup.ts) into the photo cache, after a
 * rebuilt or wiped Pi. Run by hand: it lists what it would copy unless told to copy.
 *
 * Properties this file exists to keep:
 * - Only the backup's top-level `upload-…` and `usb-…` JPEGs, and only names the cache does not already have. Nothing
 *   in the cache is overwritten or deleted, and nothing in the backup is changed.
 * - The wall dates a photo by its file's time. The NAS share does not keep the time the backup set (found
 *   2026-12-01: the SMB share stamps a copied file with the time of the copy, flush or not), so a restored photo takes
 *   its time from its name, which the Pi wrote in its own local time when the photo arrived
 *   (`upload-20261129-135620-50f047.jpg` is Nov 29, 1:56:20 PM). A name without a readable time keeps the backup's time.
 * - Only with the marker `.mantel-backup` in the backup folder: an unmounted share is an empty folder.
 * - A copy is never half there: hidden temporary name, size compared, then renamed.
 * - A photo deleted on the wall is still in the backup and comes back too; the dry run lists every name first.
 */
export interface RestoreOptions {
  /** The backup share (`PHOTO_BACKUP_DIR`). */
  from: string;
  /** The photo cache (`PHOTO_CACHE_DIR`). */
  to: string;
  /** Copy; without it nothing is written and the names are only listed. */
  copy: boolean;
  log?: (message: string) => void;
}

export interface RestoreResult {
  outcome: "no-share" | "done";
  /** Copied, or that would be copied in a dry run. */
  restored: string[];
  /** Already in the cache. */
  present: number;
  failed: number;
}

const NAME = /^(?:upload|usb)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-[0-9a-f]{6}\.jpe?g$/i;

/** The time written into a backup name, in the Pi's local time, or null when the name has none that exists. */
export function timeFromName(name: string): Date | null {
  const m = NAME.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const t = new Date(y, mo - 1, d, h, mi, s);
  const same = t.getFullYear() === y && t.getMonth() === mo - 1 && t.getDate() === d && t.getHours() === h && t.getMinutes() === mi && t.getSeconds() === s;
  return same ? t : null;
}

const restorable = (name: string): boolean =>
  /\.jpe?g$/i.test(name) && (name.startsWith("upload-") || name.startsWith("usb-"));

export async function restoreUploads(o: RestoreOptions): Promise<RestoreResult> {
  const log = o.log ?? (() => {});
  const result: RestoreResult = { outcome: "done", restored: [], present: 0, failed: 0 };
  try {
    if (!(await stat(path.join(o.from, BACKUP_MARKER))).isFile()) throw new Error("not a file");
  } catch {
    log("the backup share is not mounted (no .mantel-backup in it); nothing done");
    return { ...result, outcome: "no-share" };
  }
  let entries;
  try {
    entries = await readdir(o.from, { withFileTypes: true });
  } catch {
    log("the backup folder cannot be read; nothing done");
    result.failed += 1;
    return result;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isFile() || !restorable(e.name)) continue;
    const src = path.join(o.from, e.name);
    const dest = path.join(o.to, e.name);
    if (await stat(dest).then(() => true, () => false)) {
      result.present += 1;
      continue;
    }
    if (!o.copy) {
      result.restored.push(e.name);
      continue;
    }
    const temp = path.join(o.to, `.tmp-restore-${randomBytes(6).toString("hex")}`);
    try {
      const info = await stat(src);
      if (info.size === 0) continue;
      await copyFile(src, temp);
      if ((await stat(temp)).size !== info.size) throw new Error("size differs after the copy");
      const when = timeFromName(e.name) ?? info.mtime;
      await utimes(temp, when, when);
      await rename(temp, dest);
      result.restored.push(e.name);
    } catch {
      await unlink(temp).catch(() => {});
      result.failed += 1;
      log(`could not restore ${e.name}`);
    }
  }
  return result;
}
