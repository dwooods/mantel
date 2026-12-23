/**
 * Family trivia on the phone (the games thread; David, 2026-12-12: "Daily word and trivia yes"). The wall runs the
 * game (Apps, Trivia); a phone opens /app/trivia, joins as the person it picked once (shared with Polls: the room's
 * `who:<sub>`), and answers each question with four big buttons. Nothing here touches Skylight except reading its
 * people for the name list.
 *
 * Routes, all behind Cloudflare Access (index.ts), pages only, no script (the CSP allows none):
 *   GET  /app/trivia            the game as it stands (first visit: who are you?)
 *   GET  /app/trivia?name=1     change who this phone is
 *   POST /app/trivia/name       save who this phone is
 *   POST /app/trivia/join       join the game
 *   POST /app/trivia/answer     answer: the question's number and the answer picked
 *
 * Rules:
 * - A signed-in person only, never the display's service token. The wall's own buttons go through POST /app/room/trivia.
 * - The page follows the game with a meta refresh (no script). While a question waits for this phone's answer the
 *   refresh comes only after the question's time is up, so a reload never lands under a thumb; otherwise every 2 s.
 * - An answer carries the question's number, so a page left over from the last question never answers this one. A
 *   done POST answers 303 to the page, so a reload never answers twice.
 * - The right answer is never on the page while its question is open (the room leaves it out).
 * - Every POST carries this Worker's own Origin; bodies are capped. Question, answers and names are escaped.
 */
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { roomFor } from "./family-room";
import { escape, renderPage } from "./page-shell";
import { skylightNames } from "./texts-people";
import { gameBody } from "./trivia-words";

const BASE = "/app/trivia";
const MAX_BODY = 1024;
/** The refresh when the store fails: slow. */
const IDLE_S = 10;

export const TRIVIA_STYLE =
  `.who-line{display:flex;justify-content:space-between;align-items:center;gap:.5rem;color:var(--soft);font-size:.9rem;margin:.2rem 0 0}.who-line a{color:var(--accent);font-weight:700}` +
  `.qhead{color:var(--soft);font-weight:700;margin:.6rem 0 .2rem}.qtext{font-size:1.35rem;font-weight:700;margin:.2rem 0 .6rem;line-height:1.3}` +
  `.ans{display:flex;flex-direction:column;gap:.6rem;margin:.4rem 0 0}.ans form{margin:0}` +
  `.ans .btn{justify-content:flex-start;gap:.7rem;min-height:4rem;margin:0;font-size:1.1rem;text-align:left}` +
  `.ans .btn b{display:inline-flex;align-items:center;justify-content:center;flex:0 0 2rem;height:2rem;border-radius:50%;background:#fff;color:#20292b}` +
  `.ans .btn{color:#fff}.ans .a0{background:#2f5d8a;border-color:#2f5d8a}.ans .a1{background:#8a4b2f;border-color:#8a4b2f}.ans .a2{background:#2f7a4f;border-color:#2f7a4f}.ans .a3{background:#6a3f8a;border-color:#6a3f8a}` +
  `.locked{font-size:1.2rem;font-weight:700;margin:.8rem 0 .2rem}.result{font-size:1.4rem;font-weight:700;margin:.8rem 0 .2rem}.result.good{color:var(--ok)}.result.bad{color:var(--bad)}` +
  `.scores{list-style:none;margin:.4rem 0 0;padding:0}.scores li{display:flex;justify-content:space-between;gap:.5rem;padding:.55rem 0;border-bottom:1px solid var(--line);font-weight:700}.scores .me{color:var(--accent)}` +
  `.right{font-weight:700;margin:.3rem 0 0}`;

function page(status: number, body: string, refresh?: number, heading = "Trivia"): Response {
  return renderPage(status, { title: "Trivia", heading, section: "trivia", body, style: TRIVIA_STYLE, ...(refresh ? { refresh } : {}) });
}

