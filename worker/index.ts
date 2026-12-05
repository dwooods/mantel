/**
 * Mantel's Worker entry.
 *
 * Routes: GET /app/ (redirects to /app/calendar); GET /app/week; GET /app/calendars (the add forms' calendar choices); POST /app/places (address search for Where); the Skylight sign-in page under /app/setup/skylight; the calendar
 * write routes under /app/events and the add-event page under /app/add (see events.ts); meal edit
 * and delete under /app/meals (see meals.ts); home control under /app/home and its setup page under /app/setup/home
 * (see home-routes.ts and home-setup.ts); GET /app/texts (texts to the wall, see texts.ts); calendars added from a
 * link under /app/calendar-links (see calendar-links.ts).
 * The email handler takes texts forwarded to the wall's mailbox (see texts.ts); it never replies.
 * Everything else is a 404.
 * Every /app/* request must carry a valid Cloudflare Access token before anything else
 * is looked at, including whether the route exists.
 */
import { requireAccess } from "./access";
import type { Env } from "./env";
import { FONT_400, FONT_700 } from "./font";
import { handleCalendarLinks } from "./calendar-links";
import { handleCalendarPage } from "./calendar-page";
import { handleMealsPage } from "./meals-page";
import { handleMorePage } from "./more-page";
import { handleSetupStatus } from "./setup-status";
import { sessionFor } from "./session";
import { handleAdd, handleAddEdit, handleCalendars, handleEvents, handlePlaces, DISPLAY, isDisplay } from "./events";
import { handleHome } from "./home-routes";
import { handleHomeSetup } from "./home-setup";
import { handleHousePage } from "./house-page";
import { handleMeals } from "./meals";
import { handleSetup } from "./setup";
import { handleTextEmail, handleTexts } from "./texts";
import { handleTextsPeople } from "./texts-people";
import { handleWeek } from "./week";

export { GoogleSession } from "./google";
export { HomeSession } from "./home";
export { SkylightSession } from "./session";
export { TextsBox } from "./texts";

function plain(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Cache-Control": "no-store" } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/app/")) return plain(404, "Not found");

    const access = await requireAccess(request, env);
    if (!access.ok) {
      return new Response(JSON.stringify({ error: access.code }), {
        status: access.status,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    // The wall's last call, for Set up's status (setup-status.ts). At most one note a minute from this isolate.
    if (isDisplay(env, access.service)) await noteWall(env);
    // No home page (David, 2026-12-05: "drop it"): the site opens on Calendar.
    if (pathname === "/app/") return new Response(null, { status: 302, headers: { Location: "/app/calendar", "Cache-Control": "no-store" } });
    if (pathname === "/app/week") {
      if (request.method !== "GET") return plain(405, "Method not allowed");
      return handleWeek(request, env);
    }
    // Who may write: a signed-in person, or the one service token named as the display's.
    const writer = access.user ?? (isDisplay(env, access.service) ? DISPLAY : null);
    if (pathname === "/app/events" || pathname.startsWith("/app/events/")) return handleEvents(request, env, pathname, writer);
    if (pathname === "/app/meals" || pathname.startsWith("/app/meals/")) return handleMeals(request, env, pathname, writer);
    if (pathname === "/app/home" || pathname.startsWith("/app/home/")) return handleHome(request, env, pathname, writer);
    // The phone's House page (house-page.ts): changes need a signed-in person, never the display's token.
    if (pathname === "/app/house" || pathname.startsWith("/app/house/")) return handleHousePage(request, env, pathname, access.user);
    // Calendars from a link: a signed-in person only, never the display's service token.
    if (pathname === "/app/calendar-links" || pathname.startsWith("/app/calendar-links/")) return handleCalendarLinks(request, env, pathname, access.user);
    // The phone's Calendar page (calendar-page.ts): a signed-in person only.
    if (pathname === "/app/calendar" || pathname.startsWith("/app/calendar/")) return handleCalendarPage(request, env, pathname, access.user);
    // The phone's Meals page (meals-page.ts): a signed-in person only.
    if (pathname === "/app/meal-plan" || pathname.startsWith("/app/meal-plan/")) return handleMealsPage(request, env, pathname, access.user);
    if (pathname === "/app/calendars") return handleCalendars(request, env, writer);
    if (pathname === "/app/places") return handlePlaces(request, env, writer);
    // Who may text the wall: a signed-in person only, never the display's service token.
    if (pathname === "/app/texts/people" || pathname.startsWith("/app/texts/people/")) return handleTextsPeople(request, env, pathname, access.user);
    if (pathname === "/app/texts" || pathname.startsWith("/app/texts/")) return handleTexts(request, env, pathname, writer);
    if (pathname === "/app/font/400.woff2" || pathname === "/app/font/700.woff2") {
      if (request.method !== "GET") return plain(405, "Method not allowed");
      return font(pathname === "/app/font/700.woff2" ? FONT_700 : FONT_400);
    }
    if (pathname === "/app/add/edit") return handleAddEdit(request, env);
    if (pathname === "/app/add" || pathname.startsWith("/app/add/")) return handleAdd(request, env, pathname, access.user);
    // Set up: every connection's status, checked live, with a link to each (setup-status.ts).
    if (pathname === "/app/setup") return handleSetupStatus(request, env, access.user);
    // More: the phone tab bar's last tab, everything that is not one of the four main sections.
    if (pathname === "/app/more") return handleMorePage(request, env);
    if (pathname === "/app/setup/home" || pathname.startsWith("/app/setup/home/")) return handleHomeSetup(request, env, pathname);
    if (pathname === "/app/setup/skylight" || pathname.startsWith("/app/setup/skylight/")) return handleSetup(request, env, pathname);
    return plain(404, "Not found");
  },

  async email(message: ForwardableEmailMessage, env: Env): Promise<void> {
    await handleTextEmail(message, env);
  },
};

/**
 * The wall's font for the phone's Add event page (rubric tracker row 22), behind Access like every /app route.
 * Kept a week in the phone's own cache only (private): it changes only with a deploy.
 */
function font(base64: string): Response {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new Response(bytes, { headers: { "Content-Type": "font/woff2", "Cache-Control": "private, max-age=604800", "X-Content-Type-Options": "nosniff" } });
}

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
