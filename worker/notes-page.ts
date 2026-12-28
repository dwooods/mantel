/**
 * Notes on the phone: /app/notes (David's brief, 2026-12-22: "write and send to the kitchen display, confirm received").
 * A signed-in person writes a short note; it goes into the same box as a texted one (TextsBox), so the wall shows it the
 * same way, and the page then says whether the wall has picked it up.
 *
 *   GET  /app/notes               write one, and the recent ones (first visit: who are you?)
 *   GET  /app/notes?sent=<id>     the note just sent, and whether the wall has it
 *   GET  /app/notes?name=1        change who this phone is
 *   POST /app/notes/name          save who this phone is
 *   POST /app/notes/send          send
 *
 * Rules:
 * - A signed-in person only, never the display's service token. The name on the note is the one this phone picked.
 * - "The wall has it" is said only once the wall's own read has returned that very note (Note.wallAt). Until then the
 *   page says it is waiting, and after WAIT_MS why that may be. It never says that anyone has read it.
 * - The same words from the same person within two minutes are one note: a double tap or a retry sends nothing twice.
 * - POSTs are same-origin with capped bodies and answer 303. A refused note comes back with its words still typed.
 * - Notes are family text: cleaned here as a texted one is, escaped when drawn, never logged.
 */
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { roomFor } from "./family-room";
import { noteCard, NOTE_STYLE } from "./home-page";
import { backTo, escape, renderPage } from "./page-shell";
import { tellPhones } from "./push-box";
import { noteWords } from "./push-words";
import { textsFor, type Note } from "./texts";
import { MAX_TEXT, textsBase, tidyWords } from "./texts-mail";
import { skylightNames } from "./texts-people";
import { pickedName, whoForm, whoLine, WHO_STYLE } from "./who";

const BASE = "/app/notes";
/** 300 characters of any script, form-encoded (an emoji is 12 bytes that way), and room for the field's name. */
const MAX_BODY = 8192;
/** The wall asks every 30 seconds; past this it is not just between two asks. */
const WAIT_MS = 90_000;
const REFRESH_S = 5;
const ID = /^[0-9a-f-]{36}$/;

/** The form's own look, for Ask Mantel's page too. */
export const WRITE_STYLE = `.write textarea{min-height:7rem;resize:vertical}.write .note{margin:.4rem 0 0}`;
const STYLE =
  NOTE_STYLE +
  WHO_STYLE +
  WRITE_STYLE +
  `.where{color:var(--soft);font-size:var(--t-small);margin:0 0 .9rem .1rem}`;

const MESSAGES: Record<string, string> = {
  person_required: "Only a signed-in person can send a note.",
  not_configured: "Notes are not set up yet.",
  store_failed: "Couldn't reach the notes just now. Try again in a minute.",
  send_failed: "No answer came back, so this may or may not have been sent. Look under Recent notes before sending it again.",
  bad_origin: "Request refused. Open this page again and retry.",
  too_large: `That is too long. A note is at most ${MAX_TEXT} characters.`,
  too_long: `A note is at most ${MAX_TEXT} characters. Shorten it and send again.`,
  empty: "Write something first.",
  not_a_person: "Pick one of the people on the calendar.",
  day_cap: "That's all the notes for one day. Try again tomorrow.",
};
const errorBox = (code: string): string => `<p class="error" role="alert">${escape(MESSAGES[code]!)}</p>`;
const page = (status: number, body: string, refresh?: number): Response => renderPage(status, { title: "Notes", heading: "Notes", section: "notes", body, style: STYLE, ...(refresh ? { refresh } : {}) });
const see = (query = ""): Response => new Response(null, { status: 303, headers: { Location: `${BASE}${query}`, "Cache-Control": "no-store" } });
const USE = "Picked once on this phone, so your notes carry your name.";

const writeForm = (me: string, text = "", problem?: string): string => noteForm(`${problem ? errorBox(problem) : ""}${whoLine(me, BASE)}`, text);

/** `top` is already-escaped HTML. */
function noteForm(top: string, text: string): string {
  return (
    `<form method="post" action="${BASE}/send" class="write">${top}` +
    // The newline after the tag is the one HTML drops, so a note that starts with one keeps it.
    `<label class="field"><span class="field-label">Your note</span><textarea name="text" rows="4" maxlength="${MAX_TEXT}" enterkeyhint="enter" required>\n${escape(text)}</textarea></label>` +
    `<p class="note">It stays up for the rest of today, until someone dismisses it.</p>` +
    `<button type="submit" class="btn main">Send</button></form>`
  );
}

/** The form with what someone asked Ask Mantel for in it (ask-page.ts), under its answer. Send sends it, as here. */
export const askedNote = (text: string): string => `<h2>New note</h2>${noteForm("", text)}`;

