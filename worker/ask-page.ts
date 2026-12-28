/**
 * Ask Mantel's pages (ask.ts has what is sent and how it is answered). A field at the top of Home opens /app/ask; it is
 * not a tab. Shown only to people chosen on its settings page, adults first (David's card, 2026-12-23), and only when
 * the household's Claude key is set: the phone lists nothing it can't do.
 *
 *   GET  /app/ask           the field and example questions; the first time, what is sent and who answers
 *   GET  /app/ask/about     the same words again, any time
 *   POST /app/ask/start     "I have read it"
 *   POST /app/ask           a question; the answer is this page and is kept nowhere
 *   GET  /app/ask/people    who can use it, one switch each that saves by itself, and this month's cost
 *   POST /app/ask/people
 *
 * Rules:
 * - A signed-in person only, by Access user id: a name picked on a phone can be changed by anyone, so it opens nothing.
 * - Every POST carries this Worker's own Origin and is capped. The question travels in a POST body, never an address.
 * - The question, the answer and the calendar's words are all escaped. A web address in an answer stays plain text; the
 *   only links are the events and meals Mantel itself looked up (the same rows, opening the same pages, as on Home).
 * - The page says on every view that an AI answers (Apple's guidelines on generative AI).
 */
import { ASK as BASE, askReady, speakSetUp } from "./ask-field";
import { ask, type AskCode, type AskedForm, type AskResult } from "./ask";
import { HOUSE_A_DAY, MONTH_MICRO, PERSON_A_DAY } from "./ask-limits";
import { MAX_QUESTION, type AskLink } from "./ask-words";
import { askedForm } from "./birthdays-page";
import { askedEventChange, askedEventDelete } from "./calendar-page";
import { FROM_ASK } from "./came-from";
import { askedChange, askedCountdown, COUNTDOWNS_STYLE } from "./countdowns-page";
import type { Env } from "./env";
import { dinnerRows, EVENT_STYLE, eventRow } from "./event-row";
import { askedEvent, backendOf, readBody, REPEAT_STYLE, sameOrigin, todayIn } from "./events";
import { guideClock, roomFor, type AskTake } from "./family-room";
import { askedTask, TASK_STYLE } from "./guide-page";
import { dayWords } from "./home-words";
import { askedMeal, askedMealChange, askedMealDelete } from "./meals-page";
import { askedNote, notesReady, WRITE_STYLE } from "./notes-page";
import { backTo, escape, renderPage, tapSwitch } from "./page-shell";
import { askedPoll, POLL_FORM_STYLE } from "./polls-page";
import { sessionFor } from "./session";

const PEOPLE = `${BASE}/people`;
const MAX_BODY = 4096;

const STYLE =
  EVENT_STYLE +
  COUNTDOWNS_STYLE +
  REPEAT_STYLE +
  WRITE_STYLE +
  POLL_FORM_STYLE +
  TASK_STYLE +
  `.answer{white-space:pre-wrap;overflow-wrap:anywhere}.asked{color:var(--soft);font-weight:700;margin:0 0 var(--s2);overflow-wrap:anywhere}.when{color:var(--soft);font-weight:700;font-size:var(--t-small);margin:.8rem 0 0}` +
  `.eg{display:flex;flex-direction:column;gap:.5rem}.eg .btn{margin:0;padding-block:.6rem}.sent{margin:.4rem 0;padding-left:1.2rem}.sent li{margin:.3rem 0}` +
  // Says what is happening while an answer is on its way: the shell script marks a sent form busy.
  `.wait{display:none;color:var(--soft)}form[aria-busy=true] .wait{display:block}.ai{display:flex;flex-wrap:wrap;gap:0 .6rem;align-items:center;color:var(--soft);font-size:var(--t-small);margin:var(--s4) 0 0}.ai a{display:inline-flex;align-items:center;min-height:var(--tap);font-weight:700}`;

const page = (status: number, body: string, heading = "Ask Mantel"): Response => renderPage(status, { title: heading, heading, section: "ask", body, style: STYLE });
const settings = (status: number, body: string): Response => renderPage(status, { title: "Who can use Ask Mantel", heading: "Who can use Ask Mantel", section: "more", body: `${backTo("/app/more", "Settings")}${body}` });
const errorBox = (words: string): string => `<p class="error" role="alert">${escape(words)}</p>`;
const seeOther = (to: string): Response => new Response(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store" } });
const notAllowed = (allow: string): Response => new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: allow } });

const EXAMPLES = ["When is the next dentist appointment?", "Which evenings is everyone free next week?", "What do I need to buy for this week’s meals?"];

