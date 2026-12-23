/**
 * More (`/app/more`): the phone tab bar's fifth tab (David's card, 2026-12-05). The tab bar holds the four things the
 * family does most; the rest is one tap further, here: Photos and Set up, which leads to every settings page. On a wide screen
 * the sidebar has Set up directly.
 */
import type { Env } from "./env";
import { uploadUrl } from "./home-words";
import { escape, renderPage } from "./page-shell";

function item(href: string, name: string, meta: string): string {
  return `<li><a class="item" href="${escape(href)}"><span class="item-text"><span class="item-name">${escape(name)}</span><span class="item-meta">${escape(meta)}</span></span></a></li>`;
}

export function handleMorePage(request: Request, env: Env): Response {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
  const photos = uploadUrl(env.PHOTOS_UPLOAD_URL);
  // One way into each settings page, its row on Set up (David's card, 2026-12-05: "Yes, Set up only"). Photos stays
  // here because it is not a setting and opens the Pi's own page.
  const body =
    `<ul class="list">` +
    item("/app/polls", "Polls", "Ask the family a question; the wall shows the results") +
    item("/app/trivia", "Trivia", "Answer the wall's trivia game from your phone") +
    item("/app/countdowns", "Countdowns", "Count down to a day; the wall shows it beside today") +
    (photos ? item(photos, "Photos", "Add photos to the wall, home Wi-Fi only") : "") +
    item("/app/notifications", "Notifications", "Events, notes and poll votes, on this phone") +
    item("/app/setup", "Manage", "Status, Skylight, home control, calendars and texts") +
    `</ul>`;
  return renderPage(200, { title: "More", heading: "More", section: "more", body });
}
