/**
 * The wall's Apps section (David, 2026-12-02: "a section for Apps and have YouTube on there, below Photos").
 *
 * Full YouTube (David, 2026-12-03, reversing his 12-02 "picks only"): a web app entry for www.youtube.com, signed
 * in, with the feed, search and Shorts. Picks stay possible: channels, playlists and single videos named in the
 * same file on the Pi (MANTEL_APPS, normally /etc/mantel/apps.json), each played in the wall's own player page
 * (public/player.html) in the viewer window. The file is config, never code or the repo.
 *
 * Fail closed: no file, an unreadable file or a file of the wrong shape means no picks; a bad entry is
 * dropped and logged, the rest load. The page never sees an id: it asks for a pick by its place in the list,
 * and the screen service (which reads the same file) finds the id again.
 */
import fs from "node:fs";

export type PickKind = "channel" | "playlist" | "video";
export interface YouTubePick {
  title: string;
  kind: PickKind;
  /** A single video's id (kind "video"). */
  video?: string;
  /** A playlist's id; for a channel, its uploads playlist (kind "channel" or "playlist"). */
  list?: string;
}

/**
 * A web app (Plex, David 2026-12-02; Prime Video and YouTube TV wait for a test on the Pi): a tile that opens a site
 * in the viewer window, where it stays signed in to the household's account (the viewer's own profile, never the
 * kiosk's). The guard lets the window load pages only on the app's hosts (and their subdomains), so a signed-in
 * account cannot wander to the rest of the provider's sites. `hosts` defaults to the address's own host.
 */
export interface WebApp {
  title: string;
  url: string;
  hosts: string[];
  /** Tell the site the window is a Chromebook (src/viewer.ts CHROMEBOOK_UA): Prime Video plays only then on the Pi. */
  chromebook?: true;
  /**
   * A music app (David, 2026-12-07: "a Back to wall button if im on Spotify, Pandora or any music app that doesnt
   * have video"; a film on Plex, Prime, YouTube or YouTube TV must never play on behind the wall). Only a music app
   * goes behind the wall and gets Back to wall. Spotify and Pandora are music unless the file says `"music": false`;
   * any other app only with `"music": true`.
   */
  music?: true;
}
/** Hosts that are music apps unless the file says otherwise. */
const MUSIC_ICONS = new Set<AppIcon>(["spotify", "pandora"]);
export const MAX_WEB_APPS = 8;
const MAX_HOSTS = 6;
/** A bare DNS name: lower-case labels, at least one dot, not an IP address (as src/link-sites.ts). */
const HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/**
 * A device on the home network, by its private IPv4 address (10/8, 172.16/12, 192.168/16). Plex's web app as the NAS
 * serves it (http://<nas>:32400/web, David 2026-12-13): app.plex.tv's Plex Web 4.163 gets stuck re-rendering on the
 * first play after the window opens (page thread at 100%, the film at half speed; Stop then Play cleared it), and the
 * NAS's own copy played the same film smoothly. Only such an address may use http or a port: it never leaves the house.
 */
export function isLanAddress(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((x) => x > 255) || m.slice(1).some((x) => x.length > 1 && x.startsWith("0"))) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
const hostOk = (h: string) => HOST.test(h) || isLanAddress(h);

/** At most this many picks; more are dropped with a log line. Enough for a few pages of tiles. */
export const MAX_PICKS = 60;
/** Two lines on a tile at Large text (scripts/apps-wiring.mjs measures the longest). */
export const TITLE_MAX = 40;
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
/** A channel id: "UC" and 22 more characters. Its uploads playlist is the same id starting "UU". */
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
/** A playlist id (PL…, UU…, OL…, RD… and older forms): letters, digits, - and _ only. */
export const LIST_ID = /^[A-Za-z0-9_-]{10,64}$/;

function cleanTitle(value: unknown): { title: string; cut: boolean } {
  // Family-chosen text, shown escaped on the wall; one line of plain words.
  const full = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  const title = Array.from(full).slice(0, TITLE_MAX).join("").trim();
  return { title, cut: title !== full };
}

