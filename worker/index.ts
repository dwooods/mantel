/**
 * Mantel's Worker entry.
 *
 * Routes: GET /app/week; GET /app/calendars (the add forms' calendar choices); POST /app/places (address search for Where); the Skylight sign-in page under /app/setup/skylight; the calendar
 * write routes under /app/events and the add-event page under /app/add (see events.ts); meal edit
 * and delete under /app/meals (see meals.ts).
 * Everything else is a 404.
 * Every /app/* request must carry a valid Cloudflare Access token before anything else
 * is looked at, including whether the route exists.
 */
import { requireAccess } from "./access";
import type { Env } from "./env";
import { handleAdd, handleAddEdit, handleCalendars, handleEvents, handlePlaces, DISPLAY, isDisplay } from "./events";
import { handleMeals } from "./meals";
import { handleSetup } from "./setup";
import { handleWeek } from "./week";

export { GoogleSession } from "./google";
export { SkylightSession } from "./session";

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

    if (pathname === "/app/week") {
      if (request.method !== "GET") return plain(405, "Method not allowed");
      return handleWeek(request, env);
    }
    // Who may write: a signed-in person, or the one service token named as the display's.
    const writer = access.user ?? (isDisplay(env, access.service) ? DISPLAY : null);
    if (pathname === "/app/events" || pathname.startsWith("/app/events/")) return handleEvents(request, env, pathname, writer);
    if (pathname === "/app/meals" || pathname.startsWith("/app/meals/")) return handleMeals(request, env, pathname, writer);
    if (pathname === "/app/calendars") return handleCalendars(request, env, writer);
    if (pathname === "/app/places") return handlePlaces(request, env, writer);
    if (pathname === "/app/add/edit") return handleAddEdit(request, env);
    if (pathname === "/app/add" || pathname.startsWith("/app/add/")) return handleAdd(request, env, pathname, access.user);
    if (pathname === "/app/setup/skylight" || pathname.startsWith("/app/setup/skylight/")) return handleSetup(request, env, pathname);
    return plain(404, "Not found");
  },
};
