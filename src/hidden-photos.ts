import { randomBytes } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Photos hidden from the wall (David, 2026-11-30: delete any photo on the wall). A NAS photo is mirrored by
 * the hourly photo job, so removing its cached copy would not last: the job would copy it back. The wall keeps
 * a list of hidden photos, by cache name (the path under the photo folder, "/" separated, as the job names
 * the copy), and the job skips them. The list lives in the photo folder as a dotfile, so no scan lists it.
 * The server adds to it; the job reads it and drops names whose source photo is gone.
 */
export const HIDDEN_FILE = ".hidden-photos.json";

/** More than this is not a list somebody built by tapping Delete; it is read as empty rather than trusted. */
const MAX_NAMES = 50000;

/** The same name however the platform separates folders. */
export function hiddenKey(name: string): string {
  return name.split(path.sep).join("/");
}

export async function readHidden(root: string): Promise<Set<string>> {
  let text: string;
  try {
    text = await readFile(path.join(root, HIDDEN_FILE), "utf8");
  } catch {
    return new Set();
  }
  try {
    const data: unknown = JSON.parse(text);
    if (!Array.isArray(data) || data.length > MAX_NAMES) return new Set();
    return new Set(data.filter((n): n is string => typeof n === "string" && n.length > 0 && n.length < 1024));
  } catch {
    return new Set();
  }
}

async function writeHidden(root: string, names: Set<string>): Promise<void> {
  const target = path.join(root, HIDDEN_FILE);
  // A temp name and a rename, so a reader never sees half a file.
  const temp = path.join(root, `.tmp-hidden-${randomBytes(6).toString("hex")}.json`);
  try {
    await writeFile(temp, JSON.stringify([...names].sort()));
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

/** Adds one photo to the list. Throws when the list cannot be written, so the caller never reports a hide that will not hold. */
export async function addHidden(root: string, name: string): Promise<void> {
  const names = await readHidden(root);
  const key = hiddenKey(name);
  if (names.has(key)) return;
  if (names.size >= MAX_NAMES) throw new Error("hidden list is full");
  names.add(key);
  await writeHidden(root, names);
}

/**
 * Drops the names whose source photo is gone from the NAS, so the list does not grow for ever and a new photo
 * that later takes the same name is shown. `present` holds the names the source lists now. Only the names it
 * removes are touched: the list is read again just before the write, so a photo hidden while the job ran stays.
 */
export async function pruneHidden(root: string, present: Set<string>): Promise<number> {
  const names = await readHidden(root);
  let dropped = 0;
  for (const name of [...names]) {
    if (!present.has(name)) {
      names.delete(name);
      dropped += 1;
    }
  }
  if (dropped === 0) return 0;
  await writeHidden(root, names);
  return dropped;
}