const MESSAGES: Record<string, string> = {
  person_required: "Only a signed-in person can play.",
  not_configured: "Trivia is not set up yet.",
  store_failed: "Mantel could not reach the game. Try again in a minute.",
  bad_origin: "Request refused. Open this page again and retry.",
  too_large: "That is too much.",
  no_people: "Mantel could not read Skylight's people just now. Try again in a minute.",
  not_a_person: "Pick one of the people from Skylight.",
  no_name: "Pick who you are first.",
  no_game: "That game has ended.",
  not_now: "Too late for that one. Here is the game now.",
  full: "The game is full.",
  bad_input: "That could not be saved. Try again.",
};
const STATUS: Record<string, number> = { person_required: 403, not_configured: 503, store_failed: 503, bad_origin: 403, too_large: 413, no_people: 503, not_a_person: 400 };
const errorBox = (code: string): string => `<p class="error">${escape(MESSAGES[code] ?? MESSAGES.store_failed!)}</p>`;
const hidden = (name: string, value: string): string => `<input type="hidden" name="${name}" value="${escape(value)}">`;
const see = (code?: string): Response => new Response(null, { status: 303, headers: { Location: code ? `${BASE}?m=${code}` : BASE, "Cache-Control": "no-store" } });

function nameForm(names: string[], current: string | null, error?: string): string {
  if (names.length === 0) return errorBox("no_people");
  return (
    `<form method="post" action="${BASE}/name" class="card"><h2>Who are you?</h2>${error ? errorBox(error) : ""}<p class="note">Picked once on this phone, so your score carries your name.</p>` +
    `<fieldset><legend class="field-label">Pick your name</legend><div class="chips">` +
    names.map((n) => `<label class="chip"><input type="radio" name="name" value="${escape(n)}"${n === current ? " checked" : ""} required>${escape(n)}</label>`).join("") +
    `</div></fieldset><button type="submit" class="btn main">Save</button></form>`
  );
}

export async function handleTrivia(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  if (user === null) return page(403, errorBox("person_required"));
  const room = roomFor(env);
  if (!room) return page(503, errorBox("not_configured"));
  const url = new URL(request.url);
  if (request.method === "GET") {
    if (pathname !== BASE) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    let state: Awaited<ReturnType<typeof room.triviaFor>>;
    try {
      state = await room.triviaFor(user);
    } catch {
      return page(503, errorBox("store_failed"), IDLE_S);
    }
    if (!state.me || url.searchParams.get("name") === "1") {
      const names = await skylightNames(env);
      return page(names.length ? 200 : 503, nameForm(names, state.me) + (state.me ? `<a class="btn" href="${BASE}">Back</a>` : ""), undefined, state.me ? "Who are you?" : "Trivia");
    }
    const m = url.searchParams.get("m") ?? "";
    const { body, refresh } = gameBody(state.game, state.me, state.mine);
    return page(200, (MESSAGES[m] ? errorBox(m) : "") + `<p class="who-line"><span>You are ${escape(state.me)}</span><a href="${BASE}?name=1">Not you?</a></p>` + body, refresh);
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET, POST" } });
  if (!sameOrigin(request)) return page(403, errorBox("bad_origin"));
  const text = await readBody(request);
  if (text === null || text.length > MAX_BODY) return page(413, errorBox("too_large"));
  const form = new URLSearchParams(text);
  try {
    switch (pathname) {
      case `${BASE}/name`: {
        const names = await skylightNames(env);
        if (names.length === 0) return page(503, nameForm(names, null));
        const want = (form.get("name") ?? "").trim().toLowerCase();
        const name = names.find((n) => n.toLowerCase() === want);
        if (!name) return page(STATUS.not_a_person!, nameForm(names, null, "not_a_person"));
        const outcome = await room.setName(user, name);
        audit("name", outcome, user);
        return outcome === "ok" ? see() : see("bad_input");
      }
      case `${BASE}/join`: {
        const outcome = await room.triviaJoin(user);
        audit("join", outcome, user);
        return outcome === "ok" || outcome === "already" ? see() : see(outcome);
      }
      case `${BASE}/answer`: {
        const q = Number(form.get("q"));
        const k = Number(form.get("k"));
        const outcome = await room.triviaAnswer(user, Number.isInteger(q) ? q : -1, Number.isInteger(k) ? k : -1);
        audit("answer", outcome, user);
        return outcome === "ok" || outcome === "already" ? see() : see(outcome);
      }
    }
  } catch {
    audit(pathname.slice(BASE.length + 1), "store_failed", user);
    return see("store_failed");
  }
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

function audit(action: string, outcome: string, user: string | null): void {
  console.log(JSON.stringify({ mantel: "trivia-write", action, outcome, user }));
}
