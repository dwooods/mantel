/**
 * The wall's link allowlist (David, 2026-12-02): which sites a link in a meal's instructions or note
 * may open on the wall. The list is a file on the Pi (MANTEL_LINK_SITES, normally
 * /etc/mantel/link-sites.json), never code and never the repo, because the household's choice of
 * sites is its own. Fail closed: no file, an unreadable file or a file that is not a list means no
 * link is tappable; a bad entry is dropped and logged, the rest load.
 *
 * A link opens only if it is https, has no user name, password or port, and its host is a listed
 * host or a subdomain of one. `public/panel-render.mjs` (linkPieces) applies the same rule on the
 * page; the server checks again before it fetches anything (tests/link-sites.test.ts keeps the two
 * in step).
 */
import fs from "node:fs";

/** What the site is, for the button's words ("Recipe on …", "Video on …", "Doc on …"). Every kind opens the same way. */
export type LinkKind = "recipe" | "video" | "doc";
export interface LinkSite {
  host: string;
  kind: LinkKind;
}

const KINDS: readonly string[] = ["recipe", "video", "doc"];
/** A bare DNS name: lower-case labels, at least one dot, not an IP address. */
const HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** Parses the file's text. Returns the good entries and a line per dropped one (no file contents echoed beyond the host). */
export function parseLinkSites(text: string): { sites: LinkSite[]; problems: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { sites: [], problems: ["links: the allowlist is not JSON; no link will open"] };
  }
  if (!Array.isArray(raw)) return { sites: [], problems: ["links: the allowlist must be a list; no link will open"] };
  const sites: LinkSite[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  raw.forEach((entry, i) => {
    const o = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
    const host = o && typeof o.host === "string" ? o.host.trim().toLowerCase() : "";
    const kind = o && typeof o.kind === "string" ? o.kind : "";
    if (!HOST.test(host)) return void problems.push(`links: entry ${i + 1} has no usable host; dropped`);
    if (!KINDS.includes(kind)) return void problems.push(`links: ${host} has kind "${String(kind).slice(0, 20)}", which is not recipe, video or doc; dropped`);
    if (seen.has(host)) return void problems.push(`links: ${host} is listed twice; the first is kept`);
    seen.add(host);
    sites.push({ host, kind: kind as LinkKind });
  });
  return { sites, problems };
}

/** Names that only mean something on a home network: never a site to add from a meal. */
const HOME_NAMES = /\.(?:local|localhost|lan|home|internal|intranet|home\.arpa)$/;

/**
 * The site Add site would list for a link's host name (David, 2026-12-24), or null when it can't be added: the host
 * without its www., so the site's other names still open, and its kind. `public/panel-render.mjs` (addableHost) has
 * the same rule for showing the button (tests/added-sites.test.ts keeps the two in step).
 */
export function siteToAdd(value: unknown): LinkSite | null {
  if (typeof value !== "string") return null;
  const host = value.trim().toLowerCase().replace(/^www\./, "");
  if (!HOST.test(host) || HOME_NAMES.test(host)) return null;
  const kind = YOUTUBE_HOSTS.some((h) => onHost(host, h)) ? "video" : host === "docs.google.com" ? "doc" : "recipe";
  return { host, kind };
}

/** Reads the allowlist file. Null path: links are off. */
export function loadLinkSites(file: string | null, log: (line: string) => void = () => undefined): LinkSite[] {
  if (!file) return [];
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    log("links: the allowlist file cannot be read; no link will open");
    return [];
  }
  const { sites, problems } = parseLinkSites(text);
  for (const p of problems) log(p);
  log(`links: ${sites.length} site${sites.length === 1 ? "" : "s"} allowed`);
  return sites;
}

/** The site a link belongs to, or null when it must stay plain text. */
export function matchLink(value: string, sites: readonly LinkSite[]): { url: URL; site: LinkSite } | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = url.hostname;
  const site = sites.find((s) => host === s.host || host.endsWith("." + s.host));
  return site ? { url, site } : null;
}

/** YouTube's own hosts. A link to one opens only that video's player (David, 2026-12-02), never the site. */
export const YOUTUBE_HOSTS: readonly string[] = ["youtube.com", "youtu.be", "youtube-nocookie.com"];
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

function onHost(host: string, base: string): boolean {
  return host === base || host.endsWith("." + base);
}

/** The wall's own video page (public/player.html), served by the Pi server. */
export const PLAYER_PAGE = "http://127.0.0.1:8787/player.html";

/**
 * The address the viewer opens for a link. A YouTube video (watch, youtu.be, shorts, embed, live) opens in the
 * wall's own player page, which holds only YouTube's player: no feed, search, comments or full screen. YouTube
 * refuses its player as a page of its own (error 153, seen on the Pi 2026-12-02), so the player needs a page
 * around it. Any other YouTube page (a channel, a search, the home page) is refused. A Google Doc, Sheet or Slides
 * link opens read-only (its /preview page): opened as /edit it put the wall's on-screen keyboard over the page and
 * let a tap change the family's plan (seen on the Pi, 2026-12-03). Every other site opens as linked.
 */
export function viewerUrl(url: URL, playerPage: string = PLAYER_PAGE): string | null {
  const host = url.hostname;
  if (host === "docs.google.com") {
    const doc = /^\/(document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]{10,200})(?:\/|$)/.exec(url.pathname);
    return doc ? `https://docs.google.com/${doc[1]}/d/${doc[2]}/preview` : url.href;
  }
  if (!YOUTUBE_HOSTS.some((h) => onHost(host, h))) return url.href;
  let id: string | null = null;
  if (onHost(host, "youtu.be")) id = url.pathname.split("/")[1] ?? null;
  else if (url.pathname === "/watch") id = url.searchParams.get("v");
  else {
    const m = /^\/(?:shorts|embed|live)\/([^/]+)\/?$/.exec(url.pathname);
    id = m?.[1] ?? null;
  }
  if (!id || !VIDEO_ID.test(id)) return null;
  const start = Number.parseInt(url.searchParams.get("t") ?? url.searchParams.get("start") ?? "", 10);
  return `${playerPage}?v=${id}` + (Number.isInteger(start) && start > 0 && start < 86_400 ? `&start=${start}` : "");
}