const SENT =
  `<p>Claude, an AI made by Anthropic, reads your question and writes the answer. It can be wrong, so check anything important on the calendar.</p>` +
  `<h2>What is sent to Anthropic</h2><ul class="sent"><li>Your question and your name</li><li>The names of the people on the calendar</li><li>The events it looks up: title, time, people and place</li><li>The meals it looks up: name, day and recipe</li><li>Countdowns and birthdays: name and day</li></ul>` +
  `<p>Saved notes, polls and votes, photos, the house, email addresses and passwords are never sent, unless you type them in your question.</p>` +
  `<p>Anthropic deletes this within 30 days, except where its safety rules or the law need longer, and does not train on it by default. No questions or answers are kept here.</p>` +
  `<h2>Speak in the kitchen</h2><p>Speak on the kitchen’s Add event form sends what was said, as text, and the family’s names, but nothing from the calendar. Cloudflare turns the sound into text first and doesn’t keep it.</p>` +
  `<p>Ask Mantel can’t add, change or delete anything by itself. Tell it about an event, a meal, a birthday, a countdown, a note, a poll or a house guide task, and it fills in the form for you to check and save. Ask it to remove an event or a meal, and it shows you which one, with a Delete button.</p>`;

const byAi = `<p class="ai"><span>An AI writes the answers. They can be wrong.</span><a href="${BASE}/about">What Is Sent</a></p>`;

const field = (value = "", label = "Your question"): string =>
  `<form method="post" action="${BASE}"><label class="field" for="q"><span class="field-label">${escape(label)}</span></label><input type="text" id="q" name="q" value="${escape(value)}" maxlength="${MAX_QUESTION}" placeholder="When is the next game?" autocomplete="off" enterkeyhint="send" required>` +
  `<button type="submit" class="btn main">Ask</button><p class="wait" role="status">Looking at the family’s calendar. This can take up to a minute.</p></form>`;

const examples = (): string =>
  `<h2>Try asking</h2><form method="post" action="${BASE}" class="eg">${EXAMPLES.map((q) => `<button type="submit" name="q" value="${escape(q)}" class="btn pick">${escape(q)}</button>`).join("")}<p class="wait" role="status">Looking at the family’s calendar. This can take up to a minute.</p></form>` +
  `<p class="note">Or tell it something to add, change or remove, such as “Dentist for me Tuesday at 3:30”, “Change tonight’s dinner to tacos”, “Move the dentist to 4”, “Remove Friday’s dinner”, “Leave a note that dinner is at 6” or “Ask everyone pizza or tacos”. You check it, then save or delete.</p>`;

const REFUSED: Record<Exclude<Extract<AskTake, { ok: false }>["code"], "not_told" | "not_allowed">, string> = {
  person_day: `You have asked ${PERSON_A_DAY} questions today, which is the limit. Ask again tomorrow. Everything else works as usual.`,
  house_day: `The family has asked ${HOUSE_A_DAY} questions today, which is the limit. Ask again tomorrow. Everything else works as usual.`,
  month: "Ask Mantel has reached this month’s spending limit. It starts again on the 1st. Everything else works as usual.",
  bad_input: "The time zone isn’t set, so questions can’t be counted.",
};
const WRONG: Record<Exclude<AskCode, "answered" | "cut_short">, string> = {
  refused: "Claude wouldn’t answer that one. Try asking it another way.",
  no_answer: "Claude looked but didn’t come back with an answer. Try a narrower question, such as one week or one person.",
  too_slow: "That took too long. Try again, or ask about fewer days.",
  busy: "Claude is busy just now. Try again in a minute.",
  unreachable: "Couldn’t reach Claude just now. Try again in a minute.",
  bad_key: "The Claude key isn’t working. Whoever set up Ask Mantel needs to replace it.",
  not_taken: "Claude didn’t take the question. If this keeps happening, the Claude account may be out of credit.",
};
const NOT_ON = "Ask Mantel isn’t turned on for you yet. Someone who has it can turn it on: the profile icon at the top right, then Ask Mantel.";

function links(list: AskLink[], colours: Map<string, string>): string {
  if (!list.length) return "";
  const rows = list.map(
    (l, i) =>
      (list[i - 1]?.day === l.day ? "" : `<p class="when">${escape(dayWords(l.day))}</p>`) +
      (l.kind === "event" ? eventRow(l.event, l.day, colours, FROM_ASK) : dinnerRows([l.meal], l.day, FROM_ASK, (m) => m.category ?? "")),
  );
  return `<h2>Where this came from</h2>${rows.join("")}`;
}

