import { workerAccess } from "./config.js";
import { restoreFromCloud } from "./photo-cloud-backup.js";
import { restoreUploads } from "./photo-restore.js";

/**
 * Restore phone uploads and USB imports after a rebuilt Pi (docs/photo-job.md, "Restoring after a rebuilt Pi").
 * From the backup folder (the NAS share), or with --cloud from the Worker's cloud copy. Run on the Pi as the photo user:
 *   sudo -u mantel node /opt/mantel/dist/photo-restore-cli.js                  lists what would come back from the folder
 *   sudo -u mantel node /opt/mantel/dist/photo-restore-cli.js --copy           copies it
 * For --cloud, the Worker address and token come from /etc/mantel-access.env (root-only), so run it through systemd-run;
 * docs/photo-job.md has the exact command.
 * Exit codes: 0 done, 1 some photos could not be copied, 2 the backup is not there (share not mounted; Worker with no
 * bucket, out of reach or refusing the token), 64 a setting is wrong.
 */
const to = process.env.PHOTO_CACHE_DIR || "/var/lib/mantel/photos";
const copy = process.argv.includes("--copy");
const log = (m: string) => console.log(`photo-restore: ${m}`);

let r: { outcome: string; restored: string[]; present: number; failed: number };
if (process.argv.includes("--cloud")) {
  let access;
  try {
    access = workerAccess(process.env);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(64);
  }
  if (!access) {
    console.error("--cloud needs MANTEL_WORKER_URL, MANTEL_ACCESS_CLIENT_ID and MANTEL_ACCESS_CLIENT_SECRET");
    process.exit(64);
  }
  r = await restoreFromCloud({ access, cache: to, copy, log });
} else {
  const from = process.env.PHOTO_BACKUP_DIR || "/mnt/mantel-backup";
  r = await restoreUploads({ from, to, copy, log });
}
if (r.outcome !== "done") process.exit(2);
for (const name of r.restored) console.log(`${copy ? "restored" : "would restore"} ${name}`);
console.log(`photo-restore: ${copy ? "restored" : "would restore"} ${r.restored.length}, already on the Pi ${r.present}, failed ${r.failed}${copy ? "" : " (nothing copied; add --copy)"}`);
process.exit(r.failed > 0 ? 1 : 0);