/** Whether a note can be sent at all: the same settings as the page itself needs. */
export const notesReady = (env: Env): boolean => textsBase(env) !== null && textsFor(env) !== null && roomFor(env) !== null;

const waited = (n: Note, now: number): boolean => now - n.at >= WAIT_MS;

function recent(notes: Note[], now: number, tz: string): string {
  if (!notes.length) return `<p class="note">No notes from the last day or so.</p>`;
  return notes.map((n) => noteCard(n, now, tz) + (n.wallAt === undefined && waited(n, now) ? `<p class="where">Not picked up yet</p>` : "")).join("");
}

function sentPage(n: Note, now: number, tz: string): Response {
  const more = `<a class="btn main" href="${BASE}">Write Another</a>`;
  const card = noteCard(n, now, tz);
  if (n.wallAt !== undefined) return page(200, `<p class="done" role="status">Sent. It has arrived.</p>${card}${more}`);
  if (!waited(n, now)) return page(200, `<p class="note" role="status">Sent. Waiting for it to be picked up, usually within half a minute.</p>${card}${more}`, REFRESH_S);
  return page(
    200,
    `<p class="error" role="status">Saved, but Mantel hasn't picked it up yet. It may be off or offline, or its Texts setting may be Off. If it comes back today, the note will show.</p>${card}` +
      `<a class="btn main" href="${BASE}?sent=${n.id}">Check Again</a><a class="btn" href="${BASE}">Write Another</a>`,
  );
}

export async function handleNotes(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  if (user === null) return page(403, errorBox("person_required"));
  const room = roomFor(env);
  const box = textsBase(env) ? textsFor(env) : null;
  if (!room || !box) return page(503, errorBox("not_configured"));
  const tz = env.SKYLIGHT_TIMEZONE ?? "UTC";

  if (request.method === "GET") {
    if (pathname !== BASE) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    const q = new URL(request.url).searchParams;
    let me: string | null;
    let notes: Note[];
    try {
      [me, notes] = await Promise.all([room.whoIs(user), box.list()]);
    } catch {
      return page(503, `${errorBox("store_failed")}<a class="btn main" href="${BASE}">Try Again</a>`);
    }
    if (!me || q.get("name") === "1") {
      const names = await skylightNames(env);
      return page(names.length ? 200 : 503, whoForm(BASE, names, me, USE) + (me ? backTo(BASE, "Notes") : ""));
    }
    const now = Date.now();
    const id = q.get("sent") ?? "";
    const sent = ID.test(id) ? notes.find((n) => n.id === id) : undefined;
    if (sent) return sentPage(sent, now, tz);
    return page(200, `${writeForm(me)}<h2>Recent notes</h2>${recent(notes, now, tz)}`);
  }

  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET, POST" } });
  if (!sameOrigin(request)) return page(403, errorBox("bad_origin"));
  const body = await readBody(request, MAX_BODY);
  if (body === null) return page(413, `${errorBox("too_large")}${backTo(BASE, "Notes")}`);
  const form = new URLSearchParams(body);

  if (pathname === `${BASE}/name`) {
    const names = await skylightNames(env);
    if (!names.length) return page(503, whoForm(BASE, names, null, USE));
    const name = pickedName(form, names);
    if (!name) return page(400, whoForm(BASE, names, null, USE, errorBox("not_a_person")));
    try {
      if ((await room.setName(user, name)) === "ok") return see();
    } catch {
      // Said below.
    }
    return page(503, whoForm(BASE, names, name, USE, errorBox("store_failed")));
  }

  if (pathname === `${BASE}/send`) {
    const typed = (form.get("text") ?? "").replace(/\r\n?/g, "\n");
    let me: string | null;
    try {
      me = await room.whoIs(user);
    } catch {
      return page(503, `${errorBox("store_failed")}<div class="wnote"><p>${escape(typed)}</p></div>`);
    }
    if (!me) return see();
    const text = tidyWords(typed);
    if (!text) return page(400, writeForm(me, "", "empty"));
    if (Array.from(text).length > MAX_TEXT) return page(400, writeForm(me, typed, "too_long"));
    let result: Awaited<ReturnType<typeof box.send>>;
    try {
      result = await box.send({ from: me, text });
    } catch {
      audit("unavailable");
      return page(503, writeForm(me, typed, "send_failed"));
    }
    audit(result.outcome);
    if (result.outcome === "day_cap") return page(409, writeForm(me, typed, "day_cap"));
    if (result.outcome === "kept") await tellPhones(env, "note", noteWords({ from: me, text }), me);
    return see(`?sent=${result.id}`);
  }
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

/** The outcome only: never the words or a name. */
function audit(outcome: string): void {
  console.log(JSON.stringify({ mantel: "notes-write", outcome }));
}
