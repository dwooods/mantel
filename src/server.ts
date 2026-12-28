import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import http from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadConfig, type Config } from "./config.js";
import { loadLinkSites, type LinkSite } from "./link-sites.js";
import { loadApps, picksForPage, webForPage, type WebApp, type YouTubePick } from "./apps.js";
import { MediaLibrary } from "./media.js";
import { qrSvg } from "./qr.js";
import { PhonePhotos } from "./phone-photos.js";
import { createUploadServer, lanAddresses, PhotoAdder } from "./upload.js";
import { UsbImport, type ImportResult } from "./usb.js";
import { wifiNameReader } from "./wifi-name.js";
import { WifiControl } from "./wifi.js";
import os from "node:os";
import { WeatherService, type WeatherSource } from "./weather.js";
import { WorkerEventEditor, type EventEditor } from "./edits.js";
import { WorkerMealEditor, type MealEditor } from "./meal-edits.js";
import { WorkerHome, type HomeControl } from "./home.js";
import { dismissedFileFor, WallTexts } from "./texts.js";
import { WallVolumeLink } from "./wall-volume.js";
import { roomDismissedFileFor, WallRoom } from "./room.js";
import { WallCountdowns } from "./countdowns.js";
import { guideFileFor, NO_GUIDE, WallGuide } from "./guide.js";
import { WallHistory } from "./history-live.js";
import { forSettings, WallSmiles } from "./smiles-live.js";
import { WallTrivia } from "./trivia.js";
import { WordGame, wordFileFor } from "./word-game.js";
import { AddedSites, addedSitesFileFor, type AddSiteResult } from "./added-sites.js";
import { ArcadeScores, arcadeFileFor } from "./arcade-scores.js";
import { cleanBatch, MeasureStore } from "./measure.js";
import { MAX_SPEAK_BYTES, WorkerEventWriter, type EventWriter } from "./events.js";
import { SettingsStore, readsPaused } from "./settings.js";
import { searchTowns, type GeoResult } from "./geocode.js";
import { LocalPlaces, placesFileFor } from "./local-places.js";
import { WEEKS_BACK, WEEKS_FORWARD, WeekService, type WeekSource } from "./week.js";
import { startHealthReports, WallHealth } from "./wall-health.js";
import { ChessStore, chessFileFor } from "./chess-store.js";

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");

const STATIC: Record<string, { file: string; mime: string }> = {
  "/": { file: "index.html", mime: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", mime: "text/javascript; charset=utf-8" },
  "/style.css": { file: "style.css", mime: "text/css; charset=utf-8" },
  "/panel.css": { file: "panel.css", mime: "text/css; charset=utf-8" },
  "/panel.mjs": { file: "panel.mjs", mime: "text/javascript; charset=utf-8" },
  "/panel-render.mjs": { file: "panel-render.mjs", mime: "text/javascript; charset=utf-8" },
  // Speak on the add form (David, 2026-12-28): the mic, opened only by a tap.
  "/speak.mjs": { file: "speak.mjs", mime: "text/javascript; charset=utf-8" },
  "/speak-worklet.js": { file: "speak-worklet.js", mime: "text/javascript; charset=utf-8" },
  "/measure.mjs": { file: "measure.mjs", mime: "text/javascript; charset=utf-8" },
  "/sky-game.mjs": { file: "sky-game.mjs", mime: "text/javascript; charset=utf-8" },
  "/hop-game.mjs": { file: "hop-game.mjs", mime: "text/javascript; charset=utf-8" },
  // The viewer's video page (David, 2026-12-02): holds YouTube's player in a frame (src/link-sites.ts viewerUrl).
  "/player.html": { file: "player.html", mime: "text/html; charset=utf-8" },
  // The one bundled font (Atkinson Hyperlegible, SIL OFL 1.1), so the Pi shows the designed face.
  "/fonts/atkinson-hyperlegible-latin-400-normal.woff2": { file: "fonts/atkinson-hyperlegible-latin-400-normal.woff2", mime: "font/woff2" },
  "/fonts/atkinson-hyperlegible-latin-700-normal.woff2": { file: "fonts/atkinson-hyperlegible-latin-700-normal.woff2", mime: "font/woff2" },
  "/fonts/OFL.txt": { file: "fonts/OFL.txt", mime: "text/plain; charset=utf-8" },
  // The texts' sticky notes (David, 2026-12-04): Caveat, SIL Open Font Licence.
  "/fonts/caveat-latin-600-normal.woff2": { file: "fonts/caveat-latin-600-normal.woff2", mime: "font/woff2" },
  "/fonts/OFL-caveat.txt": { file: "fonts/OFL-caveat.txt", mime: "text/plain; charset=utf-8" },
  // Today in history on the screensaver (David, 2026-12-12): Wikipedia's "On this day", CC BY-SA 4.0, filtered
  // to family-friendly lines. Bundled, so nothing is read from the internet for it.
  "/history/on-this-day.json": { file: "history/on-this-day.json", mime: "application/json; charset=utf-8" },
  "/history/NOTICE.txt": { file: "history/NOTICE.txt", mime: "text/plain; charset=utf-8" },
  // Hand-picked jokes for the same card (David, 2026-12-14: chose a read list over API Ninjas' free jokes).
  "/jokes/jokes.json": { file: "jokes/jokes.json", mime: "application/json; charset=utf-8" },
  // Chess on Apps (David, 2026-12-20): its own page, shown in a frame over the wall's main area.
  "/chess/": { file: "chess/index.html", mime: "text/html; charset=utf-8" },
  "/chess/chess.css": { file: "chess/chess.css", mime: "text/css; charset=utf-8" },
  "/chess/main.mjs": { file: "chess/main.mjs", mime: "text/javascript; charset=utf-8" },
  "/chess/ui.mjs": { file: "chess/ui.mjs", mime: "text/javascript; charset=utf-8" },
  "/chess/game.mjs": { file: "chess/game.mjs", mime: "text/javascript; charset=utf-8" },
  "/chess/engine.mjs": { file: "chess/engine.mjs", mime: "text/javascript; charset=utf-8" },
  "/chess/scene.mjs": { file: "chess/scene.mjs", mime: "text/javascript; charset=utf-8" },
  "/chess/pieces.mjs": { file: "chess/pieces.mjs", mime: "text/javascript; charset=utf-8" },
  "/chess/textures.mjs": { file: "chess/textures.mjs", mime: "text/javascript; charset=utf-8" },
  "/chess/sound.mjs": { file: "chess/sound.mjs", mime: "text/javascript; charset=utf-8" },
};

/**
 * Chess's bundled libraries (public/chess/vendor, made by scripts/chess-vendor.mjs): three (MIT), chess.js
 * (BSD-2-Clause) and Stockfish's lite engine (GPL-3.0, its own program in a Web Worker), with their licences. Served
 * like the page's files but left out of the build fingerprint: they change only with a version bump, which changes
 * the chess page's own files too.
 */
export const CHESS_VENDOR: Record<string, { file: string; mime: string }> = Object.fromEntries(
  [
    ["three.module.js", "text/javascript; charset=utf-8"],
    ["three.core.js", "text/javascript; charset=utf-8"],
    ["RoomEnvironment.js", "text/javascript; charset=utf-8"],
    ["BufferGeometryUtils.js", "text/javascript; charset=utf-8"],
    ["chess.js", "text/javascript; charset=utf-8"],
    ["stockfish-19-lite-single.js", "text/javascript; charset=utf-8"],
    ["stockfish-19-lite-single.wasm", "application/wasm"],
    ["LICENSE-three.txt", "text/plain; charset=utf-8"],
    ["LICENSE-chess.js.txt", "text/plain; charset=utf-8"],
    ["COPYING-stockfish.txt", "text/plain; charset=utf-8"],
    ["README.md", "text/plain; charset=utf-8"],
  ].map(([f, mime]) => [`/chess/vendor/${f}`, { file: `chess/vendor/${f}`, mime: mime! }]),
);

/**
 * Holiday art (David, 2026-11-28): original drawings made by `scripts/holiday-art.py`, for each theme the page
 * knows (`THEMES` in panel-render.mjs; a test keeps the two lists equal): two corner scenes, a border tile, and
 * the wide scene the Weather screen shows on the holiday itself (2026-12-03).
 */
export const THEME_KEYS = ["thanksgiving", "christmas", "newyear", "valentines", "stpatricks", "easter", "july4", "halloween"];
for (const key of THEME_KEYS) {
  for (const part of ["left", "right", "edge", "day"]) STATIC[`/themes/${key}-${part}.svg`] = { file: `themes/${key}-${part}.svg`, mime: "image/svg+xml" };
}

/**
 * A short fingerprint of the page's own files (the ones listed above), so the wall can tell that
 * a deploy changed them and reload itself. Read fresh each time: a deploy that copies new files
 * changes it even before the service restarts. Nothing in it is secret.
 */
export async function buildId(dir = PUBLIC_DIR): Promise<string> {
  const hash = createHash("sha256");
  for (const key of Object.keys(STATIC).sort()) {
    const file = STATIC[key]!.file;
    hash.update(file);
    try {
      hash.update(await readFile(path.join(dir, file)));
    } catch {
      hash.update("missing");
    }
  }
  return hash.digest("hex").slice(0, 12);
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Host header without the port, lowercased. */
export function hostnameOf(header: string | undefined): string {
  if (!header) return "";
  const h = header.toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  return h.split(":")[0] ?? "";
}

/**
 * Parses a single-range "bytes=a-b" header. Returns null for unsupported or
 * unsatisfiable ranges.
 */
export function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const [, a = "", b = ""] = m;
  if (a === "" && b === "") return null;
  let start: number;
  let end: number;
  if (a === "") {
    const suffix = Number(b);
    if (suffix === 0) return null;
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (start >= size || start > end) return null;
  return { start, end };
}

const HEX16 = /^[0-9a-f]{16}$/;
const IMPORT_STATUS: Record<ImportResult, number> = { added: 200, already: 409, busy: 503, full: 507, gone: 404, not_a_photo: 415, unreadable: 422, failed: 500 };

function send(res: http.ServerResponse, status: number, body: string | Buffer, type = "text/plain; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": type,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

/** True when the browser says the request came from a page this server served. */
function sameOrigin(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (typeof origin !== "string" || !host) return false;
  try {
    const o = new URL(origin);
    return o.protocol === "http:" && o.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

/** The request body as text, or null when it is larger than `max` bytes. */
async function readBody(req: http.IncomingMessage, max: number): Promise<string | null> {
  return (await readBytes(req, max))?.toString("utf8") ?? null;
}

function readBytes(req: http.IncomingMessage, max: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) over = true;
      else chunks.push(c);
    });
    req.on("end", () => resolve(over ? null : Buffer.concat(chunks)));
    req.on("error", () => resolve(null));
  });
}

