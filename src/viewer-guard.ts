/**
 * The viewer's guard (David, 2026-12-02): a small Chromium extension loaded into the viewer's own profile only,
 * never into the wall's kiosk browser. It keeps the viewer to what the wall allows:
 *
 * - a page may only load from a listed host (or a subdomain of one); anything else shows Chromium's
 *   "blocked" page, which the wall's Close bar closes;
 * - one tab: any new tab or window (an ad, a target=_blank link, window.open) is closed at once;
 * - no downloads;
 * - no full screen, because it would cover the Close bar and a touch screen has no Esc key. The exception (David,
 *   2026-12-24): the Apps' own web apps (YouTube, Plex), where a video may go full screen and Mantel adds its own
 *   "Exit full screen" button over it, shown on every touch. Recipes, docs and video links from a meal never;
 * - window.open does nothing;
 * - Plex Web's own pause/play loop on a first play is broken (see GUARD_PAGE_LIMITS).
 *
 * A Chromium managed policy would do the first part too, but it applies to every Chromium on the Pi, the
 * kiosk included, and could blank the wall (lesson 177). The files are written fresh from the allowlist each
 * time the screen service starts, so the guard and src/link-sites.ts never disagree.
 */
import fs from "node:fs";
import path from "node:path";
import { PLAYER_PAGE, YOUTUBE_HOSTS, type LinkSite } from "./link-sites.js";

export const GUARD_MANIFEST = {
  manifest_version: 3,
  name: "Mantel viewer guard",
  version: "1.0",
  description: "Keeps the wall's link viewer on its allowed sites: one tab, no downloads, full screen only for Apps.",
  permissions: ["tabs", "declarativeNetRequest", "downloads", "scripting"],
  host_permissions: ["<all_urls>"],
  background: { service_worker: "background.js" },
  declarative_net_request: { rule_resources: [{ id: "sites", enabled: true, path: "rules.json" }] },
  content_scripts: [{ matches: ["<all_urls>"], js: ["page-limits.js"], run_at: "document_start", all_frames: true, match_origin_as_fallback: true, world: "MAIN" }],
};

export const GUARD_BACKGROUND = `// The viewer is one tab: the first one opened. Anything that opens another is closed. The oldest tab is kept,
// whichever event fires first, so the page the family opened is never the one that goes. The close waits a
// quarter of a second: closing a new tab at once, while its opener is still opening it, took the opener down too
// (seen in Chromium 2026-12-02, scripts/viewer-guard-chrome.mjs).
chrome.tabs.onCreated.addListener(async () => {
  // Only real tabs: one that is not a browser tab (an id of -1) must never be "the oldest" and leave nothing open.
  const tabs = (await chrome.tabs.query({})).filter((t) => Number.isInteger(t.id) && t.id >= 0);
  if (tabs.length < 2) return;
  const keep = Math.min(...tabs.map((t) => t.id));
  for (const t of tabs) if (t.id !== keep) setTimeout(() => chrome.tabs.remove(t.id).catch(() => {}), 250);
});
// The first page can load before Chromium has loaded this extension, and then it has no limits and no way out of full
// screen (seen in Chromium under labwc, 2026-12-24). So the limits go into the pages already open; a page that has
// them does nothing the second time.
const cover = async () => {
  for (const t of await chrome.tabs.query({})) {
    chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["page-limits.js"], world: "MAIN", injectImmediately: true }).catch(() => {});
  }
};
chrome.runtime.onInstalled.addListener(cover);
chrome.runtime.onStartup.addListener(cover);
// Nothing is saved to the Pi.
chrome.downloads.onCreated.addListener((d) => { chrome.downloads.cancel(d.id).catch(() => {}); });
`;

/** How long Mantel's "Exit full screen" stays after a touch. */
export const EXIT_SHOWN_MS = 4000;

/**
 * The script for every page and frame the viewer shows. `fullScreenHosts` are the Apps' web hosts (and their
 * subdomains): only a page of theirs, at the top of the window, may go full screen. None by default (fail closed).
 */
