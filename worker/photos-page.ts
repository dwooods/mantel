/**
 * Photos: /app/photos (David's brief, 2026-12-22, and his pick of 2026-12-23, "Added photos, from anywhere"). A signed-in
 * person sees the photos the family added and adds more, on any network; photos.ts keeps them, and the wall picks the
 * new ones up. NAS photos stay at home and are not here.
 *
 *   GET  /app/photos                the grid, newest first, by when each was added; `?before=<name>` for older ones
 *   GET  /app/photos/view/<name>    one photo, with the ones either side
 *   GET  /app/photos/small/<name>   and /app/photos/full/<name>: the pictures
 *   POST /app/photos/add            one photo from photos-script.ts, already drawn small and without its place and time
 *   POST /app/photos/original/<print>  then its full size, when the answer asks for it (photo-originals.ts)
 *
 * - An address names a photo only by when it was added: no family words.
 * - The pictures are for this page alone (same origin, a signed-in person) and kept by the phone itself for a week.
 * - Adding goes in without a preview, as on the home Wi-Fi page (ux-standards section 8): the person picked them, and
 *   sees each one marked as it lands.
 * - No Delete here. The wall's Delete is the one way to take a photo down, and the page says so.
 */
import type { Env } from "./env";
import { sameOrigin, todayIn } from "./events";
import { uploadUrl } from "./home-words";
import { backTo, escape, renderPage } from "./page-shell";
import { isBackupName } from "./photo-backup";
import { ORIGINAL_STATUS, originalAsked, takeOriginal } from "./photo-originals";
import { stampOf } from "./photo-name";
import { addPhoto, isPrint, MAX_PHOTO, MAX_THUMB, readPhoto, shownPhotos, type AddOutcome, type ShownPhoto } from "./photos";

export const PHOTOS_PAGE = "/app/photos";
const PER_PAGE = 60;
/** The last two weeks get a heading a day; older photos one a month (as on the wall, ux-standards section 11). */
const DAY_HEADINGS = 14;
const DAY = 86_400_000;

const STYLE =
  `[hidden]{display:none!important}` +
  `.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:.25rem;margin:.4rem 0 0;padding:0;list-style:none}` +
  `.pic{position:relative;display:block;aspect-ratio:1;border-radius:var(--r-s);overflow:hidden;background:var(--sunk)}.pic img{display:block;width:100%;height:100%;object-fit:cover}` +
  `.pic:focus-visible{outline-offset:-.1875rem}.pic:active{filter:brightness(.9)}` +
  `.pic .way{position:absolute;left:0;right:0;bottom:0;padding:.15rem .3rem;background:var(--deep);color:var(--on-deep);font-size:var(--t-tab);font-weight:700;text-align:center}` +
  `.pick-photos{position:relative}.pick-photos input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;font-size:1rem}.pick-photos:focus-within{outline:.1875rem solid var(--accent);outline-offset:.125rem}` +
  `.go-list{list-style:none;margin:.6rem 0;padding:0}.go-list li{display:flex;align-items:center;gap:.75rem;min-height:3.75rem;padding:.3rem 0;border-top:1px solid var(--line)}` +
  `.go-pic{flex:none;width:3.25rem;height:3.25rem;border-radius:var(--r-s);background:var(--sunk);object-fit:cover}.go-words{flex:1;min-width:0;overflow-wrap:anywhere}.go-words b{display:block}` +
  `.mark{flex:none;width:1.5rem;font-weight:700;text-align:center}.mark.ok{color:var(--ok)}.mark.bad{color:var(--bad)}` +
  `progress{display:block;width:100%;height:.6rem;margin:.6rem 0;accent-color:var(--fill)}` +
  `.whole{display:block;width:100%;height:auto;max-height:70vh;max-height:70dvh;object-fit:contain;border-radius:var(--r-s);background:var(--sunk)}` +
  `.sides{display:flex;gap:.75rem}.sides .btn{flex:1}` +
  `@media (min-width:60rem){.grid{grid-template-columns:repeat(5,1fr)}}`;

const plain = (status: number, body: string, extra: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { "Cache-Control": "no-store", ...extra } });
const json = (status: number, outcome: string, more: Record<string, unknown> = {}): Response =>
  new Response(JSON.stringify({ outcome, ...more }), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

/** A name's own day and time, as numbers in UTC so no zone moves them. */
function whenOf(name: string): Date {
  const s = stampOf(name);
  const n = (a: number, b: number): number => Number(s.slice(a, b));
  return new Date(Date.UTC(n(0, 4), n(4, 6) - 1, n(6, 8), n(9, 11), n(11, 13)));
}
const say = (d: Date, o: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o }).format(d);

