/**
 * Who may text the wall (David, 2026-12-04: change the list "in the phone app", live, without a deploy). A phone page
 * that lists the people whose texts show on the wall, adds one, renames one and removes one. The list lives in
 * TextsBox; until it is first saved here it is TEXTS_SENDERS, and after that TEXTS_SENDERS is ignored.
 *
 * Routes, all behind Cloudflare Access (index.ts), pages only, no script (the CSP allows none):
 *   GET  /app/texts/people                 the list, and the add form
 *   POST /app/texts/people/add/commit      add them (one tap: David, 2026-12-04, "remove" the preview)
 *   POST /app/texts/people/rename/commit   save a new name, typed in the list itself (one tap, one page: David,
 *                                          2026-12-04 "there should be 1 page")
 *   POST /app/texts/people/remove          remove: the question (a delete still asks first)
 *   POST /app/texts/people/remove/commit
 *
 * Rules:
 * - Only a signed-in person (not the display's service token). Everyone on the Family list may do everything
 *   (David, 2026-12-03).
 * - Phone numbers are family details: only ever in a POST body or on this no-store page, never in an address, never
 *   logged (the audit line has the action, the outcome and the writer only).
 * - Every POST must carry this Worker's own Origin. Bodies are capped.
 * - Each save carries the list the page showed; if the list changed meanwhile nothing is saved.
 * - Names are family text: escaped on output.
 * - Nothing is pinned to the bottom of the screen (David, 2026-12-04): the main action sits right under what it acts
 *   on, and Back comes last.
 */
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { escape, renderPage } from "./page-shell";
import { sessionFor } from "./session";
import { MAX_SENDERS, normalizeNumber, textsBase, validName } from "./texts-mail";
import { textsFor, type Sender, type SenderList } from "./texts";

const BASE = "/app/texts/people";
/** The list lives on Set up's Texts tab (David's card, 2026-12-05: "Tabs"). */
const LIST = "/app/setup?tab=texts";
const MAX_BODY = 4096;

export const LIST_STYLE =
  // .list itself is shared (page-style.ts).
  `.count{color:var(--soft);font-weight:400}` +
  `.list li.row{display:block;padding:.6rem 1rem .5rem}.row-form{display:flex;width:100%;gap:.5rem;align-items:center}.row-form select{flex:1;min-width:0;font-weight:700}` +
  `.row-form:has(option[selected]:checked) .save{display:none}.save{flex:none;min-height:3rem;padding:0 1.1rem;border-radius:.6em;border:1px solid var(--accent);background:var(--fill);color:var(--on-fill);font:inherit;font-weight:700}.link.danger{color:var(--bad)}` +
  `.row-meta{display:flex;align-items:center;justify-content:space-between;gap:.5rem;color:var(--soft);font-size:.9rem;margin-top:.15rem}` +
  `.row-meta form{margin:0}.link{min-height:2.75rem;padding:0 .2rem;border:0;background:none;color:var(--accent);font:inherit;font-weight:700}` +
  `.save:focus-visible,.link:focus-visible{outline:.15rem solid var(--accent);outline-offset:.1rem}` +
  `input[type=tel],select{width:100%;box-sizing:border-box;min-height:3rem;padding:0 .8rem;border:1px solid var(--line);border-radius:.6em;font:inherit;background:var(--card);color:var(--ink)}`;

function page(status: number, body: string, heading = "Who can text the wall"): Response {
  return renderPage(status, { title: "Texts to the wall", heading, section: "setup", body, style: LIST_STYLE });
}

const MESSAGES: Record<string, string> = {
  bad_number: "That does not look like a phone number. Type all ten digits, with the area code.",
  not_a_person: "Pick one of the people from Skylight.",
  name_taken: "That person is already on the list. Change or remove their row instead.",
  no_people: "Mantel could not read Skylight's people just now, so no one can be added. Try again in a minute.",
  duplicate: "That number is already on the list.",
  full: `The list holds at most ${MAX_SENDERS} people. Remove someone first.`,
  not_found: "That person is no longer on the list.",
  changed: "Someone else changed the list just now. Nothing was saved; here it is as it stands.",
  bad_input: "That change could not be saved. Open the list again and retry.",
  person_required: "Only a signed-in person can change who can text the wall.",
  not_configured: "Texts to the wall are not set up yet.",
  bad_list: "The starting list in Mantel's settings can't be read. Start a new list here, and it will be used instead.",
  store_failed: "Mantel could not reach the list. Try again in a minute.",
  bad_origin: "Request refused. Open this page again and retry.",
  too_large: "That is too much text.",
};
const STATUS: Record<string, number> = { bad_number: 400, not_a_person: 400, name_taken: 409, no_people: 503, duplicate: 409, full: 409, not_found: 404, changed: 409, bad_input: 400, person_required: 403, not_configured: 503, store_failed: 503, bad_origin: 403, too_large: 413 };
const statusOf = (code: string): number => STATUS[code] ?? 503;
const errorBox = (code: string): string => `<p class="error">${escape(MESSAGES[code] ?? MESSAGES.store_failed!)}</p>`;