/** One web app entry, or the reason it is dropped. Never echoes the address. */
export function parseWebApp(entry: unknown, n: number): { app: WebApp | null; problems: string[] } {
  const o = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : null;
  const { title, cut } = cleanTitle(o?.title);
  if (!title) return { app: null, problems: [`apps: web app ${n} has no title; dropped`] };
  const problems = cut ? [`apps: web app ${n}'s title is over ${TITLE_MAX} characters; cut to fit its tile`] : [];
  let url: URL;
  try {
    url = new URL(typeof o!.url === "string" ? o!.url : "");
  } catch {
    return { app: null, problems: [...problems, `apps: web app ${n} has no usable address; dropped`] };
  }
  const lan = isLanAddress(url.hostname);
  const plain = url.protocol === "https:" && !url.port && HOST.test(url.hostname);
  const local = lan && (url.protocol === "http:" || url.protocol === "https:");
  if (url.username || url.password || !(plain || local)) {
    return { app: null, problems: [...problems, `apps: web app ${n}'s address must be https with a plain host name, or a home-network address; dropped`] };
  }
  const given = o!.hosts === undefined ? [url.hostname] : o!.hosts;
  if (!Array.isArray(given) || given.length === 0 || given.length > MAX_HOSTS) {
    return { app: null, problems: [...problems, `apps: web app ${n}'s hosts must be a list of 1 to ${MAX_HOSTS} host names; dropped`] };
  }
  const hosts = [...new Set(given.map((h) => (typeof h === "string" ? h.trim().toLowerCase() : "")))];
  if (!hosts.every(hostOk)) return { app: null, problems: [...problems, `apps: web app ${n} has a host that is not a plain host name; dropped`] };
  const on = (h: string) => url.hostname === h || url.hostname.endsWith("." + h);
  if (!hosts.some(on)) return { app: null, problems: [...problems, `apps: web app ${n}'s address is not on its own hosts; dropped`] };
  if (o!.chromebook !== undefined && o!.chromebook !== true && o!.chromebook !== false) {
    return { app: null, problems: [...problems, `apps: web app ${n}'s chromebook must be true or false; dropped`] };
  }
  if (o!.music !== undefined && o!.music !== true && o!.music !== false) {
    return { app: null, problems: [...problems, `apps: web app ${n}'s music must be true or false; dropped`] };
  }
  const icon = iconFor(url.href);
  const music = o!.music === undefined ? icon !== null && MUSIC_ICONS.has(icon) : o!.music === true;
  return {
    app: { title, url: url.href, hosts, ...(o!.chromebook === true ? { chromebook: true as const } : {}), ...(music ? { music: true as const } : {}) },
    problems,
  };
}

/** Parses the file's text. Returns the good picks and web apps and a line per dropped one (no ids or addresses echoed). */
export function parseApps(text: string): { youtube: YouTubePick[]; web: WebApp[]; youtubeAt: number; problems: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { youtube: [], web: [], youtubeAt: 0, problems: ["apps: the apps file is not JSON; no apps"] };
  }
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const list = o.youtube;
  const webList = o.web;
  if (list === undefined && webList === undefined) return { youtube: [], web: [], youtubeAt: 0, problems: ["apps: the apps file has no \"youtube\" or \"web\" list; no apps"] };
  const youtube: YouTubePick[] = [];
  const web: WebApp[] = [];
  const problems: string[] = [];
  let youtubeAt: number | null = null;
  if (webList !== undefined && !Array.isArray(webList)) problems.push("apps: \"web\" must be a list; no web apps");
  else if (Array.isArray(webList)) {
    webList.forEach((entry, i) => {
      // The word "youtube" in the list places the YouTube tile among the others (David, 2026-12-02: "plex, prime,
      // youtube, youtube tv"). Without it the YouTube tile comes first.
      if (entry === "youtube") {
        if (youtubeAt !== null) problems.push(`apps: "youtube" is in the web list twice; the first place is kept`);
        else youtubeAt = web.length;
        return;
      }
      const r = parseWebApp(entry, i + 1);
      problems.push(...r.problems);
      if (r.app) web.push(r.app);
    });
    if (web.length > MAX_WEB_APPS) {
      problems.push(`apps: ${web.length} web apps; only the first ${MAX_WEB_APPS} are kept`);
      web.length = MAX_WEB_APPS;
    }
  }
  if (list !== undefined && !Array.isArray(list)) problems.push("apps: \"youtube\" must be a list; no YouTube picks");
  (Array.isArray(list) ? list : []).forEach((entry, i) => {
    const o = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
    const n = i + 1;
    const { title, cut } = cleanTitle(o?.title);
    if (!title) return void problems.push(`apps: YouTube pick ${n} has no title; dropped`);
    if (cut) problems.push(`apps: YouTube pick ${n}'s title is over ${TITLE_MAX} characters; cut to fit its tile`);
    const given = (["channel", "playlist", "video"] as const).filter((k) => o && o[k] !== undefined);
    if (given.length !== 1) return void problems.push(`apps: YouTube pick ${n} must have exactly one of channel, playlist or video; dropped`);
    const kind: PickKind = given[0]!;
    const value = o![kind];
    const id = typeof value === "string" ? value.trim() : "";
    if (kind === "video") {
      if (!VIDEO_ID.test(id)) return void problems.push(`apps: YouTube pick ${n} has a video id that is not 11 letters and digits; dropped`);
      youtube.push({ title, kind, video: id });
    } else if (kind === "channel") {
      if (!CHANNEL_ID.test(id)) return void problems.push(`apps: YouTube pick ${n} has a channel id that does not start UC and run 24 characters; dropped`);
      youtube.push({ title, kind, list: "UU" + id.slice(2) });
    } else {
      if (!LIST_ID.test(id)) return void problems.push(`apps: YouTube pick ${n} has a playlist id with characters a playlist can't have; dropped`);
      youtube.push({ title, kind, list: id });
    }
  });
  if (youtube.length > MAX_PICKS) {
    problems.push(`apps: ${youtube.length} YouTube picks; only the first ${MAX_PICKS} are kept`);
    youtube.length = MAX_PICKS;
  }
  return { youtube, web, youtubeAt: Math.min(youtubeAt ?? 0, web.length), problems };
}