/** Where the wall is, to 2 decimals: Home from the settings, else the Pi's weather point, else null. */
export function homePoint(settings: SettingsStore, config: Config): { lat: number; lon: number } | null {
  const h = settings.current().home;
  const p = h ? { lat: h.lat, lon: h.lon } : config.weather;
  return p ? { lat: Math.round(p.lat * 100) / 100, lon: Math.round(p.lon * 100) / 100 } : null;
}

/** The point the weather reads, or null with Weather off in Settings: then no read goes out and nothing is kept (David, 2026-12-03). */
export function weatherPoint(settings: SettingsStore, config: Config): { lat: number; lon: number } | null {
  return settings.current().sections.weather ? homePoint(settings, config) : null;
}

/**
 * The week as the page may see it: with Meals turned off in Settings (David, 2026-12-03), no meal leaves the
 * server, so the calendar, the screensaver and the day sheets show none. The status stays as read.
 */
export function withoutMeals<T>(data: T, settings: SettingsStore): T {
  if (settings.current().sections.meals !== false || !data || typeof data !== "object") return data;
  const d = data as Record<string, unknown>;
  const meals = d.meals && typeof d.meals === "object" ? (d.meals as Record<string, unknown>) : null;
  return meals ? ({ ...d, meals: { ...meals, items: [] } } as T) : data;
}

