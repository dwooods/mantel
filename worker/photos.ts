/**
 * Photos from a phone, wherever it is (David, 2026-12-23: "Added photos, from anywhere"). They live in the same private
 * R2 bucket as the wall's own backup (photo-backup.ts), under the same kind of name, so the wall's hourly backup and a
 * restore see one set of photos. NAS photos never come here.
 *
 *   photos/<name>   the photo (add only; the wall's backup writes here too)
 *   thumbs/<name>   its small copy, for the phone's grid
 *   inbox/<name>    "the wall hasn't got this one yet"; goes when the wall says it has it
 *   seen/<print>    which photo a file became, so the same file isn't added twice
 *   settings/on-wall.json   the added photos on the wall now, as the wall last said
 *
 * Properties this file exists to keep:
 * - A phone's photo is stored whole before its inbox mark, so the wall is never sent for one that isn't there.
 * - The same file sent again (a double tap, or a retry after a lost answer) is one photo: its print is claimed before
 *   anything is stored. A file whose photo was taken off the wall may be added again.
 * - A photo deleted on the wall leaves the phones' grid, and never goes back to the wall: only an inbox mark sends a
 *   photo there, and the wall clears it. Its stored copy stays, as the backup's always have (David, 2026-12-06).
 * - The wall's half is for its service token only; a phone's half is for a signed-in person only (photos-page.ts).
 * - Its full size, when the wall has a NAS for it, comes after and apart from it (photo-originals.ts).
 * - Turned off on Manage means nothing new is stored, from a phone either.
 * - Nothing from R2 or from a request is echoed in an error.
 */
import type { Env } from "./env";
import { readBody } from "./events";
import { cleanJpeg } from "./jpeg";
import { newPhotoName, stampOf } from "./photo-name";
import { bytesStored, noteStored, STOP_ALL } from "./photo-storage";
import { backupIsOn, isBackupName, listNames, MAX_LIST, PHOTOS, THUMBS } from "./photo-backup";

const INBOX = "inbox/";
const SEEN = "seen/";
const ON_WALL_KEY = "settings/on-wall.json";
export const MAX_PHOTO = 6 * 1024 * 1024;
export const MAX_THUMB = 400 * 1024;
/** The page draws at most 1920; a little room for rounding. */
const MAX_EDGE = 2048;
/** A claim this old whose photo never arrived was a send that broke off: the file may be sent again. */
const CLAIM_MS = 2 * 60_000;
const PRINT = /^[0-9a-f]{64}$/;
/** 50,000 names of 34 characters, quoted. */
const MAX_REPORT = 2 * 1024 * 1024;

interface Waiting {
  name: string;
  print: string;
  size: number;
}

async function listWaiting(bucket: R2Bucket): Promise<Waiting[]> {
  const out: Waiting[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: INBOX, cursor, limit: 1000, include: ["customMetadata"] });
    for (const o of page.objects) {
      const name = o.key.slice(INBOX.length);
      if (isBackupName(name)) out.push({ name, print: o.customMetadata?.print ?? "", size: Number(o.customMetadata?.size ?? 0) });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && out.length < MAX_LIST);
  return out;
}

/** The added photos the wall last said it has; null until it has said. */
async function onWall(bucket: R2Bucket): Promise<Set<string> | null> {
  const o = await bucket.get(ON_WALL_KEY);
  if (!o) return null;
  try {
    const names = (JSON.parse(await o.text()) as { names?: unknown }).names;
    return Array.isArray(names) ? new Set(names.filter((n): n is string => typeof n === "string" && isBackupName(n))) : null;
  } catch {
    return null;
  }
}

export interface ShownPhoto {
  name: string;
  /** True until the wall says it has it. */
  waiting: boolean;
}

/** The phones' photos, newest first: what is on the wall and what is on its way there. Throws when storage fails. */
export async function shownPhotos(bucket: R2Bucket): Promise<ShownPhoto[]> {
  // The wall says "I have it" before the mark goes, so reading the marks first can never miss a photo on its way over.
  const waiting = new Set((await listWaiting(bucket)).map((w) => w.name));
  const [names, wall] = await Promise.all([listNames(bucket, PHOTOS), onWall(bucket)]);
  return names
    .filter((n) => waiting.has(n) || !wall || wall.has(n))
    .map((name) => ({ name, waiting: waiting.has(name) && !wall?.has(name) }))
    .sort((a, b) => (stampOf(a.name) < stampOf(b.name) ? 1 : -1));
}

export type AddOutcome = "added" | "already" | "in_progress" | "off" | "not_a_photo" | "too_large" | "full";

export interface NewPhoto {
  photo: Uint8Array;
  thumb: Uint8Array;
  /** The file's print, as src/photo-ledger.ts makes it: its size and a SHA-256 of its first and last 64 KB. */
  print: string;
  size: number;
}

export const isPrint = (v: unknown): v is string => typeof v === "string" && PRINT.test(v);

/** What a file's print is known as: the photo it became, and whether its full size came too (photo-originals.ts). */
export interface Seen {
  name: string;
  at: number;
  done?: boolean;
  original?: boolean;
}
export async function readSeen(bucket: R2Bucket, print: string): Promise<Seen | null> {
  const o = await bucket.get(SEEN + print);
  if (!o) return null;
  try {
    const v = JSON.parse(await o.text()) as Partial<Record<keyof Seen, unknown>> | null;
    if (typeof v?.name !== "string" || !isBackupName(v.name) || typeof v.at !== "number") return null;
    return { name: v.name, at: v.at, done: v.done === true, original: v.original === true };
  } catch {
    return null;
  }
}
export const writeSeen = (bucket: R2Bucket, print: string, seen: Seen): Promise<unknown> => bucket.put(SEEN + print, JSON.stringify(seen));