export const guardPageLimits = (fullScreenHosts: readonly string[] = []): string => `// In every page and frame the viewer shows.
(() => {
  // Once a page: the extension's start may add it to a page that already has it.
  if (window.__mantelGuard) return;
  try { Object.defineProperty(window, "__mantelGuard", { value: true }); } catch {}
  const fullScreenHosts = ${JSON.stringify(fullScreenHosts)};
  const mayFill = window.top === window && fullScreenHosts.some((h) => location.hostname === h || location.hostname.endsWith("." + h));
  // Full screen covers Mantel's Close bar, and a touch screen has no Esc key. So it is off, except on an Apps page,
  // where Mantel's own way out goes over the video: at the top right, where Close was, on every touch.
  if (!mayFill) {
    const no = function () { return Promise.reject(new TypeError("Full screen is off on Mantel")); };
    for (const n of ["requestFullscreen", "webkitRequestFullscreen", "webkitRequestFullScreen"]) {
      try { Object.defineProperty(Element.prototype, n, { value: no }); } catch {}
    }
    for (const n of ["fullscreenEnabled", "webkitFullscreenEnabled"]) {
      try { Object.defineProperty(Document.prototype, n, { get: () => false }); } catch {}
    }
  } else {
    // Kept from before the page's own scripts run, so the page can't replace the way out.
    const leave = document.exitFullscreen.bind(document);
    let host = null, timer = 0;
    const hide = () => { clearTimeout(timer); if (!host) return; host.style.setProperty("display", "none", "important"); if (host.matches(":popover-open")) host.hidePopover(); };
    const make = () => {
      // A popover sits in the browser's top layer, above the full-screen video; the closed shadow root keeps the page's
      // styles out. Built without innerHTML: YouTube's Trusted Types refuse it.
      host = document.createElement("div");
      host.popover = "manual";
      for (const [k, v] of Object.entries({ position: "fixed", inset: "16px 32px auto auto", margin: "0", padding: "0", border: "0", background: "transparent", width: "auto", height: "auto", overflow: "visible" })) host.style.setProperty(k, v, "important");
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Exit full screen";
      Object.assign(b.style, { height: "88px", minWidth: "240px", padding: "0 40px", border: "3px solid #fff", borderRadius: "20px", background: "#2f5d8c", color: "#fff", font: "700 34px system-ui, sans-serif", cursor: "pointer", touchAction: "manipulation" });
      // Only a touch that began on the button: the one that brought it up may end on it.
      let began = false;
      b.addEventListener("pointerdown", () => { began = true; });
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!began) return;
        began = false;
        hide();
        leave().catch(() => {});
      });
      // The page must not also take the tap (YouTube pauses on one).
      for (const t of ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "dblclick"]) b.addEventListener(t, (e) => e.stopPropagation(), { passive: true });
      host.attachShadow({ mode: "closed" }).append(b);
    };
    const show = () => {
      const full = document.fullscreenElement;
      if (!full) return;
      if (!host) make();
      // Inside what is full screen: Chromium takes no touch on anything outside it.
      if (host.parentNode !== full) full.append(host);
      host.style.setProperty("display", "block", "important");
      if (!host.matches(":popover-open")) host.showPopover();
      clearTimeout(timer);
      timer = setTimeout(hide, ${EXIT_SHOWN_MS});
    };
    document.addEventListener("fullscreenchange", () => {
      hide();
      if (!document.fullscreenElement) return;
      show();
      // No way out that a finger can reach (a bare video element shows nothing put inside it): no full screen.
      const r = host.getBoundingClientRect();
      if (document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) !== host) leave().catch(() => {});
    }, true);
    for (const t of ["pointerdown", "pointermove", "keydown"]) window.addEventListener(t, show, { capture: true, passive: true });
  }
  // A page may not open windows of its own (ads, share buttons): window.open does nothing.
  try { Object.defineProperty(window, "open", { value: () => null }); } catch {}
  // A Google Doc, Sheet or Slides opens read-only at /preview (src/link-sites.ts), so nothing on it takes typing. A tap
  // still put focus in a hidden text box, the Pi's own keyboard came up over the Close bar and it has no hide key
  // (seen at the wall, 2026-12-03). On those pages nothing may hold focus for typing: it is let go at once, in the page
  // and in every frame inside it (each runs this script; match_origin_as_fallback reaches blank frames). Forms (/forms/) are not /preview and keep their typing.
  try {
    // A frame inside the doc (a text box Google keeps in a blank frame) judges by the page around it.
    let loc = location;
    try { if (window.top !== window && window.top.location.hostname) loc = window.top.location; } catch {}
    if (loc.hostname === "docs.google.com" && /^\\/(document|spreadsheets|presentation)\\/d\\/[^/]+\\/preview(\\/|$)/.test(loc.pathname)) {
      const typing = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
      const letGo = () => {
        const el = document.activeElement;
        if (typing(el) && el.blur) el.blur();
      };
      document.addEventListener("focusin", (e) => { if (typing(e.target)) setTimeout(letGo, 0); }, true);
      document.addEventListener("DOMContentLoaded", letGo);
    }
  } catch {}
  // Plex Web (app.plex.tv, or a Plex server's own copy on port 32400) can fall into a loop on the first play after
  // the window opens: its own player calls pause() then play() on the video dozens of times a second, from its
  // React update code, the play/pause button flips by itself and the film stutters (found with a DevTools probe at
  // the wall, 2026-12-13; Stop then Play cleared it by hand). Swallowing those pauses breaks the loop (tested live at
  // the wall the same day). So: on a Plex page, once the page itself has paused a video 4 times in 3 seconds with no
  // touch or key from the family, its pauses are ignored until it has been quiet for 3 seconds. A pause within a
  // second of a real touch or key always goes through, so the family's own Pause still works.
  try {
    if (window.top === window && (location.hostname === "app.plex.tv" || location.port === "32400") && typeof HTMLMediaElement === "function") {
      const pause = HTMLMediaElement.prototype.pause;
      let touched = -Infinity, recent = [], quietUntil = 0;
      for (const t of ["pointerdown", "pointerup", "click", "keydown"]) {
        document.addEventListener(t, (e) => { if (e.isTrusted) touched = Date.now(); }, true);
      }
      Object.defineProperty(HTMLMediaElement.prototype, "pause", { configurable: true, writable: true, value: function (...args) {
        if (this.tagName === "VIDEO") {
          const now = Date.now();
          if (now - touched > 1000) {
            recent = recent.filter((t) => now - t < 3000);
            recent.push(now);
            if (recent.length >= 4) quietUntil = now + 3000;
            if (now < quietUntil) return;
          }
        }
        return pause.apply(this, args);
      } });
    }
  } catch {}
  // Enter in a one-line text box (YouTube's search, a sign-in) ends the typing: once the page has had the key, the box
  // lets go of focus and the Pi's own keyboard goes with it (David, 2026-12-03; squeekboard has no hide key and he did
  // not want a button). A multi-line box keeps Enter as a new line.
  try {
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      const el = e.target;
      if (!el || el.tagName !== "INPUT") return;
      setTimeout(() => { if (document.activeElement === el && el.blur) el.blur(); }, 0);
    }, true);
  } catch {}
})();
`;

