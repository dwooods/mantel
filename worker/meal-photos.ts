/**
 * Photos of a dish, on its meal (David, 2026-12-24: "provide a photos"; card "The dish, on the meal only"; "keeps small
 * copy of the photo"). They never join Photos or the slideshow.
 *
 *   R2      meals/<name>              one small copy, 1200 on its longest side; <name> comes from the picture's own bytes
 *   room    meal-photos:<meal's name> which photos are on that meal, newest first, MAX_PER_MEAL at most
 *
 * - A meal is known by its name (meal-key.ts), as for ratings: every "Tacos" shares its photos.
 * - The same picture sent twice (a double tap, Try Again after a lost answer) is one photo, because its name is its print.
 * - The picture is stored before it goes on the meal, so a meal never names a photo that isn't there.
 * - Remove takes it off the meal. The stored copy stays: the Worker never deletes from this bucket.
 * - They count toward the same stop below Cloudflare's free 10 GB (photo-storage.ts), and the photo switch on Manage
 *   stops these too.
 * - Place, time and camera are left behind when the phone draws the picture, and cleanJpeg takes out what is still there.
 */
import type { Env } from "./env";
import { roomFor } from "./family-room";
import { cleanJpeg } from "./jpeg";
import { mealKey } from "./meal-key";
import { escape } from "./page-shell";
import { backupIsOn } from "./photo-backup";
import { bytesStored, noteStored, STOP_ALL } from "./photo-storage";

export const MAX_PER_MEAL = 6;
export const MAX_MEAL_PHOTO = 1024 * 1024;
/** The page draws at most 1200; a little room for rounding. */
const MAX_EDGE = 1280;
const PREFIX = "meals/";
const NAME = /^[0-9a-f]{32}\.jpg$/;
export const isMealPhoto = (v: unknown): v is string => typeof v === "string" && NAME.test(v);

/** The photos of these meals by key, only the ones with any. Null when they can't be read. */
export async function mealPhotosOf(env: Env, titles: readonly (string | null | undefined)[]): Promise<Record<string, string[]> | null> {
  if (!env.PHOTO_BACKUP) return {};
  const keys = [...new Set(titles.map(mealKey).filter((k): k is string => k !== null))];
  if (!keys.length) return {};
  try {
    return (await roomFor(env)?.mealPhotos(keys)) ?? null;
  } catch {
    return null;
  }
}

export const photosFor = (all: Record<string, string[]> | null, title: string | null | undefined): string[] => {
  const key = mealKey(title);
  return key !== null && all && Object.hasOwn(all, key) ? all[key]! : [];
};

export type MealPhotoOutcome = "added" | "already" | "enough" | "off" | "not_a_photo" | "too_large" | "full" | "not_set_up";
export const MEAL_PHOTO_STATUS: Record<MealPhotoOutcome, number> = { added: 201, already: 200, enough: 409, off: 409, not_a_photo: 415, too_large: 413, full: 507, not_set_up: 503 };

/** Stores one photo and puts it on the meal. Throws when storage fails; sending it again is then safe. */
export async function addMealPhoto(env: Env, key: string, sent: Uint8Array): Promise<MealPhotoOutcome> {
  const bucket = env.PHOTO_BACKUP;
  const room = roomFor(env);
  if (!bucket || !room) return "not_set_up";
  if (!(await backupIsOn(bucket))) return "off";
  if (sent.byteLength > MAX_MEAL_PHOTO) return "too_large";
  const photo = cleanJpeg(sent);
  if (!photo) return "not_a_photo";
  if (Math.max(photo.width, photo.height) > MAX_EDGE) return "too_large";
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", photo.bytes));
  const name = `${[...digest.subarray(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}.jpg`;
  const on = (await room.mealPhotos([key]))[key] ?? [];
  if (on.includes(name)) return "already";
  if (on.length >= MAX_PER_MEAL) return "enough";
  if (!(await bucket.head(PREFIX + name))) {
    if ((await bytesStored(bucket)) + photo.bytes.byteLength > STOP_ALL) return "full";
    const stored = await bucket.put(PREFIX + name, photo.bytes, { onlyIf: new Headers({ "If-None-Match": "*" }), httpMetadata: { contentType: "image/jpeg" } });
    if (stored) await noteStored(bucket, photo.bytes.byteLength);
  }
  // Two phones may have been adding at once: the room has the last word on how many there are.
  return room.addMealPhoto(key, name);
}

