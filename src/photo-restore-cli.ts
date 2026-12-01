import { restoreUploads } from "./photo-restore.js";

/**
 * Restore phone uploads and USB imports from the NAS backup (docs/photo-job.md, "Restoring after a rebuilt Pi").
 * Run on the Pi as the photo user:
 *   sudo -u mantel node /opt/mantel/dist/photo-restore-cli.js          lists what would come back
 *   sudo -u mantel node /opt/mantel/dist/photo-restore-cli.js --copy   copies it
 * Exit codes: 0 done, 1 some photos could not be copied, 2 the backup share is not mounted.
 */
const from = process.env.PHOTO_BACKUP_DIR || "/mnt/mantel-backup";
const to = process.env.PHOTO_CACHE_DIR || "/var/lib/mantel/photos";
const copy = process.argv.includes("--copy");
const r = await restoreUploads({ from, to, copy, log: (m) => console.log(`photo-restore: ${m}`) });
if (r.outcome === "no-share") process.exit(2);
for (const name of r.restored) console.log(`${copy ? "restored" : "would restore"} ${name}`);
console.log(`photo-restore: ${copy ? "restored" : "would restore"} ${r.restored.length}, already on the Pi ${r.present}, failed ${r.failed}${copy ? "" : " (nothing copied; add --copy)"}`);
process.exit(r.failed > 0 ? 1 : 0);
