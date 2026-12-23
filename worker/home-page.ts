/**
 * Home: /app/ (David's brief, 2026-12-22, which reopened his 2026-12-05 "drop it"). It answers what matters now: what
 * is next, the rest of today, tonight's dinner, what is coming up, and what the family is up to.
 *
 * Rules:
 * - A summary, never a second copy of a section: each part opens the page that owns it, and a part with nothing to say
 *   is left out. Only today and dinner always show, because an empty one is something to act on.
 * - Everything is read at once and each part may fail or run late alone (PART_MS). A part that could not be read is
 *   named in words; it is never shown as empty.
 * - Events open the Calendar's own page for the event, with the same id, date and version, and the same rules.
 * - Reads only. Family-typed text is escaped.
 */
import type { EventDto, MealSittingDto } from "@davidwoods/skylight-mcp";
import { byDate, daysBetween, leftText, LOOK_EMOJI, type Countdown } from "./countdowns";
import type { Env } from "./env";
import { localDate, todayIn } from "./events";
import { EVENT_STYLE, faces, span, wash } from "./event-row";
import { roomFor, wallPoll, type WallPoll } from "./family-room";
import { addDays, toLocalIso } from "./google-events";
import { dayWords, greeting, untilText } from "./home-words";
import { escape, icon, renderPage } from "./page-shell";
import { sessionFor } from "./session";
import { attentionStrip } from "./setup-status";
import { textsFor, type Note } from "./texts";

/** How long any one part may take before the page goes on without it. */
const PART_MS = 6000;
/** The connection checks call Nest and Smart Life: they never hold Home up for long. */
const CHECK_MS = 2500;
const AHEAD_DAYS = 7;
const MAX_AHEAD = 4;
const MAX_NOTES = 2;
const MAX_COUNTDOWNS = 2;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const VERSION = /^[A-Za-z0-9_+/=:.-]{1,128}$/;

export const NOTE_STYLE = `.wnote{background:var(--flame-wash);border-radius:.25rem var(--r-m) var(--r-m);padding:.7rem 1rem;margin:.5rem 0}.wnote p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.wnote small{display:block;margin-top:.15rem;color:var(--ink);font-size:var(--t-small)}`;

const STYLE =
  EVENT_STYLE +
  NOTE_STYLE +
  `.next{display:block;width:100%;background:var(--deep);color:var(--on-deep);border:0;border-radius:var(--r-l);padding:1.1rem 1.2rem 1.2rem;margin:0;font:inherit;text-align:left}button.next{cursor:pointer}` +
  `.next small{display:block;color:var(--flame);font-weight:700;font-size:var(--t-body)}.next b{display:block;font-size:var(--t-title);line-height:1.15;margin:.2rem 0 .35rem;overflow-wrap:anywhere}.next span.at{display:block;color:var(--on-deep-soft);overflow-wrap:anywhere}` +
  `.next .foot{display:flex;align-items:flex-end;justify-content:space-between;gap:.75rem}` +
  `.earlier summary{display:flex;align-items:center;min-height:var(--tap);color:var(--accent);font-weight:700;cursor:pointer;list-style:none}.earlier summary::-webkit-details-marker{display:none}.earlier summary::after{content:"\\203A";margin-left:.4rem;font-size:1.3rem;line-height:1}.earlier[open] summary::after{transform:rotate(90deg)}` +
  `.when{color:var(--soft);font-weight:700;font-size:var(--t-small);margin:.8rem 0 0}`;

