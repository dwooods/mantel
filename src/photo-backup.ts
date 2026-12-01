import { randomBytes } from "node:crypto";
import { copyFile, readdir, rename, stat, unlink, utimes } from "node:fs/promises";
import path from "node:path";
import { FOREIGN_PREFIXES } from "./photo-sync.js";

/**
 * A backup of the photos that exist only on the Pi (David, 2026-11-30: "if the Pi crashed and we had to start over,
 * could we reload the photos?"). NAS photos are safe, the Pi mirrors them again. Phone uploads (`upload-…`) and USB
 * imports (`usb-…`) are the Pi's own resized copies, so they are copied to a share on the NAS.
 *
 * Properties this file exists to keep:
 * - Add only. It never deletes, renames over or changes anything in the backup, so a photo deleted on the wall (or
 *   a Pi that lost its folder) cannot take its backup with it. An existing name is left alone.
 * - It copies only the cache's top-level `upload-` and `usb-` image files: not NAS photos, not thumbnails, not
 *   hidden or temporary files.
 * - It writes only when the share holds the marker `.mantel-backup`. An unmounted share is an empty folder on the
 *   Pi's own disk, and a backup written there would be no backup.
 * - A copy is never half there: it goes to a hidden temporary name and is renamed into place, with the photo's
 *   modification time set (the wall dates a photo by it). The NAS share does not keep that time (2026-12-01: it
 *   stamps the copy's own time), so src/photo-restore.ts reads the time from the name instead.
 * - A failed copy is counted and logged; it never stops the other photos or the rest of the photo job.
 */
export const BACKUP_MARKER = ".mantel-backup";

export type BackupOutcome = "no-share" | "done";

export interface BackupResult {
  outcome: BackupOutcome;
  copied: number;
  /** Already in the backup. */
  skipped: number;
  failed: number;
}

export interface BackupOptions {
  /** The photo cache (`PHOTO_CACHE_DIR`). */
  source: string;
  /** The backup share, mounted writable (`PHOTO_BACKUP_DIR`). */
  dest: string;
  log?: (message: string) => void;
  /** Test hook: how a file is copied. */
  copy?: typeof copyFile;
}

const isBackedUp = (name: string): boolean =>
  !name.startsWith(".") &&
  /\.jpe?g$/i.test(name) &&
  FOREIGN_PREFIXES.some((prefix) => name.startsWith(prefix));

export async function backupUploads(options: BackupOptions): Promise<BackupResult> {
  const log = options.log ?? (() => {});
  const copy = options.copy ?? copyFile;
  const result: BackupResult = { outcome: "done", copied: 0, skipped: 0, failed: 0 };

  try {
    if (!(await stat(path.join(options.dest, BACKUP_MARKER))).isFile()) throw new Error("not a file");
  } catch {
    log("backup not written: the backup share is not mounted");
    return { ...result, outcome: "no-share" };
  }

  let entries;
  try {
    entries = await readdir(options.source, { withFileTypes: true });
  } catch {
    log("backup skipped: the photo folder cannot be read");
    result.failed += 1;
    return result;
  }

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !isBackedUp(entry.name)) continue;
    const from = path.join(options.source, entry.name);
    const to = path.join(options.dest, entry.name);
    const temp = path.join(options.dest, `.tmp-backup-${randomBytes(6).toString("hex")}`);
    try {
      const info = await stat(from);
      if (info.size === 0) continue;
      if (await stat(to).then(() => true, () => false)) {
        result.skipped += 1;
        continue;
      }
      await copy(from, temp);
      if ((await stat(temp)).size !== info.size) throw new Error("size differs after the copy");
      await utimes(temp, info.mtime, info.mtime);
      await rename(temp, to);
      result.copied += 1;
    } catch {
      await unlink(temp).catch(() => {});
      result.failed += 1;
      log(`could not back up ${entry.name}`);
    }
  }

  if (result.copied > 0 || result.failed > 0) {
    log(`backup: copied ${result.copied}, already there ${result.skipped}, failed ${result.failed}`);
  }
  return result;
}
