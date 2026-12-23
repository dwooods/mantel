/**
 * Family: /app/family (David's brief, 2026-12-22): notes, polls, countdowns, trivia and photos in one place, each as it
 * stands now, and the games with where each is played. It replaced the list behind More. Reads only; every part opens
 * the page that owns it, and a part that can't be read says so instead of looking empty.
 */
import { byDate } from "./countdowns";
import type { Env } from "./env";
import { todayIn } from "./events";
import { roomFor, wallPoll } from "./family-room";
import { countdownRow, noteCard, NOTE_STYLE, pollRow } from "./home-page";
import { uploadUrl } from "./home-words";
import { escape, icon, renderPage, type IconName } from "./page-shell";
import { PHOTOS_PAGE } from "./photos-page";
import { textsFor } from "./texts";
import { textsBase } from "./texts-mail";

const MAX_NOTES = 3;

const link = (href: string, ic: IconName, name: string, meta: string): string =>
  `<li><a class="item" href="${escape(href)}">${icon(ic)}<span class="item-text"><span class="item-name">${escape(name)}</span><span class="item-meta">${escape(meta)}</span></span></a></li>`;

/** The wall's own games (public/), by the names on its Apps screen. Nothing here can start one: the wall takes no such ask. */
const WALL_GAMES = "Daily word, Lightkeeper, Duck Dash and Chess";

export async function handleFamilyPage(request: Request, env: Env, user: string | null): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  const page = (status: number, body: string) => renderPage(status, { title: "Family", heading: "Family", section: "family", body, style: NOTE_STYLE });
  if (!user) return page(403, `<p class="error">Sign in on your own phone to see this.</p>`);
  const tz = env.SKYLIGHT_TIMEZONE ?? "";
  const today = todayIn(tz);
  const room = roomFor(env);
  const texts = textsFor(env);
  const [notes, polls, countdowns, trivia] = await Promise.allSettled([texts?.list(), room?.polls(), today ? room?.countdowns(today) : undefined, room?.trivia()]);
  const failed = (what: string): string => `<p class="error">${what} couldn't be read just now.</p>`;

  const now = Date.now();
  const noteBody =
    notes.status === "rejected"
      ? failed("Notes")
      : notes.value?.length && today
        ? notes.value.slice(0, MAX_NOTES).map((n) => noteCard(n, now, tz)).join("")
        : "";
  const writeNote = `<ul class="list">${link("/app/notes", "note", "Write a note", "It shows on the wall for the rest of today")}</ul>`;
  const open = polls.status === "fulfilled" && polls.value ? polls.value.map(wallPoll).filter((p) => p.open) : [];
  const pollBody =
    polls.status === "rejected"
      ? failed("Polls")
      : `<ul class="list">${open.map(pollRow).join("")}${link("/app/polls", "polls", open.length ? "All polls" : "Ask the family something", open.length ? "Add one, or see the closed ones" : "Everyone votes here or on the wall")}</ul>`;
  const list = countdowns.status === "fulfilled" && countdowns.value && today ? [...countdowns.value].sort(byDate) : [];
  const countBody =
    countdowns.status === "rejected"
      ? failed("Countdowns")
      : `<ul class="list">${list.map((c) => countdownRow(c, today!)).join("")}${link("/app/countdowns", "countdowns", list.length ? "Add or change" : "Count down to something", "It shows on the wall beside today")}</ul>`;
  const game = trivia.status === "fulfilled" && trivia.value?.game && trivia.value.game.phase !== "done";
  const photos = uploadUrl(env.PHOTOS_UPLOAD_URL);
  return page(
    200,
    (texts && textsBase(env) ? `<h2>Notes</h2>${noteBody}${writeNote}` : "") +
      `<h2>Polls</h2>${pollBody}` +
      `<h2>Countdowns</h2>${countBody}` +
      (env.PHOTO_BACKUP
        ? `<h2>Photos</h2><ul class="list">${link(PHOTOS_PAGE, "photos", "Family photos", "See them and add more, from anywhere")}</ul>`
        : photos
          ? `<h2>Photos</h2><ul class="list">${link(photos, "photos", "Add photos to the wall", "Works on the home Wi-Fi only")}</ul>`
          : "") +
      `<h2>Games</h2><ul class="list">` +
      link("/app/trivia", "trivia", game ? "Trivia is on" : "Trivia", game ? "Answer from this phone" : "Start it on the wall, answer on your phones") +
      `<li><div class="item fixed">${icon("wall")}<span class="item-text"><span class="item-name">${WALL_GAMES}</span><span class="item-meta">Played on the wall, under Apps</span></span></div></li></ul>`,
  );
}
