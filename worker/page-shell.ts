/**
 * One website for the phone (David, 2026-12-04: "a full website with a home page and all the pages we can do
 * actions on the wall"; "make sure there is consistency"). Every page under /app/* that a person opens is drawn
 * by `renderPage`, so they share one head, one set of headers, one look and one navigation. Since 2026-12-05 there
 * is no home page: /app/ opens Calendar. Pages keep their own words and forms; only the frame is shared.
 *
 * Rules every page follows (ux-standards section 12, rewritten 2026-12-04):
 * - No script, with two exceptions. The CSP allows none; choices are real form controls drawn as the wall's chips and
 *   joined controls. The first (David, 2026-12-06: "the wall suggests addresses as you type a location, and the
 *   phone page doesn't yet"): a page with a Where field may load the one same-origin script /app/where.js
 *   (where-script.ts), never inline, and may call only its own origin. The page works the same without it.
 *   The second (David, 2026-12-22) is the Notifications page, which cannot work without one (push-script.ts).
 * - The action sits right under the data it acts on, never pinned to the bottom of the screen. The main action
 *   comes first, then any other action, and Back (or Cancel) last.
 * - Family-typed text is escaped with `escape` before it reaches the page.
 * - Every page carries the Home Screen tags (web-app.ts). img-src is open for data: only, which is how the icon travels.
 */
import { PAGE_STYLE } from "./page-style";
import { WEB_APP_TAGS } from "./web-app";

export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  // Not no-referrer: with it, browsers send "Origin: null" on form POSTs and the Origin check refuses them.
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src data:; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

export const escape = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The sections of the site, as the home page and the top bar name them. */
export type Section = "home" | "calendar" | "meals" | "photos" | "house" | "polls" | "trivia" | "countdowns" | "notifications" | "setup" | "more";

/** Line icons in the wall's rail style (24-unit box, drawn with the current colour). Decorative: a word is always beside them. */
export const NAV_ICONS = {
  calendar: `<path d="M3 10h18M8 3v4M16 3v4"/><rect x="3" y="5" width="18" height="16" rx="2"/>`,
  meals: `<path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 21V3c-2 1-3 4-3 8h3"/>`,
  house: `<path d="M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z"/><path d="M12 10v6"/>`,
  setup: `<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>`,
  polls: `<path d="M5 20V11M12 20V5M19 20v-6"/>`,
  countdowns: `<path d="M7 3h10M7 21h10M8 3c0 5 8 6 8 9s-8 4-8 9M16 3c0 5-8 6-8 9s8 4 8 9"/>`,
  notifications: `<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4"/>`,
  trivia: `<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5h0"/>`,
  more: `<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>`,
} as const;
const icon = (name: keyof typeof NAV_ICONS): string => `<svg viewBox="0 0 24 24" aria-hidden="true">${NAV_ICONS[name]}</svg>`;

export interface PageOptions {
  /** The browser tab's title; "Mantel" is added after it. */
  title: string;
  /** The page's own heading. Escaped here. Leave empty for none. */
  heading: string;
  /** Which part of the site this page belongs to; named in the top bar. */
  section: Section;
  /** Already-escaped HTML for the page's content. */
  body: string;
  /** Already-escaped links or buttons for the page's main actions, shown beside the heading on wide screens. */
  actions?: string;
  /** Extra CSS this page alone needs. */
  style?: string;
  /** Load one of the site's own scripts: true for Where's type-ahead (/app/where.js), or the Notifications page's. The CSP then opens for this origin alone. */
  script?: boolean | "/app/notifications.js";
  /** Reload the page after this many seconds (a meta refresh, no script): trivia's phone page follows the game this way. */
  refresh?: number;
}

