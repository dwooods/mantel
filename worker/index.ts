/**
 * Mantel's Worker entry.
 *
 * Routes: GET /app/ (Home, home-page.ts), with / and /app redirecting to it; GET /app/family; GET /app/more (settings); GET /app/week; GET /app/calendars (the add forms' calendar choices); POST /app/places (address search for Where); the Skylight sign-in page under /app/setup/skylight; the calendar
 * write routes under /app/events and the add-event page under /app/add (see events.ts); meal edit
 * and delete under /app/meals (see meals.ts); home control under /app/home and its setup page under /app/setup/home
 * (see home-routes.ts and home-setup.ts); GET /app/texts (texts to the wall, see texts.ts); family polls under /app/polls (polls-page.ts) and the wall's
 * read of them at GET /app/room (family-room.ts); calendars added from a
 * link under /app/calendar-links (see calendar-links.ts); the off-site photo backup under /app/photo-backup (the wall's
 * service token only, see photo-backup.ts); the family's photos under /app/photos (photos-page.ts), and the wall's side of
 * them at /app/photo-inbox (photos.ts).
 * phone notifications under /app/notifications (notifications-page.ts; push-box.ts sends them).
 * The email handler takes texts forwarded to the wall's mailbox (see texts.ts); it never replies.
 * Everything else is a 404.
 * Every /app/* request must carry a valid Cloudflare Access token before anything else
 * is looked at, including whether the route exists.
 */
import { handleAsk } from "./ask-page";
import { handleSpeak } from "./speak";
import { requireAccess } from "./access";
import { keepPlace } from "./came-from";
import type { Env } from "./env";
import { FONT_400, FONT_700 } from "./font";
import { handleCalendarLinks } from "./calendar-links";
import { handleCalendarPage } from "./calendar-page";
import { WHERE_JS } from "./where-script";
import { handleMealsPage } from "./meals-page";
import { handleMorePage } from "./more-page";
import { handleSetupStatus } from "./setup-status";
import { handleWallHealth } from "./wall-health-route";
import { sessionFor } from "./session";
import { handleWallVolume } from "./wall-volume-route";
import { handleAdd, handleAddEdit, handleCalendars, handleEvents, handlePlaces, DISPLAY, isDisplay } from "./events";
import { handleHome } from "./home-routes";
import { handlePhotoBackup } from "./photo-backup";
import { handlePhotoOriginals } from "./photo-originals";
import { handlePhotoInbox } from "./photos";
import { handlePhotos } from "./photos-page";
import { PHOTOS_JS } from "./photos-script";
import { handleMealPhoto, PHOTO_AT } from "./meal-photos";
import { MEAL_PHOTO_JS } from "./meal-photos-script";
import { FALLBACK_SETUP, handleFallbackSetup } from "./fallback-setup";
import { handlePhotoBackupSetup, PHOTO_BACKUP_SETUP } from "./photo-backup-setup";
import { handleHomeSetup } from "./home-setup";
import { handleFamilyPage } from "./family-page";
import { handleHomePage } from "./home-page";
import { handleHousePage } from "./house-page";
import { handleMeals } from "./meals";
import { handleNewEvents, handleSetup } from "./setup";
import { handleTextEmail, handleTexts } from "./texts";
import { handleTextsPeople } from "./texts-people";
import { handleRoom, handleRoomGuide, handleRoomTrivia, handleRoomVote, handleRoomWifi } from "./family-room";
import { GUIDE_EDIT_JS } from "./guide-edit-script";
import { handleGuide } from "./guide-page";
import { handleHistory } from "./history";
import { handleSmiles } from "./smiles";
import { handleTrivia } from "./trivia-page";
import { handleNotes } from "./notes-page";
import { handlePolls } from "./polls-page";
import { handleCountdowns } from "./countdowns-page";
import { handleNotifications } from "./notifications-page";
import { renderPage } from "./page-shell";
import { brokenPage, signInPage } from "./plain-page";
import { FOLLOW_JS } from "./follow-script";
import { SHELL_JS } from "./shell-script";
import { NOTIFY_JS, PUSH_WORKER_JS } from "./push-script";
import { handleManifest, MANIFEST_PATH } from "./web-app";
import { handleWeek } from "./week";

export { GoogleSession } from "./google";
export { HomeSession } from "./home";
export { SkylightSession } from "./session";
export { TextsBox } from "./texts";
export { FamilyRoom } from "./family-room";
export { PushBox } from "./push-box";

