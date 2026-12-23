import { open, readdir, readFile, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { WorkerAccess } from "./config.js";
import { addHidden } from "./hidden-photos.js";
import { originalsKnown } from "./photo-originals.js";
import { PhotoLedger } from "./photo-ledger.js";
import { timeFromName } from "./photo-restore.js";
import type { PhotoAdder } from "./upload.js";

/**
 * Photos added on a phone away from home, the wall's side (David, 2026-12-23: "Added photos, from anywhere";
 * worker/photos.ts has the Worker's). Once a minute this server asks Mantel's own Worker which photos are waiting,
 * downloads each into the photo folder under the name it already has, and says which added photos the wall holds.
 *
 * Properties this file exists to keep:
 * - Only photos the Worker lists as waiting come down, and each one once. One deleted on the wall never comes back:
 *   a photo is written down as taken before the Worker is told, so a lost answer can't bring it round again.
 * - The wall says what it holds before it clears a photo's mark, so a phone never sees the photo vanish in between.
 * - The same rules as a photo added at home: the adder's one lock, its free-space floor, its small copy, and its
 *   ledger, so a file already added at home doesn't show twice.
 * - A photo lands whole or not at all: checked as a complete JPEG, through a hidden temporary name.
 * - Fixed https host, the token in the two Access headers only, redirects never followed. No log line carries the
 *   host, the token or what the Worker said.
 * - Never throws. A Worker that can't be reached, has no storage or is older than this only means trying again later.
 */
export const PHONE_PHOTOS_POLL_MS = 60_000;
/** Downloads a round, so a big batch leaves the folder's lock free for a phone at home between rounds. */
export const MAX_PER_ROUND = 20;
/** A photo that keeps failing is left alone after this many tries, until the server restarts. */
export const MAX_TRIES = 5;
export const TAKEN_FILE = ".phone-photos-taken.json";
const NAME = /^(?:upload|usb)-\d{8}-\d{6}-[0-9a-f]{6}\.jpg$/;
const PRINT = /^[0-9a-f]{64}$/;
const MAX_BYTES = 15 * 1024 * 1024;

interface Waiting {
  name: string;
  print: string | null;
  size: number;
}

export interface PhonePhotosOptions extends WorkerAccess {
  dir: string;
  adder: PhotoAdder;
  onAdded?: () => void;
  log?: (message: string) => void;
  fetchFn?: typeof fetch;
}

const exists = (file: string): Promise<boolean> => stat(file).then(() => true, () => false);

function isWholeJpeg(b: Uint8Array): boolean {
  const n = b.byteLength;
  return n > 4 && n <= MAX_BYTES && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && b[n - 2] === 0xff && b[n - 1] === 0xd9;
}

export class PhonePhotos {
  private readonly ledger: PhotoLedger;
  private readonly fetchFn: typeof fetch;
  private readonly tries = new Map<string, number>();
  /** The names last told to the Worker, so an unchanged wall says nothing. */
  private told: string | null = null;
  private polling: Promise<void> | null = null;

  constructor(private readonly o: PhonePhotosOptions) {
    this.ledger = new PhotoLedger({ dir: o.dir, log: o.log });
    this.fetchFn = o.fetchFn ?? fetch;
  }

  start(everyMs = PHONE_PHOTOS_POLL_MS): void {
    void this.poll();
    setInterval(() => void this.poll(), everyMs).unref();
  }

  /** One round; overlapping calls share it. */
  poll(): Promise<void> {
    this.polling ??= this.round()
      .catch(() => undefined)
      .finally(() => {
        this.polling = null;
      });
    return this.polling;
  }

  private call(method: string, where: string, body?: unknown): Promise<Response> {
    return this.fetchFn(`${this.o.baseUrl}${where}`, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(60_000),
      headers: {
        Accept: "application/json",
        "CF-Access-Client-Id": this.o.clientId,
        "CF-Access-Client-Secret": this.o.clientSecret,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  private async round(): Promise<void> {
    const res = await this.call("GET", "/app/photo-inbox");
    if (res.status !== 200) return;
    const list = ((await res.json()) as { waiting?: unknown } | null)?.waiting;
    if (!Array.isArray(list)) return;
    const waiting: Waiting[] = [];
    for (const v of list as Partial<Record<keyof Waiting, unknown>>[]) {
      if (typeof v?.name !== "string" || !NAME.test(v.name)) continue;
      const known = typeof v.print === "string" && PRINT.test(v.print) && typeof v.size === "number" && v.size > 0;
      waiting.push({ name: v.name, print: known ? (v.print as string) : null, size: known ? (v.size as number) : 0 });
    }

    // Written down until the Worker stops listing it, then forgotten.
    const before = await this.readTaken();
    const taken = new Set(waiting.filter((w) => before.has(w.name)).map((w) => w.name));
    if (taken.size !== before.size) await this.writeTaken(taken);
    let came = 0;
    let tried = 0;
    for (const w of waiting) {
      if (taken.has(w.name)) continue;
      if (tried >= MAX_PER_ROUND) break;
      if ((this.tries.get(w.name) ?? 0) >= MAX_TRIES) continue;
      if (!this.o.adder.claim()) break; // a photo is being added at home: next round
      try {
        if (!(await this.o.adder.roomLeft())) {
          this.o.log?.("phone photos: no room left for new photos");
          break;
        }
        tried += 1;
        const again = w.print !== null && (await this.ledger.entries()).has(w.print);
        if (!again && !(await exists(path.join(this.o.dir, w.name)))) {
          await this.fetchInto(w);
          came += 1;
        } else if (again && (await originalsKnown(this.o.dir))) {
          // The wall shows this file under another name, so nothing may arrive under this one: not its original either.
          await addHidden(this.o.dir, w.name);
        }
        taken.add(w.name);
        await this.writeTaken(taken);
        this.tries.delete(w.name);
      } catch {
        this.tries.set(w.name, (this.tries.get(w.name) ?? 0) + 1);
        this.o.log?.(`phone photos: could not add ${w.name}`);
      } finally {
        this.o.adder.release();
      }
    }
    if (came > 0) {
      this.o.log?.(`phone photos: added ${came}`);
      this.o.onAdded?.();
    }

    if (!(await this.tell())) return;
    for (const name of taken) await this.call("POST", "/app/photo-inbox/taken", { name });
  }

  /** Says which added photos are on the wall, when that changed. False when the Worker didn't take it. */
  private async tell(): Promise<boolean> {
    const names = (await readdir(this.o.dir)).filter((n) => NAME.test(n)).sort();
    const key = names.join("\n");
    if (key === this.told) return true;
    const res = await this.call("PUT", "/app/photo-inbox/wall", { names });
    if (res.status !== 200) return false;
    this.told = key;
    return true;
  }

  private async fetchInto(w: Waiting): Promise<void> {
    const res = await this.call("GET", `/app/photo-backup/${w.name}`);
    if (res.status !== 200) throw new Error("not 200");
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!isWholeJpeg(bytes)) throw new Error("not a whole JPEG");
    const temp = path.join(this.o.dir, `.tmp-phone-${randomBytes(6).toString("hex")}.jpg`);
    try {
      await writeFile(temp, bytes, { flag: "wx" });
      const handle = await open(temp, "r");
      await handle.sync().finally(() => handle.close());
      const when = timeFromName(w.name) ?? new Date();
      await utimes(temp, when, when);
      await this.o.adder.makeThumb(temp, w.name);
      await rename(temp, path.join(this.o.dir, w.name));
    } finally {
      await unlink(temp).catch(() => undefined);
    }
    if (w.print) await this.ledger.record(w.print, { name: w.name, size: w.size }, "phone");
  }

  private async readTaken(): Promise<Set<string>> {
    try {
      const v: unknown = JSON.parse(await readFile(path.join(this.o.dir, TAKEN_FILE), "utf8"));
      return new Set(Array.isArray(v) ? v.filter((n): n is string => typeof n === "string" && NAME.test(n)) : []);
    } catch {
      return new Set();
    }
  }

  private async writeTaken(names: Set<string>): Promise<void> {
    const temp = path.join(this.o.dir, `.tmp-phone-${randomBytes(6).toString("hex")}.json`);
    try {
      await writeFile(temp, JSON.stringify([...names]));
      await rename(temp, path.join(this.o.dir, TAKEN_FILE));
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  }
}
