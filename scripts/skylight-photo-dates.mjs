#!/usr/bin/env node
/**
 * Dates the photos from a Skylight export (`skylight-mcp photos export`) by when they were added to Skylight.
 *
 * The export writes every file with the time it was downloaded, so all of them look like "today". Mantel orders
 * the slideshow (Chronological) and groups the Photos screen by a file's modified time, and the NAS copy and the
 * Pi job carry that time through. This sets each file's modified time from `created_at` in the export's
 * manifest.json, before the files are copied into the photo album.
 *
 * Run on the machine that holds the export, never on the Pi:
 *   node scripts/skylight-photo-dates.mjs ~/Pictures/skylight-export            (changes the times)
 *   node scripts/skylight-photo-dates.mjs ~/Pictures/skylight-export --dry-run  (only says what it would do)
 *
 * It touches only files inside the export's files/ folder that the manifest names, changes only their times (never
 * their bytes or names), and skips an entry it cannot read. Safe to run again.
 */
import { readFile, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The file an entry names, as a plain name inside files/, or null. Older exports wrote "files/<name>". */
export function entryFileName(file) {
  if (typeof file !== "string") return null;
  const name = file.startsWith("files/") ? file.slice("files/".length) : file;
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) return null;
  return name;
}

/** A created_at value as epoch milliseconds, or null when it is not a real date. */
export function entryTime(createdAt) {
  if (typeof createdAt !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(createdAt)) return null;
  const ms = Date.parse(createdAt);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Sets the times. Returns counts and one line per skipped entry (file names only, never captions).
 * `deps.utimes` and `deps.stat` are for tests.
 */
export async function run(exportDir, { dryRun = false, deps = { stat, utimes } } = {}) {
  const filesDir = path.join(exportDir, "files");
  let entries;
  try {
    entries = JSON.parse(await readFile(path.join(exportDir, "manifest.json"), "utf8"));
  } catch {
    throw new Error(`No readable manifest.json in ${exportDir}. Point this at the folder the export wrote.`);
  }
  if (!Array.isArray(entries)) throw new Error("manifest.json is not a list of items.");

  const result = { dated: 0, unchanged: 0, skipped: 0, notes: [] };
  for (const entry of entries) {
    const name = entryFileName(entry?.file);
    const ms = entryTime(entry?.created_at);
    if (!name || ms === null) {
      result.skipped++;
      result.notes.push(`skipped an entry with ${name ? "no usable date" : "no usable file name"}${name ? `: ${name}` : ""}`);
      continue;
    }
    const full = path.join(filesDir, name);
    const info = await deps.stat(full).catch(() => null);
    if (!info || !info.isFile()) {
      result.skipped++;
      result.notes.push(`skipped ${name}: not in files/`);
      continue;
    }
    if (Math.abs(info.mtimeMs - ms) < 1000) {
      result.unchanged++;
      continue;
    }
    if (!dryRun) {
      const when = new Date(ms);
      await deps.utimes(full, when, when);
    }
    result.dated++;
  }
  return result;
}

async function main(argv) {
  const args = argv.filter((a) => a !== "--dry-run");
  const dryRun = args.length !== argv.length;
  if (args.length !== 1 || args[0].startsWith("-")) {
    console.error("Usage: node scripts/skylight-photo-dates.mjs <export folder> [--dry-run]");
    return 2;
  }
  const dir = args[0] === "~" || args[0].startsWith("~/") ? path.join(process.env.HOME ?? "", args[0].slice(1)) : args[0];
  try {
    const r = await run(dir, { dryRun });
    for (const n of r.notes) console.log(n);
    console.log(`${dryRun ? "Would date" : "Dated"} ${r.dated}, already right ${r.unchanged}, skipped ${r.skipped}.`);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