export async function isLive(bucket: R2Bucket, name: string): Promise<boolean> {
  if (await bucket.head(INBOX + name)) return true;
  const wall = await onWall(bucket);
  return wall ? wall.has(name) : (await bucket.head(PHOTOS + name)) !== null;
}

/** Stores one photo for the wall to pick up. Throws when storage fails; sending the same file again is then safe. */
export async function addPhoto(bucket: R2Bucket, p: NewPhoto, timezone: string, now = Date.now()): Promise<AddOutcome> {
  if (!(await backupIsOn(bucket))) return "off";
  if (p.photo.byteLength > MAX_PHOTO || p.thumb.byteLength > MAX_THUMB) return "too_large";
  const photo = cleanJpeg(p.photo);
  const thumb = cleanJpeg(p.thumb);
  if (!photo || !thumb) return "not_a_photo";
  if (Math.max(photo.width, photo.height, thumb.width, thumb.height) > MAX_EDGE) return "too_large";

  if ((await bytesStored(bucket, now)) + photo.bytes.byteLength + thumb.bytes.byteLength > STOP_ALL) return "full";

  const name = newPhotoName(new Date(now), timezone);
  const key = SEEN + p.print;
  const claim = JSON.stringify({ name, at: now });
  if (!(await bucket.put(key, claim, { onlyIf: new Headers({ "If-None-Match": "*" }) }))) {
    const held = await bucket.get(key);
    let old: { name?: unknown; at?: unknown; done?: unknown } | null = null;
    try {
      old = held ? (JSON.parse(await held.text()) as { name?: unknown; at?: unknown; done?: unknown }) : null;
    } catch {
      old = null;
    }
    if (old && typeof old.name === "string" && isBackupName(old.name)) {
      if (await isLive(bucket, old.name)) return "already";
      // Not finished, and lately: it may still be going. Finished but gone means it was deleted on the wall since.
      if (old.done !== true && typeof old.at === "number" && now - old.at < CLAIM_MS) return "in_progress";
    }
    // Taken over only if nobody else took it over first.
    if (!held || !(await bucket.put(key, claim, { onlyIf: { etagMatches: held.etag } }))) return "in_progress";
  }
  const jpeg = { httpMetadata: { contentType: "image/jpeg" } };
  await bucket.put(THUMBS + name, thumb.bytes, jpeg);
  await bucket.put(PHOTOS + name, photo.bytes, jpeg);
  await bucket.put(INBOX + name, "", { customMetadata: { print: p.print, size: String(p.size) } });
  await writeSeen(bucket, p.print, { name, at: now, done: true });
  await noteStored(bucket, photo.bytes.byteLength + thumb.bytes.byteLength);
  return "added";
}

/** One photo or its small copy (the photo itself when it has none), for a phone's page. */
export async function readPhoto(bucket: R2Bucket, name: string, small: boolean): Promise<R2ObjectBody | null> {
  if (!isBackupName(name)) return null;
  return (small ? await bucket.get(THUMBS + name) : null) ?? (await bucket.get(PHOTOS + name));
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

/**
 * The wall's half, under /app/photo-inbox:
 *   GET                  the photos waiting for the wall, `{ "waiting": [{ name, print, size }] }`
 *   PUT  …/wall {names}  the added photos the wall has now
 *   POST …/taken {name}  the wall has dealt with this one: clear its mark
 * The photo itself comes from GET /app/photo-backup/<name>, as in a restore.
 */
export async function handlePhotoInbox(request: Request, env: Env, pathname: string, display: boolean): Promise<Response> {
  if (!display) return json(403, { error: "forbidden" });
  const bucket = env.PHOTO_BACKUP;
  if (!bucket) return json(503, { error: "not_set_up" });
  const want = { "/app/photo-inbox": "GET", "/app/photo-inbox/wall": "PUT", "/app/photo-inbox/taken": "POST" }[pathname];
  if (!want) return json(404, { error: "not_found" });
  if (request.method !== want) return json(405, { error: "method_not_allowed" });
  try {
    if (want === "GET") return json(200, { waiting: await listWaiting(bucket) });
    const raw = await readBody(request, MAX_REPORT);
    let body: { names?: unknown; name?: unknown } | null = null;
    try {
      body = raw === null ? null : (JSON.parse(raw) as { names?: unknown; name?: unknown } | null);
    } catch {
      body = null;
    }
    if (want === "PUT") {
      const names = body?.names;
      if (!Array.isArray(names) || names.length > MAX_LIST || !names.every((n) => typeof n === "string" && isBackupName(n))) return json(400, { error: "bad_body" });
      await bucket.put(ON_WALL_KEY, JSON.stringify({ at: Date.now(), names }), { httpMetadata: { contentType: "application/json" } });
      return json(200, { ok: true });
    }
    const name = body?.name;
    if (typeof name !== "string" || !isBackupName(name)) return json(400, { error: "bad_body" });
    await bucket.delete(INBOX + name);
    return json(200, { ok: true });
  } catch {
    return json(502, { error: "storage_failed" });
  }
}
