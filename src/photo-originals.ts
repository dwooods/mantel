import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { WorkerAccess } from "./config.js";
import { REQUESTS_MARKER } from "./delete-requests.js";
import { readHidden } from "./hidden-photos.js";

/**
 * Full-size photos on their way to the NAS (David, 2026-12-23: "Build it into Mantel"). The wall shows a 1920 px copy;
 * the photo as the phone sent it goes into the family's photo folder on the NAS. Part of the hourly photo job.
 *
 * Where one waits: one added on the home Wi-Fi in `.originals/` in the photo folder (src/upload.ts), one added in the
 * phone app in the Worker's bucket (worker/photo-originals.ts). From there it is copied into `originals/` in the
 * requests share, a script on the NAS files it (deploy/nas/mantel-file-originals.sh), and the hourly mirror shows it.
 *
 * Properties this file exists to keep:
 * - A waiting photo is deleted only after the same bytes were read back from the mirror, so from the NAS's own disk.
 *   Its leaving the share proves nothing.
 * - A photo deleted on the wall (its name is on the hidden list) is not filed; one already filed is deleted on the NAS
 *   the way any NAS photo is (src/photo-sync.ts). `keepHidden` holds the names whose original may still turn up.
 * - Nothing is taken in unless the NAS script has run lately (its `originals-ready` file). A NAS that is only off
 *   changes nothing: what waits, waits.
 * - The token goes out only in the two Access headers, redirects are never followed, and no log line carries the host,
 *   the token or what the Worker said. One photo that fails never stops the others.
 */
export const ORIGINALS_DIR = ".originals";
/** Whether full-size photos are wanted, as the job last found. The file being there at all means they once were. */
export const ORIGINALS_STATE = ".originals.json";
export const SHARE_FOLDER = "originals";
export const READY_FILE = "originals-ready";
/** The NAS script runs hourly while the NAS is on; past this it was taken out of the task. */
const READY_MS = 3 * 86_400_000;
const STALE_TEMP_MS = 3_600_000;
/** Time for copying in one run, so a slow network leaves room for the rest of the job. */
export const BUDGET_MS = 10 * 60_000;
const ORIGINAL = /^(upload-\d{8}-\d{6}-[0-9a-f]{6})\.(jpg|heic)$/;
const WALL_NAME = /^upload-\d{8}-\d{6}-[0-9a-f]{6}\.jpg$/;
const MD5 = /^[0-9a-f]{32}$/;

/** The wall's own name for the photo an original belongs to, or null when the file name isn't an original's. */
export function wallNameOf(original: string): string | null {
  const m = ORIGINAL.exec(original);
  return m ? `${m[1]}.jpg` : null;
}
export const originalName = (wallName: string, kind: "jpeg" | "heic"): string => `${wallName.slice(0, -".jpg".length)}.${kind === "heic" ? "heic" : "jpg"}`;

async function readState(cache: string): Promise<boolean | null> {
  try {
    return (JSON.parse(await readFile(path.join(cache, ORIGINALS_STATE), "utf8")) as { on?: unknown } | null)?.on === true;
  } catch {
    return null;
  }
}
export const originalsWanted = async (cache: string): Promise<boolean> => (await readState(cache)) === true;
/** True once the NAS has ever taken originals here: a photo deleted on the wall may have one. */
export const originalsKnown = async (cache: string): Promise<boolean> => (await readState(cache)) !== null;