type Got<T> = { ok: true; value: T } | { ok: false };
/** One part's read: its value, or a plain "no" when it fails or takes too long. */
async function part<T>(work: () => Promise<T>, ms = PART_MS): Promise<Got<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_r, no) => (timer = setTimeout(() => no(new Error("late")), ms)));
    return { ok: true, value: await Promise.race([work(), late]) };
  } catch {
    return { ok: false };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
const read = async <T>(r: Promise<{ ok: true; data: T } | { ok: false; error: unknown }>): Promise<T> => {
  const v = await r;
  if (!v.ok) throw new Error("read failed");
  return v.data;
};

/** The days an event covers in the household's zone, both included. An all-day event's end is the day after its last. */
function covers(e: EventDto, tz: string): { from: string; to: string } | null {
  const from = e.allDay ? (e.start ?? "").slice(0, 10) : localDate(e.start, tz);
  if (!from) return null;
  const end = e.allDay ? (e.end ?? "").slice(0, 10) : localDate(e.end, tz);
  const to = !end || end < from ? from : e.allDay && end > from ? addDays(end, -1) : end;
  return { from, to };
}

const canOpen = (e: EventDto): boolean => e.editable && (e.source === "skylight" || e.source === "google") && ID.test(e.id) && VERSION.test(e.version);
const hidden = (n: string, v: string): string => `<input type="hidden" name="${n}" value="${escape(v)}">`;

/** An event as a button that opens it, or a plain block when Mantel can't change it. */
function opens(e: EventDto, day: string, cls: string, attrs: string, inner: string): string {
  return canOpen(e)
    ? `<form method="post" action="/app/calendar/event" class="ev-form">${hidden("id", e.id)}${hidden("date", day)}${hidden("version", e.version)}<button type="submit" class="${cls}"${attrs}>${inner}</button></form>`
    : `<div class="${cls} fixed"${attrs}>${inner}</div>`;
}

function eventRow(e: EventDto, day: string, colours: Map<string, string>, past = false): string {
  const line = [span(e), e.location ?? ""].filter(Boolean).join(", ");
  const w = past ? "" : wash(e, colours);
  return opens(e, day, `ev${w ? " own" : ""}${past ? " past" : ""}`, w, `<span class="ev-text"><b>${escape(e.title)}</b><small>${escape(line)}${past ? ". Ended" : ""}</small></span>${faces(e, colours)}`);
}

function nextCard(e: EventDto, day: string, minutes: number, colours: Map<string, string>): string {
  const place = e.location ? `<span class="at">${escape(e.location)}</span>` : "";
  return opens(e, day, "next", "", `<small>${untilText(minutes)}</small><b>${escape(e.title)}</b><span class="foot"><span><span class="at">${escape(span(e))}</span>${place}</span>${faces(e, colours)}</span>`);
}

function dinnerRow(meals: Got<MealSittingDto[]>, today: string): string {
  if (!meals.ok) return `<p class="error">Dinner couldn't be read just now.</p>`;
  const tonight = meals.value.filter((m) => m.dates.includes(today) && (m.category ?? "").toLowerCase() === "dinner");
  if (!tonight.length) return `<a class="ev plan" href="/app/meal-plan/add?date=${today}&amp;kind=Dinner"><span class="none">Nothing planned</span><b>Plan</b></a>`;
  return tonight
    .map((m) => {
      const inner = `${icon("meals")}<span class="ev-text"><b>${escape(m.title || "Untitled")}</b>${m.profiles.length ? `<small>For ${escape(m.profiles.join(", "))}</small>` : ""}</span>`;
      return ID.test(m.id) && VERSION.test(m.version)
        ? `<form method="post" action="/app/meal-plan/meal" class="ev-form">${hidden("id", m.id)}${hidden("date", today)}${hidden("version", m.version)}<button type="submit" class="ev meal">${inner}</button></form>`
        : `<div class="ev meal fixed">${inner}</div>`;
    })
    .join("");
}

/** A note as the wall shows it: the words, who sent it and when. */
export function noteCard(n: Note, now: number, tz: string): string {
  const time = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(n.at));
  const day = localDate(new Date(n.at).toISOString(), tz) === localDate(new Date(now).toISOString(), tz) ? "" : "Yesterday, ";
  return `<div class="wnote"><p>${escape(n.text)}</p><small>${escape(n.from)}, ${day}${time}</small></div>`;
}

/** A countdown as a row: its picture, its name and how long is left. */
export function countdownRow(c: Countdown, today: string): string {
  const left = leftText(daysBetween(today, c.date) ?? -1, c.unit);
  return `<li><a class="item" href="/app/countdowns"><span class="item-text"><span class="item-name">${LOOK_EMOJI[c.look]} ${escape(c.name)}</span><span class="item-meta">${escape([left, dayWords(c.date)].filter(Boolean).join(", "))}</span></span></a></li>`;
}

export function pollRow(p: WallPoll): string {
  const top = p.winners.length && p.voted ? `, ${p.winners.map((i) => p.choices[i]!.text).join(" and ")} ahead` : "";
  return `<li><a class="item" href="/app/polls">${icon("polls")}<span class="item-text"><span class="item-name">${escape(p.question)}</span><span class="item-meta">${p.voted} of ${p.max} voted${escape(top)}</span></span></a></li>`;
}

