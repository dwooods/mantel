import { randomBytes } from "node:crypto";
import { open, readdir, readFile, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import type { WorkerAccess } from "./config.js";
import { THUMBS_DIR } from "./photo-sync.js";
import { timeFromName } from "./photo-restore.js";

/**
 * The off-site copy of phone uploads and USB imports, kept by Mantel's Worker in an R2 bucket (worker/photo-backup.ts;
 * David, 2026-12-06: "NAS optional + cloud backup"). It works with no NAS, and it survives losing the NAS, which holds
 * the folder backup (src/photo-backup.ts) beside the originals.
 *
 * Properties this file exists to keep:
 * - Add only, from both ends: this file only sends photos the Worker does not list, and the Worker never replaces or
 *   deletes one. A photo deleted on the wall keeps its copy; a Pi that lost its folder cannot empty the backup.
 * - Only the cache's top-level `upload-…` and `usb-…` JPEGs with the names the Pi makes. Not NAS photos (their home is
 *   the NAS), not thumbnails, not hidden or temporary files.
 * - The token goes out only in the two Access headers, to the one configured https host. Redirects are never followed
 *   (a 3xx is Access refusing the token). No log line carries the host, the token or anything the Worker said beyond
 *   its status.
 * - A Worker with no bucket ("not_set_up"), turned off on Set up, no network or a refused token changes nothing here and
 *   stops the run; one failed photo never stops the others. The list is asked every run, photos to send or not, so
 *   Set up can tell when the wall stopped checking in.
 * - At most MAX_PER_RUN photos are sent a run, so a first backup of a big folder spreads over a few hours.
 * - A restore writes a photo only under a name the cache lacks, through a hidden temporary name, after checking it is
 *   a whole JPEG (its first and last bytes), and dates it from its name (the wall dates a photo by its file's time).
 */
export const MAX_PER_RUN = 300;
const NAME = /^(?:upload|usb)-\d{8}-\d{6}-[0-9a-f]{6}\.jpg$/;
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_THUMB_BYTES = 400 * 1024;

export type CloudOutcome = "done" | "not-set-up" | "turned-off" | "full" | "access-denied" | "unavailable";

export interface CloudBackupResult {
  outcome: CloudOutcome;
  sent: number;
  /** Already in the cloud copy. */
  skipped: number;
  failed: number;
  /** Left for the next run (over MAX_PER_RUN). */
  deferred: number;
}

export interface CloudOptions {
  access: WorkerAccess;
  /** The photo cache (`PHOTO_CACHE_DIR`). */
  cache: string;
  log?: (message: string) => void;
  /** Test hook. */
  fetch?: typeof fetch;
  maxPerRun?: number;
}

function headers(access: WorkerAccess): Record<string, string> {
  return { "CF-Access-Client-Id": access.clientId, "CF-Access-Client-Secret": access.clientSecret };
}

async function call(o: CloudOptions, method: string, name: string | null, body?: Uint8Array): Promise<Response> {
  const f = o.fetch ?? fetch;
  const url = `${o.access.baseUrl}/app/photo-backup${name === null ? "" : `/${name}`}`;
  const h = headers(o.access);
  // A byte body: fetch sends its Content-Length itself, which the Worker requires.
  if (body) h["Content-Type"] = "image/jpeg";
  return f(url, { method, headers: h, body: body as unknown as BodyInit | undefined, redirect: "manual", signal: AbortSignal.timeout(60_000) });
}

/** What a failed list means, from its status alone. */
async function why(res: Response): Promise<CloudOutcome> {
  if ((res.status >= 300 && res.status < 400) || res.status === 401 || res.status === 403) return "access-denied";
  if (res.status === 503) {
    const body = await res.json().catch(() => null);
    if (body && typeof body === "object" && (body as { error?: unknown }).error === "not_set_up") return "not-set-up";
  }
  return "unavailable";
}

/** The names the Worker holds and whether it takes new ones, or why it could not say. */
async function listCloud(o: CloudOptions): Promise<{ names: Set<string>; thumbs: Set<string> | null; on: boolean } | CloudOutcome> {
  let res: Response;
  try {
    res = await call(o, "GET", null);
  } catch {
    return "unavailable";
  }
  if (res.status !== 200) return why(res);
  const body = (await res.json().catch(() => null)) as { names?: unknown; thumbs?: unknown; on?: unknown } | null;
  if (!body || !Array.isArray(body.names)) return "unavailable";
  const set = (list: unknown[]): Set<string> => new Set(list.filter((n): n is string => typeof n === "string" && NAME.test(n)));
  // Only an explicit false stops sending; an older Worker sends no switch at all, and doesn't take small copies.
  return { names: set(body.names), thumbs: Array.isArray(body.thumbs) ? set(body.thumbs) : null, on: body.on !== false };
}

const MESSAGES: Record<Exclude<CloudOutcome, "done">, string> = {
  "not-set-up": "cloud backup not written: the Worker has no backup bucket",
  "turned-off": "cloud backup not written: it is turned off in Set up",
  full: "cloud backup not written: the storage is at Mantel's own limit",
  "access-denied": "cloud backup not written: the Worker refused the wall's token",
  unavailable: "cloud backup not written: the Worker could not be reached",
};

export async function cloudBackupUploads(o: CloudOptions): Promise<CloudBackupResult> {
  const log = o.log ?? (() => {});
  const max = o.maxPerRun ?? MAX_PER_RUN;
  const result: CloudBackupResult = { outcome: "done", sent: 0, skipped: 0, failed: 0, deferred: 0 };

  let entries;
  try {
    entries = await readdir(o.cache, { withFileTypes: true });
  } catch {
    log("cloud backup skipped: the photo folder cannot be read");
    return { ...result, failed: 1 };
  }
  const local = entries.filter((e) => e.isFile() && NAME.test(e.name)).map((e) => e.name).sort();

  // Asked every run, even with nothing to send: the list is how Set up knows the wall is still checking in.
  const read = await listCloud(o);
  if (typeof read === "string") {
    log(MESSAGES[read as Exclude<CloudOutcome, "done">]);
    return { ...result, outcome: read };
  }
  const listed = read.names;
  if (!read.on && local.some((n) => !listed.has(n))) {
    log(MESSAGES["turned-off"]);
    return { ...result, outcome: "turned-off" };
  }

  for (const name of local) {
    if (listed.has(name)) {
      result.skipped += 1;
      continue;
    }
    if (result.sent + result.failed >= max) {
      result.deferred += 1;
      continue;
    }
    try {
      const bytes = await readFile(path.join(o.cache, name));
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) continue;
      const res = await call(o, "PUT", name, bytes);
      if (res.status === 201) result.sent += 1;
      else if (res.status === 200) result.skipped += 1;
      else if (res.status === 409) {
        // Turned off between the list and this photo: stop, the rest wait for it to be on again.
        log(MESSAGES["turned-off"]);
        return { ...result, outcome: "turned-off" };
      }
      else if (res.status === 507) {
        log(MESSAGES.full);
        return { ...result, outcome: "full" };
      }
      else {
        result.failed += 1;
        log(`could not back up ${name} to the cloud (HTTP ${res.status})`);
      }
    } catch {
      result.failed += 1;
      log(`could not back up ${name} to the cloud`);
    }
  }
  // Then the small copies the phones' Photos page shows (worker/photos-page.ts), for photos that are there without one.
  // Nothing is lost without them (the page shows the photo itself), so a failure here is not a failed backup.
  let small = 0;
  for (const name of read.on && read.thumbs ? local : []) {
    if (read.thumbs!.has(name) || small >= max) continue;
    const bytes = await readFile(path.join(o.cache, THUMBS_DIR, name)).catch(() => null);
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_THUMB_BYTES) continue;
    small += 1;
    const status = await call(o, "PUT", `thumbs/${name}`, bytes).then((r) => r.status, () => 0);
    if (status !== 200 && status !== 201) break;
  }
  if (result.sent > 0 || result.failed > 0 || result.deferred > 0) {
    log(`cloud backup: sent ${result.sent}, already there ${result.skipped}, failed ${result.failed}, next run ${result.deferred}`);
  }
  return result;
}

