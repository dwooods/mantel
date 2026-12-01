import { backupUploads } from "./photo-backup.js";
import { syncPhotos } from "./photo-sync.js";

/**
 * Run by a systemd timer on the Pi. Exit codes: 0 done (or the NAS is off, which
 * is normal), 1 some photos could not be converted, 2 the source listed no
 * photos while the cache had some (an unmounted share looks like this).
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

const source = process.env.PHOTO_SOURCE_DIR;
const dest = process.env.PHOTO_CACHE_DIR;
if (!source || !dest) {
  console.error("PHOTO_SOURCE_DIR and PHOTO_CACHE_DIR are required");
  process.exit(64);
}

const result = await syncPhotos({
  source,
  dest,
  maxEdge: intEnv("PHOTO_MAX_EDGE", 1920, 640, 4096),
  quality: intEnv("PHOTO_QUALITY", 85, 40, 95),
  requestsDir: process.env.PHOTO_REQUESTS_DIR || undefined,
  allowEmpty: process.argv.includes("--allow-empty"),
  log: (message) => console.log(`photo-sync: ${message}`),
});

// Phone uploads and USB imports exist only on the Pi: copy them to the NAS share when it is there (src/photo-backup.ts).
// Independent of the mirror above, and a NAS that is off is normal (nothing is written, the next hour tries again).
const backupDir = process.env.PHOTO_BACKUP_DIR;
const backup = backupDir
  ? await backupUploads({ source: dest, dest: backupDir, log: (message) => console.log(`photo-sync: ${message}`) })
  : undefined;

process.exit(result.refusedEmpty ? 2 : result.failed > 0 || (backup?.failed ?? 0) > 0 ? 1 : 0);
