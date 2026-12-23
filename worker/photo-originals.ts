/**
 * Full-size photos on their way from a phone to the family's NAS (David, 2026-12-23: "Build it into Mantel"). The bucket
 * holds one only until the wall has read it back from the NAS (src/photo-originals.ts); then the wall deletes it here.
 *
 *   originals/<name>          the photo as the phone sent it, under its small copy's name, .jpg or .heic
 *   settings/originals.json   whether the wall has a NAS to put them on, as the wall last said
 *
 *   POST   /app/photos/original/<print>    a signed-in person (photos-page.ts): one full-size photo, as the body
 *   GET    /app/photo-originals            the wall: what waits, `{ "originals": [{ name, size, md5 }] }`
 *   GET    /app/photo-originals/<name>     the wall: one of them
 *   DELETE /app/photo-originals/<name>     the wall: it is on the NAS, or its photo was deleted
 *   PUT    /app/photo-originals/state      the wall: `{ "on": true }`
 *
 * Properties this file exists to keep:
 * - This is the only delete of a photo in the Worker. It can name nothing outside originals/, and only the wall's token
 *   may ask. The wall-size photos stay (photo-backup.ts).
 * - A full-size photo is taken only for a photo already added, only when its bytes make that photo's own print, and once.
 * - None is taken while the wall has no NAS for them, copies are turned off, or storage is near its limit.
 * - Unlike the small copy it keeps what the phone wrote in it, the place included: it is the family's own original. It is
 *   never shown on a page or given to a phone.
 */
import type { Env } from "./env";
import { readBody } from "./events";
import { backupIsOn, isBackupName, listAll } from "./photo-backup";
import { bytesStored, noteStored, STOP_ORIGINALS } from "./photo-storage";
import { isLive, isPrint, readSeen, writeSeen } from "./photos";

export const ORIGINALS = "originals/";
const STATE_KEY = "settings/originals.json";
const NAME = /^upload-\d{8}-\d{6}-[0-9a-f]{6}\.(?:jpg|heic)$/;
/** As the wall's own upload page takes (src/upload.ts), so the NAS script's limit fits both. */
export const MAX_ORIGINAL = 30 * 1024 * 1024;
const EDGE = 64 * 1024;
const HEIF = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"]);

const hex = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

async function wallTakesThem(bucket: R2Bucket): Promise<boolean> {
  const o = await bucket.get(STATE_KEY);
  if (!o) return false;
  try {
    return (JSON.parse(await o.text()) as { on?: unknown } | null)?.on === true;
  } catch {
    return false;
  }
}

/** The file's print, as src/photo-ledger.ts and photos-script.ts make it. */
async function printOf(b: ArrayBuffer): Promise<string> {
  const size = b.byteLength;
  const head = new Uint8Array(b, 0, Math.min(EDGE, size));
  const tail = size > EDGE ? new Uint8Array(b, size - Math.min(EDGE, size - EDGE)) : new Uint8Array(0);
  const lead = new TextEncoder().encode(`${size}:`);
  const all = new Uint8Array(lead.length + head.length + tail.length);
  all.set(lead, 0);
  all.set(head, lead.length);
  all.set(tail, lead.length + head.length);
  return hex(await crypto.subtle.digest("SHA-256", all));
}

function extensionOf(b: ArrayBuffer): "jpg" | "heic" | null {
  if (b.byteLength < 16) return null;
  const h = new Uint8Array(b, 0, 12);
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return "jpg";
  const text = String.fromCharCode(...h.subarray(4));
  return text.startsWith("ftyp") && HEIF.has(text.slice(4)) ? "heic" : null;
}

/** After a photo was added: should the phone send its full size too? "full" when only the room is missing. */
export async function originalAsked(bucket: R2Bucket, print: string, size: number): Promise<boolean | "full"> {
  if (size > MAX_ORIGINAL || !(await wallTakesThem(bucket))) return false;
  const seen = await readSeen(bucket, print);
  if (!seen || seen.original) return false;
  return (await bytesStored(bucket)) + size > STOP_ORIGINALS ? "full" : true;
}

