/**
 * Birthdays on the phone (David, 2026-12-27; rules in birthdays.ts): everyone on the calendar, each with their birthday
 * or a way to add it, then anyone else the family added by name with the + at the top right. A row opens that person's
 * page: month, day, Save, and Remove, which asks first; a name the family typed can be changed there too.
 *
 * Routes, under Countdowns and with its rules (countdowns-page.ts checks the person, the Origin and the size first):
 *   GET  /app/countdowns/birthdays                 the list
 *   GET  /app/countdowns/birthdays/person?who=     one person's form (`who` is a key, never the name)
 *   GET, POST /app/countdowns/birthdays/add        someone who is not on the calendar
 *   POST /app/countdowns/birthdays/save
 *   POST /app/countdowns/birthdays/remove          the question
 *   POST /app/countdowns/birthdays/remove/commit
 *
 * Someone with a birthday saved who leaves the calendar stays listed, like anyone the family added. When Skylight can't be
 * read, the saved ones still show and their days can be changed, but no name: whose name is Skylight's isn't known then.
 */
import { checkBirthday, checkPerson, countingTo, MONTHS, personKey, type Birthday, type Birthdays } from "./birthdays";
import { MAX_COUNTDOWN_NAME } from "./countdowns";
import type { Env } from "./env";
import type { roomFor } from "./family-room";
import { backTo, cancelTo, escape } from "./page-shell";
import { skylightNames } from "./texts-people";

type Room = NonNullable<ReturnType<typeof roomFor>>;
const COUNTDOWNS = "/app/countdowns";
export const BIRTHDAYS = `${COUNTDOWNS}/birthdays`;
export const isBirthdays = (pathname: string): boolean => pathname === BIRTHDAYS || pathname.startsWith(`${BIRTHDAYS}/`);
export const personHref = (name: string): string => `${BIRTHDAYS}/person?who=${personKey(name)}`;

/** What countdowns-page.ts lends: its page frame, its error box and its log line. */
export interface Frame {
  page(status: number, body: string, heading: string, title: string, add?: { href: string; label: string }): Response;
  errorBox(code: string): string;
  audit(action: string, outcome: string): void;
}

/** Month and Day side by side, or one above the other when large text leaves no room. */
export const BIRTHDAY_STYLE = `.bd{display:flex;flex-wrap:wrap;gap:0 .75rem}.bd .field{flex:1 1 8rem;min-width:0}`;

const see = (href: string): Response => new Response(null, { status: 303, headers: { Location: href, "Cache-Control": "no-store" } });
const seeList = (code: string): Response => see(`${BIRTHDAYS}?m=${code}`);
const DONE: Record<string, string> = { saved: "Saved.", removed: "Removed." };

const dayName = (b: Birthday): string => `${MONTHS[b.month - 1]} ${b.day}`;

/** Everyone on the calendar, then anyone else saved. `read` is false when Skylight's people couldn't be read. */
async function people(env: Env, saved: Birthdays): Promise<{ names: string[]; read: boolean; here: Set<string> }> {
  const here = new Set(await skylightNames(env));
  return { names: [...new Set([...here, ...Object.keys(saved)])], read: here.size > 0, here };
}

function row(name: string, b: Birthday | undefined, today: string): string {
  const when = b ? (countingTo(b, today) ? "counting down now" : `counts down from ${MONTHS[b.month - 1]} 1`) : "";
  const meta = b ? `${dayName(b)}, ${when}` : "Add birthday";
  return `<li><a class="item" href="${personHref(name)}"><span class="item-text"><span class="item-name">${escape(name)}</span><span class="item-meta">${escape(meta)}</span></span></a></li>`;
}

function select(name: string, label: string, options: [string, string][], picked: string): string {
  return (
    `<label class="field"><span class="field-label">${label}</span><select name="${name}" required><option value="">Pick</option>` +
    options.map(([v, words]) => `<option value="${v}"${v === picked ? " selected" : ""}>${words}</option>`).join("") +
    `</select></label>`
  );
}

export interface Draft {
  name: string;
  month: string;
  day: string;
}
const draftOf = (f: URLSearchParams): Draft => ({ name: f.get("name") ?? "", month: f.get("month") ?? "", day: f.get("day") ?? "" });

/**
 * The form with what someone asked Ask Mantel for in it (ask-page.ts), under its answer. Nothing is saved until the
 * person taps Save, which goes the same way as on these pages. A name already on the list gets that person's own form.
 */
export async function askedForm(env: Env, room: Room, draft: Draft): Promise<string> {
  const saved = await room.birthdays();
  const { names } = await people(env, saved);
  const name = names.find((n) => n.toLowerCase() === draft.name.toLowerCase()) ?? null;
  const now = name === null ? undefined : saved[name];
  return (
    `<h2>${escape(name ?? "New")}${name === null ? " birthday" : "'s birthday"}</h2>` +
    (now ? `<p class="note">Saved now: ${escape(dayName(now))}. Save changes it.</p>` : "") +
    form(name, undefined, name === null, draft)
  );
}

