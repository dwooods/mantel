/**
 * Family: /app/family (David's brief, 2026-12-22): the house, notes, polls and countdowns in one place, each as it stands
 * now. Reads only; every part opens the page that owns it, and a part that can't be read says so instead of looking empty.
 * Only what a phone can do is here (David, 2026-12-23): the wall's own games are not listed, and trivia, which starts on
 * the wall, shows only while a game is on.
 */
import { byDate } from "./countdowns";
import type { Env } from "./env";
import { todayIn } from "./events";
import { guideClock, roomFor, wallPoll } from "./family-room";
import { countdownRow, noteCard, NOTE_STYLE, pollRow } from "./home-page";
import { escape, icon, renderPage, type IconName } from "./page-shell";
import { hereWords } from "./guide-page";
import { textsFor } from "./texts";
import { textsBase } from "./texts-mail";

const MAX_NOTES = 3;

const link = (href: string, ic: IconName, name: string, meta: string): string =>
  `<li><a class="item" href="${escape(href)}">${icon(ic)}<span class="item-text"><span class="item-name">${escape(name)}</span><span class="item-meta">${escape(meta)}</span></span></a></li>`;

export async function handleFamilyPage(request: Request, env: Env, user: string | null): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  const page = (status: number, body: string) => renderPage(status, { title: "Family", heading: "Family", section: "family", body, style: NOTE_STYLE });
  if (!user) return page(403, `<p class="error">Sign in on your own phone to see this.</p>`);
  const tz = env.SKYLIGHT_TIMEZONE ?? "";
  const today = todayIn(tz);
  const room = roomFor(env);
  const texts = textsFor(env);
  const [notes, polls, countdowns, trivia, guide] = await Promise.allSettled([texts?.list(), room?.polls(), today ? room?.countdowns(today) : undefined, room?.trivia(), room?.guide(guideClock(env))]);
  const failed = (what: string): string => `<p class="error">${what} couldn't be read just now.</p>`;

  const now = Date.now();
  const noteBody =
    notes.status === "rejected"
      ? failed("Notes")
      : notes.value?.length && today
        ? notes.value.slice(0, MAX_NOTES).map((n) => noteCard(n, now, tz)).join("")
        : "";
  const writeNote = `<ul class="list">${link("/app/notes", "note", "Write a note", "It shows on Mantel for the rest of today")}</ul>`;
  const open = polls.status === "fulfilled" && polls.value ? polls.value.map(wallPoll).filter((p) => p.open) : [];
  const pollBody =
    polls.status === "rejected"
      ? failed("Polls")
      : `<ul class="list">${open.map(pollRow).join("")}${link("/app/polls", "polls", open.length ? "All polls" : "Ask a question", open.length ? "Add one, or see the closed ones" : "Everyone votes, by name")}</ul>`;
  const list = countdowns.status === "fulfilled" && countdowns.value && today ? [...countdowns.value].sort(byDate) : [];
  const countBody =
    countdowns.status === "rejected"
      ? failed("Countdowns")
      : `<ul class="list">${list.map((c) => countdownRow(c, today!)).join("")}${link("/app/countdowns", "countdowns", list.length ? "Add or change" : "Add a countdown", "It shows beside today's date")}</ul>`;
  const game = trivia.status === "fulfilled" && trivia.value?.game && trivia.value.game.phase !== "done";
  const g = guide.status === "fulfilled" ? guide.value : undefined;
  const guideWords = guide.status === "rejected" ? "Couldn't be read just now" : (g && today && hereWords(g.here, today)) || "What a sitter needs, and the guest Wi-Fi";
  return page(
    200,
    // A running game is the one thing that can't wait: it goes first, as on Home.
    (trivia.status === "rejected" ? failed("Trivia") : game ? `<ul class="list">${link("/app/trivia", "trivia", "Trivia is on", "Answer from this phone")}</ul>` : "") +
      `<h2>House</h2><ul class="list">${link("/app/house", "house", "Lights and heat", "Thermostats, lights and the volume")}${link("/app/guide", "guide", "House guide", guideWords)}</ul>` +
      (texts && textsBase(env) ? `<h2>Notes</h2>${noteBody}${writeNote}` : "") +
      `<h2>Polls</h2>${pollBody}` +
      `<h2>Countdowns</h2>${countBody}`,
  );
}