/** "+18055550123" reads as "(805) 555-0123"; other countries as typed. */
export function shownNumber(number: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(number);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : number;
}

type Box = NonNullable<ReturnType<typeof textsFor>>;

function ready(env: Env, user: string | null): { box: Box } | { code: string } {
  if (user === null) return { code: "person_required" };
  const box = textsFor(env);
  if (!box || !textsBase(env)) return { code: "not_configured" };
  return { box };
}

/** The list in use; an unreadable TEXTS_SENDERS with nothing saved reads as an empty, unsaved list with a warning. */
async function listOf(env: Env, box: Box): Promise<{ list: SenderList; bad: boolean } | null> {
  try {
    const list = await box.senders(env.TEXTS_SENDERS ?? "");
    return list ? { list, bad: false } : { list: { saved: false, senders: [] }, bad: true };
  } catch {
    return null;
  }
}

/**
 * Skylight profiles that are not a person and have no phone (David, 2026-12-05: "drop Special Occasion and family as
 * they do not have a phone number and not a real user"). Left out of this page only; other forms still offer them.
 */
export const NOT_PEOPLE = new Set(["family", "special occasion"]);

/** Skylight's people, offered as names (a name written as Skylight has it gives the notes that person's colour). */
export async function skylightNames(env: Env): Promise<string[]> {
  const session = sessionFor(env);
  if (!session) return [];
  try {
    const r = await session.profiles();
    if (!r.ok) return [];
    return r.data
      .map((p) => p.label)
      .filter((l): l is string => typeof l === "string" && validName(l.trim()) && !NOT_PEOPLE.has(l.trim().toLowerCase()))
      .map((l) => l.trim());
  } catch {
    return [];
  }
}

function audit(action: string, outcome: string, user: string | null): void {
  console.log(JSON.stringify({ mantel: "texts-people-write", action, outcome, user }));
}

/** The list the page showed, carried to the save (as a hidden field). */
const stamp = (senders: Sender[]): string => `<input type="hidden" name="was" value="${escape(JSON.stringify(senders))}">`;
function wasOf(form: URLSearchParams): Sender[] | null {
  try {
    const v = JSON.parse(form.get("was") ?? "") as unknown;
    return Array.isArray(v) && v.length <= MAX_SENDERS && v.every((s) => s && typeof s.number === "string" && typeof s.name === "string") ? (v as Sender[]) : null;
  } catch {
    return null;
  }
}

const hidden = (name: string, value: string): string => `<input type="hidden" name="${name}" value="${escape(value)}">`;

/**
 * Skylight's spelling of a picked name, or null when it is not one of Skylight's people (David, 2026-12-05: the name
 * "would be someone that has calendar access", so it is picked, never typed).
 */
function pickName(raw: string, names: string[]): string | null {
  const want = raw.trim().toLowerCase();
  return names.find((n) => n.toLowerCase() === want) ?? null;
}

/** Skylight's people as one-pick chips, the same chips as the phone site's other forms. */
function nameChips(value: string, names: string[]): string {
  const on = value.trim().toLowerCase();
  return (
    `<fieldset><legend class="field-label">Who is it?</legend><div class="chips">` +
    names.map((n) => `<label class="chip"><input type="radio" name="name" value="${escape(n)}"${n.toLowerCase() === on ? " checked" : ""} required>${escape(n)}</label>`).join("") +
    `</div></fieldset>`
  );
}

