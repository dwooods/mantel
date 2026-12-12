/**
 * Family polls on the phone (David, 2026-12-12: "Family poll ... sound good"; design approved the same day). Anyone
 * signed in adds a question with two to six choices; each person votes once and may change it until the poll closes;
 * the wall shows the results as a note on Calendar. Nothing here writes to Skylight: it only reads Skylight's people,
 * so a vote carries the person's own name and colour.
 *
 * Routes, all behind Cloudflare Access (index.ts), pages only, no script (the CSP allows none):
 *   GET  /app/polls                 the polls (first visit: who are you?)
 *   GET  /app/polls?name=1          change who this phone is
 *   GET  /app/polls/new             the add form
 *   POST /app/polls/name            save who this phone is
 *   POST /app/polls/add             add a poll
 *   POST /app/polls/vote            vote, or change a vote
 *   POST /app/polls/close           close a poll now
 *   POST /app/polls/delete          delete: the question (a delete asks first)
 *   POST /app/polls/delete/commit
 *
 * Rules:
 * - A signed-in person only, never the display's service token (the wall does not vote in v1).
 * - Every POST must carry this Worker's own Origin; bodies are capped. A done POST answers 303 to the list, so a
 *   reload does not vote twice.
 * - The question and choices are family text: cleaned in the room, escaped here.
 * - The main action sits under what it acts on; Back comes last (ux-standards section 12).
 */
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { MAX_CHOICE, MAX_CHOICES, MAX_OPEN, MAX_QUESTION, MIN_CHOICES, roomFor, wallPoll, type Poll, type RoomOutcome, type WallPoll } from "./family-room";
import { localDate, wallTimeToIso } from "./google-events";
import { escape, renderPage } from "./page-shell";
import { skylightNames } from "./texts-people";

const BASE = "/app/polls";
const MAX_BODY = 4096;
/** Polls close at this local hour (design 2026-12-12: "Tonight 9 PM, Tomorrow 9 PM, In 3 days"). */
const CLOSE_TIME = "21:00";
const DAY = 24 * 60 * 60 * 1000;

export const POLLS_STYLE =
  `.who-line{display:flex;justify-content:space-between;align-items:center;gap:.5rem;color:var(--soft);font-size:.9rem;margin:.2rem 0 0}.who-line a{color:var(--accent);font-weight:700}` +
  `.poll h2{margin:.6rem 0 .1rem}.meta{color:var(--soft);font-size:.9rem;margin:0 0 .4rem}` +
  `.res{list-style:none;margin:.4rem 0 0;padding:0}.res li{margin:.55rem 0}.res .line{display:flex;justify-content:space-between;gap:.5rem;font-weight:700}` +
  `.res .track{height:.6rem;border-radius:.3rem;background:var(--line);overflow:hidden;margin:.25rem 0 .15rem}.res .fill{display:block;height:100%;background:var(--accent)}` +
  `.res .won .fill{background:var(--good,#0b8f4a)}.res .names{color:var(--soft);font-size:.85rem}` +
  `.winner{font-weight:700;margin:.5rem 0 0}.pick{display:flex;flex-direction:column;gap:.5rem;margin:.5rem 0 0}.pick .chip{justify-content:flex-start}` +
  `.row2{display:flex;gap:.5rem}.row2 form{flex:1 1 0;margin:0}.row2 .btn{min-height:2.9rem}` +
  `input[type=text]{width:100%;box-sizing:border-box;min-height:3rem;padding:0 .8rem;border:1px solid var(--line);border-radius:.6em;font:inherit;background:var(--card);color:var(--ink)}`;

function page(status: number, body: string, heading = "Polls", title = "Polls"): Response {
  return renderPage(status, { title, heading, section: "polls", body, style: POLLS_STYLE });
}

