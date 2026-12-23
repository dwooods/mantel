import { workerAccess } from "./config.js";
import { cloudBackupUploads } from "./photo-cloud-backup.js";
import { backupUploads } from "./photo-backup.js";
import { carryOriginals } from "./photo-originals.js";
import { originalsIn, syncPhotos } from "./photo-sync.js";
import { readPhotoJobStatus, writePhotoJobStatus } from "./wall-health.js";

/**
 * Run by a systemd timer on the Pi. Four parts, each optional except the cache:
 * - full-size photos added on a phone, carried to the NAS (needs the mirror and `PHOTO_REQUESTS_DIR`; on once the NAS
 *   script of docs/photo-job.md, "Full-size photos", has run);
 * - the NAS mirror (`PHOTO_SOURCE_DIR`); unset means a home with no NAS, and the mirror is off (David, 2026-12-06:
 *   Photos must work with no NAS, from phone uploads and USB imports alone);
 * - the folder backup of uploads (`PHOTO_BACKUP_DIR`: a NAS share, a USB drive, any folder holding `.mantel-backup`);
 * - the cloud backup of uploads (`PHOTO_CLOUD_BACKUP=on`, with the Worker address and token in the environment).
 * Exit codes: 0 done (or the NAS or the Worker is out of reach, which is normal), 1 some photos could not be
 * converted or backed up, or a cloud backup setting is wrong, 2 the source listed no photos while the cache had some (an
 * unmounted share looks like this), 64 no PHOTO_CACHE_DIR.
 */

function intEnv(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    console.error(`${name} must be a whole number from ${min} to ${max}`);
    process.exit(64);
  }
  return value;
}

const log = (message: string) => console.log(`photo-sync: ${message}`);
const source = process.env.PHOTO_SOURCE_DIR;
const dest = process.env.PHOTO_CACHE_DIR;
if (!dest) {
  console.error("PHOTO_CACHE_DIR is required");
  process.exit(64);
}
// A cloud backup setting that is wrong never stops the mirror or the folder backup: it is logged, the cloud part is
// skipped, and the run exits 1 so `systemctl status` shows it.
let cloudProblem: string | null = null;
let access = null;
const cloudSwitch = process.env.PHOTO_CLOUD_BACKUP ?? "";
if (cloudSwitch !== "" && cloudSwitch !== "on" && cloudSwitch !== "off") {
  cloudProblem = "PHOTO_CLOUD_BACKUP must be on or off";
} else if (cloudSwitch === "on") {
  try {
    access = workerAccess(process.env);
    if (!access) cloudProblem = "PHOTO_CLOUD_BACKUP=on needs MANTEL_WORKER_URL, MANTEL_ACCESS_CLIENT_ID and MANTEL_ACCESS_CLIENT_SECRET";
  } catch (error) {
    cloudProblem = (error as Error).message;
  }
}
if (cloudProblem) log(`cloud backup not written: ${cloudProblem}`);

// Before the mirror, which must not forget a photo deleted on the wall while its original is still on its way.
const originals = await carryOriginals({ cache: dest, source, share: process.env.PHOTO_REQUESTS_DIR || undefined, access, log, mirror: originalsIn }).catch(() => {
  log("full-size photos: this run's part failed");
  return null;
});

// No NAS: nothing to mirror. The cache is left exactly as it is (uploads and USB imports live there).
const result = source
  ? await syncPhotos({
      source,
      dest,
      maxEdge: intEnv("PHOTO_MAX_EDGE", 1920, 640, 4096),
      quality: intEnv("PHOTO_QUALITY", 85, 40, 95),
      requestsDir: process.env.PHOTO_REQUESTS_DIR || undefined,
      keepHidden: originals?.keepHidden,
      allowEmpty: process.argv.includes("--allow-empty"),
      log,
    })
  : undefined;

// Phone uploads and USB imports exist only on the Pi: copy them to the backup folder when it is there (src/photo-backup.ts).
// Independent of the mirror above, and a NAS that is off is normal (nothing is written, the next hour tries again).
const backupDir = process.env.PHOTO_BACKUP_DIR;
const backup = backupDir ? await backupUploads({ source: dest, dest: backupDir, log }) : undefined;

// And off-site, through the Worker (src/photo-cloud-backup.ts). Out of reach is normal too: the next hour tries again.
const cloud = access ? await cloudBackupUploads({ access, cache: dest, log }) : undefined;

const failed = (originals ? originals.failed : 1) + (result?.failed ?? 0) + (backup?.failed ?? 0) + (cloud?.failed ?? 0) + (cloudProblem ? 1 : 0);

// The run's result, for Manage's Photos tile through the wall's health report (src/wall-health.ts). A NAS out of reach
// stays exit 0 (normal for one run), but the tile can now see it, and how long since the NAS was last read.
const nas = !result ? "none" : result.unavailable ? "unreachable" : result.refusedEmpty ? "empty" : "ok";
const endedAt = Date.now();
try {
  const before = await readPhotoJobStatus(dest);
  await writePhotoJobStatus(dest, { at: endedAt, nas, nasOkAt: nas === "ok" ? endedAt : nas === "none" ? null : (before?.nasOkAt ?? null), failed });
} catch (error) {
  log(`status not written: ${(error as Error).message}`);
}
process.exit(result?.refusedEmpty ? 2 : failed > 0 ? 1 : 0);