/** The limits with full screen off everywhere. */
export const GUARD_PAGE_LIMITS = guardPageLimits();

/**
 * The page-load rules: block every top-level page, then allow the listed hosts (and their subdomains). A YouTube
 * host on the link list is the exception: it allows only the wall's own player page (public/player.html), which
 * holds YouTube's player in a frame. Apps' web hosts are added as listed, so an Apps entry for youtube.com (David,
 * 2026-12-03: full YouTube) opens the whole site to the viewer, from a meal's video link too: one profile, one guard.
 */
export function guardRules(sites: readonly LinkSite[], playerPage: string = PLAYER_PAGE, youtubePicks = false, webHosts: readonly string[] = []): object[] {
  const block = { id: 1, priority: 1, action: { type: "block" }, condition: { resourceTypes: ["main_frame"] } };
  const all = [...new Set(sites.map((s) => s.host))];
  const youtube = all.filter((h) => YOUTUBE_HOSTS.some((y) => h === y || h.endsWith("." + y)));
  // Apps' web apps (Plex; src/apps.ts) add their own hosts, exactly as listed: "tv.youtube.com" allows that host and
  // its subdomains, never www.youtube.com.
  const hosts = [...new Set([...all.filter((h) => !youtube.includes(h)), ...webHosts])];
  const rules: object[] = [block];
  // requestDomains may not be empty; no sites means everything stays blocked (fail closed).
  if (hosts.length) rules.push({ id: 2, priority: 2, action: { type: "allow" }, condition: { requestDomains: hosts, resourceTypes: ["main_frame"] } });
  const page = playerPage.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The player page with one video, or (Apps > YouTube, David 2026-12-02) one playlist: a channel's uploads or a
  // listed playlist. Allowed when YouTube is on the link list or the Apps file has YouTube picks.
  if (youtube.length || youtubePicks) rules.push({ id: 3, priority: 2, action: { type: "allow" }, condition: { regexFilter: `^${page}\\?(v=[A-Za-z0-9_-]{11}(&start=[0-9]+)?|list=[A-Za-z0-9_-]+)$`, resourceTypes: ["main_frame"] } });
  return rules;
}

/** Writes the guard into `dir` (created if missing), replacing what was there. Returns the folder. */
export function writeGuard(dir: string, sites: readonly LinkSite[], playerPage: string = PLAYER_PAGE, youtubePicks = false, webHosts: readonly string[] = []): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files: Record<string, string> = {
    "manifest.json": JSON.stringify(GUARD_MANIFEST, null, 2) + "\n",
    "rules.json": JSON.stringify(guardRules(sites, playerPage, youtubePicks, webHosts), null, 2) + "\n",
    "background.js": GUARD_BACKGROUND,
    "page-limits.js": guardPageLimits(webHosts),
  };
  for (const [name, text] of Object.entries(files)) {
    const tmp = path.join(dir, `.${name}.tmp`);
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, path.join(dir, name));
  }
  return dir;
}