const MESSAGES: Record<string, string> = {
  person_required: "Only a signed-in person can use polls.",
  not_configured: "Polls are not set up yet.",
  store_failed: "Mantel could not reach the polls. Try again in a minute.",
  bad_origin: "Request refused. Open this page again and retry.",
  too_large: "That is too much text.",
  no_people: "Mantel could not read Skylight's people just now. Try again in a minute.",
  not_a_person: "Pick one of the people from Skylight.",
  no_name: "Pick who you are first.",
  not_found: "That poll is gone. Someone may have deleted it.",
  closed: "That poll has closed.",
  bad_input: "That could not be saved. Open the page again and retry.",
  bad_question: `Type a question, up to ${MAX_QUESTION} letters.`,
  bad_choices: `Give two to six different choices, each up to ${MAX_CHOICE} letters.`,
  bad_close: "Pick when the poll closes.",
  too_many_open: `There are already ${MAX_OPEN} open polls. Close one first.`,
};
const STATUS: Record<string, number> = { person_required: 403, not_configured: 503, store_failed: 503, bad_origin: 403, too_large: 413, no_people: 503, not_a_person: 400, no_name: 409, not_found: 404, closed: 409, bad_input: 400, bad_question: 400, bad_choices: 400, bad_close: 400, too_many_open: 409 };
const DONE: Record<string, string> = { added: "Poll added. It is on the wall now.", voted: "Vote saved.", closed_now: "Poll closed.", deleted: "Poll deleted.", named: "Saved." };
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
export function closeChoices(now: number, tz: string): { key: string; label: string; at: number | null }[] {
  const at = (days: number): number => Date.parse(wallTimeToIso(localDate(now + days * DAY, tz), CLOSE_TIME, tz) ?? "");
  const out: { key: string; label: string; at: number | null }[] = [];
  const tonight = at(0);
  if (Number.isFinite(tonight) && tonight - now >= 30 * 60 * 1000) out.push({ key: "tonight", label: "Tonight 9 PM", at: tonight });
  out.push({ key: "tomorrow", label: "Tomorrow 9 PM", at: at(1) });
  out.push({ key: "3days", label: "In 3 days", at: at(3) });
  out.push({ key: "all", label: "When everyone has voted", at: null });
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

function results(p: WallPoll): string {
  const most = Math.max(1, ...p.choices.map((c) => c.votes));
  return (
    `<ul class="res">` +
    p.choices
      .map((c, i) => {
        const won = p.winners.includes(i);
        const width = Math.round((c.votes / most) * 100);
        return (
          `<li${won ? ` class="won"` : ""}><span class="line"><span>${escape(c.text)}</span><span>${c.votes}</span></span>` +
          `<span class="track"><span class="fill" style="width:${width}%"></span></span>` +
          (c.who.length ? `<span class="names">${escape(c.who.join(", "))}</span>` : "") +
          `</li>`
        );
      })
      .join("") +
    `</ul>`
  );
}

function voteForm(p: WallPoll, mine: number | null): string {
  return (
    `<form method="post" action="${BASE}/vote">${hidden("id", p.id)}<fieldset><legend class="field-label">${mine === null ? "Your vote" : "Change your vote"}</legend><div class="pick">` +
    p.choices.map((c, i) => `<label class="chip"><input type="radio" name="choice" value="${i}"${i === mine ? " checked" : ""} required>${escape(c.text)}</label>`).join("") +
    `</div></fieldset><button type="submit" class="btn main">${mine === null ? "Vote" : "Change Vote"}</button></form>`
  );
}

function pollCard(p: WallPoll, me: string, now: number, tz: string, asked: string[]): string {
  const mineAt = p.choices.findIndex((c) => c.who.includes(me));
  const mine = mineAt < 0 ? null : mineAt;
  const by = `Asked by ${escape(p.by)}`;
  if (!p.open) {
    return (
      `<div class="card poll"><h2>${escape(p.question)}</h2><p class="meta">${by} · Closed</p><p class="winner">${escape(resultText(p))}</p>${results(p)}` +
      `<form method="post" action="${BASE}/delete">${hidden("id", p.id)}<button type="submit" class="btn main danger">Delete</button></form></div>`
    );
  }
  const closes = p.closesAt === null ? "Closes when everyone has voted" : `Closes ${whenText(p.closesAt, now, tz)}`;
  const waiting = asked.filter((n) => !p.choices.some((c) => c.who.includes(n)));
  return (
    `<div class="card poll"><h2>${escape(p.question)}</h2><p class="meta">${by} · ${escape(closes)} · ${p.voted} of ${p.of} voted</p>` +
    (mine === null ? voteForm(p, null) : `${results(p)}${waiting.length ? `<p class="note">Waiting on ${escape(waiting.join(", "))}</p>` : ""}${voteForm(p, mine)}`) +
    `<div class="row2"><form method="post" action="${BASE}/close">${hidden("id", p.id)}<button type="submit" class="btn main">Close Now</button></form>` +
    `<form method="post" action="${BASE}/delete">${hidden("id", p.id)}<button type="submit" class="btn main danger">Delete</button></form></div></div>`
  );
}

function nameForm(names: string[], current: string | null, error?: string): string {
  if (names.length === 0) return errorBox("no_people");
  return (
    `<form method="post" action="${BASE}/name" class="card"><h2>Who are you?</h2>${error ? errorBox(error) : ""}<p class="note">Picked once on this phone, so your votes carry your name.</p>` +
    `<fieldset><legend class="field-label">Pick your name</legend><div class="chips">` +
    names.map((n) => `<label class="chip"><input type="radio" name="name" value="${escape(n)}"${n === current ? " checked" : ""} required>${escape(n)}</label>`).join("") +
    `</div></fieldset><button type="submit" class="btn main">Save</button></form>`
  );
}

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
    return page(names.length ? 200 : 503, nameForm(names, me) + (me ? `<a class="btn" href="${BASE}">Back</a>` : ""), me ? "Who are you?" : "Polls");
  }
  const m = url.searchParams.get("m") ?? "";
  const tz = zoneOf(env);
  const now = Date.now();
  const shown = polls.map(wallPoll);
  const open = shown.filter((p) => p.open);
  const closed = shown.filter((p) => !p.open);
  const asked = (id: string): string[] => polls.find((p) => p.id === id)?.of ?? [];
  const body =
    (DONE[m] ? `<p class="done" role="status">${escape(DONE[m]!)}</p>` : MESSAGES[m] ? errorBox(m) : "") +
    `<p class="who-line"><span>You are ${escape(me)}</span><a href="${BASE}?name=1">Not you?</a></p>` +
    (open.length < MAX_OPEN ? `<a class="btn main" href="${BASE}/new">Add Poll</a>` : `<p class="note">${escape(MESSAGES.too_many_open!)}</p>`) +
    (open.length ? open.map((p) => pollCard(p, me!, now, tz, asked(p.id))).join("") : `<p class="note">No open polls. Add one and it shows on the wall.</p>`) +
    (closed.length ? `<h2>Closed</h2>${closed.map((p) => pollCard(p, me!, now, tz, [])).join("")}` : "");
  return page(200, body);
}

