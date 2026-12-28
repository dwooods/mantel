/**
 * Family polls on the phone (David, 2026-12-12: "Family poll ... sound good"; design approved the same day). Anyone
 * signed in adds a question with two to six choices and votes, here or on the wall (David, 2026-12-23, "Vote on phones
 * and wall"; before that the wall only). A phone votes as the person it picked, never as anyone else; the wall asks for
 * a name. One vote per person wherever it is cast, a later one replaces it, and the poll closes once everyone on the
 * calendar has voted (David, 2026-12-13). The wall shows the results as a note on Calendar. Nothing here writes to Skylight: it only reads Skylight's people,
 * so a vote carries the person's own name and colour.
 *
 * Routes, all behind Cloudflare Access (index.ts), pages only, no script (the CSP allows none):
 *   GET  /app/polls                 the polls (first visit: who are you?)
 *   GET  /app/polls?name=1          change who this phone is
 *   GET  /app/polls/new             the add form
 *   POST /app/polls/name            save who this phone is
 *   POST /app/polls/add             add a poll
 *   POST /app/polls/vote            this phone's person votes: the poll and the choice's place in it
 *   POST /app/polls/close           close a poll now
 *   POST /app/polls/delete          delete: the question (a delete asks first)
 *   POST /app/polls/delete/commit
 *
 * Rules:
 * - A signed-in person only, never the display's service token. The wall votes through POST /app/room/vote.
 * - Every POST must carry this Worker's own Origin; bodies are capped. A done POST answers 303 to the list, so a
 *   reload does not vote twice.
 * - The question and choices are family text: cleaned in the room, escaped here.
 * - The main action sits under what it acts on; Back comes last (ux-standards section 12).
 */
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { MAX_CHOICE, MAX_CHOICES, MAX_OPEN, MAX_QUESTION, MIN_CHOICES, roomFor, wallPoll, type Poll, type RoomOutcome, type WallPoll } from "./family-room";
import { localDate, wallTimeToIso } from "./google-events";
import { backTo, cancelTo, escape, renderPage } from "./page-shell";
import { tellPhones } from "./push-box";
import { voteWords } from "./push-words";
import { skylightNames } from "./texts-people";
import { pickedName, whoForm, whoLine, WHO_STYLE } from "./who";

const BASE = "/app/polls";
const MAX_BODY = 4096;
/** Polls close at this local hour (design 2026-12-12: "Tonight 9 PM, Tomorrow 9 PM, In 3 days"). */
const CLOSE_TIME = "21:00";
const DAY = 24 * 60 * 60 * 1000;

/** The add form's own look, for Ask Mantel's page too. */
export const POLL_FORM_STYLE = `.more-choices{margin:.4rem 0 0}.more-choices summary{display:flex;align-items:center;min-height:var(--tap);color:var(--accent);font-weight:700;cursor:pointer;list-style:none}.more-choices summary::-webkit-details-marker{display:none}.more-choices summary::after{content:"\\203A";margin-left:.4rem;font-size:1.3rem;line-height:1}.more-choices[open] summary::after{transform:rotate(90deg)}`;
export const POLLS_STYLE =
  WHO_STYLE +
  POLL_FORM_STYLE +
  `.poll h2{margin:.6rem 0 .1rem}.poll .done{margin:.2rem 0;font-size:var(--t-body);color:var(--ok)}.meta{color:var(--soft);font-size:.9rem;margin:0 0 .4rem}` +
  `.res{list-style:none;margin:.4rem 0 0;padding:0}.res li{margin:.55rem 0}.res .line{display:flex;justify-content:space-between;gap:.5rem;font-weight:700}` +
  `.res .track{display:block;height:.6rem;border-radius:.3rem;background:var(--line);overflow:hidden;margin:.25rem 0 .15rem}.res .fill{display:block;height:100%;background:var(--fill)}` +
  `.res .can{display:flex;flex-wrap:wrap;gap:0 var(--s3);align-items:center}.res .can>:first-child{flex:1 1 9rem;min-width:0}.res form{margin:0}.res .can .btn{margin:0;width:auto;min-width:5.5rem;min-height:var(--tap)}.res .mine{min-width:5.5rem;text-align:center;font-weight:700;color:var(--ok)}` +
  `.res .won .fill{background:var(--ok)}.res .names{color:var(--soft);font-size:.85rem}` +
  `.winner{font-weight:700;margin:.5rem 0 0}.pick{display:flex;flex-direction:column;gap:.5rem;margin:.5rem 0 0}.pick .chip{justify-content:flex-start}` +
  `.row2{display:flex;flex-wrap:wrap;gap:.5rem}.row2 form{flex:1 1 7rem;min-width:0;margin:0}.row2 .btn{min-height:2.9rem}`;

