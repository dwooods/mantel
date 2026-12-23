import type { Env } from "./env";
import { originalsWaiting } from "./photo-originals";
import { bytesStored, noteStored, STOP_ALL } from "./photo-storage";

/**
 * An off-site copy of the photos that exist only on the Pi: phone uploads (`upload-…`) and USB imports (`usb-…`),
 * kept in an R2 bucket (David, 2026-12-06: "NAS optional + cloud backup"). It works with or without a NAS, and it
 * does not share the NAS's fate (the NAS holds the originals of NAS photos and, until now, the only upload backup).
 *
 * Routes, all under Access:
 *   GET /app/photo-backup         the names stored, as JSON `{ "names": [...], "thumbs": [...], "on": true }`
 *   GET /app/photo-backup/<name>  one stored photo, for a restore
 *   PUT /app/photo-backup/<name>  store one photo: 201 stored, 200 already there
 *   PUT /app/photo-backup/thumbs/<name>  store its small copy, for the phones' grid (photos-page.ts)
 *
 * Photos added on a phone are stored in the same bucket (photos.ts, David 2026-12-23).
 *
 * Properties this file exists to keep:
 * - Only the wall's service token. A person signed in on a phone, or any other token, gets 403.
 * - Add only. A PUT never replaces a stored photo (R2's If-None-Match: *, so two PUTs at once cannot both write),
 *   and there is no delete route: a photo deleted on the wall, or a Pi that lost its folder, cannot take its copy
 *   with it. Only a full-size photo on its way to the NAS is ever deleted, by photo-originals.ts.
 * - Storage near Cloudflare's free limit refuses new photos (507 `full`, photo-storage.ts).
 * - Only names the Pi makes (`upload-YYYYMMDD-HHMMSS-hhhhhh.jpg`, the same for `usb-`), only JPEG bytes (judged by
 *   their first bytes), at most MAX_BYTES. No other key can be written or read.
 * - No bucket bound means 503 `not_set_up` for every request. Nothing falls back to anywhere else.
 * - Errors are fixed words. Nothing from R2 or from the request is echoed.
 * - On or off is chosen on the phone's Set up (David, 2026-12-06), kept in the bucket itself (SWITCH_KEY), on until
 *   someone turns it off. Off refuses new photos (409 `off`) and the list says so; what is stored stays, and the list
 *   and a restore still work. Each list by the wall is noted (CHECK_KEY), so Set up can say when the wall last checked.
 */
export const MAX_BYTES = 15 * 1024 * 1024;
/** More names than this is not a family's photo wall; the list stops there rather than run on. */
export const MAX_LIST = 50_000;
const NAME = /^(?:upload|usb)-\d{8}-\d{6}-[0-9a-f]{6}\.jpg$/;
export const PHOTOS = "photos/";
/** Small copies, for the phones' grid (photos.ts). Same names. */
export const THUMBS = "thumbs/";
const MAX_THUMB_BYTES = 400 * 1024;
/** Outside PHOTOS, so no photo name can reach them. */
const SWITCH_KEY = "settings/backup.json";
const CHECK_KEY = "settings/wall-check.json";

async function readJson(bucket: R2Bucket, key: string): Promise<Record<string, unknown> | null> {
  const o = await bucket.get(key);
  if (!o) return null;
  try {
    const v: unknown = JSON.parse(await o.text());
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** On unless the switch was saved as off. A switch that can't be read counts as on: stopping a backup must be a choice. */
export async function backupIsOn(bucket: R2Bucket): Promise<boolean> {
  return (await readJson(bucket, SWITCH_KEY))?.on !== false;
}

export async function setBackupOn(env: Env, on: boolean): Promise<boolean> {
  if (!env.PHOTO_BACKUP) return false;
  await env.PHOTO_BACKUP.put(SWITCH_KEY, JSON.stringify({ on }), { httpMetadata: { contentType: "application/json" } });
  return true;
}

export async function listAll(bucket: R2Bucket, prefix: string): Promise<R2Object[]> {
  const out: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor, limit: 1000 });
    out.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && out.length < MAX_LIST);
  return out.slice(0, MAX_LIST);
}

export async function listNames(bucket: R2Bucket, prefix: string): Promise<string[]> {
  return (await listAll(bucket, prefix)).map((o) => o.key.slice(prefix.length)).filter(isBackupName);
}