function headingFor(name: string, today: string): string {
  const when = whenOf(name);
  const now = Date.parse(`${today}T00:00:00Z`);
  const days = Math.floor((now - Date.UTC(when.getUTCFullYear(), when.getUTCMonth(), when.getUTCDate())) / DAY);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < DAY_HEADINGS) return say(when, { weekday: "short", month: "short", day: "numeric" });
  return say(when, { month: "long", year: "numeric" });
}
const addedWords = (name: string): string => `Added ${say(whenOf(name), { month: "short", day: "numeric", year: "numeric" })}, ${say(whenOf(name), { hour: "numeric", minute: "2-digit" })}`;

function grid(photos: ShownPhoto[], today: string): string {
  const groups: { name: string; tiles: string[] }[] = [];
  for (const p of photos) {
    const heading = headingFor(p.name, today);
    const tile =
      `<li><a class="pic" href="${PHOTOS_PAGE}/view/${p.name}"><img src="${PHOTOS_PAGE}/small/${p.name}" alt="Photo. ${escape(addedWords(p.name))}" loading="lazy" decoding="async">` +
      `${p.waiting ? `<span class="way">On its way</span>` : ""}</a></li>`;
    const last = groups[groups.length - 1];
    if (last?.name === heading) last.tiles.push(tile);
    else groups.push({ name: heading, tiles: [tile] });
  }
  return groups.map((g) => `<h2>${escape(g.name)}</h2><ul class="grid">${g.tiles.join("")}</ul>`).join("");
}

/** The picker and, once photos are picked, how each is getting on. Shown by its script; without scripts, the note. */
const ADD =
  `<noscript><p class="error">Adding photos needs scripts, and this browser has them turned off.</p></noscript>` +
  `<div id="add-photos" hidden><label class="btn main pick-photos"><span id="p-pick">Add Photos</span><input type="file" id="p-files" accept="image/*" multiple aria-labelledby="p-pick"></label>` +
  `<section id="p-go" hidden aria-labelledby="p-title"><h2 id="p-title" role="status"></h2><progress id="p-bar" max="1" value="0" aria-labelledby="p-title"></progress>` +
  `<p class="note" id="p-note"></p><button type="button" class="btn" id="p-stop">Stop</button><button type="button" class="btn" id="p-again" hidden>Try Those Again</button><a class="btn" id="p-done" href="${PHOTOS_PAGE}" hidden>Done</a>` +
  `<ul class="go-list" id="p-list"></ul></section></div>`;

const STATUS: Record<AddOutcome, number> = { added: 201, already: 200, in_progress: 409, off: 409, not_a_photo: 415, too_large: 413, full: 507 };

async function add(request: Request, bucket: R2Bucket, timezone: string): Promise<Response> {
  if (!sameOrigin(request)) return json(403, "refused");
  if (!(request.headers.get("Content-Type") ?? "").startsWith("multipart/form-data")) return json(400, "bad_request");
  const declared = Number(request.headers.get("Content-Length") ?? "NaN");
  if (!Number.isInteger(declared) || declared <= 0) return json(411, "bad_request");
  if (declared > MAX_PHOTO + MAX_THUMB + 4096) return json(413, "too_large");
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json(400, "bad_request");
  }
  const photo: unknown = form.get("photo");
  const thumb: unknown = form.get("thumb");
  const print: unknown = form.get("print");
  const size = Number(form.get("size"));
  if (!(photo instanceof File) || !(thumb instanceof File) || !isPrint(print) || !Number.isSafeInteger(size) || size <= 0) return json(400, "bad_request");
  try {
    const outcome = await addPhoto(bucket, { photo: new Uint8Array(await photo.arrayBuffer()), thumb: new Uint8Array(await thumb.arrayBuffer()), print, size }, timezone);
    // A photo that is in stays in, whatever becomes of the question about its full size.
    const original = outcome === "added" || outcome === "already" ? await originalAsked(bucket, print, size).catch(() => false) : false;
    return json(STATUS[outcome], outcome, original ? { original } : {});
  } catch {
    return json(502, "storage_failed");
  }
}

async function original(request: Request, bucket: R2Bucket, print: string): Promise<Response> {
  if (!sameOrigin(request)) return json(403, "refused");
  try {
    const outcome = await takeOriginal(request, bucket, print);
    return json(ORIGINAL_STATUS[outcome], outcome);
  } catch {
    return json(502, "storage_failed");
  }
}