/** The names nobody else on the list has (David, 2026-12-05: someone listed "couldnt be added again"). */
function freeNames(list: Sender[], names: string[], except?: Sender): string[] {
  const used = new Set(list.filter((s) => s !== except).map((s) => s.name.toLowerCase()));
  return names.filter((n) => !used.has(n.toLowerCase()));
}

function addForm(list: Sender[], names: string[], name = "", number = "", error?: string): string {
  if (names.length === 0) return `<div class="card"><h2>Add someone</h2>${errorBox("no_people")}</div>`;
  const free = freeNames(list, names);
  if (free.length === 0) return `<div class="card"><h2>Add someone</h2>${error ? errorBox(error) : ""}<p class="note">Everyone in Skylight is already on the list.</p></div>`;
  return (
    `<form method="post" action="${BASE}/add/commit" class="card"><h2>Add someone</h2>${error ? errorBox(error) : ""}${stamp(list)}` +
    `<label class="field"><span class="field-label">Their mobile number</span><input type="tel" name="number" value="${escape(number)}" autocomplete="off" data-lpignore="true" data-1p-ignore inputmode="tel" required></label>` +
    `${nameChips(name, free)}<button type="submit" class="btn main">Add</button></form>`
  );
}

/**
 * One person: who they are, picked from Skylight's people where it stands, Save beside it; the number and Remove under
 * it. A name saved before names were picked, and not one of Skylight's people, stays on the list until changed.
 */
function row(s: Sender, list: Sender[], names: string[]): string {
  const shown = escape(shownNumber(s.number));
  const own = pickName(s.name, names);
  const options =
    (own ? "" : `<option value="${escape(s.name)}" selected>${escape(s.name)} (not in Skylight)</option>`) +
    freeNames(list, names, s).map((n) => `<option value="${escape(n)}"${n === own ? " selected" : ""}>${escape(n)}</option>`).join("");
  return (
    `<li class="row"><form method="post" action="${BASE}/rename/commit" class="row-form">${hidden("number", s.number)}${stamp(list)}` +
    `<select name="name" required aria-label="Who ${shown} is">${options}</select>` +
    `<button type="submit" class="save">Save</button></form>` +
    `<div class="row-meta"><span>${shown}</span><form method="post" action="${BASE}/remove">${hidden("number", s.number)}<button type="submit" class="link danger" aria-label="Remove ${escape(s.name)}">Remove</button></form></div></li>`
  );
}

/** The list and the add form, as Set up's Texts tab shows them (David's card, 2026-12-05: "Tabs"). */
export async function textsPanel(env: Env, user: string | null): Promise<string> {
  const r = ready(env, user);
  if ("code" in r) return errorBox(r.code);
  const got = await listOf(env, r.box);
  if (!got) return errorBox("store_failed");
  return listBody(env, got);
}

async function listBody(env: Env, got: { list: SenderList; bad: boolean }, error?: string, form?: { name: string; number: string; error: string }, done?: string): Promise<string> {
  const { list, bad } = got;
  const names = await skylightNames(env);
  const people = list.senders.length
    ? `<h2>Can text the wall <span class="count">(${list.senders.length})</span></h2><ul class="list">${list.senders.map((s) => row(s, list.senders, names)).join("")}</ul>` +
      `<p class="note">Names come from Skylight's people, so each person's notes take their colour.</p>`
    : `<p class="note">No one yet: every text is ignored until someone is added.</p>`;
  const source = list.saved ? "" : `<p class="note">${bad ? "" : "This list comes from Mantel's settings. "}The first change here saves it, and from then on this page is the list.</p>`;
  return (
    `${done ? `<p class="done" role="status">${done}</p>` : ""}${error ? errorBox(error) : ""}${bad ? errorBox("bad_list") : ""}<p class="note">Texts to the wall's number show on the wall only from these numbers. A text from anyone else is ignored.</p>` +
    `${people}${source}${addForm(list.senders, names, form?.name, form?.number, form?.error)}`
  );
}

async function listPage(env: Env, user: string | null, error?: string, form?: { name: string; number: string; error: string }, done?: string): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  const got = await listOf(env, r.box);
  if (!got) return page(503, errorBox("store_failed"));
  return page(error ? statusOf(error) : form?.error ? statusOf(form.error) : 200, await listBody(env, got, error, form, done));
}