export interface CloudRestoreResult {
  outcome: CloudOutcome;
  /** Copied, or that would be copied in a dry run. */
  restored: string[];
  present: number;
  failed: number;
}

/** Puts photos from the cloud copy back into the cache, after a rebuilt Pi. Lists only, unless `copy`. */
export async function restoreFromCloud(o: CloudOptions & { copy: boolean }): Promise<CloudRestoreResult> {
  const log = o.log ?? (() => {});
  const result: CloudRestoreResult = { outcome: "done", restored: [], present: 0, failed: 0 };
  const read = await listCloud(o);
  if (typeof read === "string") {
    log(MESSAGES[read as Exclude<CloudOutcome, "done">].replace("cloud backup not written", "nothing restored"));
    return { ...result, outcome: read };
  }
  // A restore reads what is stored whether new copies are on or off.
  for (const name of [...read.names].sort()) {
    const dest = path.join(o.cache, name);
    if (await stat(dest).then(() => true, () => false)) {
      result.present += 1;
      continue;
    }
    if (!o.copy) {
      result.restored.push(name);
      continue;
    }
    const temp = path.join(o.cache, `.tmp-restore-${randomBytes(6).toString("hex")}`);
    try {
      const res = await call(o, "GET", name);
      if (res.status !== 200) throw new Error("not 200");
      const bytes = new Uint8Array(await res.arrayBuffer());
      // A whole JPEG starts FF D8 FF and ends FF D9: a cut-off download fails here rather than land half a photo.
      const n = bytes.byteLength;
      if (n < 5 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff || bytes[n - 2] !== 0xff || bytes[n - 1] !== 0xd9) {
        throw new Error("not a whole JPEG");
      }
      await writeFile(temp, bytes, { flag: "wx" });
      const handle = await open(temp, "r");
      await handle.sync().finally(() => handle.close());
      const when = timeFromName(name) ?? new Date();
      await utimes(temp, when, when);
      // Never over a photo that arrived meanwhile.
      if (await stat(dest).then(() => true, () => false)) {
        await unlink(temp);
        result.present += 1;
        continue;
      }
      await rename(temp, dest);
      result.restored.push(name);
    } catch {
      await unlink(temp).catch(() => {});
      result.failed += 1;
      log(`could not restore ${name}`);
    }
  }
  return result;
}