export interface Apps {
  youtube: YouTubePick[];
  web: WebApp[];
  /** Where the YouTube tile sits among the web apps' tiles (0: first). */
  youtubeAt: number;
}

/** Reads the apps file. Null path: no apps. */
export function loadApps(file: string | null, log: (line: string) => void = () => undefined): Apps {
  if (!file) return { youtube: [], web: [], youtubeAt: 0 };
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    log("apps: the apps file cannot be read; no apps");
    return { youtube: [], web: [], youtubeAt: 0 };
  }
  const { youtube, web, youtubeAt, problems } = parseApps(text);
  for (const p of problems) log(p);
  log(`apps: ${youtube.length} YouTube pick${youtube.length === 1 ? "" : "s"}, ${web.length} web app${web.length === 1 ? "" : "s"}`);
  return { youtube, web, youtubeAt };
}

/** Checks the file's path from the environment: absolute, .json, no "..". */
export function appsFile(value: string | undefined, name = "MANTEL_APPS"): string | null {
  if (!value) return null;
  if (!value.startsWith("/") || !value.endsWith(".json") || value.split("/").includes("..")) {
    throw new Error(`${name} must be an absolute path ending in .json`);
  }
  return value;
}

/** The address the viewer opens for a pick: the wall's own player page, with the video or the playlist. */
export function pickUrl(pick: YouTubePick, playerPage: string): string {
  return pick.video ? `${playerPage}?v=${pick.video}` : `${playerPage}?list=${pick.list}`;
}

/** The services the wall has an icon for (public/panel-render.mjs APP_LOGOS). */
export type AppIcon = "plex" | "primevideo" | "youtube" | "youtubetv" | "spotify" | "pandora";
/**
 * Which bundled icon a web app gets, from its address's host (David, 2026-12-03: "app blocks/tiles, with a image
 * icon as if we were clicking apps on a phone"). Only a key goes to the page, never the address; any other app
 * gets a tile with its first letter.
 */
export function iconFor(url: string): AppIcon | null {
  let host: string;
  let port: string;
  try {
    ({ hostname: host, port } = new URL(url));
  } catch {
    return null;
  }
  // Plex as the NAS serves it, on Plex's own port.
  if (isLanAddress(host) && port === "32400") return "plex";
  const on = (h: string) => host === h || host.endsWith("." + h);
  if (on("tv.youtube.com")) return "youtubetv";
  if (on("youtube.com")) return "youtube";
  if (on("plex.tv")) return "plex";
  if (on("amazon.com") || on("primevideo.com")) return "primevideo";
  // Music in the viewer window, sound from the monitor (David, 2026-12-07: web players only, no Spotify Connect).
  if (on("spotify.com")) return "spotify";
  if (on("pandora.com")) return "pandora";
  return null;
}

/** What the wall page is told about the web apps: titles and icon keys, in the file's order. Never the address. */
export function webForPage(web: readonly WebApp[]): { title: string; icon: AppIcon | null }[] {
  return web.map((w) => ({ title: w.title, icon: iconFor(w.url) }));
}

/** What the wall page is told: the titles and kinds, in the file's order. Never an id. */
export function picksForPage(picks: readonly YouTubePick[]): { title: string; kind: PickKind }[] {
  return picks.map((p) => ({ title: p.title, kind: p.kind }));
}