/** One person's form. `person` is null for someone new; `named` shows the Name field, for a name the family types. */
function form(person: string | null, b: Birthday | undefined, named: boolean, typed?: Draft, error = ""): string {
  const v = typed ?? { name: person ?? "", month: b ? String(b.month) : "", day: b ? String(b.day) : "" };
  return (
    `<form method="post" action="${BIRTHDAYS}/${person === null ? "add" : "save"}">${error}` +
    (person === null ? "" : `<input type="hidden" name="who" value="${personKey(person)}">`) +
    (named ? `<label class="field"><span class="field-label">Name</span><input type="text" name="name" value="${escape(v.name)}" maxlength="${MAX_COUNTDOWN_NAME}" autocomplete="off" required></label>` : "") +
    `<div class="card cd bd">` +
    select("month", "Month", MONTHS.map((m, i) => [String(i + 1), m]), v.month) +
    select("day", "Day", Array.from({ length: 31 }, (_, i) => [String(i + 1), String(i + 1)]), v.day) +
    `</div><p class="note">The countdown shows by itself every year, from the 1st of the month to the day.</p>` +
    `<button type="submit" class="btn main">Save</button>` +
    (b ? `<div class="row-del"><button type="submit" class="btn danger" formaction="${BIRTHDAYS}/remove" formnovalidate>Remove</button></div>` : "") +
    `</form>`
  );
}

/** The form as a page of its own, with its way out. */
const formPage = (...args: Parameters<typeof form>): string => form(...args) + cancelTo(BIRTHDAYS);

export async function handleBirthdays(request: Request, env: Env, room: Room, today: string, frame: Frame, posted: URLSearchParams | null): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.slice(BIRTHDAYS.length);
  const saved = await room.birthdays();
  const all = await people(env, saved);

  if (path === "" && !posted) {
    const m = url.searchParams.get("m") ?? "";
    const top = DONE[m] ? `<p class="done" role="status">${DONE[m]}</p>` : m ? frame.errorBox(m) : "";
    return frame.page(
      200,
      backTo(COUNTDOWNS, "Countdowns") +
        top +
        (all.read ? "" : frame.errorBox("no_people")) +
        `<p class="note">Each birthday counts down by itself, from the 1st of its month.</p>` +
        (all.names.length ? `<ul class="list">${all.names.map((n) => row(n, saved[n], today)).join("")}</ul>` : ""),
      "Birthdays",
      "Birthdays",
      { href: `${BIRTHDAYS}/add`, label: "Add Person" },
    );
  }

  /** Checks a typed name and day, and saves them; `was` is the name before, null for someone new. */
  const saveTyped = async (typed: Draft, was: string | null): Promise<string> => {
    const name = checkPerson(typed.name);
    if (!name) return "bad_name";
    if (all.names.some((n) => n !== was && n.toLowerCase() === name.toLowerCase())) return "same_person";
    const b = checkBirthday(typed.month, typed.day);
    return b ? await room.setBirthday(name, b, was ?? name) : "bad_birthday";
  };
  const retry = ["bad_name", "same_person", "bad_birthday"];

  if (path === "/add") {
    if (!posted) return frame.page(200, formPage(null, undefined, true), "Add a person", "Add a person");
    const typed = draftOf(posted);
    const outcome = await saveTyped(typed, null);
    frame.audit("birthday_add", outcome);
    if (outcome === "ok") return seeList("saved");
    return retry.includes(outcome) ? frame.page(400, formPage(null, undefined, true, typed, frame.errorBox(outcome)), "Add a person", "Add a person") : seeList(outcome);
  }

  const who = (posted ?? url.searchParams).get("who") ?? "";
  const name = all.names.find((n) => personKey(n) === who);
  const named = name !== undefined && all.read && !all.here.has(name);
  if (path === "/person" && !posted) return name === undefined ? seeList(all.read ? "no_person" : "no_people") : frame.page(200, formPage(name, saved[name], named), `${name}'s birthday`, "Birthday");
  if (!posted || !["/save", "/remove", "/remove/commit"].includes(path)) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (name === undefined) return seeList(all.read ? "no_person" : "no_people");

  if (path === "/save") {
    const typed = draftOf(posted);
    const b = checkBirthday(typed.month, typed.day);
    // Only a name the family typed can be changed; for anyone on the calendar, a name sent anyway is not read.
    const outcome = named && posted.has("name") ? await saveTyped(typed, name) : b ? await room.setBirthday(name, b) : "bad_birthday";
    frame.audit("birthday", outcome);
    if (outcome === "ok") return seeList("saved");
    if (retry.includes(outcome)) return frame.page(400, formPage(name, saved[name], named, typed, frame.errorBox(outcome)), `${name}'s birthday`, "Birthday");
    return seeList(outcome);
  }
  if (path === "/remove") {
    const b = saved[name];
    if (!b) return seeList("removed");
    return frame.page(
      200,
      `<div class="card cd"><h2>${escape(name)}</h2><p class="meta">${escape(dayName(b))}</p></div><p>Their birthday will no longer count down.</p>` +
        `<form method="post" action="${BIRTHDAYS}/remove/commit"><input type="hidden" name="who" value="${who}"><button type="submit" class="btn main danger">Yes, Remove</button></form>${cancelTo(BIRTHDAYS)}`,
      "Remove this birthday?",
      "Remove birthday",
    );
  }
  await room.setBirthday(name, null);
  frame.audit("birthday_remove", "ok");
  return seeList("removed");
}