interface Posted {
  form: URLSearchParams;
}
async function posted(request: Request): Promise<Posted | Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "POST" } });
  if (!sameOrigin(request)) return page(403, errorBox("bad_origin"));
  const text = await readBody(request);
  if (text === null || text.length > MAX_BODY) return page(413, errorBox("too_large"));
  return { form: new URLSearchParams(text) };
}

/** The typed number and name, checked against the list; a code when they cannot be added. */
function checkAdd(list: Sender[], names: string[], rawNumber: string, rawName: string): Sender | { code: string } {
  const number = normalizeNumber(rawNumber);
  if (!number) return { code: "bad_number" };
  if (names.length === 0) return { code: "no_people" };
  const name = pickName(rawName, names);
  if (!name || !validName(name)) return { code: "not_a_person" };
  if (list.some((s) => s.name.toLowerCase() === name.toLowerCase())) return { code: "name_taken" };
  if (list.some((s) => s.number === number)) return { code: "duplicate" };
  if (list.length >= MAX_SENDERS) return { code: "full" };
  return { number, name };
}

const facts = (s: Sender): string => `<div class="card"><dl><dt>Name</dt><dd>${escape(s.name)}</dd><dt>Number</dt><dd>${escape(shownNumber(s.number))}</dd></dl></div>`;

async function save(env: Env, box: Box, user: string | null, action: string, next: Sender[], was: Sender[] | null): Promise<string> {
  let outcome: string;
  try {
    outcome = was ? await box.saveSenders(next, was, env.TEXTS_SENDERS ?? "") : "bad_input";
  } catch {
    outcome = "store_failed";
  }
  audit(action, outcome, user);
  return outcome;
}

async function handle(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  if (pathname === BASE) {
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
    return listPage(env, user);
  }
  const p = await posted(request);
  if (p instanceof Response) return p;
  const { form } = p;
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  const got = await listOf(env, r.box);
  if (!got) return page(503, errorBox("store_failed"));
  const list = got.list.senders;
  const number = form.get("number") ?? "";
  const name = form.get("name") ?? "";

  switch (pathname) {
    case `${BASE}/add/commit`: {
      const c = checkAdd(list, await skylightNames(env), number, name);
      if ("code" in c) return listPage(env, user, undefined, { name, number, error: c.code });
      const outcome = await save(env, r.box, user, "add", [...list, c], wasOf(form));
      if (outcome !== "saved") return listPage(env, user, outcome);
      return listPage(env, user, undefined, undefined, `Added ${escape(c.name)}, ${escape(shownNumber(c.number))}.`);
    }
  }

  // The rest name one person on the list by their number.
  const target = list.find((s) => s.number === number);
  if (!target) return listPage(env, user, "not_found");

  switch (pathname) {
    case `${BASE}/rename/commit`: {
      if (name.trim() === target.name) return listPage(env, user);
      const names = await skylightNames(env);
      if (names.length === 0) return listPage(env, user, "no_people");
      const next = pickName(name, names);
      if (!next || !validName(next)) return listPage(env, user, "not_a_person");
      if (list.some((s) => s !== target && s.name.toLowerCase() === next.toLowerCase())) return listPage(env, user, "name_taken");
      const renamed = { number: target.number, name: next };
      if (next === target.name) return listPage(env, user);
      const outcome = await save(env, r.box, user, "rename", list.map((s) => (s.number === target.number ? renamed : s)), wasOf(form));
      if (outcome !== "saved") return listPage(env, user, outcome);
      return listPage(env, user, undefined, undefined, `Saved ${escape(next)}.`);
    }
    case `${BASE}/remove`:
      return page(
        200,
        `${facts(target)}<p>Texts from ${escape(target.name)} will no longer show on the wall. Notes already there stay until they are removed or their day ends.</p>` +
          `<form method="post" action="${BASE}/remove/commit">${hidden("number", target.number)}${stamp(list)}<button type="submit" class="btn main danger">Remove</button></form>` +
          `<a class="btn" href="${LIST}">Keep ${escape(target.name)}</a>`,
        `Remove ${target.name}?`,
      );
    case `${BASE}/remove/commit`: {
      const outcome = await save(env, r.box, user, "remove", list.filter((s) => s.number !== target.number), wasOf(form));
      if (outcome !== "saved") return listPage(env, user, outcome);
      return listPage(env, user, undefined, undefined, `Removed ${escape(target.name)}.`);
    }
  }
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

export async function handleTextsPeople(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  return handle(request, env, pathname, user);
}
