/**
 * The words of the phone's trivia page (trivia-page.ts), apart from the routes so they can be tested in Node: what the
 * page says at each step of the game and how soon it reloads. Everything from the game is escaped here.
 */
import { escape } from "./page-shell";
import type { TriviaView } from "./trivia";
import { CATEGORIES } from "./trivia-bank";

const BASE = "/app/trivia";
/** The refresh while something is moving on the wall. */
const FOLLOW_S = 2;
/** The refresh with no game: slow, so a game started on the wall still shows up. */
const IDLE_S = 10;
const hidden = (name: string, value: string): string => `<input type="hidden" name="${name}" value="${escape(value)}">`;

/** The four answers' letters and colours, the same as the wall's tiles. */
export const ANSWER_LETTERS = ["A", "B", "C", "D"] as const;

/** A category key as people read it. */
export function categoryName(cat: string): string {
  return cat === "mix" ? "Everything" : (CATEGORIES[cat] ?? "Trivia");
}

function scores(game: TriviaView, me: string): string {
  if (game.players.length === 0) return `<p class="note">Nobody has joined yet.</p>`;
  return (
    `<ol class="scores">` +
    game.players.map((p) => `<li${p.name === me ? ` class="me"` : ""}><span>${escape(p.name)}</span><span>${p.score}${game.phase === "reveal" && p.gained > 0 ? ` (+${p.gained})` : ""}</span></li>`).join("") +
    `</ol>`
  );
}

/** The page body for the game as it stands, and how soon it reloads. Exported for tests. */
export function gameBody(game: TriviaView | null, me: string, mine: number | null): { body: string; refresh: number } {
  if (!game) return { body: `<p>No game right now.</p><p class="note">Start one on Mantel: Apps, then Trivia. This page picks it up by itself.</p>`, refresh: IDLE_S };
  const joined = game.players.some((p) => p.name === me);
  const head = `<p class="qhead">${escape(categoryName(game.cat))}${game.number > 0 ? ` · Question ${game.number} of ${game.of}` : ` · ${game.of} questions`}</p>`;
  const join = `<form method="post" action="${BASE}/join"><button type="submit" class="btn main">Join as ${escape(me)}</button></form>`;
  if (game.phase === "lobby") {
    const body = head + (joined ? `<p class="locked">You're in. Waiting for the game to start on Mantel.</p>` : join) + `<h2>Players</h2>` + scores(game, me);
    return { body, refresh: FOLLOW_S };
  }
  if (game.phase === "question") {
    const q = `<p class="qtext">${escape(game.question ?? "")}</p>`;
    if (mine !== null) {
      const body = head + q + `<p class="locked">Locked in: ${ANSWER_LETTERS[mine] ?? ""}. ${escape(game.answers[mine] ?? "")}</p><p class="note">The answer shows when time is up.</p>`;
      return { body, refresh: FOLLOW_S };
    }
    const buttons = game.answers
      .map(
        (a, k) =>
          `<form method="post" action="${BASE}/answer">${hidden("q", String(game.number - 1))}${hidden("k", String(k))}` +
          `<button type="submit" class="btn main a${k}"><b>${ANSWER_LETTERS[k]}</b><span>${escape(a)}</span></button></form>`,
      )
      .join("");
    // No reload under a thumb: the page waits until the question's time is up.
    const refresh = Math.max(FOLLOW_S, Math.ceil(game.leftMs / 1000) + 1);
    return { body: head + q + `<div class="ans">${buttons}</div>` + (joined ? "" : `<p class="note">Answering joins you to the game as ${escape(me)}.</p>`), refresh };
  }
  if (game.phase === "reveal") {
    const right = game.right === null ? "" : `${ANSWER_LETTERS[game.right] ?? ""}. ${game.answers[game.right] ?? ""}`;
    const p = game.players.find((x) => x.name === me);
    const result = !p ? "" : p.gained > 0 ? `<p class="result good">Right! +${p.gained}</p>` : p.picked === null ? `<p class="result bad">No answer</p>` : `<p class="result bad">Not this time</p>`;
    const body = head + `<p class="qtext">${escape(game.question ?? "")}</p>` + result + `<p class="right">Answer: ${escape(right)}</p>` + (joined ? "" : join) + `<h2>Scores</h2>` + scores(game, me);
    return { body, refresh: FOLLOW_S };
  }
  const won = game.winners.length === 0 ? "Nobody scored this time." : game.winners.length === 1 ? `${game.winners[0]} wins!` : `Tie: ${game.winners.join(" and ")}`;
  return { body: head + `<p class="result">${escape(won)}</p><h2>Final scores</h2>` + scores(game, me) + `<p class="note">Play again from Mantel.</p>`, refresh: IDLE_S };
}