export async function handlePhotos(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  const page = (status: number, body: string, o: { heading?: string; script?: boolean } = {}): Response =>
    renderPage(status, { title: "Photos", heading: o.heading ?? "Photos", section: "photos", body, style: STYLE, photos: true, ...(o.script ? { script: "/app/photos.js" as const } : {}) });
  const whole = /^\/app\/photos\/original\/([0-9a-f]{64})$/.exec(pathname);
  const adding = whole !== null || pathname === `${PHOTOS_PAGE}/add`;
  if (!user) return adding ? json(403, "refused") : page(403, `<p class="error">Sign in on your own phone to see this.</p>`);
  if (request.method !== (adding ? "POST" : "GET")) return plain(405, "Method not allowed", { Allow: adding ? "POST" : "GET" });
  const bucket = env.PHOTO_BACKUP;
  const timezone = env.SKYLIGHT_TIMEZONE ?? "";
  const today = todayIn(timezone);
  // With no photo storage, the wall's own upload page still works on the home Wi-Fi.
  const upload = uploadUrl(env.PHOTOS_UPLOAD_URL);
  if (!bucket && upload && !adding) return page(200, `<p>Photos can be added on the home Wi-Fi only.</p><a class="btn main" href="${escape(upload)}">Add Photos to the Wall</a>`);
  if (!bucket || !today) return adding ? json(503, "not_set_up") : page(200, `<p>Photos aren't set up yet. Whoever looks after Mantel can connect the photo storage.</p>`);
  if (whole) return original(request, bucket, whole[1]!);
  if (adding) return add(request, bucket, timezone);

  const picture = /^\/app\/photos\/(small|full)\/([^/]+)$/.exec(pathname);
  if (picture) {
    let object: R2ObjectBody | null;
    try {
      object = await readPhoto(bucket, picture[2]!, picture[1] === "small");
    } catch {
      return plain(502, "The photo couldn't be read just now.");
    }
    if (!object) return plain(404, "Not found");
    return new Response(object.body, {
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(object.size),
        "Cache-Control": "private, max-age=604800",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      },
    });
  }

  const viewing = /^\/app\/photos\/view\/([^/]+)$/.exec(pathname);
  if (!viewing && pathname !== PHOTOS_PAGE) return plain(404, "Not found");
  let photos: ShownPhoto[];
  try {
    photos = await shownPhotos(bucket);
  } catch {
    return page(502, `<p class="error">The photos couldn't be read just now.</p><a class="btn main" href="${PHOTOS_PAGE}">Try Again</a>`);
  }

  if (viewing) {
    const at = photos.findIndex((p) => p.name === viewing[1]);
    const p = photos[at];
    if (!p) return page(404, `<p>That photo isn't here. It may have been deleted on the wall.</p>${backTo(PHOTOS_PAGE, "Photos")}`);
    const side = (q: ShownPhoto | undefined, word: string): string => (q ? `<a class="btn" href="${PHOTOS_PAGE}/view/${q.name}">${word}</a>` : "");
    return page(
      200,
      `<img class="whole" src="${PHOTOS_PAGE}/full/${p.name}" alt="${escape(addedWords(p.name))}">` +
        `<p><b>${escape(addedWords(p.name))}</b></p>` +
        (p.waiting ? `<p>The wall hasn't picked this one up yet.</p>` : "") +
        `<div class="sides">${side(photos[at - 1], "Newer")}${side(photos[at + 1], "Older")}</div>` +
        `<p class="note">To take it down, delete it on the wall, under Photos.</p>${backTo(PHOTOS_PAGE, "Photos")}`,
      { heading: "Photo" },
    );
  }

  const before = new URL(request.url).searchParams.get("before");
  const older = before !== null && isBackupName(before) ? photos.filter((p) => stampOf(p.name) < stampOf(before)) : photos;
  const shown = older.slice(0, PER_PAGE);
  const last = shown[shown.length - 1];
  const paged = older !== photos;
  const body =
    (paged ? backTo(PHOTOS_PAGE, "Photos") : ADD) +
    (shown.length ? grid(shown, today) : `<p id="p-none">${paged ? "No older photos." : "No photos yet. Add the first one, and it shows on the wall."}</p>`) +
    (last && older.length > shown.length ? `<a class="btn" href="${PHOTOS_PAGE}?before=${last.name}">Older Photos</a>` : "") +
    `<p class="note">Photos the family added. The wall may show others that are kept at home. To take one down, delete it on the wall, under Photos.</p>`;
  return page(200, body, { script: !paged });
}