async function formFor(env: Env, room: NonNullable<ReturnType<typeof roomFor>>, today: string, user: string, f: AskedForm): Promise<string> {
  switch (f.kind) {
    case "event":
      return askedEvent(env, f);
    case "countdown":
      return askedCountdown(today, f);
    case "change":
      return askedChange(f.was, today, f);
    case "meal":
      return askedMeal(env, f);
    case "mealChange":
      return askedMealChange(env, f.meal, f.day, f);
    case "eventChange":
      return askedEventChange(env, f.event, f.day, f.edit);
    case "remove":
      return f.what.kind === "event" ? askedEventDelete(env, f.what.event, f.what.day, user) : askedMealDelete(env, f.what.meal, f.what.day, user);
    case "note":
      return askedNote(f.text);
    case "poll":
      return askedPoll(env, f);
    case "task":
      return askedTask(today, f);
    case "birthday":
      return askedForm(env, room, f);
  }
}

async function answer(env: Env, user: string, question: string): Promise<Response> {
  const room = roomFor(env)!;
  const session = sessionFor(env)!;
  const tz = env.SKYLIGHT_TIMEZONE ?? "";
  const today = todayIn(tz);
  if (!today) return page(503, `${errorBox(REFUSED.bad_input)}${byAi}`);
  const took = await room.askTake(user, today);
  if (!took.ok) {
    if (took.code === "not_told") return seeOther(BASE);
    if (took.code === "not_allowed") return page(403, `<p>${escape(NOT_ON)}</p>`);
    return page(429, `${errorBox(REFUSED[took.code])}${byAi}`);
  }
  const colours = new Map<string, string>();
  const people: string[] = [];
  try {
    const r = (await session.profiles()) as { ok: true; data: { id: string; label: string | null; color: string | null }[] } | { ok: false };
    for (const p of r.ok ? r.data : []) {
      if (typeof p.color === "string") colours.set(p.id, p.color);
      if (p.label) people.push(p.label);
    }
  } catch {
    // Names help and are not needed: the lookups carry them too.
  }
  const now = Date.now();
  let got: AskResult;
  try {
    got = await ask({ key: env.ANTHROPIC_API_KEY!.trim(), question, me: took.name, people, tz, now }, {
      events: (r) => session.events(r) as ReturnType<Parameters<typeof ask>[1]["events"]>,
      mealSittings: (r) => session.mealSittings(r) as ReturnType<Parameters<typeof ask>[1]["mealSittings"]>,
      countdowns: () => room.countdowns(today),
      birthdays: () => room.birthdays(),
      openPolls: async () => (await room.polls()).filter((p) => p.closedAt === null).length,
      notes: notesReady(env),
      changes: backendOf(env) === "skylight",
      tasks: async () => (await room.guide(guideClock(env))).tasks.length,
    });
  } catch {
    // The hold stays: what it cost is not known.
    got = { code: "unreachable", text: "", links: [], form: null, micro: null, calls: 0, lookups: 0 };
  }
  // Counts, cost and a code: never the question, the answer or who asked.
  console.log(JSON.stringify({ mantel: "ask", outcome: got.code, calls: got.calls, lookups: got.lookups, usd: got.micro === null ? null : got.micro / 1e6, ms: Date.now() - now }));
  if (got.micro !== null) {
    try {
      await room.askSettle(today, got.micro);
    } catch {
      // The hold stays, so the count is high, never low.
    }
  }
  const asked = `<p class="asked">${escape(question)}</p>`;
  if (got.code !== "answered" && got.code !== "cut_short") return page(got.code === "refused" || got.code === "no_answer" ? 200 : 503, `${asked}${errorBox(WRONG[got.code])}${field(question)}${byAi}`);
  let filled = "";
  if (got.form) {
    try {
      filled = await formFor(env, room, today, user, got.form);
    } catch {
      filled = errorBox("Couldn’t open the form just now. Nothing was saved. Try again in a minute.");
    }
  }
  const few = took.left <= 3 ? `<p class="note">${took.left === 0 ? "That was the last question for today." : `${took.left} more ${took.left === 1 ? "question" : "questions"} today.`}</p>` : "";
  return page(
    200,
    `${asked}<div class="card answer" role="status">${escape(got.text)}</div>${got.code === "cut_short" ? `<p class="note">The answer was too long and stops early. Ask about less at once.</p>` : ""}` +
      `${filled}${links(got.links, colours)}${byAi}${took.left > 0 ? field("", "Ask something else") : ""}<p class="note">The last question isn’t remembered, so ask each one in full.</p>${few}`,
  );
}

