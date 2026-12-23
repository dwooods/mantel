import { createHash, randomBytes } from "node:crypto";
import { open, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * What came onto the wall, by fingerprint, so the same file is not added twice (David, 2026-12-01 for USB
 * imports; 2026-12-01 11:30 PM for phone uploads: "same file only", no lookalike matching).
 *
 * - A fingerprint is the file's size and a SHA-256 of its first and last 64 KB: not its name or path. The file
 *   is the one as it came in (the stick's file, the phone's bytes), never the wall's converted copy.
 * - Entries live in `.usb-imported.json` in the photo folder. The name predates phone uploads and is kept so the
 *   USB imports already recorded on the Pi still count. Hidden, so the grid and the photo job leave it alone;
 *   written through a temporary name the photo job clears if left behind.
 * - An entry counts only while its wall photo (`usb-…` or `upload-…`) is still in the folder, so deleting the
 *   photo on the wall lets it be added again.
 * - Both writers hold the PhotoAdder's lock while they check and record, so two adds never race on the file.
 */

export const LEDGER_NAME = ".usb-imported.json";
const EDGE_BYTES = 64 * 1024;
const WALL_NAME = /^(usb|upload)-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}\.jpg$/;

export interface LedgerEntry {
  /** The wall photo the file became. */
  name: string;
  size: number;
}

/** A file's fingerprint: its size and a SHA-256 of its first and last 64 KB. */
export async function fingerprint(file: string, size: number): Promise<string> {
  const h = createHash("sha256").update(`${size}:`);
  const fh = await open(file, "r");
  try {
    const head = Buffer.alloc(Math.min(EDGE_BYTES, size));
    await fh.read(head, 0, head.length, 0);
    h.update(head);
    if (size > EDGE_BYTES) {
      const n = Math.min(EDGE_BYTES, size - EDGE_BYTES);
      const tail = Buffer.alloc(n);
      await fh.read(tail, 0, n, size - n);
      h.update(tail);
    }
  } finally {
    await fh.close();
  }
  return h.digest("hex");
}

export class PhotoLedger {
  // Written out, not a parameter property, so a script can load this file as it is (scripts/phone-photos-chrome.mjs).
  private readonly o: { dir: string; log?: (message: string) => void };
  constructor(o: { dir: string; log?: (message: string) => void }) {
    this.o = o;
  }

  /** The entries whose wall photo is still in the folder. */
  async entries(): Promise<Map<string, LedgerEntry>> {
    const out = new Map<string, LedgerEntry>();
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path.join(this.o.dir, LEDGER_NAME), "utf8"));
    } catch {
      return out;
    }
    const items = raw && typeof raw === "object" ? (raw as { items?: unknown }).items : null;
    if (!items || typeof items !== "object") return out;
    let names: Set<string>;
    try {
      names = new Set(await readdir(this.o.dir));
    } catch {
      return out;
    }
    for (const [fp, v] of Object.entries(items as Record<string, unknown>)) {
      const e = v as Partial<LedgerEntry> | null;
      if (!/^[0-9a-f]{64}$/.test(fp) || !e || typeof e.name !== "string" || typeof e.size !== "number") continue;
      if (!WALL_NAME.test(e.name) || !names.has(e.name)) continue;
      out.set(fp, { name: e.name, size: e.size });
    }
    return out;
  }

  /** Adds one entry (dropping dead ones). A failure is logged, never thrown: the photo is on the wall either way. */
  async record(fp: string, entry: LedgerEntry, prefix: string): Promise<void> {
    const items = Object.fromEntries(await this.entries());
    items[fp] = entry;
    const temp = path.join(this.o.dir, `.tmp-${prefix}-ledger-${randomBytes(6).toString("hex")}.json`);
    try {
      await writeFile(temp, JSON.stringify({ v: 1, items }));
      await rename(temp, path.join(this.o.dir, LEDGER_NAME));
    } catch (e) {
      this.o.log?.(`${prefix}: could not record an added photo (${e instanceof Error ? e.message : e})`);
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  }
}