function page(status: number, body: string, heading = "Polls", title = "Polls", add?: { href: string; label: string }): Response {
  return renderPage(status, { title, heading, section: "polls", body, style: POLLS_STYLE, ...(add ? { add } : {}) });
}

const MESSAGES: Record<string, string> = {
  person_required: "Only a signed-in person can use polls.",
  not_configured: "Polls are not set up yet.",
  store_failed: "Couldn't reach the polls. Try again in a minute.",
  bad_origin: "Request refused. Open this page again and retry.",
  too_large: "That is too much text.",
  no_people: "Couldn't read who is on the calendar just now. Try again in a minute.",
  not_a_person: "Pick one of the people on the calendar.",
  no_name: "Pick who you are first.",
  not_asked: "This poll was asked before you were on the calendar, so you can't vote in it.",
  not_found: "That poll is gone. Someone may have deleted it.",
  closed: "That poll has closed.",
  bad_input: "That could not be saved. Open the page again and retry.",
  bad_question: `Type a question, up to ${MAX_QUESTION} letters.`,
  bad_choices: `Give two to six different choices, each up to ${MAX_CHOICE} letters.`,
  bad_close: "Pick when the poll closes.",
  too_many_open: `There are already ${MAX_OPEN} open polls. Close one first.`,
};
const STATUS: Record<string, number> = { person_required: 403, not_configured: 503, store_failed: 503, bad_origin: 403, too_large: 413, no_people: 503, not_a_person: 400, no_name: 409, not_asked: 409, not_found: 404, closed: 409, bad_input: 400, bad_question: 400, bad_choices: 400, bad_close: 400, too_many_open: 409 };
const DONE: Record<string, string> = { added: "Poll added. It shows within a minute.", voted: "Vote saved.", closed_now: "Poll closed.", deleted: "Poll deleted.", named: "Saved." };
const errorBox = (code: string): string => `<p class="error">${escape(MESSAGES[code] ?? MESSAGES.store_failed!)}</p>`;

type Room = NonNullable<ReturnType<typeof roomFor>>;

function zoneOf(env: Env): string {
  const tz = env.SKYLIGHT_TIMEZONE ?? "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/** The close choices offered now. "Tonight" goes once 9 PM is under half an hour away. */
export function closeChoices(now: number, tz: string): { key: string; label: string; at: number }[] {
  const at = (days: number): number => Date.parse(wallTimeToIso(localDate(now + days * DAY, tz), CLOSE_TIME, tz) ?? "");
  const out: { key: string; label: string; at: number }[] = [];
  const tonight = at(0);
  if (Number.isFinite(tonight) && tonight - now >= 30 * 60 * 1000) out.push({ key: "tonight", label: "Tonight 9 PM", at: tonight });
  out.push({ key: "tomorrow", label: "Tomorrow 9 PM", at: at(1) });
  out.push({ key: "3days", label: "In 3 days", at: at(3) });
  return out;
}

/** "Tonight at 9 PM", "Tomorrow at 9 PM", "Tue at 9 PM". */
export function whenText(ms: number, now: number, tz: string): string {
  const day = localDate(ms, tz);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(ms)).replace(":00", "");
  if (day === localDate(now, tz)) return `tonight at ${time}`;
  if (day === localDate(now + DAY, tz)) return `tomorrow at ${time}`;
  return `${new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(new Date(ms))} at ${time}`;
}

