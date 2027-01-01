/**
 * One website for the phone (David, 2026-12-04: "a full website with a home page and all the pages we can do
 * actions on the wall"; "make sure there is consistency"). Every page under /app/* that a person opens is drawn
 * by `renderPage`, so they share one head, one set of headers, one look and one navigation. /app/ is Home
 * (home-page.ts). Pages keep their own words and forms; only the frame is shared.
 *
 * Rules every page follows (ux-standards section 12, redesigned 2026-12-22 to David's brief):
 * - Every page works with no script. Small scripts from this Worker's own address may add to one, never inline:
 *   /app/shell.js on every page (shell-script.ts), Where's type-ahead (where-script.ts) and the Notifications page's
 *   (push-script.ts). The settings pages, where keys and sign-ins are typed, load none and their CSP allows none.
 * - One filled button per view. A delete is red.
 * - Back is at the top left and names where it goes, as on an iPhone (David, 2026-12-23, reversing "Back last").
 *   A page puts backTo or backWith anywhere in its body, and it is drawn there. A job with an end (adding, changing,
 *   deleting) opens with Cancel there instead (cancelTo, cancelWith) and its later steps with Back to Edit; the tabs are
 *   put away until it is done, so a stray tap can't lose what was typed (Apple's guidelines on modal tasks).
 * - Family-typed text is escaped with `escape` before it reaches the page.
 * - Every page carries the Home Screen tags (web-app.ts). img-src is open for data: only, which is how the icon travels.
 */
import { escape } from "./html";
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

export { escape };

/** The sections of the site, as the home page and the top bar name them. */
export type Section = "home" | "calendar" | "meals" | "family" | "notes" | "photos" | "house" | "polls" | "trivia" | "countdowns" | "guide" | "notifications" | "setup" | "more" | "ask";