interface Draft {
  question: string;
  choices: string[];
  close: string;
}

function addForm(env: Env, draft: Draft = { question: "", choices: [], close: "tomorrow" }, error?: string): string {
  const choices = closeChoices(Date.now(), zoneOf(env));
  const close = choices.some((c) => c.key === draft.close) ? draft.close : "tomorrow";
  const fields = Array.from({ length: MAX_CHOICES }, (_, i) => {
    const v = draft.choices[i] ?? "";
    return `<label class="field"><span class="field-label">Choice ${i + 1}${i < MIN_CHOICES ? "" : " (optional)"}</span><input type="text" name="choice" value="${escape(v)}" maxlength="${MAX_CHOICE}" autocomplete="off"${i < MIN_CHOICES ? " required" : ""}></label>`;
  }).join("");
  return (
    `<form method="post" action="${BASE}/add" class="card">${error ? errorBox(error) : ""}` +
    `<label class="field"><span class="field-label">Question</span><input type="text" name="question" value="${escape(draft.question)}" maxlength="${MAX_QUESTION}" autocomplete="off" required></label>` +
    fields +
    `<fieldset class="field"><legend class="field-label">Closes</legend><div class="chips">` +
    choices.map((c) => `<label class="chip"><input type="radio" name="close" value="${c.key}"${c.key === close ? " checked" : ""} required>${escape(c.label)}</label>`).join("") +
    `</div></fieldset><button type="submit" class="btn main">Add Poll</button></form><a class="btn" href="${BASE}">Back</a>`
  );
}

const seeList = (code: string): Response => new Response(null, { status: 303, headers: { Location: `${BASE}?m=${code}`, "Cache-Control": "no-store" } });

function audit(action: string, outcome: string, user: string | null): void {
  console.log(JSON.stringify({ mantel: "polls-write", action, outcome, user }));
}

/** A room outcome as the list's message: done codes for "ok", the error code otherwise. */
function outcomeTo(outcome: RoomOutcome, done: string): Response {
  return seeList(outcome === "ok" ? done : outcome);
}

export async function handlePolls(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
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
        const want = (form.get("name") ?? "").trim().toLowerCase();
        const name = names.find((n) => n.toLowerCase() === want);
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
        if (close.at === null && of.length === 0) return page(503, addForm(env, draft, "no_people"), "Add Poll", "Add poll");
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
        const choice = Number(form.get("choice") ?? "x");
        const outcome = await room.vote(sub, id, choice);
        audit("vote", outcome, user);
        return outcomeTo(outcome, "voted");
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
            `<p>It goes from every phone and from the wall. This can't be undone.</p>` +
            `<form method="post" action="${BASE}/delete/commit">${hidden("id", poll.id)}<button type="submit" class="btn main danger">Delete</button></form>` +
            `<a class="btn" href="${BASE}">Keep It</a>`,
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