function plain(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** True for a page a person's browser is opening or a form it is sending, not a script's or the wall's call. */
const wantsPage = (request: Request): boolean => (request.headers.get("Accept") ?? "").includes("text/html");

/**
 * The Home Screen app has no address bar and no Back, so a bare "Not found" there is a dead end. A person's browser gets
 * a page with the way out instead. One way to land on one: the sign-in ended while a form was being sent, and signing
 * in again opens the form's own address with GET.
 */
function lostPage(status: number): Response {
  return renderPage(status, {
    title: "Page not found",
    heading: "That page isn't here",
    section: "more",
    body: `<p>If you were saving something, look for it before you save it again.</p><a class="btn main" href="/app/">Go Home</a>`,
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!wantsPage(request)) return route(request, env, ctx);
    const { pathname } = new URL(request.url);
    try {
      const response = await route(request, env, ctx);
      const bare = (response.status === 404 || response.status === 405) && !(response.headers.get("Content-Type") ?? "").includes("text/html");
      return bare && request.method === "GET" && pathname.startsWith("/app/") ? lostPage(response.status) : response;
    } catch (e) {
      // The kind of error only: its message could carry family words.
      console.error(JSON.stringify({ mantel: "crash", path: pathname, method: request.method, error: e instanceof Error ? e.name : "unknown" }));
      return brokenPage(request.method !== "GET");
    }
  },

  async email(message: ForwardableEmailMessage, env: Env): Promise<void> {
    await handleTextEmail(message, env);
  },
};

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(request.url);
  // The bare host and /app open Home too (David, 2026-12-17: the short address should just work). Behind the
  // same Access check as every page, so a caller without a token learns nothing from the redirect.
  const home = pathname === "/" || pathname === "/app";
  if (!home && !pathname.startsWith("/app/")) return plain(404, "Not found");

  const access = await requireAccess(request, env);
  if (!access.ok) {
    // A person's phone gets words and a way back in, not JSON. Access itself normally asks first.
    if (wantsPage(request)) return signInPage(access.status);
    return new Response(JSON.stringify({ error: access.code }), {
      status: access.status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  // The wall's last call, for Set up's status (setup-status.ts). At most one note a minute from this isolate.
  if (isDisplay(env, access.service)) await noteWall(env);
  if (home) return new Response(null, { status: 302, headers: { Location: "/app/", "Cache-Control": "no-store" } });
  // Home (David's brief, 2026-12-22; dropped 2026-12-05, back because the phone is for acting on today).
  if (pathname === "/app/") return handleHomePage(request, env, access.user);
  if (pathname === "/app/family") return handleFamilyPage(request, env, access.user);
  if (pathname === "/app/week") {
    if (request.method !== "GET") return plain(405, "Method not allowed");
    return handleWeek(request, env);
  }
  // Set up's settings moved into its tabs (David's card, 2026-12-05: "Tabs"). The old addresses, opened with GET, go
  // to their tab; everything after a form is sent (POST and the pages it leads to) stays where it was. A person only:
  // anyone else falls through to the old handler, which refuses them as before.
  if (request.method === "GET" && access.user) {
    const tab = SETUP_TABS[pathname];
    if (tab) {
      const m = new URL(request.url).searchParams.get("m");
      const to = `/app/setup?tab=${tab}${m && /^[a-z_]{1,40}$/.test(m) ? `&m=${m}` : ""}`;
      return new Response(null, { status: 302, headers: { Location: to, "Cache-Control": "no-store" } });
    }
  }
  // The off-site copy of the Pi's own photos: the wall's service token only (photo-backup.ts).
  // The wall's own health, once a minute, for Manage's Wall and Photos tiles (wall-health.ts). The display only.
  if (pathname === "/app/wall-health") return handleWallHealth(request, env, isDisplay(env, access.service));
  // The wall's volume: a phone's ask, read by the wall every 10 seconds, and the wall's report (wall-volume.ts).
  if (pathname === "/app/wall-volume") return handleWallVolume(request, env, isDisplay(env, access.service));
  if (pathname === "/app/photo-backup" || pathname.startsWith("/app/photo-backup/")) {
    return handlePhotoBackup(request, env, pathname, isDisplay(env, access.service));
  }
  // Photos added on a phone: the wall asks for new ones and says what it has (photos.ts). The display only.
  if (pathname === "/app/photo-inbox" || pathname.startsWith("/app/photo-inbox/")) return handlePhotoInbox(request, env, pathname, isDisplay(env, access.service));
  // Full-size photos the wall carries to the NAS (photo-originals.ts). The display only.
  if (pathname === "/app/photo-originals" || pathname.startsWith("/app/photo-originals/")) return handlePhotoOriginals(request, env, pathname, isDisplay(env, access.service));
  // The phone's Photos page (photos-page.ts): a signed-in person only.
  if (pathname === "/app/photos" || pathname.startsWith("/app/photos/")) return handlePhotos(request, env, pathname, access.user);
  // Who may write: a signed-in person, or the one service token named as the display's.
  const writer = access.user ?? (isDisplay(env, access.service) ? DISPLAY : null);
  if (pathname === "/app/events" || pathname.startsWith("/app/events/")) return handleEvents(request, env, pathname, writer);
  if (pathname === "/app/meals" || pathname.startsWith("/app/meals/")) return handleMeals(request, env, pathname, writer);
  // A photo of a dish, for an open meal on the phone or on Mantel (meal-photos.ts).
  if (pathname.startsWith(PHOTO_AT)) return handleMealPhoto(request, env, pathname, writer);
  if (pathname === "/app/home" || pathname.startsWith("/app/home/")) return handleHome(request, env, pathname, writer);
  // The phone's House page (house-page.ts): changes need a signed-in person, never the display's token.
  if (pathname === "/app/house" || pathname.startsWith("/app/house/")) return handleHousePage(request, env, pathname, access.user);
  // Calendars from a link: a signed-in person only, never the display's service token.
  if (pathname === "/app/calendar-links" || pathname.startsWith("/app/calendar-links/")) return handleCalendarLinks(request, env, pathname, access.user);
  // The phone's Calendar page (calendar-page.ts): a signed-in person only.
  if (pathname === "/app/calendar" || pathname.startsWith("/app/calendar/")) return keepPlace(request, await handleCalendarPage(request, env, pathname, access.user));
  // The phone's Meals page (meals-page.ts): a signed-in person only.
  if (pathname === "/app/meal-plan" || pathname.startsWith("/app/meal-plan/")) return keepPlace(request, await handleMealsPage(request, env, pathname, access.user));
  if (pathname === "/app/calendars") return handleCalendars(request, env, writer);
  if (pathname === "/app/places") return handlePlaces(request, env, writer);
  // Who may text the wall: a signed-in person only, never the display's service token.
  if (pathname === "/app/texts/people" || pathname.startsWith("/app/texts/people/")) return handleTextsPeople(request, env, pathname, access.user);
  if (pathname === "/app/texts" || pathname.startsWith("/app/texts/")) return handleTexts(request, env, pathname, writer, isDisplay(env, access.service));
  // Writing a note for the wall (notes-page.ts): a signed-in person only.
  if (pathname === "/app/notes" || pathname.startsWith("/app/notes/")) return handleNotes(request, env, pathname, access.user);
  // Family polls (polls-page.ts): a signed-in person only. The wall reads them, and later trivia, from /app/room.
  if (pathname === "/app/polls" || pathname.startsWith("/app/polls/")) return handlePolls(request, env, pathname, access.user, ctx);
  // Family countdowns (countdowns-page.ts): a signed-in person only. The wall reads them from /app/room too.
  if (pathname === "/app/countdowns" || pathname.startsWith("/app/countdowns/")) return handleCountdowns(request, env, pathname, access.user);
  // The house guide (guide-page.ts): a signed-in person only. Mantel reads it from /app/room too.
  if (pathname === "/app/guide" || pathname.startsWith("/app/guide/")) return handleGuide(request, env, pathname, access.user);
  // Ask Mantel (ask-page.ts): a signed-in person on its list only.
  if (pathname === "/app/ask" || pathname.startsWith("/app/ask/")) return handleAsk(request, env, pathname, access.user);
  // Speak on the kitchen's Add event form (speak.ts): the display's service token only.
  if (pathname === "/app/speak") return handleSpeak(request, env, isDisplay(env, access.service));
  if (pathname === "/app/room") return handleRoom(request, env, writer);
  // Today in history (history.ts): the wall's screensaver card, pulled live and kept in the family room.
  if (pathname === "/app/history") return handleHistory(request, env, writer);
  // Jokes and quotes (smiles.ts): they take turns with the history line on the same card.
  if (pathname === "/app/smiles") return handleSmiles(request, env, writer);
  if (pathname === "/app/room/wifi") return handleRoomWifi(request, env, isDisplay(env, access.service));
  if (pathname === "/app/room/guide") return handleRoomGuide(request, env, isDisplay(env, access.service));
  if (pathname === "/app/room/vote") return handleRoomVote(request, env, isDisplay(env, access.service), ctx);
  // Family trivia (trivia-page.ts): phones join and answer as a signed-in person; the wall's buttons use its own token.
  if (pathname === "/app/trivia" || pathname.startsWith("/app/trivia/")) return handleTrivia(request, env, pathname, access.user);
  if (pathname === "/app/room/trivia") return handleRoomTrivia(request, env, isDisplay(env, access.service));
  if (pathname === "/app/font/400.woff2" || pathname === "/app/font/700.woff2") {
    if (request.method !== "GET") return plain(405, "Method not allowed");
    return font(pathname === "/app/font/700.woff2" ? FONT_700 : FONT_400);
  }
  // The Home Screen app's name, icon and first page (web-app.ts).
  if (pathname === MANIFEST_PATH) return handleManifest(request);
  // Phone notifications (notifications-page.ts): each device turns them on for itself. A signed-in person only.
  if (pathname === "/app/notifications" || pathname.startsWith("/app/notifications/")) return handleNotifications(request, env, pathname, access.user);
  // The phone site's scripts: Where's type-ahead (where-script.ts), the Notifications page's, and the service worker
  // that shows a notification (push-script.ts).
  const script = SCRIPTS[pathname];
  if (script !== undefined) {
    if (request.method !== "GET") return plain(405, "Method not allowed");
    return new Response(script, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }
  if (pathname === "/app/add/edit") return keepPlace(request, await handleAddEdit(request, env));
  if (pathname === "/app/add" || pathname.startsWith("/app/add/")) return keepPlace(request, await handleAdd(request, env, pathname, access.user));
  // Set up: every connection's status, checked live, and every setting in tabs (setup-status.ts). A person only.
  if (pathname === "/app/setup") return handleSetupStatus(request, env, access.user);
  // You and settings, behind the profile button (more-page.ts).
  if (pathname === "/app/more" || pathname === "/app/more/name") return handleMorePage(request, env, pathname, access.user);
  if (pathname === "/app/setup/home" || pathname.startsWith("/app/setup/home/")) return handleHomeSetup(request, env, pathname);
  if (pathname === "/app/setup/skylight" || pathname.startsWith("/app/setup/skylight/")) return handleSetup(request, env, pathname);
  if (pathname === "/app/setup/new-events") return handleNewEvents(request, env);
  if (pathname === FALLBACK_SETUP) return handleFallbackSetup(request, env, access.user);
  if (pathname === PHOTO_BACKUP_SETUP) return handlePhotoBackupSetup(request, env, access.user);
  return plain(404, "Not found");
}

/**
 * The wall's font for the phone's Add event page (rubric tracker row 22), behind Access like every /app route.
 * Kept a week in the phone's own cache only (private): it changes only with a deploy.
 */
function font(base64: string): Response {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new Response(bytes, { headers: { "Content-Type": "font/woff2", "Cache-Control": "private, max-age=604800", "X-Content-Type-Options": "nosniff" } });
}

const SCRIPTS: Record<string, string> = { "/app/shell.js": SHELL_JS, "/app/follow.js": FOLLOW_JS, "/app/where.js": WHERE_JS, "/app/notifications.js": NOTIFY_JS, "/app/photos.js": PHOTOS_JS, "/app/meal-photo.js": MEAL_PHOTO_JS, "/app/guide-edit.js": GUIDE_EDIT_JS, "/app/push-worker.js": PUSH_WORKER_JS };

/** Old settings addresses and the Set up tab each one now opens. */
const SETUP_TABS: Record<string, string> = {
  "/app/setup/skylight": "skylight",
  "/app/setup/new-events": "calendars",
  "/app/setup/home": "home",
  "/app/calendar-links": "calendars",
  "/app/texts/people": "texts",
  "/app/setup/photo-backup": "photos",
};

let wallNotedAt = 0;
/** Records that the display called. Never fails a request: a lost note only makes the status older. */
async function noteWall(env: Env): Promise<void> {
  const now = Date.now();
  if (now - wallNotedAt < 60_000) return;
  wallNotedAt = now;
  try {
    await sessionFor(env)?.noteWallSeen(now);
  } catch {
    // ignored
  }
}