/** Line icons in the wall's rail style (24-unit box, drawn with the current colour). Decorative: a word is always beside them. */
export const NAV_ICONS = {
  home: `<path d="M3 11.5 12 4l9 7.5M5.5 9.5V20h13V9.5"/>`,
  family: `<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-4 3-6 6.5-6s6.5 2 6.5 6M16 5a3.5 3.5 0 0 1 0 6.5M18 14.5c2.2.8 3.5 2.7 3.5 5.5"/>`,
  person: `<circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="10" r="3"/><path d="M6.3 19.4c.8-2.9 2.9-4.4 5.7-4.4s4.9 1.5 5.7 4.4"/>`,
  photos: `<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m4 18 5-6 4 4 3-3 4 4"/>`,
  note: `<path d="M4 4h16v11l-5 5H4zM15 20v-5h5"/>`,
  wall: `<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M12 16v4M8 20h8"/>`,
  add: `<path d="M12 5v14M5 12h14"/>`,
  back: `<path d="m15 5-7 7 7 7"/>`,
  calendar: `<path d="M3 10h18M8 3v4M16 3v4"/><rect x="3" y="5" width="18" height="16" rx="2"/>`,
  meals: `<path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 21V3c-2 1-3 4-3 8h3"/>`,
  house: `<path d="M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z"/><path d="M12 10v6"/>`,
  setup: `<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>`,
  polls: `<path d="M5 20V11M12 20V5M19 20v-6"/>`,
  countdowns: `<path d="M7 3h10M7 21h10M8 3c0 5 8 6 8 9s-8 4-8 9M16 3c0 5-8 6-8 9s8 4 8 9"/>`,
  guide: `<path d="M12 6.5C10 5 7 4.5 3.5 4.5v13.5c3.5 0 6.5.5 8.5 2 2-1.5 5-2 8.5-2V4.5C17 4.5 14 5 12 6.5zM12 6.5V20"/>`,
  notifications: `<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4"/>`,
  trivia: `<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5h0"/>`,
  ask: `<path d="M4 4.5h16v11.5h-8.5L7 20v-4H4z"/><path d="M8 9h8M8 12h5"/>`,
  thumbUp: `<path d="M7 11v9H3.5v-9zM7 11l4-7.5c1.5 0 2.5 1 2.5 2.5V9.5h5a2 2 0 0 1 2 2.4l-1.3 6.5a2 2 0 0 1-2 1.6H7"/>`,
  thumbDown: `<path d="M7 13V4H3.5v9zM7 13l4 7.5c1.5 0 2.5-1 2.5-2.5v-3.5h5a2 2 0 0 0 2-2.4l-1.3-6.5a2 2 0 0 0-2-1.6H7"/>`,
  more: `<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>`,
} as const;
export type IconName = keyof typeof NAV_ICONS;
export const icon = (name: IconName): string => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${NAV_ICONS[name]}</svg>`;

export interface PageOptions {
  /** The browser tab's title; "Mantel" is added after it. */
  title: string;
  /** The page's own heading. Escaped here. Leave empty for none. */
  heading: string;
  /** Which part of the site this page belongs to; named in the top bar. */
  section: Section;
  /** Already-escaped HTML for the page's content. */
  body: string;
  /** One quiet line under the heading (Home's date). Escaped here. */
  sub?: string;
  /** The page's Add: a round + at the top right on a phone, a button by the heading on a wide screen. */
  add?: { href: string; label: string };
  /** Extra CSS this page alone needs. */
  style?: string;
  /** Load one more of the site's own scripts: true for Where's type-ahead (/app/where.js), or the Notifications page's. */
  script?: boolean | "/app/notifications.js" | "/app/photos.js" | "/app/meal-photo.js" | "/app/guide-edit.js";
  /** The page shows the family's photos (photos-page.ts, meal-photos.ts): its own pictures, and ones just picked, may load. */
  photos?: boolean;
  /** A secret is typed here (the guest Wi-Fi's password): no script runs, as on the settings pages. */
  noScript?: boolean;
  /** Look at the page again after this many seconds, in place (follow-script.ts); with scripts off, a timed reload. */
  refresh?: number;
}

/** `refresh` for a page that may be left open: every ten minutes, so the day and "in 30 minutes" stay true. Sooner when a read failed. */
export const LEFT_OPEN_S = 600;
export const FAILED_S = 60;

/** The headers of a page that loads a script: its own origin's script and requests, nothing inline. */
export const SCRIPT_PAGE_HEADERS: Readonly<Record<string, string>> = {
  ...PAGE_HEADERS,
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; font-src 'self'; img-src data:; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

/** The Photos page's: the same, and pictures from this site or just picked on this phone (blob:). */
export const PHOTO_PAGE_HEADERS: Readonly<Record<string, string>> = {
  ...SCRIPT_PAGE_HEADERS,
  "Content-Security-Policy": SCRIPT_PAGE_HEADERS["Content-Security-Policy"]!.replace("img-src data:", "img-src 'self' blob: data:"),
};

/**
 * The site's navigation (David's brief, 2026-12-22): five tabs at the bottom of a phone, Home first, and settings behind
 * the profile button at the top right, so they are one tap away and never in the way. On a wide screen a sidebar takes
 * their place, grouped by subject. Both are drawn on every page and CSS shows one. Photos is a tab and House
 * is in Family (David, 2026-12-23). Trivia is in neither: it starts on the wall, so Home and Family show it while one is on.
 */
type Nav = [Section, string, IconName, string];
const TABS: Nav[] = [
  ["home", "/app/", "home", "Home"],
  ["calendar", "/app/calendar", "calendar", "Calendar"],
  ["meals", "/app/meal-plan", "meals", "Meals"],
  ["photos", "/app/photos", "photos", "Photos"],
  ["family", "/app/family", "family", "Family"],
];
/**
 * The sidebar's groups, by subject (David, 2026-12-28). Family has no row: its page only gathers what is listed here.
 * Notifications and Manage are inside Settings. No heading names a page in its own group.
 */
const SIDEBAR: { group: string; items: Nav[] }[] = [
  { group: "", items: TABS.slice(0, 3) },
  { group: "Family", items: [TABS[3]!, ["notes", "/app/notes", "note", "Notes"], ["polls", "/app/polls", "polls", "Polls"], ["countdowns", "/app/countdowns", "countdowns", "Countdowns"]] },
  { group: "House", items: [["house", "/app/house", "house", "Lights and heat"], ["guide", "/app/guide", "guide", "House guide"]] },
  { group: "", items: [["more", "/app/more", "person", "Settings"]] },
];
const IN_SIDEBAR = new Set<Section>(SIDEBAR.flatMap((g) => g.items.map(([key]) => key)));
/** Sections one level down: the page they sit under, which a phone's tab bar marks and the link above the heading opens. */
const UNDER: Partial<Record<Section, { tab: Section | null; href: string; name: string }>> = {
  notes: { tab: "family", href: "/app/family", name: "Family" },
  polls: { tab: "family", href: "/app/family", name: "Family" },
  trivia: { tab: "family", href: "/app/family", name: "Family" },
  countdowns: { tab: "family", href: "/app/family", name: "Family" },
  house: { tab: "family", href: "/app/family", name: "Family" },
  guide: { tab: "family", href: "/app/family", name: "Family" },
  // Opened from the field on Home, and only by the people who have it (ask-page.ts), so no list names it.
  ask: { tab: "home", href: "/app/", name: "Home" },
  notifications: { tab: null, href: "/app/more", name: "Settings" },
  setup: { tab: null, href: "/app/more", name: "Settings" },
};
const here = (on: boolean): string => (on ? ` aria-current="page"` : "");

/** The wide-screen sidebar. */
export function sideNav(section: Section): string {
  // Notifications and Manage are inside Settings, so they mark it.
  const on = !IN_SIDEBAR.has(section) && UNDER[section]?.href === "/app/more" ? "more" : section;
  const groups = SIDEBAR.map(
    (g, i) =>
      (g.group ? `<p class="nav-grp">${escape(g.group)}</p>` : i ? `<div class="nav-gap"></div>` : "") +
      g.items.map(([key, href, ic, name]) => `<a class="nav-link" href="${href}"${here(key === on)}>${icon(ic)}<span>${escape(name)}</span></a>`).join(""),
  ).join("");
  return `<aside class="side"><a class="brand" href="/app/">Mantel</a><nav aria-label="Site">${groups}</nav></aside>`;
}

/** The phone's bottom tab bar. Settings pages mark no tab: they sit behind the profile button. */
export function tabBar(section: Section): string {
  const under = UNDER[section];
  const on = under ? under.tab : section;
  const tabs = TABS.map(([key, href, ic, name]) => `<a class="tab" href="${href}"${here(key === on)}>${icon(ic)}<span>${escape(name)}</span></a>`).join("");
  return `<nav class="tabs" aria-label="Sections">${tabs}</nav>`;
}

const BACK = /<!--back( task)?-->([^]*?)<!--\/back-->/g;
const CANCEL = "Cancel";
/** "Edit" is the step before in a job and "Cancel" its start; either way the page is part of the job. */
const backHtml = (name: string, inner: string): string => `<!--back${name === CANCEL || name === "Edit" ? " task" : ""}-->${inner}<!--/back-->`;
const upWords = (name: string): string => (name === CANCEL ? CANCEL : `${icon("back")}<span class="sr">Back to </span><span>${escape(name)}</span>`);
const upClass = (name: string): string => (name === CANCEL ? "up cancel" : "up");
/** The page's way back, to an address. */
export const backTo = (href: string, name: string): string => backHtml(name, `<a class="${upClass(name)}" href="${escape(href)}">${upWords(name)}</a>`);
/** The same where the page before needs what this one holds: `fields` are its hidden inputs, already escaped. */
export const backWith = (action: string, fields: string, name: string): string =>
  backHtml(name, `<form method="post" action="${escape(action)}">${fields}<button type="submit" class="${upClass(name)}">${upWords(name)}</button></form>`);
/** The way out of a job without doing it. The shell script asks first when something was typed. */
export const cancelTo = (href: string): string => backTo(href, CANCEL);
export const cancelWith = (action: string, fields: string): string => backWith(action, fields, CANCEL);

/** The way back, the heading, Add on a wide screen, and the profile button on a phone. */
function head(o: PageOptions, back: string): string {
  const under = UNDER[o.section];
  const up = back || (under ? `<a class="up" href="${under.href}">${upWords(under.name)}</a>` : "");
  // The sidebar already lists this page, so on a wide screen a way up to Family would lead somewhere it doesn't name.
  const bar = !back && IN_SIDEBAR.has(o.section) ? "nav-bar listed" : "nav-bar";
  const text = `<div class="head-text">${o.heading ? `<h1>${escape(o.heading)}</h1>` : ""}</div>`;
  const add = o.add ? `<a class="btn main wide-add" href="${escape(o.add.href)}">${escape(o.add.label)}</a>` : "";
  const plus = o.add ? `<a class="round plus" href="${escape(o.add.href)}" aria-label="${escape(o.add.label)}">${icon("add")}</a>` : "";
  const profile = up || o.section === "more" ? "" : `<a class="round" href="/app/more" aria-label="You and settings">${icon("person")}</a>`;
  return `${up ? `<div class="${bar}">${up}<span class="bar-title" aria-hidden="true">${escape(o.heading)}</span></div>` : ""}<header class="head${up ? "" : " top"}">${text}${add}${plus}${profile}</header>${o.sub ? `<p class="sub">${escape(o.sub)}</p>` : ""}`;
}

export function renderPage(status: number, options: PageOptions): Response {
  const title = options.title ? `${escape(options.title)} · Mantel` : "Mantel";
  // Keys and sign-ins are typed on the settings pages: no script runs there.
  const scripts = options.section === "setup" || options.noScript ? [] : ["/app/shell.js", ...(options.script ? [options.script === true ? "/app/where.js" : options.script] : [])];
  const again = options.refresh !== undefined && Number.isInteger(options.refresh) && options.refresh > 0 ? Math.min(options.refresh, 600) : 0;
  if (again && scripts.length) scripts.push("/app/follow.js");
  // A comment can't come from family text (escape leaves no "<"), so only a page's own way back is moved.
  let back = "";
  let task = false;
  const body = options.body.replace(BACK, (_, job: string | undefined, inner: string) => ((back = inner), (task = job !== undefined), ""));
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>${title}</title>${WEB_APP_TAGS}` +
    (again ? `<noscript><meta http-equiv="refresh" content="${again}"></noscript>` : "") +
    `<style>${PAGE_STYLE}${options.style ?? ""}</style>` +
    scripts.map((src) => `<script src="${src}" defer></script>`).join("") +
    `</head><body${task ? ` class="task"` : ""}>${sideNav(options.section)}<div class="page"><main${again ? ` data-refresh="${again}"` : ""}>${head(options, back)}${body}</main></div>${task ? "" : tabBar(options.section)}</body></html>`;
  return new Response(html, { status, headers: !scripts.length ? PAGE_HEADERS : options.photos ? PHOTO_PAGE_HEADERS : SCRIPT_PAGE_HEADERS });
}