export type BackupStatus =
  | { state: "not_set_up" }
  | { state: "unreadable" }
  | { state: "ready"; on: boolean; count: number; newest: string | null; wallCheckedAt: number | null; bytes: number; originals: { on: boolean; count: number } };

/** What Set up shows. Reads only. */
export async function backupStatus(env: Env): Promise<BackupStatus> {
  const bucket = env.PHOTO_BACKUP;
  if (!bucket) return { state: "not_set_up" };
  try {
    const [on, names, check, bytes, originals] = await Promise.all([backupIsOn(bucket), listNames(bucket, PHOTOS), readJson(bucket, CHECK_KEY), bytesStored(bucket), originalsWaiting(bucket)]);
    // The names carry the Pi's own time, so the newest sorts last within each kind; compare the time part only.
    const newest = names.reduce<string | null>((best, n) => (best === null || n.replace(/^[a-z]+-/, "") > best.replace(/^[a-z]+-/, "") ? n : best), null);
    const at = typeof check?.at === "number" && Number.isFinite(check.at) ? check.at : null;
    return { state: "ready", on, count: names.length, newest, wallCheckedAt: at, bytes, originals };
  } catch {
    return { state: "unreadable" };
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

const fail = (status: number, error: string): Response => json(status, { error });

export function isBackupName(name: string): boolean {
  return NAME.test(name);
}

export async function handlePhotoBackup(request: Request, env: Env, pathname: string, display: boolean): Promise<Response> {
  if (!display) return fail(403, "forbidden");
  const bucket = env.PHOTO_BACKUP;
  if (!bucket) return fail(503, "not_set_up");

  if (pathname === "/app/photo-backup") {
    if (request.method !== "GET") return fail(405, "method_not_allowed");
    let names: string[];
    let thumbs: string[];
    let on: boolean;
    try {
      [names, thumbs, on] = await Promise.all([listNames(bucket, PHOTOS), listNames(bucket, THUMBS), backupIsOn(bucket)]);
      // The wall lists once a run, so this is when it last checked in. A note that fails to save loses nothing.
      await bucket.put(CHECK_KEY, JSON.stringify({ at: Date.now() })).catch(() => undefined);
    } catch {
      return fail(502, "storage_failed");
    }
    return json(200, { names, thumbs, on });
  }

  const rest = pathname.slice("/app/photo-backup/".length);
  const small = rest.startsWith("thumbs/");
  const name = small ? rest.slice("thumbs/".length) : rest;
  if (!isBackupName(name)) return fail(404, "not_found");
  const key = (small ? THUMBS : PHOTOS) + name;
  const max = small ? MAX_THUMB_BYTES : MAX_BYTES;

  if (request.method === "GET") {
    let object: R2ObjectBody | null;
    try {
      object = await bucket.get(key);
    } catch {
      return fail(502, "storage_failed");
    }
    if (!object) return fail(404, "not_found");
    return new Response(object.body, {
      status: 200,
      headers: { "Content-Type": "image/jpeg", "Content-Length": String(object.size), "Cache-Control": "no-store" },
    });
  }

  if (request.method !== "PUT") return fail(405, "method_not_allowed");
  try {
    if (!(await backupIsOn(bucket))) return fail(409, "off");
  } catch {
    return fail(502, "storage_failed");
  }
  const declared = Number(request.headers.get("Content-Length") ?? "NaN");
  if (!Number.isInteger(declared) || declared <= 0) return fail(411, "length_required");
  if (declared > max) return fail(413, "too_large");
  try {
    if ((await bytesStored(bucket)) + declared > STOP_ALL) return fail(507, "full");
  } catch {
    return fail(502, "storage_failed");
  }
  let bytes: ArrayBuffer;
  try {
    bytes = await request.arrayBuffer();
  } catch {
    return fail(400, "bad_body");
  }
  if (bytes.byteLength !== declared || bytes.byteLength > max) return fail(400, "bad_body");
  const head = new Uint8Array(bytes, 0, Math.min(3, bytes.byteLength));
  if (head.length < 3 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) return fail(415, "not_a_jpeg");

  let stored: R2Object | null;
  try {
    stored = await bucket.put(key, bytes, {
      onlyIf: new Headers({ "If-None-Match": "*" }),
      httpMetadata: { contentType: "image/jpeg" },
    });
  } catch {
    return fail(502, "storage_failed");
  }
  if (stored) await noteStored(bucket, bytes.byteLength);
  // null: the precondition failed, so a photo with this name is already stored. It is left as it is.
  return stored ? json(201, { stored: true }) : json(200, { stored: false });
}