export async function handleHomePage(request: Request, env: Env, user: string | null): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  if (!user) return renderPage(403, { title: "", heading: "Mantel", section: "home", body: `<p class="error">Sign in on your own phone to use Mantel.</p>` });
  const tz = env.SKYLIGHT_TIMEZONE ?? "";
  const today = todayIn(tz);
  const session = sessionFor(env);
  if (!today || !session) return renderPage(200, { title: "", heading: "Mantel", section: "home", body: `<p>Mantel isn't set up yet.</p><a class="btn main" href="/app/setup">Open Manage</a>` });

  const now = Date.now();
  const nowLocal = toLocalIso(now, tz).slice(0, 16);
  const room = roomFor(env);
  const texts = textsFor(env);
  const [events, profiles, meals, me, countdowns, polls, trivia, notes, strip] = await Promise.all([
    part(() => read<EventDto[]>(session.events({ from: today, to: addDays(today, AHEAD_DAYS) }))),
    part(() => read<{ id: string; color: string | null }[]>(session.profiles())),
    part(() => read<MealSittingDto[]>(session.mealSittings({ from: today, to: today }))),
    // Not set up is not a failure: those parts answer null and are left out.
    part(async () => (await room?.whoIs(user)) ?? null),
    part(async () => ((await room?.countdowns(today)) as Countdown[] | undefined) ?? null),
    part(async () => (await room?.polls()) ?? null),
    part(async () => (await room?.trivia()) ?? null),
    part(async () => ((await texts?.list()) as Note[] | undefined) ?? null),
    part(() => attentionStrip(env), CHECK_MS),
  ]);

  // Colours are a nicety: if the people can't be read, the rows are plain and the initials grey.
  const colours = new Map<string, string>();
  if (profiles.ok) for (const p of profiles.value) if (typeof p.color === "string") colours.set(p.id, p.color);

  let day = "";
  let ahead = "";
  if (!events.ok) {
    day = `<p class="error">The calendar couldn't be read just now.</p><a class="btn" href="/app/">Try Again</a>`;
  } else {
    const rows = events.value.flatMap((e) => {
      const c = covers(e, tz);
      if (!c) return [];
      const start = e.allDay ? null : e.start && toLocalIso(Date.parse(e.start), tz).slice(0, 16);
      const end = e.allDay ? null : e.end ? toLocalIso(Date.parse(e.end), tz).slice(0, 16) : start;
      return [{ e, ...c, start, end }];
    });
    const now_ = rows.filter((r) => r.from <= today && r.to >= today);
    const over = now_.filter((r) => r.end !== null && r.end <= nowLocal);
    const left = now_.filter((r) => !over.includes(r));
    // What is next: the first timed event still to start, else one that is under way.
    const next = left.find((r) => r.start !== null && r.start > nowLocal) ?? left.find((r) => r.start !== null);
    const rest = left.filter((r) => r !== next);
    const minutes = next?.e.start ? Math.ceil((Date.parse(next.e.start) - now) / 60_000) : 0;
    day =
      (next ? nextCard(next.e, next.from, minutes, colours) : "") +
      (rest.length ? `<h2>${next ? "Also today" : "Today"}</h2>${rest.map((r) => eventRow(r.e, r.from, colours)).join("")}` : "") +
      (left.length ? "" : `<h2>Today</h2><a class="ev plan" href="/app/add?date=${today}"><span class="none">${over.length ? "Nothing else today" : "Nothing planned today"}</span><b>Add</b></a>`) +
      (over.length ? `<details class="earlier"><summary>Earlier today, ${over.length}</summary>${over.map((r) => eventRow(r.e, r.from, colours, true)).join("")}</details>` : "");
    let last = "";
    ahead = rows
      .filter((r) => r.from > today)
      .slice(0, MAX_AHEAD)
      .map((r) => {
        const label = r.from === last ? "" : `<p class="when">${r.from === addDays(today, 1) ? "Tomorrow" : escape(dayWords(r.from))}</p>`;
        last = r.from;
        return label + eventRow(r.e, r.from, colours);
      })
      .join("");
  }

  const soon = countdowns.ok && countdowns.value ? [...countdowns.value].sort(byDate).slice(0, MAX_COUNTDOWNS).map((c) => countdownRow(c, today)).join("") : "";
  const open = polls.ok && polls.value ? polls.value.map(wallPoll).filter((p) => p.open).map(pollRow).join("") : "";
  const game = trivia.ok && trivia.value?.game && trivia.value.game.phase !== "done";
  const joinable = game ? `<li><a class="item" href="/app/trivia">${icon("trivia")}<span class="item-text"><span class="item-name">Trivia is on</span><span class="item-meta">Answer from this phone</span></span></a></li>` : "";
  const fresh = notes.ok && notes.value ? notes.value.slice(0, MAX_NOTES) : [];
  const missing = [[countdowns, "countdowns"], [polls, "polls"], [trivia, "trivia"], [notes, "notes"]].filter(([g]) => !(g as Got<unknown>).ok).map(([, n]) => n as string);

  const body =
    (strip.ok ? strip.value : "") +
    // A running game is the one thing that can't wait: it goes first.
    (joinable ? `<ul class="list">${joinable}</ul>` : "") +
    day +
    `<h2>Dinner</h2>${dinnerRow(meals, today)}` +
    (fresh.length ? `<h2>Notes</h2>${fresh.map((n) => noteCard(n, now, tz)).join("")}` : "") +
    (open ? `<h2>Open polls</h2><ul class="list">${open}</ul>` : "") +
    (ahead || soon ? `<h2>Coming up</h2>${ahead}${soon ? `<ul class="list">${soon}</ul>` : ""}` : "") +
    (missing.length ? `<p class="note">Couldn't read ${escape(missing.join(", "))} just now.</p>` : "");
  const hello = greeting(Number(nowLocal.slice(11, 13)));
  return renderPage(200, {
    title: "",
    heading: me.ok && me.value ? `${hello}, ${me.value}` : hello,
    sub: new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(`${today}T12:00:00Z`)),
    section: "home",
    body,
    style: STYLE,
    add: { href: "/app/add", label: "Add Event" },
  });
}