/**
 * A date or time that may be left blank. An iPhone fills one in as soon as it is opened, and its Reset goes back to what
 * was there, so nothing on the phone can empty it: a Remove beside it does (shell-script.ts), shown while it is filled in.
 * The field is blank on the page at once; the form's own Save keeps that (2027-01-01).
 */
export const optionalField = (label: string, type: "date" | "time", name: string, value: string, more: { hint?: string; attrs?: string } = {}): string =>
  `<div class="field"><label class="field-label" for="opt-${name}">${label}</label><div class="opt-row" role="group" aria-label="${label}" tabindex="-1">` +
  `<input type="${type}" id="opt-${name}" name="${name}" value="${escape(value)}"${more.attrs ?? ""}${more.hint ? ` aria-describedby="opt-${name}-hint"` : ""}>` +
  `<button type="button" class="opt-del" aria-label="Remove ${name}" hidden>Remove</button></div>${more.hint ? `<span class="hint" id="opt-${name}-hint">${more.hint}</span>` : ""}</div>`;

/** One on-or-off choice in a form: the words, and a switch at the end of the row. Sends name=on, or nothing when off. */
export const switchRow = (name: string, words: string, on: boolean): string =>
  `<label class="switch-row"><span>${escape(words)}</span><input type="checkbox" role="switch" class="tog" name="${escape(name)}" value="on"${on ? " checked" : ""}></label>`;

