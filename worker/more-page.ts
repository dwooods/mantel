/**
 * More (`/app/more`): the phone tab bar's fifth tab (David's card, 2026-12-05). The tab bar holds the four things the
 * family does most; everything else is one tap further, here. On a wide screen the sidebar lists these directly.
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
  const body =
    `<ul class="list">` +
    item("/app/texts/people", "Texts", "Who can text the wall") +
    (photos ? item(photos, "Photos", "Add photos to the wall, home Wi-Fi only") : "") +
    `</ul><h2 class="sec">Settings</h2><ul class="list">` +
    item("/app/setup", "Set up and status", "Is everything working") +
    item("/app/setup/skylight", "Skylight", "Sign-in and where new events go") +
    item("/app/calendar-links", "Subscribed calendars", "School, team and holiday calendars") +
    item("/app/setup/home", "Home control", "Nest and Smart Life keys") +
    `</ul>`;
  return renderPage(200, { title: "More", heading: "More", section: "more", body });
}