async function writeState(cache: string, on: boolean): Promise<void> {
  if ((await readState(cache)) === on) return;
  const temp = path.join(cache, `.tmp-originals-${randomBytes(6).toString("hex")}.json`);
  try {
    await writeFile(temp, JSON.stringify({ on }));
    await rename(temp, path.join(cache, ORIGINALS_STATE));
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

export interface OriginalsOptions {
  /** The photo cache (`PHOTO_CACHE_DIR`). */
  cache: string;
  /** The mirror of the NAS photo folder (`PHOTO_SOURCE_DIR`), read only. */
  source?: string;
  /** The requests share (`PHOTO_REQUESTS_DIR`). */
  share?: string;
  access?: WorkerAccess | null;
  log?: (message: string) => void;
  budgetMs?: number;
  /** Test hooks. */
  fetch?: typeof fetch;
  now?: () => number;
}

export interface OriginalsResult {
  /** "unknown": the NAS is out of reach, so nothing was decided. */
  state: "on" | "off" | "unknown";
  /** Seen whole on the NAS, and their waiting copy deleted. */
  filed: number;
  /** Put into the share this run. */
  sent: number;
  /** Still waiting for the NAS or for the next run. */
  waiting: number;
  failed: number;
  /** Hidden names the mirror must not forget yet. */
  keepHidden: Set<string>;
}

interface Item {
  name: string;
  wall: string;
  size: number;
  md5: () => Promise<string>;
  read: () => Promise<Readable>;
  drop: () => Promise<void>;
}

async function md5Of(file: string): Promise<string> {
  const h = createHash("md5");
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("hex");
}

async function localItems(cache: string): Promise<Item[]> {
  const dir = path.join(cache, ORIGINALS_DIR);
  const out: Item[] = [];
  for (const name of (await readdir(dir).catch(() => [] as string[])).sort()) {
    const wall = wallNameOf(name);
    const file = path.join(dir, name);
    const info = wall ? await stat(file).catch(() => null) : null;
    if (!wall || !info?.isFile()) continue;
    out.push({ name, wall, size: info.size, md5: () => md5Of(file), read: async () => createReadStream(file), drop: () => unlink(file) });
  }
  return out;
}

function caller(o: OriginalsOptions, access: WorkerAccess) {
  return (method: string, rest: string, body?: string): Promise<Response> =>
    (o.fetch ?? fetch)(`${access.baseUrl}/app/photo-originals${rest}`, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(180_000),
      headers: { "CF-Access-Client-Id": access.clientId, "CF-Access-Client-Secret": access.clientSecret, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body }),
    });
}