/**
 * A setting that is on or off and saves by itself: the tap is the save (David, 2026-12-24: "that action of toggle on is
 * the save as well"). A form of its own, so it works with no script. Sends name=on or name=off, the state asked for.
 * `fields`: already-escaped hidden inputs.
 */
export const tapSwitch = (action: string, name: string, words: string, on: boolean, fields = ""): string =>
  `<form method="post" action="${escape(action)}" class="switch-row">${fields}<span>${escape(words)}</span><button type="submit" name="${escape(name)}" value="${on ? "off" : "on"}" class="tog" role="switch" aria-checked="${on}" aria-label="${escape(words)}"></button></form>`;

/** One of a list, saved by the tap: a tick marks the one in use. `fields`: already-escaped hidden inputs. */
export const pickList = (action: string, name: string, choices: { value: string; label: string }[], current: string | null, fields = ""): string =>
  `<form method="post" action="${escape(action)}">${fields}<ul class="list">` +
  choices.map((c) => `<li><button type="submit" name="${escape(name)}" value="${escape(c.value)}" class="item choice" aria-pressed="${c.value === current}"><span class="item-text"><span class="item-name">${escape(c.label)}</span></span></button></li>`).join("") +
  `</ul></form>`;

/** How a connection stands, in the same words and colours on every page (ux-standards section 12). */
// "warn" (2026-12-09): working, but struggling (the wall's calls slow or some failing, the NAS missed a run). Amber.
export type Level = "ok" | "warn" | "bad" | "off";
export const LEVEL_WORDS: Record<Level, string> = { ok: "Working", warn: "Having trouble", bad: "Needs attention", off: "Not set up" };

/** The words for a level, its dot, then what it means here. `words` is fixed text; it is escaped anyway. `state` replaces the level's own words. */
export function statusMeta(level: Level, words: string, state = LEVEL_WORDS[level]): string {
  return `<span class="dot ${level}" aria-hidden="true"></span><span class="state${level === "bad" ? " bad" : ""}">${escape(state)}.</span> ${escape(words)}`;
}

/** statusMeta as its own line, for the pages under Set up. */
export const statusLine = (level: Level, words: string, state?: string): string => `<p class="status-line">${statusMeta(level, words, state)}</p>`;
