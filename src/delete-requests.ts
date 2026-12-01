import { randomBytes } from "node:crypto";
import { rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Requests for the NAS to delete the original of a photo hidden on the wall (David, 2026-11-30: delete from the
 * NAS too, so the same photo can be added back later and show up). The Pi cannot touch the NAS photo folder, so
 * the photo job writes a plain list into a small share the Pi may write to, and a script on the NAS, which owns
 * the photos, does the deleting (deploy/nas/mantel-delete-requests.sh).
 *
 * The file is text, one request per line: the path under the photo folder, a tab, the photo's modification time in
 * whole seconds as the Pi's mirror shows it. The NAS deletes only a file whose time still matches, so a different
 * photo that took the same name in the meantime survives. The job rewrites the whole file on each run, so a
 * request disappears once the original is gone (the job then drops the hidden name too).
 */
export const REQUESTS_FILE = "delete-requests.txt";
/** The NAS puts this file in the requests share. Without it the folder is not that share (an unmounted share is an
 * empty folder on the Pi's own disk), and nothing is written. */
export const REQUESTS_MARKER = ".mantel-requests";
export const REQUESTS_HEADER = "# mantel delete requests v1";
/** A cap on one file: it is what the NAS script would have to trust. */
export const MAX_REQUESTS = 200;

export interface DeleteRequest {
  /** Path under the photo folder, "/" separated. */
  path: string;
  /** Modification time of the source photo, whole seconds. */
  mtimeSeconds: number;
}

/** A path safe to put in a one-line-per-request file and to hand to a script that deletes. */
export function requestablePath(rel: string): boolean {
  if (rel.length === 0 || rel.length > 400) return false;
  if (rel.startsWith("/")) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(rel)) return false;
  return rel.split("/").every((part) => part !== "" && part !== "." && part !== ".." && !part.startsWith("."));
}

export type RequestsOutcome = "written" | "no-share" | "failed";

/**
 * Writes the list. Returns "no-share" when the marker is missing, and "failed" when the write did not hold; the
 * caller logs either and carries on, since a missing request only delays the NAS deleting.
 */
export async function writeDeleteRequests(dir: string, requests: DeleteRequest[]): Promise<RequestsOutcome> {
  try {
    const marker = await stat(path.join(dir, REQUESTS_MARKER));
    if (!marker.isFile()) return "no-share";
  } catch {
    return "no-share";
  }
  const lines = requests
    .filter((r) => requestablePath(r.path) && Number.isInteger(r.mtimeSeconds) && r.mtimeSeconds > 0)
    .sort((a, b) => a.path.localeCompare(b.path))
    .slice(0, MAX_REQUESTS)
    .map((r) => `${r.path}\t${r.mtimeSeconds}`);
  const text = `${[REQUESTS_HEADER, ...lines].join("\n")}\n`;
  const temp = path.join(dir, `.tmp-requests-${randomBytes(6).toString("hex")}`);
  try {
    await writeFile(temp, text);
    await rename(temp, path.join(dir, REQUESTS_FILE));
    return "written";
  } catch {
    await unlink(temp).catch(() => undefined);
    return "failed";
  }
}