async function peoplePage(env: Env, user: string, problem = ""): Promise<Response> {
  const got = await roomFor(env)!.askPeople(user, todayIn(env.SKYLIGHT_TIMEZONE ?? "") ?? "0000-00-00");
  if (got === "not_allowed") return settings(403, `<p>${escape("Only someone who has Ask Mantel can change who else does.")}</p>`);
  const nobody = !got.people.some((p) => p.on);
  const rows = got.people
    .map((p) => tapSwitch(PEOPLE, `on-${p.key}`, `${p.name ?? "No name picked yet"}${p.me ? " (you)" : ""}`, p.on, `<input type="hidden" name="seen" value="${escape(p.key)}">`))
    .join("");
  const spent = (got.micro / 1e6).toFixed(2);
  return settings(
    problem ? 400 : 200,
    (problem ? errorBox(problem) : "") +
      `<p>Ask Mantel sends questions, and the events and meals they are about, to an AI. Anthropic has extra rules for anyone under 18, so keep it to adults for now.</p>` +
      (nobody ? `<p class="note">Nobody has it yet. Once someone does, only the people who have it can change this list.</p>` : "") +
      rows +
      `<p class="note">Someone missing? They show here after they open the app on their phone and pick their name: the profile icon at the top right, then Who are you?</p>` +
      (nobody || !speakSetUp(env)
        ? ""
        : `<h2>In the kitchen</h2>${tapSwitch(PEOPLE, "speak", "Speak", await roomFor(env)!.speakOn())}` +
          `<p class="note">On a kitchen screen with a mic, Add event has a Speak button. Anyone there can use it, children too: it fills in the form and can’t answer questions. The sound goes to Cloudflare to be turned into text, and the text and the family’s names go to Claude. It has ${PERSON_A_DAY} uses a day, out of the family’s ${HOUSE_A_DAY}.</p>`) +
      `<h2>This month</h2><p>${got.asked} ${got.asked === 1 ? "question" : "questions"}, about $${spent}. It stops at $${MONTH_MICRO / 1e6}.</p>`,
  );
}

export async function handleAsk(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  const post = request.method === "POST";
  if (![BASE, `${BASE}/about`, `${BASE}/start`, PEOPLE].includes(pathname)) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (pathname === `${BASE}/about` ? request.method !== "GET" : pathname === `${BASE}/start` ? !post : request.method !== "GET" && !post) return notAllowed(pathname === `${BASE}/about` ? "GET" : pathname === `${BASE}/start` ? "POST" : "GET, POST");
  if (!user) return page(403, errorBox("Ask Mantel is for a signed-in family member."));
  if (!askReady(env)) return page(503, `<p>Ask Mantel isn’t set up yet.</p>`);
  let form = new URLSearchParams();
  if (post) {
    if (!sameOrigin(request)) return page(403, errorBox("Request refused. Open this page again and retry."));
    const text = await readBody(request, MAX_BODY);
    if (text === null) return page(413, errorBox("That is too much text."));
    form = new URLSearchParams(text);
  }
  const room = roomFor(env)!;
  try {
    if (pathname === PEOPLE) {
      if (!post) return await peoplePage(env, user);
      if (form.has("speak")) return (await room.speakSet(user, form.get("speak") === "on")) === "ok" ? seeOther(PEOPLE) : await peoplePage(env, user);
      const seen = form.getAll("seen").slice(0, 100);
      const saved = await room.askSetPeople(user, seen, seen.filter((k) => form.get(`on-${k}`) === "on"));
      if (saved === "ok") return seeOther(PEOPLE);
      return await peoplePage(env, user, saved === "nobody" ? "Keep at least one person on, or anyone could turn it on for themselves." : "");
    }
    if (pathname === `${BASE}/about`) return page(200, `${backTo(BASE, "Ask Mantel")}${SENT}`, "What is sent");
    const state = await room.askState(user);
    if (!state.allowed) return page(403, state.chosen ? `<p>${escape(NOT_ON)}</p>` : `<p>Choose who can use Ask Mantel first.</p><a class="btn main" href="${PEOPLE}">Pick People</a>`);
    if (pathname === `${BASE}/start`) {
      await room.askTold(user);
      return seeOther(BASE);
    }
    if (!state.told) return page(200, `${SENT}<form method="post" action="${BASE}/start"><button type="submit" class="btn main">Continue</button></form>`);
    if (!post) return page(200, `${field()}${examples()}${byAi}`);
    const question = (form.get("q") ?? "").replace(/\s+/g, " ").trim();
    if (!question || question.length > MAX_QUESTION) return page(400, `${errorBox(question ? `Keep the question under ${MAX_QUESTION} letters.` : "Type a question first.")}${field(question.slice(0, MAX_QUESTION))}${byAi}`);
    return await answer(env, user, question);
  } catch {
    return page(503, errorBox("Ask Mantel couldn’t be opened just now. Try again in a minute."));
  }
}
