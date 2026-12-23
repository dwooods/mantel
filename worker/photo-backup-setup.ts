import { sameOrigin } from "./events";
import type { Env } from "./env";
import { escape, statusMeta, switchRow } from "./page-shell";
import { backupStatus, setBackupOn, type BackupStatus } from "./photo-backup";
import { FREE_BYTES, sizeWords, STOP_ALL } from "./photo-storage";
import { ago, type Row } from "./setup-status";

/**
 * Set up's Photos tab and status tile for the off-site photo backup (David, 2026-12-06: "Yes, as a follow-up PR").
 *
 * - The tab shows whether the backup is connected, on or off, how many photos are stored, the newest one's day and
 *   when the wall last checked in, then one Off / On choice and one Save (David, 2026-12-04: settings that aren't
 *   Skylight writes save with one Save on the same page, no preview).
 * - Saving is a person only, from this Worker's own page (Origin checked), with a fixed form value. Off stops new
 *   copies; nothing stored is deleted, and there is no way to delete from here.
 * - Making the bucket is not here: it is a deploy step, because doing it from the phone would mean giving the Worker
 *   an account key that can make and delete buckets.
 */
export const PHOTO_BACKUP_SETUP = "/app/setup/photo-backup";
/** The job runs hourly; past this the wall has missed at least two runs. */
const WALL_STALE_MS = 3 * 3_600_000;
const MAX_BODY = 200;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Nov 29, 2026" from `upload-20261129-…`; null when the name has no real day. */
export function dayFromName(name: string): string | null {
  const m = /^(?:upload|usb)-(\d{4})(\d{2})(\d{2})-/.exec(name);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${MONTHS[mo - 1]} ${d}, ${y}`;
}

const photos = (n: number) => `${n} photo${n === 1 ? "" : "s"}`;

export function photoBackupRow(s: BackupStatus, now: number): Row {
  const href = "/app/setup?tab=photos";
  const name = "Photo backup";
  if (s.state === "not_set_up") return { name, href, level: "off", words: "No backup storage is connected yet." };
  if (s.state === "unreadable") return { name, href, level: "bad", words: "The backup couldn't be read just now." };
  if (!s.on) return { name, href, level: "off", words: `Turned off. ${photos(s.count)} kept.` };
  if (s.wallCheckedAt === null) return { name, href, level: "bad", words: `On, but the wall hasn't checked in yet. ${photos(s.count)} stored.` };
  if (s.bytes > STOP_ALL * 0.9) return { name, href, level: "bad", words: s.bytes > STOP_ALL * 0.99 ? "Storage is full. No new photos are taken." : `Storage is nearly full: ${sizeWords(s.bytes)} of ${sizeWords(STOP_ALL)}.` };
  const quiet = now - s.wallCheckedAt;
  return quiet > WALL_STALE_MS
    ? { name, href, level: "bad", words: `The wall last checked in ${ago(quiet)}. Check that it is on and online.` }
    : { name, href, level: "ok", words: `On. ${photos(s.count)} stored.` };
}

export function photoBackupPanel(s: BackupStatus, now: number, saved: boolean): string {
  const intro =
    `<p>This is where photos added on a phone wait for the wall, and where the wall copies the ones added at home, once an hour. ` +
    `These are small copies, and they stay, even when a photo is deleted on the wall. A full-size photo waits here only until it is on the NAS.</p>`;
  if (s.state === "not_set_up") {
    return `<h2>Photo backup</h2>${intro}<p class="status-line">${statusMeta("off", "No backup storage is connected yet. Connecting it is a one-time step on the computer that sets up Mantel (docs/photo-job.md, \"Cloud backup\").")}</p>`;
  }
  if (s.state === "unreadable") return `<h2>Photo backup</h2>${intro}<p class="error">The backup couldn't be read just now. Try Refresh.</p>`;
  const row = photoBackupRow(s, now);
  const newest = s.newest ? dayFromName(s.newest) : null;
  return (
    `<h2>Photo backup</h2>${saved ? `<p class="done">Saved.</p>` : ""}${intro}` +
    `<p class="status-line">${statusMeta(row.level, row.words)}</p>` +
    `<dl><dt>Photos stored</dt><dd>${escape(String(s.count))}</dd>` +
    `<dt>Storage used</dt><dd>${escape(sizeWords(s.bytes))}. Mantel stops at ${escape(sizeWords(STOP_ALL))}, under the ${escape(sizeWords(FREE_BYTES).replace(".0", ""))} that cost nothing.</dd>` +
    (s.originals.on || s.originals.count ? `<dt>Full-size photos waiting for the NAS</dt><dd>${escape(String(s.originals.count))}</dd>` : "") +
    `<dt>Newest</dt><dd>${escape(newest ?? "None yet")}</dd>` +
    `<dt>Wall last checked in</dt><dd>${escape(s.wallCheckedAt === null ? "Not yet" : ago(now - s.wallCheckedAt))}</dd></dl>` +
    `<form method="post" action="${PHOTO_BACKUP_SETUP}"><input type="hidden" name="on" value="off"><div class="card">${switchRow("on", "Keep new photos", s.on)}` +
    `<p class="note">Off stops new copies, and stops phones adding photos in this app. Small copies already stored stay.</p></div>` +
    `<button type="submit" class="btn main">Save</button></form>`
  );
}

/** POST only: save On or Off, then back to the Photos tab. A signed-in person only. */
export async function handlePhotoBackupSetup(request: Request, env: Env, user: string | null): Promise<Response> {
  const plain = (status: number, body: string, extra: Record<string, string> = {}) =>
    new Response(body, { status, headers: { "Cache-Control": "no-store", ...extra } });
  if (request.method !== "POST") return plain(405, "Method not allowed", { Allow: "POST" });
  if (!user) return plain(403, "Manage is for a signed-in family member.");
  if (!sameOrigin(request)) return plain(403, "Request refused.");
  if (!(request.headers.get("Content-Type") ?? "").startsWith("application/x-www-form-urlencoded")) return plain(400, "Bad request.");
  const text = await request.text();
  const value = text.length <= MAX_BODY ? new URLSearchParams(text).getAll("on").pop() : null;
  if (value !== "on" && value !== "off") return plain(400, "Bad request.");
  try {
    if (!(await setBackupOn(env, value === "on"))) return plain(503, "No backup storage is connected yet.");
  } catch {
    return plain(502, "The backup couldn't be saved just now.");
  }
  return new Response(null, { status: 303, headers: { Location: "/app/setup?tab=photos&m=photo_saved", "Cache-Control": "no-store" } });
}

export { backupStatus };