export function createServer(
  config: Config,
  library: MediaLibrary,
  weather?: WeatherSource,
  week?: WeekSource,
  settings: SettingsStore = new SettingsStore(null),
  events?: EventWriter,
  editor?: EventEditor,
  meals?: MealEditor,
  measure?: MeasureStore,
  ownPlaces?: LocalPlaces,
  geo: (q: unknown) => Promise<GeoResult> = (q) => searchTowns(q),
  addresses: () => string[] = () => lanAddresses(),
  wifiName: () => Promise<string | null> = wifiNameReader(),
  usb?: UsbImport,
  wifi?: WifiControl,
  homeControl?: HomeControl,
  links?: { sites: () => readonly LinkSite[]; add?: (host: unknown) => Promise<AddSiteResult>; youtube?: () => readonly YouTubePick[]; web?: () => readonly WebApp[]; youtubeAt?: () => number },
  texts?: Pick<WallTexts, "current" | "dismiss" | "poll">,
  room?: Pick<WallRoom, "current" | "dismiss" | "poll" | "fresh" | "vote" | "restore" | "phoneUrl">,
  words?: Pick<WordGame, "view" | "guess" | "board">,
  trivia?: { game: Pick<WallTrivia, "current" | "act">; phoneQr: string | null },
  arcade?: Pick<ArcadeScores, "board" | "record">,
  history?: Pick<WallHistory, "day">,
  smiles?: Pick<WallSmiles, "day">,
  countdowns?: Pick<WallCountdowns, "current" | "poll" | "phoneQr">,
  volumeLink?: Pick<WallVolumeLink, "report">,
  chess?: Pick<ChessStore, "overview" | "game" | "save" | "rename" | "remove" | "setGuests" | "setPrefs" | "setSettings">,
  guide?: Pick<WallGuide, "current" | "wifi" | "tick">,
): http.Server {
  // The phone's Polls page, as a code on the poll's sheet: the Worker's own host (personal config, never in the repo).
  const allowed = new Set([...LOOPBACK, ...config.allowedHosts]);

  return http.createServer(async (req, res) => {
    // Rejects DNS-rebinding: a web page cannot reach family photos through
    // 127.0.0.1 unless it arrives with an expected Host.
    if (!allowed.has(hostnameOf(req.headers.host))) {
      return send(res, 403, "Forbidden host");
    }
    const url = new URL(req.url ?? "/", "http://localhost");

    // The one write: a settings change from this server's own page. A page on another site
    // cannot send it, because the browser's Origin header must name this server and the body
    // must be JSON (which a cross-site form cannot send without asking first).
    if (req.method === "PUT" && url.pathname === "/api/settings") {
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return send(res, 403, JSON.stringify({ error: "forbidden" }), "application/json");
      }
      const body = await readBody(req, 4096);
      if (body === null) return send(res, 413, JSON.stringify({ error: "too_large" }), "application/json");
      let patch: unknown;
      try {
        patch = JSON.parse(body);
      } catch {
        return send(res, 400, JSON.stringify({ error: "invalid" }), "application/json");
      }
      const before = settings.current();
      const r = await settings.update(patch);
      if (!r.ok) return send(res, r.error === "invalid" ? 400 : 500, JSON.stringify({ error: r.error }), "application/json");
      // Home moved, or Weather turned on or off: read for the new place now rather than at the next 15-minute
      // read (turned off, the read finds no place, drops what it held and fetches nothing).
      if (JSON.stringify(r.settings.home) !== JSON.stringify(before.home) || r.settings.sections.weather !== before.sections.weather) {
        void weather?.refresh?.();
      }
      // Texts turned on: read now, so a waiting text shows without the 30-second wait.
      if (r.settings.texts && !before.texts) void texts?.poll();
      if (r.settings.polls && !before.polls) void room?.poll();
      if (r.settings.countdowns && !before.countdowns) void countdowns?.poll();
      // The wall's volume changed on the wall: the phone's House page shows the wall's own level.
      if (r.settings.volume !== before.volume) void volumeLink?.report();
      return send(res, 200, JSON.stringify({ settings: r.settings, persistent: settings.persistent }), "application/json");
    }

    // Measuring the wall (src/measure.ts). While a script drives the wall, every write from it is
    // refused before anything is sent, so a scripted run can never change Skylight.
    if (req.method === "POST" && /^\/api\/(events|meals)\//.test(url.pathname) && measure?.status().drive) {
      req.resume();
      return send(res, 503, JSON.stringify({ ok: false, reason: "unavailable" }), "application/json");
    }
    // A batch of frame times, tap delays and freezes from this server's own page, kept only while the
    // "on" flag exists. Same guards as the settings change.
    if (url.pathname === "/api/measure" && req.method !== "GET" && req.method !== "HEAD") {
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return send(res, 403, JSON.stringify({ error: "forbidden" }), "application/json");
      }
      if (!measure || !measure.status().on) {
        req.resume();
        return send(res, 404, JSON.stringify({ error: "off" }), "application/json");
      }
      const body = await readBody(req, 64 * 1024);
      if (body === null) return send(res, 413, JSON.stringify({ error: "too_large" }), "application/json");
      let raw: unknown;
      try {
        raw = JSON.parse(body);
      } catch {
        return send(res, 400, JSON.stringify({ error: "invalid" }), "application/json");
      }
      const batch = cleanBatch(raw);
      if (!batch) return send(res, 400, JSON.stringify({ error: "invalid" }), "application/json");
      const r = await measure.append(batch);
      if (r === "off") return send(res, 404, JSON.stringify({ error: "off" }), "application/json");
      if (r === "full") return send(res, 507, JSON.stringify({ error: "full" }), "application/json");
      res.writeHead(204, { "Cache-Control": "no-store" });
      return res.end();
    }

    // Delete a photo added from a phone or a USB stick, from the held photo on the wall (David, 2026-11-30). By id only; this
    // loopback server only (the upload listener serves nothing else), same guards as the settings change.
    if (url.pathname === "/api/photos/delete") {
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return send(res, 403, JSON.stringify({ ok: false, error: "forbidden" }), "application/json");
      }
      const body = await readBody(req, 1024);
      if (body === null) return send(res, 413, JSON.stringify({ ok: false, error: "too_large" }), "application/json");
      let id: unknown;
      try {
        id = (JSON.parse(body) as { id?: unknown })?.id;
      } catch {
        return send(res, 400, JSON.stringify({ ok: false, error: "invalid" }), "application/json");
      }
      if (typeof id !== "string" || !/^[0-9a-f]{16}$/.test(id)) return send(res, 400, JSON.stringify({ ok: false, error: "invalid" }), "application/json");
      const r = await library.remove(id);
      if (r === "removed") console.log("photos: removed one photo from the wall");
      const status = r === "removed" ? 200 : r === "not_found" ? 404 : r === "not_deletable" ? 409 : 500;
      return send(res, status, JSON.stringify(r === "removed" ? { ok: true } : { ok: false, error: r }), "application/json");
    }

    // Copy one photo from a USB stick into the wall's folder (step 4, David 2026-11-29). By keys only, from the last
    // listing; this loopback server only, same guards as the delete. One photo per request, so the page shows progress.
    if (url.pathname === "/api/usb/import") {
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!usb) {
        req.resume();
        return send(res, 404, JSON.stringify({ ok: false, error: "off" }), "application/json");
      }
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return send(res, 403, JSON.stringify({ ok: false, error: "forbidden" }), "application/json");
      }
      const body = await readBody(req, 1024);
      if (body === null) return send(res, 413, JSON.stringify({ ok: false, error: "too_large" }), "application/json");
      let pick: { stick?: unknown; id?: unknown } | null;
      try {
        pick = JSON.parse(body) as { stick?: unknown; id?: unknown } | null;
      } catch {
        return send(res, 400, JSON.stringify({ ok: false, error: "invalid" }), "application/json");
      }
      if (!pick || !HEX16.test(String(pick.stick)) || !HEX16.test(String(pick.id)) || typeof pick.stick !== "string" || typeof pick.id !== "string") {
        return send(res, 400, JSON.stringify({ ok: false, error: "invalid" }), "application/json");
      }
      const r = await usb.importOne(pick.stick, pick.id);
      return send(res, IMPORT_STATUS[r], JSON.stringify(r === "added" ? { ok: true } : { ok: false, error: r }), "application/json");
    }

    if (url.pathname === "/api/week/read-now") {
      // "Read now" in Settings. The week service reads at most once in 30 s, however often it is tapped;
      // the answer says how the read went, and the page then asks for the week as usual.
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req)) {
        req.resume();
        return send(res, 403, JSON.stringify({ error: "forbidden" }), "application/json");
      }
      req.resume();
      const r = week?.readNow ? await week.readNow() : week ? week.current() : null;
      const state = r ? r.state : "not_configured";
      return send(res, 200, JSON.stringify({ ok: state === "ok", state, fetchedAt: r ? r.fetchedAt : null }), "application/json");
    }
    if (url.pathname === "/api/week/wake") {
      // The page was woken by a touch during sleep hours, when the timer reads nothing. It asks for
      // one read; the week service reads only if the last one is more than three minutes old.
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req)) {
        req.resume();
        return send(res, 403, JSON.stringify({ error: "forbidden" }), "application/json");
      }
      req.resume();
      void week?.wake?.();
      res.writeHead(204, { "Cache-Control": "no-store" });
      return res.end();
    }

    // The calendars an add form offers, read fresh from the Worker each time the form opens. The Worker's
    // opaque keys and labels only; never an id. No list means no add (the wall fails closed).
    if (url.pathname === "/api/calendars") {
      if (req.method !== "GET") return send(res, 405, "Method not allowed");
      if (!events || !events.calendars) return send(res, 200, JSON.stringify({ ok: true, picker: false }), "application/json");
      const r = await events.calendars();
      return send(res, r.ok ? 200 : 503, JSON.stringify(r), "application/json");
    }

    // Address search for the add form's Where (David, 2026-11-28): what was typed goes in the body; the
    // Worker asks Google. Only the suggestions' texts come back, re-checked by the writer.
    // Home (Settings, Display): find a town by name. Only labels and rounded points come back.
    if (url.pathname === "/api/home/search") {
      if (req.method !== "POST") return send(res, 405, "Method not allowed");
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return send(res, 403, JSON.stringify({ ok: false, reason: "not_allowed" }), "application/json");
      }
      const body = await readBody(req, 512);
      if (body === null) return send(res, 413, JSON.stringify({ ok: false, reason: "invalid_query" }), "application/json");
      let q: unknown = null;
      try {
        q = (JSON.parse(body) as { q?: unknown }).q;
      } catch {
        q = null;
      }
      const r = await geo(q);
      const out = r.ok ? { ok: true, results: r.results.slice(0, 5).map((h) => ({ name: h.name, lat: h.lat, lon: h.lon })) } : { ok: false, reason: r.reason };
      return send(res, 200, JSON.stringify(out), "application/json");
    }

    // Wi-Fi settings (Settings > Display, src/wifi.ts). This loopback server only. The join's body carries the
    // password: it goes to nmcli and nowhere else; no answer, log line or error repeats it.
    if (url.pathname === "/api/wifi" || url.pathname === "/api/wifi/networks" || url.pathname === "/api/wifi/join") {
      const json = (status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json");
      if (url.pathname === "/api/wifi/join") {
        if (req.method !== "POST") {
          req.resume();
          return send(res, 405, "Method not allowed");
        }
        if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
          req.resume();
          return json(403, { ok: false, reason: "not_allowed", back: null, tried: false, previous: null });
        }
        if (!wifi) {
          req.resume();
          return json(404, { ok: false, reason: "unavailable", back: null, tried: false, previous: null });
        }
        const body = await readBody(req, 1024);
        if (body === null) return json(413, { ok: false, reason: "invalid", back: null, tried: false, previous: null });
        let ask: { ssid?: unknown; password?: unknown } = {};
        try {
          ask = JSON.parse(body) ?? {};
        } catch {
          return json(400, { ok: false, reason: "invalid", back: null, tried: false, previous: null });
        }
        return json(200, await wifi.join(ask.ssid, ask.password));
      }
      if (req.method !== "GET") return send(res, 405, "Method not allowed");
      if (!wifi) return json(404, { error: "off" });
      if (url.pathname === "/api/wifi") return json(200, await wifi.status());
      return json(200, await wifi.scan());
    }

    // Home control (thermostats and lights, David 2026-12-02): read while the Home screen is open; a switch or a
    // set point on one tap. The Worker holds every vendor key; this server passes on checked fields only.
    // Texts to the wall (David, 2026-11-22): the page reads the cleaned list and dismisses one on this wall.
    if (url.pathname === "/api/texts" || url.pathname === "/api/texts/dismiss") {
      const json = (status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json");
      if (url.pathname === "/api/texts") {
        if (req.method !== "GET") return send(res, 405, "Method not allowed");
        return json(200, texts ? texts.current() : { state: "not_configured", notes: [] });
      }
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return json(403, { ok: false });
      }
      const body = await readBody(req, 256);
      if (body === null) return json(413, { ok: false });
      let id: unknown = null;
      try {
        const parsed: unknown = JSON.parse(body);
        id = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).id : null;
      } catch {
        return json(400, { ok: false });
      }
      return json(200, { ok: texts ? await texts.dismiss(id) : false });
    }

    // Today in history, pulled live by the Worker (src/history-live.ts; David, 2026-12-14). Off in Settings: nothing.
    if (url.pathname === "/api/history") {
      if (req.method !== "GET") return send(res, 405, "Method not allowed");
      if (!settings.current().history) return send(res, 200, JSON.stringify({ state: "off", lines: [], credit: null }), "application/json");
      if (!history) return send(res, 200, JSON.stringify({ state: "not_configured", lines: [], credit: null }), "application/json");
      return send(res, 200, JSON.stringify(await history.day(url.searchParams.get("day"))), "application/json");
    }

    // Jokes and quotes on the same card (src/smiles-live.ts; David, 2026-12-14). Both off in Settings: nothing asked.
    if (url.pathname === "/api/smiles") {
      if (req.method !== "GET") return send(res, 405, "Method not allowed");
      const s = settings.current();
      if (!s.jokes && !s.quotes) return send(res, 200, JSON.stringify({ state: "off", jokes: [], quotes: [] }), "application/json");
      if (!smiles) return send(res, 200, JSON.stringify({ state: "not_configured", jokes: [], quotes: [] }), "application/json");
      return send(res, 200, JSON.stringify(forSettings(await smiles.day(url.searchParams.get("date")), s)), "application/json");
    }

    // Family countdowns (src/countdowns.ts; David, 2026-12-17): the cleaned list, and a code to the phones' page.
    if (url.pathname === "/api/countdowns" || url.pathname === "/api/countdowns/qr") {
      if (req.method !== "GET") return send(res, 405, "Method not allowed");
      if (url.pathname === "/api/countdowns/qr") {
        const qr = countdowns ? countdowns.phoneQr() : null;
        return send(res, 200, JSON.stringify(countdowns ? { state: qr ? "ok" : "failed", qr } : { state: "not_configured", qr: null }), "application/json");
      }
      return send(res, 200, JSON.stringify(countdowns ? countdowns.current() : { state: "not_configured", countdowns: [] }), "application/json");
    }

    // The house guide (src/guide.ts; David, 2026-12-27): the cleaned page, a task ticked off, and the guest Wi-Fi's code when
    // it is opened.
    if (url.pathname === "/api/guide/tick") {
      const json = (status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json");
      if (req.method !== "POST" || !sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return req.method === "POST" ? json(403, { ok: false }) : send(res, 405, "Method not allowed");
      }
      const body = await readBody(req, 512);
      if (body === null) return json(413, { ok: false });
      let fields: Record<string, unknown>;
      try {
        fields = Object(JSON.parse(body)) as Record<string, unknown>;
      } catch {
        return json(400, { ok: false });
      }
      return json(200, guide ? await guide.tick(fields.id, fields.on, fields.date) : { ok: false });
    }
    if (url.pathname === "/api/guide" || url.pathname === "/api/guide/wifi") {
      if (req.method !== "GET") return send(res, 405, "Method not allowed");
      const none = { state: "not_configured", ...NO_GUIDE };
      const body = url.pathname === "/api/guide" ? (guide?.current() ?? none) : ((await guide?.wifi()) ?? { state: "not_set" });
      return send(res, 200, JSON.stringify(body), "application/json");
    }

    // Family polls (src/room.ts; David, 2026-12-12): the page reads the cleaned list, with ?fresh=1 while a poll's sheet
    // is open (a read of the Worker at most every 2 seconds), and dismisses one on this wall only.
    // Apps > Polls (David, 2026-12-13): a code to the phones' Polls page, so anyone can add a poll.
    if (url.pathname === "/api/room/qr") {
      if (req.method !== "GET") return send(res, 405, "Method not allowed");
      const link = room ? room.phoneUrl() : null;
      return send(res, 200, JSON.stringify(room ? { state: link ? "ok" : "failed", qr: link ? qrSvg(link) : null } : { state: "not_configured", qr: null }), "application/json");
    }
    if (url.pathname === "/api/room" || url.pathname === "/api/room/dismiss" || url.pathname === "/api/room/vote" || url.pathname === "/api/room/restore") {
      const json = (status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json");
      if (url.pathname === "/api/room") {
        if (req.method !== "GET") return send(res, 405, "Method not allowed");
        if (!room) return json(200, { state: "not_configured", polls: [], hidden: 0 });
        if (url.searchParams.get("fresh") === "1") await room.fresh();
        return json(200, room.current());
      }
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return json(403, { ok: false });
      }
      const body = await readBody(req, 512);
      if (body === null) return json(413, { ok: false });
      let fields: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(body);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) fields = parsed as Record<string, unknown>;
      } catch {
        return json(400, { ok: false });
      }
      // A vote at the wall (2026-12-13): the choice and the tapped name, checked against the kept poll, then the Worker.
      if (url.pathname === "/api/room/restore") return json(200, { id: room ? await room.restore() : null });
      if (url.pathname === "/api/room/vote") return json(200, room ? await room.vote(fields.id, fields.choice, fields.name) : { ok: false, reason: "not_configured" });
      return json(200, { ok: room ? await room.dismiss(fields.id) : false });
    }

    // Daily word (src/word-game.ts; David, 2026-12-13): the page reads a player's game and the streak board, and sends
    // a guess; the day's word comes back only once that player's game is over.
    // Family trivia (src/trivia.ts): the Trivia screen reads the game about once a second while it is open, and its
    // buttons (new game, start, end) go to the Worker with the display's token. Phones answer through the Worker.
    if (url.pathname === "/api/trivia" || url.pathname === "/api/trivia/act") {
      const json = (status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json");
      if (!trivia) {
        req.resume();
        return json(200, { ok: false, state: "not_configured", game: null, wins: [], qr: null });
      }
      if (url.pathname === "/api/trivia") {
        if (req.method !== "GET") return send(res, 405, "Method not allowed");
        return json(200, { ok: true, ...(await trivia.game.current()), qr: trivia.phoneQr });
      }
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return json(403, { ok: false, reason: "forbidden" });
      }
      const body = await readBody(req, 256);
      if (body === null) return json(413, { ok: false, reason: "too_large" });
      let parsed: Record<string, unknown> = {};
      try {
        const v: unknown = JSON.parse(body);
        if (v && typeof v === "object") parsed = v as Record<string, unknown>;
      } catch {
        return json(400, { ok: false, reason: "invalid" });
      }
      return json(200, { ...(await trivia.game.act(parsed)), qr: trivia.phoneQr });
    }
    if (url.pathname === "/api/word" || url.pathname === "/api/word/guess") {
      const json = (status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json");
      if (!words) {
        req.resume();
        return json(200, { ok: false, reason: "not_configured" });
      }
      if (url.pathname === "/api/word") {
        if (req.method !== "GET") return send(res, 405, "Method not allowed");
        const player = url.searchParams.get("player");
        return json(200, { ok: true, game: player === null ? null : words.view(player), board: words.board() });
      }
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return json(403, { ok: false, reason: "forbidden" });
      }
      const body = await readBody(req, 512);
      if (body === null) return json(413, { ok: false, reason: "too_large" });
      let parsed: Record<string, unknown> = {};
      try {
        const v: unknown = JSON.parse(body);
        if (v && typeof v === "object") parsed = v as Record<string, unknown>;
      } catch {
        return json(400, { ok: false, reason: "invalid" });
      }
      const r = await words.guess(parsed.player, parsed.word);
      return json(200, { ...r, board: words.board() });
    }

    // The arcade games' high scores (src/arcade-scores.ts; Lightkeeper, David 2026-12-14): the page reads a game's board
    // and sends a finished game's score. Guest plays but is never kept.
    if (url.pathname === "/api/arcade" || url.pathname === "/api/arcade/score") {
      const json = (status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json");
      if (!arcade) {
        req.resume();
        return json(200, { ok: false, reason: "not_configured", board: [] });
      }
      if (url.pathname === "/api/arcade") {
        if (req.method !== "GET") return send(res, 405, "Method not allowed");
        return json(200, { ok: true, board: arcade.board(url.searchParams.get("game")) });
      }
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return json(403, { ok: false, reason: "forbidden" });
      }
      const body = await readBody(req, 512);
      if (body === null) return json(413, { ok: false, reason: "too_large" });
      let parsed: Record<string, unknown> = {};
      try {
        const v: unknown = JSON.parse(body);
        if (v && typeof v === "object") parsed = v as Record<string, unknown>;
      } catch {
        return json(400, { ok: false, reason: "invalid" });
      }
      const r = await arcade.record(parsed.game, parsed.player, parsed.score, parsed.wave);
      return json(200, { ...r, board: arcade.board(parsed.game) });
    }

    // Chess (David, 2026-12-20; src/chess-store.ts): the page reads its games, guests and settings, and saves a game
    // after every move. Writes come only from this server's own page, as JSON.
    if (url.pathname === "/api/chess" || url.pathname === "/api/chess/game") {
      const json = (status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json");
      if (!chess) {
        req.resume();
        return json(200, { ok: false, reason: "not_configured" });
      }
      if (req.method === "GET") {
        if (url.pathname === "/api/chess") return json(200, { ok: true, ...chess.overview() });
        const g = chess.game(url.searchParams.get("id"));
        return g ? json(200, { ok: true, game: g }) : json(404, { ok: false, reason: "not_found" });
      }
      if (req.method !== "POST" || url.pathname !== "/api/chess") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return json(403, { ok: false, reason: "forbidden" });
      }
      const body = await readBody(req, 96 * 1024);
      if (body === null) return json(413, { ok: false, reason: "too_large" });
      let p: Record<string, unknown> = {};
      try {
        const v: unknown = JSON.parse(body);
        if (v && typeof v === "object") p = v as Record<string, unknown>;
      } catch {
        return json(400, { ok: false, reason: "invalid" });
      }
      const r =
        p.op === "save" ? await chess.save(p.game)
        : p.op === "rename" ? await chess.rename(p.id, p.name)
        : p.op === "delete" ? await chess.remove(p.id)
        : p.op === "guests" ? await chess.setGuests(p.guests)
        : p.op === "prefs" ? await chess.setPrefs(p.prefs)
        : p.op === "settings" ? await chess.setSettings(p.settings, p.last)
        : ({ ok: false, reason: "invalid" } as const);
      return json(r.ok ? 200 : r.reason === "not_found" ? 404 : 422, r);
    }

    if (url.pathname === "/api/control" || url.pathname === "/api/control/thermostat" || url.pathname === "/api/control/switch") {
      const json = (status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json");
      if (url.pathname === "/api/control") {
        if (req.method !== "GET") return send(res, 405, "Method not allowed");
        if (!homeControl) return json(200, { ok: false, reason: "not_configured" });
        return json(200, await homeControl.read());
      }
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return json(403, { ok: false, reason: "not_allowed" });
      }
      const body = await readBody(req, 512);
      if (body === null) return json(413, { ok: false, reason: "invalid" });
      let ask: unknown = null;
      try {
        ask = JSON.parse(body);
      } catch {
        return json(400, { ok: false, reason: "invalid" });
      }
      if (!homeControl) return json(200, { ok: false, reason: "not_set_up" });
      return json(200, url.pathname.endsWith("/thermostat") ? await homeControl.setThermostat(ask) : await homeControl.setLight(ask));
    }

    // The family's own places, for Where's type-ahead: event locations the wall has read, most used first.
    if (url.pathname === "/api/places/mine") {
      if (req.method !== "GET") return send(res, 405, "Method not allowed");
      const places = ownPlaces ? ownPlaces.list(200).map((p) => p.text) : [];
      return send(res, 200, JSON.stringify({ ok: true, places }), "application/json");
    }

    if (url.pathname === "/api/places") {
      if (req.method !== "POST") return send(res, 405, "Method not allowed");
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return send(res, 403, JSON.stringify({ ok: false, reason: "not_allowed" }), "application/json");
      }
      const body = await readBody(req, 512);
      if (body === null) return send(res, 413, JSON.stringify({ ok: false, reason: "invalid_query" }), "application/json");
      let q: unknown;
      try {
        q = (JSON.parse(body) as { input?: unknown }).input;
      } catch {
        q = null;
      }
      if (!events || !events.places) return send(res, 200, JSON.stringify({ ok: false, reason: "not_configured" }), "application/json");
      if (typeof q !== "string") return send(res, 400, JSON.stringify({ ok: false, reason: "invalid_query" }), "application/json");
      const r = await events.places(q, homePoint(settings, config));
      const out = r.ok ? { ok: true, suggestions: r.suggestions.slice(0, 5) } : { ok: false, reason: r.reason };
      return send(res, 200, JSON.stringify(out), "application/json");
    }

    // Speak (David, 2026-12-28): the sound goes on to the Worker and is kept nowhere; the form's fields come back.
    // It saves nothing: the page fills in the form, and Preview and Add it are as for any event.
    if (url.pathname === "/api/speak") {
      if (req.method !== "POST") return send(res, 405, "Method not allowed");
      if (!sameOrigin(req) || (req.headers["content-type"] ?? "").toLowerCase() !== "audio/wav") {
        req.resume();
        return send(res, 403, JSON.stringify({ ok: false, reason: "not_allowed" }), "application/json");
      }
      const sound = await readBytes(req, MAX_SPEAK_BYTES);
      if (sound === null) return send(res, 413, JSON.stringify({ ok: false, reason: "unavailable" }), "application/json");
      const r = events?.speak ? await events.speak(sound) : { ok: false, reason: "off" };
      return send(res, 200, JSON.stringify(r), "application/json");
    }

    // Adding an event from the screen: a preview that changes nothing, then a commit. The same
    // two guards as the settings change, and the Worker checks everything again.
    const add = /^\/api\/events\/(preview|commit)$/.exec(url.pathname);
    if (req.method === "POST" && add) {
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return send(res, 403, JSON.stringify({ ok: false, reason: "not_allowed" }), "application/json");
      }
      const body = await readBody(req, 2048);
      if (body === null) return send(res, 413, JSON.stringify({ ok: false, reason: "invalid_title" }), "application/json");
      let input: unknown;
      try {
        input = JSON.parse(body);
      } catch {
        return send(res, 400, JSON.stringify({ ok: false, reason: "invalid_title" }), "application/json");
      }
      if (!events) return send(res, 503, JSON.stringify({ ok: false, reason: "not_configured" }), "application/json");
      const r = add[1] === "commit" ? await events.commit(input) : await events.preview(input);
      const out = r.ok
        ? { ok: true, event: { title: r.event.title, start: r.event.start, end: r.event.end, allDay: r.event.allDay, location: r.event.location, ...(r.event.profiles ? { profiles: r.event.profiles } : {}), ...(r.event.calendar ? { calendar: r.event.calendar } : {}), ...(r.event.repeat ? { repeat: r.event.repeat } : {}) }, confirmed: r.confirmed }
        : { ok: false, reason: r.reason };
      return send(res, r.ok ? 200 : 422, JSON.stringify(out), "application/json");
    }

    // Changing or deleting an event from the screen: the same guards as adding one. The Worker
    // re-checks everything and allows it only on the Skylight backend.
    const change = /^\/api\/events\/(edit|delete)\/(preview|commit)$/.exec(url.pathname);
    if (req.method === "POST" && change) {
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return send(res, 403, JSON.stringify({ ok: false, reason: "not_allowed" }), "application/json");
      }
      const body = await readBody(req, 2048);
      if (body === null) return send(res, 413, JSON.stringify({ ok: false, reason: "invalid_title" }), "application/json");
      let input: unknown;
      try {
        input = JSON.parse(body);
      } catch {
        return send(res, 400, JSON.stringify({ ok: false, reason: "invalid_title" }), "application/json");
      }
      if (!editor) return send(res, 503, JSON.stringify({ ok: false, reason: "not_configured" }), "application/json");
      const [, kind, step] = change;
      const r =
        kind === "edit"
          ? step === "commit" ? await editor.commitEdit(input) : await editor.previewEdit(input)
          : step === "commit" ? await editor.commitRemove(input) : await editor.previewRemove(input);
      return send(res, r.ok ? 200 : 422, JSON.stringify(r), "application/json");
    }

    // Add site on a meal (David, 2026-12-24): one more site a meal's link may open, by its host name only.
    if (url.pathname === "/api/links/add") {
      const json = (status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json");
      if (req.method !== "POST") {
        req.resume();
        return send(res, 405, "Method not allowed");
      }
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return json(403, { ok: false, reason: "forbidden" });
      }
      if (!links?.add) {
        req.resume();
        return json(503, { ok: false, reason: "not_configured" });
      }
      const body = await readBody(req, 1024);
      if (body === null) return json(413, { ok: false, reason: "too_large" });
      let host: unknown = null;
      try {
        host = (JSON.parse(body) as { host?: unknown } | null)?.host;
      } catch {
        return json(400, { ok: false, reason: "invalid" });
      }
      const r = await links.add(host);
      if (r.ok) console.log(`links: ${r.host} added from a meal`);
      return json(r.ok ? 200 : r.reason === "invalid" ? 400 : 503, r);
    }
    // Changing or deleting a meal from the screen: the same guards again. The Worker re-checks
    // everything and allows it only on the Skylight backend.
    const mealChange = /^\/api\/meals\/(add|edit|delete)\/(preview|commit)$/.exec(url.pathname);
    if (req.method === "POST" && mealChange) {
      if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        req.resume();
        return send(res, 403, JSON.stringify({ ok: false, reason: "not_allowed" }), "application/json");
      }
      // Only an edit carries the instructions (up to 5,000 characters, meal-edits.ts).
      const edit = mealChange[1] === "edit";
      const body = await readBody(req, edit ? 32 * 1024 : 2048);
      if (body === null) return send(res, 413, JSON.stringify({ ok: false, reason: edit ? "text_too_long" : "invalid_title" }), "application/json");
      let input: unknown;
      try {
        input = JSON.parse(body);
      } catch {
        return send(res, 400, JSON.stringify({ ok: false, reason: "invalid_title" }), "application/json");
      }
      if (!meals) return send(res, 503, JSON.stringify({ ok: false, reason: "not_configured" }), "application/json");
      const [, kind, step] = mealChange;
      const r =
        kind === "add"
          ? step === "commit" ? await meals.commitAdd(input) : await meals.previewAdd(input)
          : kind === "edit"
            ? step === "commit" ? await meals.commitEdit(input) : await meals.previewEdit(input)
            : step === "commit" ? await meals.commitRemove(input) : await meals.previewRemove(input);
      return send(res, r.ok ? 200 : 422, JSON.stringify(r), "application/json");
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      req.resume();
      return send(res, 405, "Method not allowed");
    }

    if (url.pathname === "/api/events/day") {
      if (!editor) return send(res, 503, JSON.stringify({ ok: false, reason: "not_configured" }), "application/json");
      const r = await editor.day(url.searchParams.get("date") ?? "");
      return send(res, r.ok ? 200 : 422, JSON.stringify(r), "application/json");
    }

    if (url.pathname === "/api/meals/day") {
      if (!meals) return send(res, 503, JSON.stringify({ ok: false, reason: "not_configured" }), "application/json");
      const r = await meals.day(url.searchParams.get("date") ?? "");
      return send(res, r.ok ? 200 : 422, JSON.stringify(r), "application/json");
    }

    // A photo of the dish, for the open meal. Its name comes from its bytes, so the page may keep it.
    if (req.method === "GET" && url.pathname.startsWith("/api/meals/photo/")) {
      const bytes = (await meals?.photo?.(url.pathname.slice("/api/meals/photo/".length))) ?? null;
      if (!bytes) return send(res, 404, "Not found");
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": bytes.length, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400, immutable" });
      return void res.end(bytes);
    }

    if (url.pathname === "/api/settings") {
      return send(res, 200, JSON.stringify({ settings: settings.current(), persistent: settings.persistent }), "application/json");
    }
    // The wall's volume alone, read by the page every few seconds so a phone's change (src/wall-volume.ts) is heard.
    if (url.pathname === "/api/volume") {
      return send(res, 200, JSON.stringify({ level: settings.current().volume }), "application/json");
    }

    const asset = STATIC[url.pathname] ?? CHESS_VENDOR[url.pathname];
    if (asset) {
      try {
        // Text files as text; the font as bytes.
        const binary = !asset.mime.startsWith("text/");
        return send(res, 200, binary ? await readFile(path.join(PUBLIC_DIR, asset.file)) : await readFile(path.join(PUBLIC_DIR, asset.file), "utf8"), asset.mime);
      } catch {
        return send(res, 500, "Missing UI file");
      }
    }

    if (url.pathname === "/api/measure") {
      return send(res, 200, JSON.stringify(measure ? measure.status() : { on: false, drive: false }), "application/json");
    }

    // Links in family text (David, 2026-12-02): which sites the wall may open (the screen service opens
    // them, src/viewer.ts). The allowlist is a file on the Pi (src/link-sites.ts); none set: no link opens.
    if (url.pathname === "/api/links" && req.method === "GET") {
      const sites = links ? links.sites().map((s) => ({ host: s.host, kind: s.kind })) : [];
      return send(res, 200, JSON.stringify({ sites, canAdd: Boolean(links?.add) }), "application/json");
    }
    // Apps > YouTube (David, 2026-12-02): the picks' titles and kinds, in the file's order. Never an id: the
    // page opens a pick by its place, and the screen service finds the id in the same file.
    if (url.pathname === "/api/apps" && req.method === "GET") {
      return send(res, 200, JSON.stringify({ youtube: picksForPage(links?.youtube?.() ?? []), web: webForPage(links?.web?.() ?? []), youtubeAt: links?.youtubeAt?.() ?? 0 }), "application/json");
    }
    // Where a phone on the home Wi-Fi adds photos: for the Photos screen's QR step. Only on this
    // loopback server; the upload listener itself serves nothing but its page and its route.
    if (url.pathname === "/api/upload/info" && req.method === "GET") {
      if (!config.uploadPort) return send(res, 200, JSON.stringify({ on: false, usb: !!usb }), "application/json");
      const ip = addresses()[0];
      const address = ip ? `http://${ip}:${config.uploadPort}` : null;
      return send(res, 200, JSON.stringify({
        on: true,
        // The wall shows "From a USB stick" only when USB import is on (MANTEL_USB_ROOT).
        usb: !!usb,
        url: address,
        name: `${os.hostname().toLowerCase()}.local:${config.uploadPort}`,
        qr: address ? qrSvg(address) : null,
        wifi: address ? await wifiName() : null,
      }), "application/json");
    }

    // The USB picker (src/usb.ts): which sticks are in, a stick's photos by key and date, a photo's small copy. Never
    // a name or a path. All 404 when USB import is off.
    if (url.pathname === "/api/usb/sticks" && req.method === "GET") {
      if (!usb) return send(res, 404, JSON.stringify({ error: "off" }), "application/json");
      return send(res, 200, JSON.stringify({ sticks: await usb.sticks() }), "application/json");
    }
    if (url.pathname === "/api/usb/photos" && req.method === "GET") {
      if (!usb) return send(res, 404, JSON.stringify({ error: "off" }), "application/json");
      const stick = url.searchParams.get("stick") ?? "";
      if (!HEX16.test(stick)) return send(res, 400, JSON.stringify({ error: "invalid" }), "application/json");
      const photos = await usb.photos(stick);
      if (!photos) return send(res, 404, JSON.stringify({ error: "gone" }), "application/json");
      return send(res, 200, JSON.stringify({ photos }), "application/json");
    }
    if (url.pathname === "/api/usb/thumb" && req.method === "GET") {
      const stick = url.searchParams.get("stick") ?? "";
      const id = url.searchParams.get("id") ?? "";
      if (!usb || !HEX16.test(stick) || !HEX16.test(id)) return send(res, 404, "Not found");
      const file = await usb.thumb(stick, id);
      if (!file) return send(res, 404, "Not found");
      let size: number;
      try {
        size = (await stat(file)).size;
      } catch {
        return send(res, 404, "Not found");
      }
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": size, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=600" });
      return createReadStream(file).pipe(res);
    }

    if (url.pathname === "/api/version") {
      return send(res, 200, JSON.stringify({ build: await buildId() }), "application/json");
    }

    if (url.pathname === "/api/media") {
      // Oldest first, so "chronological" on the page is simply this order.
      const items = library
        .list()
        .sort((a, b) => a.mtimeMs - b.mtimeMs || a.file.localeCompare(b.file))
        .map((i) => ({
          id: i.id,
          type: i.type,
          url: `/media/${i.id}`,
          ...(i.type === "image" ? { thumb: `/thumb/${i.id}` } : {}),
          source: i.source,
          // When the file was last changed, ms: the Photos screen groups by day and shows newest first.
          at: Math.round(i.mtimeMs),
        }));
      return send(
        res,
        200,
        JSON.stringify({
          items,
          settings: {
            photoSeconds: config.photoSeconds,
            videoMaxSeconds: config.videoMaxSeconds,
            rescanSeconds: config.rescanSeconds,
            quiet: config.quiet,
          },
        }),
        "application/json",
      );
    }

    if (url.pathname === "/api/weather") {
      // Only these fields ever leave the server, whatever the source holds; each day is rebuilt field by field.
      const w = weather?.current() ?? null;
      const days = w && Array.isArray(w.days)
        ? w.days.map((d) => ({
            date: d.date, kind: d.kind, highF: d.highF, lowF: d.lowF, rainPct: d.rainPct, sunrise: d.sunrise, sunset: d.sunset,
            uvMax: d.uvMax, windMaxMph: d.windMaxMph, feelsHighF: d.feelsHighF, feelsLowF: d.feelsLowF,
          }))
        : [];
      const hours = w && Array.isArray(w.hours)
        ? w.hours.map((h) => ({ time: h.time, kind: h.kind, tempF: h.tempF, rainPct: h.rainPct, humidity: h.humidity }))
        : [];
      const out = w
        ? {
            tempF: w.tempF, highF: w.highF, lowF: w.lowF, kind: w.kind, feelsF: w.feelsF, humidity: w.humidity,
            windMph: w.windMph, windDeg: w.windDeg, aqi: w.aqi, days, hours, tz: w.tz,
            alerts: Array.isArray(w.alerts) ? w.alerts.map((a) => ({ event: a.event, severity: a.severity, until: a.until })) : [],
          }
        : null;
      // `placed` says whether the wall has a town at all, so Weather can say "pick your town" instead of
      // "Reading the weather..." forever (2026-12-14). Only the yes or no leaves, never the point.
      return send(res, 200, JSON.stringify({ weather: out, placed: homePoint(settings, config) !== null }), "application/json");
    }

    if (url.pathname === "/api/week") {
      // Only the state, the fetch time and the cleaned week leave the server. The Worker address
      // and the service token never do.
      const r = week?.current();
      const out = r
        ? { state: r.state, fetchedAt: r.fetchedAt, data: withoutMeals(r.data, settings) }
        : { state: "not_configured", fetchedAt: null, data: null };
      return send(res, 200, JSON.stringify(out), "application/json");
    }

    if (url.pathname === "/api/week/at") {
      // Another week, for moving through the calendar: a whole number of weeks from this one.
      const raw = url.searchParams.get("offset") ?? "";
      const offset = /^-?\d{1,2}$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isInteger(offset) || offset < -WEEKS_BACK || offset > WEEKS_FORWARD) {
        return send(res, 400, JSON.stringify({ state: "bad_range", fetchedAt: null, data: null }), "application/json");
      }
      const r = week?.weekAt ? await week.weekAt(offset) : null;
      const out = r ? { state: r.state, fetchedAt: r.fetchedAt, data: withoutMeals(r.data, settings) } : { state: "not_configured", fetchedAt: null, data: null };
      return send(res, 200, JSON.stringify(out), "application/json");
    }

    const media = /^\/(media|thumb)\/([0-9a-f]{16})$/.exec(url.pathname);
    if (media) {
      const id = media[2] as string;
      const item = media[1] === "thumb" ? await library.thumb(id) : await library.resolve(id);
      if (!item) return send(res, 404, "Not found");
      let size: number;
      try {
        size = (await stat(item.file)).size;
      } catch {
        return send(res, 404, "Not found");
      }
      const base = {
        "Content-Type": item.mime,
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600",
      };
      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const range = parseRange(rangeHeader, size);
        if (!range) {
          res.writeHead(416, { ...base, "Content-Range": `bytes */${size}` });
          return res.end();
        }
        res.writeHead(206, {
          ...base,
          "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
          "Content-Length": range.end - range.start + 1,
        });
        if (req.method === "HEAD") return res.end();
        return createReadStream(item.file, range).pipe(res);
      }
      res.writeHead(200, { ...base, "Content-Length": size });
      if (req.method === "HEAD") return res.end();
      return createReadStream(item.file).pipe(res);
    }

    return send(res, 404, "Not found");
  });
}