/** The headers of a page that loads a script: its own origin's script and requests, nothing inline. */
export const SCRIPT_PAGE_HEADERS: Readonly<Record<string, string>> = {
  ...PAGE_HEADERS,
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; font-src 'self'; img-src data:; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

/**
 * The site's navigation (David, 2026-12-05: "it still doesn't feel like it has great navigation I would expect on an
 * admin-like portal"). Both are drawn on every page and CSS shows one:
 * - Wide screens: a sidebar on the left, sections grouped, the current one filled.
 * - Phones: a tab bar fixed to the bottom with Calendar, Meals, House and More (David's card, 2026-12-05; Home dropped
 *   the same day: "there is a section for calendar and meal and house, so what value is it adding"). It is
 *   navigation, not an action, so it is the one thing allowed to stay on screen (ux-standards section 12); actions
 *   still sit under their data. Set up lives under More on a phone.
 * - Each settings page has one way in, its row on Set up (David's card, 2026-12-05: "Yes, Set up only"): Texts left the
 *   sidebar and More, and More lists only Photos and Set up.
 */
type NavKey = Exclude<Section, "photos">;
const SIDEBAR: { group: string; items: [NavKey, string, keyof typeof NAV_ICONS, string][] }[] = [
  { group: "Family", items: [["calendar", "/app/calendar", "calendar", "Calendar"], ["meals", "/app/meal-plan", "meals", "Meals"], ["polls", "/app/polls", "polls", "Polls"], ["trivia", "/app/trivia", "trivia", "Trivia"], ["countdowns", "/app/countdowns", "countdowns", "Countdowns"]] },
  { group: "House", items: [["house", "/app/house", "house", "Heat and lights"]] },
  { group: "Settings", items: [["notifications", "/app/notifications", "notifications", "Notifications"], ["setup", "/app/setup", "setup", "Manage"]] },
];
const TABS: [NavKey | "more", string, keyof typeof NAV_ICONS, string][] = [
  ["calendar", "/app/calendar", "calendar", "Calendar"],
  ["meals", "/app/meal-plan", "meals", "Meals"],
  ["house", "/app/house", "house", "House"],
  ["more", "/app/more", "more", "More"],
];
const here = (on: boolean): string => (on ? ` aria-current="page"` : "");

/** The wide-screen sidebar. */
export function sideNav(section: Section | "more"): string {
  const groups = SIDEBAR.map(
    (g) =>
      (g.group ? `<p class="nav-grp">${escape(g.group)}</p>` : "") +
      g.items.map(([key, href, ic, name]) => `<a class="nav-link" href="${href}"${here(key === section)}>${icon(ic)}<span>${escape(name)}</span></a>`).join(""),
  ).join("");
  return `<aside class="side"><a class="brand" href="/app/calendar">Mantel</a><nav aria-label="Site">${groups}</nav></aside>`;
}

/** The phone's bottom tab bar. Set up, Polls and Trivia count as More. */
export function tabBar(section: Section | "more"): string {
  const on = section === "setup" || section === "polls" || section === "trivia" || section === "countdowns" || section === "notifications" ? "more" : section;
  const tabs = TABS.map(([key, href, ic, name]) => `<a class="tab" href="${href}"${here(key === on)}>${icon(ic)}<span>${escape(name)}</span></a>`).join("");
  return `<nav class="tabs" aria-label="Sections">${tabs}</nav>`;
}

/** The phone's top line: the site's name, which opens Calendar (there is no home page). Hidden where the sidebar shows. */
export function topBar(section: Section | "more"): string {
  return `<header class="top"><div class="top-in"><a class="top-home" href="/app/calendar">Mantel</a></div></header>`;
}

/** The page's heading, with its main actions beside it on a wide screen and under it on a phone. */
function head(options: PageOptions): string {
  const h1 = options.heading ? `<h1>${escape(options.heading)}</h1>` : "";
  return options.actions ? `<div class="head">${h1}<div class="acts">${options.actions}</div></div>` : h1;
}

export function renderPage(status: number, options: PageOptions): Response {
  const title = options.title ? `${escape(options.title)} · Mantel` : "Mantel";
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>${title}</title>${WEB_APP_TAGS}` +
    (options.refresh !== undefined && Number.isInteger(options.refresh) && options.refresh > 0 ? `<meta http-equiv="refresh" content="${Math.min(options.refresh, 600)}">` : "") +
    `<style>${PAGE_STYLE}${options.style ?? ""}</style>` +
    (options.script ? `<script src="${options.script === true ? "/app/where.js" : options.script}" defer></script>` : "") +
    `</head><body>${sideNav(options.section)}<div class="page">${topBar(options.section)}<main>${head(options)}${options.body}</main></div>${tabBar(options.section)}</body></html>`;
  return new Response(html, { status, headers: options.script ? SCRIPT_PAGE_HEADERS : PAGE_HEADERS });
}

/** How a connection stands, in the same words and colours on every page (ux-standards section 12). */
// "warn" (2026-12-09): working, but struggling (the wall's calls slow or some failing, the NAS missed a run). Amber.
export type Level = "ok" | "warn" | "bad" | "off";
export const LEVEL_WORDS: Record<Level, string> = { ok: "Working", warn: "Having trouble", bad: "Needs attention", off: "Not set up" };

/** The words for a level, its dot, then what it means here. `words` is fixed text; it is escaped anyway. */
export function statusMeta(level: Level, words: string): string {
  return `<span class="dot ${level}" aria-hidden="true"></span><span class="state${level === "bad" ? " bad" : ""}">${LEVEL_WORDS[level]}.</span> ${escape(words)}`;
}

/** statusMeta as its own line, for the pages under Set up. */
export const statusLine = (level: Level, words: string): string => `<p class="status-line">${statusMeta(level, words)}</p>`;