export type OriginalOutcome = "kept" | "already" | "off" | "full" | "unknown_photo" | "not_a_photo" | "too_large" | "bad_request";
export const ORIGINAL_STATUS: Record<OriginalOutcome, number> = { kept: 201, already: 200, off: 409, full: 507, unknown_photo: 404, not_a_photo: 415, too_large: 413, bad_request: 400 };

/** Takes one full-size photo. Throws when storage fails; sending it again is then safe. */
export async function takeOriginal(request: Request, bucket: R2Bucket, print: string): Promise<OriginalOutcome> {
  const declared = Number(request.headers.get("Content-Length") ?? "NaN");
  if (!isPrint(print) || !Number.isInteger(declared) || declared <= 0) return "bad_request";
  if (declared > MAX_ORIGINAL) return "too_large";
  if (!(await backupIsOn(bucket)) || !(await wallTakesThem(bucket))) return "off";
  const seen = await readSeen(bucket, print);
  if (!seen?.done || !seen.name.startsWith("upload-") || !(await isLive(bucket, seen.name))) return "unknown_photo";
  if (seen.original) return "already";
  if ((await bytesStored(bucket)) + declared > STOP_ORIGINALS) return "full";
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength !== declared || (await printOf(bytes)) !== print) return "bad_request";
  const ext = extensionOf(bytes);
  if (!ext) return "not_a_photo";
  const key = `${ORIGINALS}${seen.name.slice(0, -".jpg".length)}.${ext}`;
  const stored = await bucket.put(key, bytes, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    httpMetadata: { contentType: ext === "jpg" ? "image/jpeg" : "image/heic" },
  });
  if (stored) await noteStored(bucket, bytes.byteLength);
  await writeSeen(bucket, print, { ...seen, original: true });
  return stored ? "kept" : "already";
}

/** What waits for the NAS, for Manage. */
export async function originalsWaiting(bucket: R2Bucket): Promise<{ on: boolean; count: number }> {
  const [on, list] = await Promise.all([wallTakesThem(bucket), listAll(bucket, ORIGINALS)]);
  return { on, count: list.length };
}

/** The wall's half. */
export async function handlePhotoOriginals(request: Request, env: Env, pathname: string, display: boolean): Promise<Response> {
  if (!display) return json(403, { error: "forbidden" });
  const bucket = env.PHOTO_BACKUP;
  if (!bucket) return json(503, { error: "not_set_up" });
  const rest = pathname.slice("/app/photo-originals".length).replace(/^\//, "");
  try {
    if (rest === "") {
      if (request.method !== "GET") return json(405, { error: "method_not_allowed" });
      const originals = (await listAll(bucket, ORIGINALS)).flatMap((o) => {
        const name = o.key.slice(ORIGINALS.length);
        // R2 keeps the MD5 of an object put in one go; its etag is the same sum.
        const md5 = o.checksums?.md5 ? hex(o.checksums.md5) : o.etag;
        return NAME.test(name) ? [{ name, size: o.size, md5 }] : [];
      });
      return json(200, { originals });
    }
    if (rest === "state") {
      if (request.method !== "PUT") return json(405, { error: "method_not_allowed" });
      let on: unknown;
      try {
        on = (JSON.parse((await readBody(request, 100)) ?? "") as { on?: unknown } | null)?.on;
      } catch {
        on = undefined;
      }
      if (typeof on !== "boolean") return json(400, { error: "bad_body" });
      if ((await wallTakesThem(bucket)) !== on) await bucket.put(STATE_KEY, JSON.stringify({ on }), { httpMetadata: { contentType: "application/json" } });
      return json(200, { ok: true });
    }
    if (!NAME.test(rest) || !isBackupName(rest.replace(/\.heic$/, ".jpg"))) return json(404, { error: "not_found" });
    if (request.method === "DELETE") {
      const held = await bucket.head(ORIGINALS + rest);
      if (held) {
        await bucket.delete(ORIGINALS + rest);
        await noteStored(bucket, -held.size);
      }
      return json(200, { ok: true });
    }
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" });
    const object = await bucket.get(ORIGINALS + rest);
    if (!object) return json(404, { error: "not_found" });
    return new Response(object.body, { headers: { "Content-Type": "application/octet-stream", "Content-Length": String(object.size), "Cache-Control": "no-store" } });
  } catch {
    return json(502, { error: "storage_failed" });
  }
}