async function main() {
  const config = loadConfig();
  const library = new MediaLibrary(config.mediaDir);
  const count = await library.refresh();
  const settings = new SettingsStore(config.settingsFile);
  await settings.load();
  // Weather follows Home (Settings, Display) when set, else the Pi's WEATHER_LAT and WEATHER_LON; neither: none.
  const weather = new WeatherService({ place: () => weatherPoint(settings, config) });
  weather.start(15 * 60_000);
  const ownPlaces = new LocalPlaces(placesFileFor(config.settingsFile));
  await ownPlaces.load();
  // Every call to the Worker goes through one recorder, and once a minute the wall reports how they went
  // (src/wall-health.ts): Manage's Wall and Photos tiles read it, so a Pi whose link is sick no longer looks fine.
  const health = config.week ? new WallHealth() : undefined;
  const worker = config.week && health ? { ...config.week, fetchFn: health.fetch } : null;
  if (worker && health) startHealthReports({ ...worker, health, cacheDir: config.mediaDir });
  const week = worker
    ? new WeekService({
        onData: (data) => ownPlaces.observe(data),
        ...worker,
        weekStart: () => settings.current().calendar.weekStart,
        // No Skylight read while the screen is dark (David, 2026-11-23).
        paused: () => readsPaused(settings.current().sleep, new Date()),
      })
    : undefined;
  week?.start(5 * 60_000);
  // After an event is added, read the calendar again at once so it shows without waiting.
  const events = worker ? new WorkerEventWriter({ ...worker, onAdded: () => week?.refresh() }) : undefined;
  const editor = worker ? new WorkerEventEditor({ ...worker, onChanged: () => week?.refresh() }) : undefined;
  const meals = worker ? new WorkerMealEditor({ ...worker, onChanged: () => week?.refresh() }) : undefined;
  const measure = config.measureDir ? new MeasureStore(config.measureDir) : undefined;
  // One converter lock for phone uploads and USB imports: one photo at a time, whichever way it came.
  const adder = new PhotoAdder({ dir: config.mediaDir, onAdded: () => void library.refresh().catch(() => undefined), log: (m) => console.log(m) });
  // Photos added on a phone away from home, picked up from the Worker once a minute (src/phone-photos.ts).
  if (worker) new PhonePhotos({ ...worker, dir: config.mediaDir, adder, onAdded: () => void library.refresh().catch(() => undefined), log: (m) => console.log(m) }).start();
  // The picker's small copies go to the service's private /tmp, never on the stick; emptied at each start.
  const usb = config.usbRoot ? new UsbImport({ root: config.usbRoot, dir: config.mediaDir, thumbDir: path.join(os.tmpdir(), "mantel-usb-thumbs"), adder, log: (m) => console.log(m) }) : undefined;
  await usb?.clearThumbs();
  if (usb) console.log(`usb: photos from sticks under ${config.usbRoot}`);
  const linkSites = loadLinkSites(config.linkSitesFile, (m) => console.log(m));
  const apps = loadApps(config.appsFile, (m) => console.log(m));
  // Sites added on the kitchen screen (David, 2026-12-24) join the file's, once links are set up at all.
  const addedFile = config.linkSitesFile ? addedSitesFileFor(config.settingsFile) : null;
  const added = addedFile ? new AddedSites(addedFile, linkSites) : null;
  await added?.load((m) => console.log(m));
  const links = { sites: () => added?.all() ?? linkSites, ...(added ? { add: (host: unknown) => added.add(host) } : {}), youtube: () => apps.youtube, web: () => apps.web, youtubeAt: () => apps.youtubeAt };
  const wifi = config.wifi ? new WifiControl({ log: (m) => console.log(m) }) : undefined;
  if (wifi) {
    console.log("wifi: settings on the wall");
    // The reconnect watchdog: NetworkManager can stop retrying after a few refusals (see WifiControl.watch).
    setInterval(() => void wifi.watch().catch(() => undefined), 60_000).unref();
  }
  const homeControl = worker ? new WorkerHome(worker) : undefined;
  const texts = worker ? new WallTexts({ ...worker, dismissedFile: dismissedFileFor(config.settingsFile), enabled: () => settings.current().texts }) : undefined;
  texts?.start(30_000);
  const room = worker ? new WallRoom({ ...worker, dismissedFile: roomDismissedFileFor(config.settingsFile), enabled: () => settings.current().polls }) : undefined;
  room?.start(30_000);
  const countdowns = worker ? new WallCountdowns({ ...worker, enabled: () => settings.current().countdowns }) : undefined;
  countdowns?.start();
  const guide = worker ? new WallGuide({ ...worker, ...(config.settingsFile ? { file: guideFileFor(config.settingsFile) } : {}) }) : undefined;
  guide?.start();
  const words = new WordGame(wordFileFor(config.settingsFile));
  await words.load();
  const arcade = new ArcadeScores(arcadeFileFor(config.settingsFile));
  await arcade.load();
  const chess = new ChessStore(chessFileFor(config.settingsFile));
  await chess.load();
  // The phone's trivia page as a code on the lobby screen: the Worker's own host (personal config, never in the repo).
  const trivia = worker ? { game: new WallTrivia(worker), phoneQr: (() => {
        try {
          return qrSvg(new URL("/app/trivia", worker.baseUrl).toString());
        } catch {
          return null;
        }
      })() } : undefined;
  const history = worker ? new WallHistory(worker) : undefined;
  const smiles = worker ? new WallSmiles(worker) : undefined;
  // The wall's volume from a phone (David, 2026-12-20): asked every 10 seconds, applied as the wall setting.
  const volumeLink = worker
    ? new WallVolumeLink({ ...worker, level: () => settings.current().volume, setLevel: async (level) => (await settings.update({ volume: level })).ok, log: (m) => console.log(m) })
    : undefined;
  volumeLink?.start();
  const server = createServer(config, library, weather, week, settings, events, editor, meals, measure, ownPlaces, undefined, undefined, undefined, usb, wifi, homeControl, links, texts, room, words, trivia, arcade, history, smiles, countdowns, volumeLink, chess, guide);
  setInterval(() => library.refresh().catch(() => undefined), config.rescanSeconds * 1000).unref();
  if (config.uploadPort) {
    const uploads = createUploadServer({
      dir: config.mediaDir,
      pagePath: path.join(PUBLIC_DIR, "upload.html"),
      adder,
      onAdded: () => void library.refresh().catch(() => undefined),
      log: (m) => console.log(m),
    });
    // A port already taken must not stop the wall: it logs, and the wall runs without uploads.
    uploads.on("error", (e) => console.error(`upload: listener not started (${e instanceof Error ? e.message : e})`));
    uploads.listen(config.uploadPort, "0.0.0.0", () => console.log(`upload: phones on the home network on port ${config.uploadPort}`));
  }
  server.listen(config.port, config.host, () => {
    console.log(`Screensaver on http://${config.host}:${config.port} (${count} media files)`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