/** "Winner: Tacos", "Tie: Tacos and Pizza", "No votes". */
export function resultText(p: WallPoll): string {
  if (p.winners.length === 0) return "No votes";
  const names = p.winners.map((i) => p.choices[i]!.text);
  if (names.length === 1) return `Winner: ${names[0]}`;
  return `Tie: ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

const hidden = (name: string, value: string): string => `<input type="hidden" name="${name}" value="${escape(value)}">`;

/** Each choice with its bar and who picked it. With `me`, one of the people asked, each has Vote, or says it is theirs. */
function results(p: WallPoll, me: string | null = null): string {
  const most = Math.max(1, ...p.choices.map((c) => c.votes));
  return (
    `<ul class="res">` +
    p.choices
      .map((c, i) => {
        const won = p.winners.includes(i);
        const width = Math.round((c.votes / most) * 100);
        const mine = me !== null && c.who.includes(me);
        const action = me === null ? "" : mine ? `<span class="mine">✓ Your vote</span>` : `<form method="post" action="${BASE}/vote">${hidden("id", p.id)}${hidden("choice", String(i))}<button type="submit" class="btn" aria-label="Vote for ${escape(c.text)}">Vote</button></form>`;
        const cls = [won ? "won" : "", me === null ? "" : "can"].filter(Boolean).join(" ");
        return (
          `<li${cls ? ` class="${cls}"` : ""}>${me === null ? "" : "<div>"}<span class="line"><span>${escape(c.text)}</span><span>${c.votes}</span></span>` +
          `<span class="track"><span class="fill" style="width:${width}%"></span></span>` +
          (c.who.length ? `<span class="names">${escape(c.who.join(", "))}</span>` : "") +
          (me === null ? "" : `</div>${action}`) +
          `</li>`
        );
      })
      .join("") +
    `</ul>`
  );
}

function pollCard(p: WallPoll, now: number, tz: string, me: string, said = ""): string {
  const by = `Asked by ${escape(p.by)}`;
  const count = `${p.voted} of ${p.max} votes`;
  if (!p.open) {
    return (
      `<div class="card poll" id="p-${escape(p.id)}"><h2>${escape(p.question)}</h2>${said}<p class="meta">${by} · Closed · ${count}</p><p class="winner">${escape(resultText(p))}</p>${results(p)}` +
      `<form method="post" action="${BASE}/delete">${hidden("id", p.id)}<button type="submit" class="btn danger">Delete</button></form></div>`
    );
  }
  const asked = p.names.includes(me);
  const closes = p.closesAt === null ? "" : ` · Closes ${escape(whenText(p.closesAt, now, tz))}`;
  return (
    `<div class="card poll" id="p-${escape(p.id)}"><h2>${escape(p.question)}</h2>${said}<p class="meta">${by}${closes} · ${count}</p>` +
    results(p, asked ? me : null) +
    `<p class="note">${asked ? "You can change your vote until it closes." : escape(MESSAGES.not_asked!)} It closes once all ${p.max} have voted.</p>` +
    `<div class="row2"><form method="post" action="${BASE}/close">${hidden("id", p.id)}<button type="submit" class="btn">Close Now</button></form>` +
    `<form method="post" action="${BASE}/delete">${hidden("id", p.id)}<button type="submit" class="btn danger">Delete</button></form></div></div>`
  );
}

const nameForm = (names: string[], current: string | null, error?: string): string =>
  whoForm(BASE, names, current, "Picked once on this phone, so your polls carry your name.", error ? errorBox(error) : "");

function ready(env: Env, user: string | null): { room: Room } | { code: string } {
  if (user === null) return { code: "person_required" };
  const room = roomFor(env);
  return room ? { room } : { code: "not_configured" };
}

async function listPage(env: Env, user: string, room: Room, url: URL): Promise<Response> {
  let me: string | null;
  let polls: Poll[];
  try {
    [me, polls] = await Promise.all([room.whoIs(user), room.polls()]);
  } catch {
    return page(503, errorBox("store_failed"));
  }
  const names = await skylightNames(env);
  if (!me || url.searchParams.get("name") === "1") {
    return page(names.length ? 200 : 503, nameForm(names, me) + (me ? backTo(BASE, "Polls") : ""), me ? "Who are you?" : "Polls");
  }
  const m = url.searchParams.get("m") ?? "";
  const tz = zoneOf(env);
  const now = Date.now();
  const shown = polls.map(wallPoll);
  const open = shown.filter((p) => p.open);
  const closed = shown.filter((p) => !p.open);
  // What a vote did is said on its own poll, where the page comes back to.
  const at = url.searchParams.get("d") ?? "";
  const said = DONE[m] ? `<p class="done" role="status">${escape(DONE[m]!)}</p>` : MESSAGES[m] ? errorBox(m) : "";
  const here = shown.some((p) => p.id === at);
  const card = (p: WallPoll): string => pollCard(p, now, tz, me!, p.id === at ? said : "");
  const body =
    (here ? "" : said) +
    whoLine(me, BASE) +
    (open.length < MAX_OPEN ? "" : `<p class="note">${escape(MESSAGES.too_many_open!)}</p>`) +
    (open.length ? open.map(card).join("") : `<p class="note">No open polls. Add one and everyone can vote.</p>`) +
    (closed.length ? `<h2>Closed</h2>${closed.map(card).join("")}` : "");
  return page(200, body, "Polls", "Polls", open.length < MAX_OPEN ? { href: `${BASE}/new`, label: "Add Poll" } : undefined);
}

interface Draft {
  question: string;
  choices: string[];
  close: string;
}

const addForm = (env: Env, draft: Draft = { question: "", choices: [], close: "tomorrow" }, error?: string): string => `${pollForm(env, draft, error)}${cancelTo(BASE)}`;
/** The add form with what someone asked Ask Mantel for in it (ask-page.ts), under its answer. Add Poll adds it, as here. */
export const askedPoll = (env: Env, draft: Draft): string => `<h2>New poll</h2>${pollForm(env, draft)}`;

function pollForm(env: Env, draft: Draft, error?: string): string {
  const choices = closeChoices(Date.now(), zoneOf(env));
  const close = choices.some((c) => c.key === draft.close) ? draft.close : "tomorrow";
  const fields = Array.from({ length: MAX_CHOICES }, (_, i) => {
    const v = draft.choices[i] ?? "";
    return `<label class="field"><span class="field-label">Choice ${i + 1}${i < MIN_CHOICES ? "" : " (optional)"}</span><input type="text" name="choice" value="${escape(v)}" maxlength="${MAX_CHOICE}" autocomplete="off"${i < MIN_CHOICES ? " required" : ""}></label>`;
  });
  const extra = draft.choices.slice(MIN_CHOICES).some((c) => c.trim() !== "");
  return (
    `<form method="post" action="${BASE}/add" class="card">${error ? errorBox(error) : ""}` +
    `<label class="field"><span class="field-label">Question</span><input type="text" name="question" value="${escape(draft.question)}" maxlength="${MAX_QUESTION}" autocomplete="off" required></label>` +
    fields.slice(0, MIN_CHOICES).join("") +
    `<details class="more-choices"${extra ? " open" : ""}><summary>More choices</summary>${fields.slice(MIN_CHOICES).join("")}</details>` +
    `<fieldset class="field"><legend class="field-label">Closes</legend><div class="chips">` +
    choices.map((c) => `<label class="chip"><input type="radio" name="close" value="${c.key}"${c.key === close ? " checked" : ""} required>${escape(c.label)}</label>`).join("") +
    `</div></fieldset><button type="submit" class="btn main">Add Poll</button></form>`
  );
}

const seeList = (code: string, id = ""): Response => new Response(null, { status: 303, headers: { Location: `${BASE}?m=${code}${id ? `&d=${id}#p-${id}` : ""}`, "Cache-Control": "no-store" } });

function audit(action: string, outcome: string, user: string | null): void {
  console.log(JSON.stringify({ mantel: "polls-write", action, outcome, user }));
}

/** A room outcome as the list's message: done codes for "ok", the error code otherwise. */
function outcomeTo(outcome: RoomOutcome, done: string): Response {
  return seeList(outcome === "ok" ? done : outcome);
}

export async function handlePolls(request: Request, env: Env, pathname: string, user: string | null, ctx: Pick<ExecutionContext, "waitUntil">): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET") {
    if (pathname !== BASE && pathname !== `${BASE}/new`) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    const r = ready(env, user);
    if ("code" in r) return page(STATUS[r.code] ?? 503, errorBox(r.code));
    if (pathname === BASE) return listPage(env, user!, r.room, url);
    let me: string | null;
    try {
      me = await r.room.whoIs(user!);
    } catch {
      return page(503, errorBox("store_failed"));
    }
    if (!me) return new Response(null, { status: 303, headers: { Location: BASE, "Cache-Control": "no-store" } });
    return page(200, addForm(env), "Add Poll", "Add poll");
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET, POST" } });
  if (!sameOrigin(request)) return page(403, errorBox("bad_origin"));
  const text = await readBody(request);
  if (text === null || text.length > MAX_BODY) return page(413, errorBox("too_large"));
  const form = new URLSearchParams(text);
  const r = ready(env, user);
  if ("code" in r) return page(STATUS[r.code] ?? 503, errorBox(r.code));
  const room = r.room;
  const sub = user!;
  const id = form.get("id") ?? "";
  try {
    switch (pathname) {
      case `${BASE}/name`: {
        const names = await skylightNames(env);
        if (names.length === 0) return page(503, nameForm(names, null));
        const name = pickedName(form, names);
        if (!name) return page(400, nameForm(names, null, "not_a_person"));
        const outcome = await room.setName(sub, name);
        audit("name", outcome, user);
        return outcomeTo(outcome, "named");
      }
      case `${BASE}/add`: {
        const draft: Draft = { question: form.get("question") ?? "", choices: form.getAll("choice").slice(0, MAX_CHOICES), close: form.get("close") ?? "" };
        const close = closeChoices(Date.now(), zoneOf(env)).find((c) => c.key === draft.close);
        if (!close) return page(400, addForm(env, draft, "bad_close"), "Add Poll", "Add poll");
        const of = await skylightNames(env);
        if (of.length === 0) return page(503, addForm(env, draft, "no_people"), "Add Poll", "Add poll");
        const { outcome } = await room.addPoll(sub, { question: draft.question, choices: draft.choices, closesAt: close.at, of });
        audit("add", outcome, user);
        if (outcome === "bad_input") {
          const q = draft.question.trim();
          const code = q === "" || Array.from(q).length > MAX_QUESTION ? "bad_question" : "bad_choices";
          return page(400, addForm(env, draft, code), "Add Poll", "Add poll");
        }
        if (outcome === "too_many_open") return page(409, addForm(env, draft, outcome), "Add Poll", "Add poll");
        return outcomeTo(outcome, "added");
      }
      case `${BASE}/vote`: {
        const picked = form.get("choice") ?? "";
        if (!/^[0-9]$/.test(picked)) return seeList("bad_input");
        const choice = Number(picked);
        const { outcome, poll, was, name } = await room.phoneVote(sub, id, choice);
        audit("vote", outcome, user);
        if (outcome === "ok" && poll && name && was !== choice) ctx.waitUntil(tellPhones(env, "vote", voteWords(wallPoll(poll), name, choice, was != null), name));
        return seeList(outcome === "ok" ? "voted" : outcome, poll?.id);
      }
      case `${BASE}/close`: {
        const outcome = await room.closePoll(sub, id);
        audit("close", outcome, user);
        return outcomeTo(outcome, "closed_now");
      }
      case `${BASE}/delete`: {
        const poll = (await room.polls()).find((p) => p.id === id);
        if (!poll) return seeList("not_found");
        return page(
          200,
          `<div class="card"><h2>${escape(poll.question)}</h2><p class="meta">Asked by ${escape(poll.by)} · ${Object.keys(poll.votes).length} voted</p></div>` +
            `<p>It goes from every phone and from Mantel. This can't be undone.</p>` +
            `<form method="post" action="${BASE}/delete/commit">${hidden("id", poll.id)}<button type="submit" class="btn main danger">Delete</button></form>` +
            cancelTo(BASE),
          "Delete this poll?",
          "Delete poll",
        );
      }
      case `${BASE}/delete/commit`: {
        const outcome = await room.deletePoll(sub, id);
        audit("delete", outcome, user);
        return outcomeTo(outcome, "deleted");
      }
    }
  } catch {
    audit(pathname.slice(BASE.length + 1), "store_failed", user);
    return seeList("store_failed");
  }
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}