/** The full-size photos waiting in the cloud, or null when the Worker could not say. */
async function cloudItems(call: ReturnType<typeof caller>): Promise<Item[] | null> {
  let list: unknown;
  try {
    const res = await call("GET", "");
    // An older Worker has no such address, and one with no bucket has none waiting.
    if (res.status === 404 || res.status === 503) return [];
    if (res.status !== 200) return null;
    list = ((await res.json()) as { originals?: unknown } | null)?.originals;
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const out: Item[] = [];
  for (const v of list as { name?: unknown; size?: unknown; md5?: unknown }[]) {
    const name = typeof v?.name === "string" ? v.name : "";
    const wall = wallNameOf(name);
    if (!wall || typeof v.size !== "number" || typeof v.md5 !== "string" || !MD5.test(v.md5)) continue;
    const md5 = v.md5;
    out.push({
      name,
      wall,
      size: v.size,
      md5: async () => md5,
      read: async () => {
        const res = await call("GET", `/${name}`);
        if (res.status !== 200 || !res.body) throw new Error("not 200");
        return Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
      },
      drop: async () => {
        if ((await call("DELETE", `/${name}`)).status !== 200) throw new Error("not 200");
      },
    });
  }
  return out;
}

/** Copies one into the share under a hidden name, and gives it its own only once it is whole. */
async function handOver(item: Item, folder: string): Promise<void> {
  const temp = path.join(folder, `.tmp-original-${randomBytes(6).toString("hex")}`);
  const h = createHash("md5");
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      h.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(await item.read(), count, createWriteStream(temp, { flags: "wx" }));
    if (size !== item.size || h.digest("hex") !== (await item.md5())) throw new Error("not whole");
    const handle = await open(temp, "r+");
    await handle.sync().finally(() => handle.close());
    await rename(temp, path.join(folder, item.name));
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

/** Originals on the NAS by file name, wherever in the photo folder the family keeps them now. */
export type MirrorIndex = Map<string, string[]>;

export async function carryOriginals(o: OriginalsOptions & { mirror: (source: string) => Promise<MirrorIndex> }): Promise<OriginalsResult> {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  const started = now();
  const result: OriginalsResult = { state: "unknown", filed: 0, sent: 0, waiting: 0, failed: 0, keepHidden: new Set() };

  if (!o.share || !o.source) result.state = "off";
  else if (await stat(path.join(o.share, REQUESTS_MARKER)).then((i) => i.isFile(), () => false)) {
    const ready = await stat(path.join(o.share, READY_FILE)).catch(() => null);
    result.state = ready && now() - ready.mtimeMs < READY_MS ? "on" : "off";
  }
  // A home that never had this keeps no file about it, and its Worker isn't told.
  const known = await originalsKnown(o.cache);
  const call = o.access ? caller(o, o.access) : null;
  if (result.state === "on" || (result.state === "off" && known)) {
    await writeState(o.cache, result.state === "on").catch(() => log("full-size photos: could not write down whether they are wanted"));
    // Told every run; a Worker that can't be reached hears it the next time.
    await call?.("PUT", "/state", JSON.stringify({ on: result.state === "on" })).catch(() => undefined);
  }
  if (!known && result.state !== "on") return result;

  const hidden = await readHidden(o.cache);
  const cloud = call ? await cloudItems(call) : [];
  const items = [...(await localItems(o.cache)), ...(cloud ?? [])];
  // An original that can't be ruled out keeps its photo's name on the hidden list.
  if (cloud === null) for (const n of hidden) if (WALL_NAME.test(n)) result.keepHidden.add(n);
  for (const i of items) if (hidden.has(i.wall)) result.keepHidden.add(i.wall);

  let mirror: MirrorIndex | null = null;
  if (result.state === "on") mirror = await o.mirror(o.source!).catch(() => null);
  if (!mirror) {
    result.waiting = items.length;
    if (items.length > 0) log(`full-size photos: ${items.length} waiting for the NAS`);
    return result;
  }

  const folder = path.join(o.share!, SHARE_FOLDER);
  try {
    await mkdir(folder, { recursive: true });
    for (const n of await readdir(folder)) {
      if (!n.startsWith(".tmp-original-")) continue;
      const info = await stat(path.join(folder, n)).catch(() => null);
      if (info && now() - info.mtimeMs > STALE_TEMP_MS) await unlink(path.join(folder, n)).catch(() => undefined);
    }
  } catch {
    log("full-size photos: the requests share can't be written");
    return { ...result, waiting: items.length, failed: 1 };
  }

  for (const item of items) {
    const inShare = path.join(folder, item.name);
    try {
      if (hidden.has(item.wall)) {
        // Deleted on the wall. The name stays hidden one more run, in case the NAS was filing it just now.
        await unlink(inShare).catch(() => undefined);
        await item.drop();
        continue;
      }
      const onNas = mirror.get(item.name) ?? [];
      if (onNas.length > 0) {
        const want = await item.md5();
        let same = false;
        for (const file of onNas) same ||= (await stat(file)).size === item.size && (await md5Of(file)) === want;
        if (!same) throw new Error("differs");
        await item.drop();
        result.filed += 1;
        continue;
      }
      const there = await stat(inShare).catch(() => null);
      if (there?.size === item.size || now() - started > (o.budgetMs ?? BUDGET_MS)) {
        result.waiting += 1;
        continue;
      }
      await handOver(item, folder);
      result.sent += 1;
    } catch {
      result.failed += 1;
      log(`full-size photos: could not carry ${item.name}; it is kept where it was`);
    }
  }
  if (result.filed + result.sent + result.waiting + result.failed > 0) {
    log(`full-size photos: on the NAS ${result.filed}, sent ${result.sent}, waiting ${result.waiting}, failed ${result.failed}`);
  }
  return result;
}