const plain = (status: number, body: string, extra: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { "Cache-Control": "no-store", ...extra } });

export const PHOTO_AT = "/app/meal-photo/";

/** GET /app/meal-photo/<name>: the picture, for a signed-in person's page or for Mantel (`reader`). */
export async function handleMealPhoto(request: Request, env: Env, pathname: string, reader: string | null): Promise<Response> {
  if (!reader) return plain(403, "Not allowed");
  if (request.method !== "GET") return plain(405, "Method not allowed", { Allow: "GET" });
  const name = pathname.slice(PHOTO_AT.length);
  if (!isMealPhoto(name) || !env.PHOTO_BACKUP) return plain(404, "Not found");
  let object: R2ObjectBody | null;
  try {
    object = await env.PHOTO_BACKUP.get(PREFIX + name);
  } catch {
    return plain(502, "The photo couldn't be read just now.");
  }
  if (!object) return plain(404, "Not found");
  return new Response(object.body, {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(object.size),
      "Cache-Control": "private, max-age=604800, immutable",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    },
  });
}

export const MEAL_PHOTO_STYLE =
  `[hidden]{display:none!important}` +
  `.dishes{display:grid;grid-template-columns:repeat(3,1fr);gap:.25rem;margin:.6rem 0 0}.dish{display:block;width:100%;aspect-ratio:1;padding:0;border:0;border-radius:var(--r-s);overflow:hidden;background:var(--sunk);cursor:pointer}` +
  `.dish:first-child{grid-column:1/-1;aspect-ratio:4/3}.dish img{display:block;width:100%;height:100%;object-fit:cover}.dish:active{filter:brightness(.9)}.dish:focus-visible{outline-offset:-.1875rem}` +
  `.pick-photo{position:relative}.pick-photo input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;font-size:1rem}.pick-photo:focus-within{outline:.1875rem solid var(--accent);outline-offset:.125rem}` +
  `.dish-whole{display:block;width:100%;height:auto;max-height:70vh;max-height:70dvh;object-fit:contain;border-radius:var(--r-s);background:var(--sunk)}`;

const alt = (n: number, of: number): string => (of === 1 ? "Photo of the dish" : `Photo ${n} of ${of} of the dish`);

/** The photos on an open meal, newest first and large, and Add Photo under them. `carry`: hidden fields, already escaped. */
export function photoCard(base: string, carry: string, names: string[], readable: boolean): string {
  if (!readable) return `<div class="card"><p class="note">Photos couldn't be read right now.</p></div>`;
  const grid = names.length
    ? `<form method="post" action="${base}/photo">${carry}<div class="dishes">` +
      names.map((n, i) => `<button type="submit" name="photo" value="${n}" class="dish"><img src="${PHOTO_AT}${n}" alt="${alt(i + 1, names.length)}" decoding="async"${i ? ` loading="lazy"` : ""}></button>`).join("") +
      `</div></form>`
    : "";
  const add =
    names.length >= MAX_PER_MEAL
      ? `<p class="note">A meal holds ${MAX_PER_MEAL} photos. Remove one to add another.</p>`
      : `<noscript><p class="note">Adding a photo needs scripts, and this browser has them turned off.</p></noscript>` +
        `<form method="post" action="${base}/meal" id="mp-form" data-to="${base}/photo/add" hidden>${carry}` +
        `<label class="btn pick-photo"><span id="mp-pick">Add Photo</span><input type="file" id="mp-file" accept="image/*" aria-labelledby="mp-pick"></label>` +
        `<p class="note" id="mp-say" role="status"></p><button type="button" class="btn" id="mp-again" hidden>Try Again</button></form>`;
  return `<div class="card">${grid}${add}</div>`;
}

export const wholePhoto = (name: string): string => `<img class="dish-whole" src="${PHOTO_AT}${escape(name)}" alt="Photo of the dish">`;
