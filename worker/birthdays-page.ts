/**
 * Birthdays on the phone (David, 2026-12-27; rules in birthdays.ts): everyone on the calendar, each with their birthday
 * or a way to add it. A row opens that person's page: month, day, Save, and Remove, which asks first.
 *
 * Routes, under Countdowns and with its rules (countdowns-page.ts checks the person, the Origin and the size first):
 *   GET  /app/countdowns/birthdays                 the list
 *   GET  /app/countdowns/birthdays/person?who=     one person's form (`who` is a key, never the name)
 *   POST /app/countdowns/birthdays/save
 *   POST /app/countdowns/birthdays/remove          the question
 *   POST /app/countdowns/birthdays/remove/commit
 *
 * Someone with a birthday saved who is no longer on the calendar stays listed, so their birthday can be removed. When
 * Skylight can't be read, the saved ones still show and can be changed.
 */
import { checkBirthday, countingTo, MONTHS, personKey, type Birthday, type Birthdays } from "./birthdays";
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
  page(status: number, body: string, heading: string, title: string): Response;
  errorBox(code: string): string;
  audit(action: string, outcome: string): void;
}

const see = (href: string): Response => new Response(null, { status: 303, headers: { Location: href, "Cache-Control": "no-store" } });
const seeList = (code: string): Response => see(`${BIRTHDAYS}?m=${code}`);
const DONE: Record<string, string> = { saved: "Saved.", removed: "Removed." };

const dayName = (b: Birthday): string => `${MONTHS[b.month - 1]} ${b.day}`;

/** Everyone on the calendar, then anyone saved who is not. `read` is false when Skylight's people couldn't be read. */
async function people(env: Env, saved: Birthdays): Promise<{ names: string[]; read: boolean; here: Set<string> }> {
  const here = new Set(await skylightNames(env));
  return { names: [...new Set([...here, ...Object.keys(saved)])], read: here.size > 0, here };
}

function row(name: string, b: Birthday | undefined, today: string, gone: boolean): string {
  const when = b ? (countingTo(b, today) ? "counting down now" : `counts down from ${MONTHS[b.month - 1]} 1`) : "";
  const meta = b ? `${dayName(b)}, ${when}${gone ? ". Not on the calendar now" : ""}` : "Add birthday";
  return `<li><a class="item" href="${personHref(name)}"><span class="item-text"><span class="item-name">${escape(name)}</span><span class="item-meta">${escape(meta)}</span></span></a></li>`;
}

function select(name: string, label: string, options: [string, string][], picked: string): string {
  return (
    `<label class="field"><span class="field-label">${label}</span><select name="${name}" required><option value="">Pick</option>` +
    options.map(([v, words]) => `<option value="${v}"${v === picked ? " selected" : ""}>${words}</option>`).join("") +
    `</select></label>`
  );
}

function form(name: string, b: Birthday | undefined, typed?: { month: string; day: string }, error = ""): string {
  const v = typed ?? { month: b ? String(b.month) : "", day: b ? String(b.day) : "" };
  return (
    `<form method="post" action="${BIRTHDAYS}/save">${error}<input type="hidden" name="who" value="${personKey(name)}"><div class="card cd bd">` +
    select("month", "Month", MONTHS.map((m, i) => [String(i + 1), m]), v.month) +
    select("day", "Day", Array.from({ length: 31 }, (_, i) => [String(i + 1), String(i + 1)]), v.day) +
    `</div><p class="note">The countdown shows by itself every year, from the 1st of the month to the day.</p>` +
    `<button type="submit" class="btn main">Save</button>` +
    (b ? `<div class="row-del"><button type="submit" class="btn danger" formaction="${BIRTHDAYS}/remove" formnovalidate>Remove</button></div>` : "") +
    `</form>${cancelTo(BIRTHDAYS)}`
  );
}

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
        (all.names.length ? `<ul class="list">${all.names.map((n) => row(n, saved[n], today, all.read && !all.here.has(n))).join("")}</ul>` : ""),
      "Birthdays",
      "Birthdays",
    );
  }

  const who = (posted ?? url.searchParams).get("who") ?? "";
  const name = all.names.find((n) => personKey(n) === who);
  if (path === "/person" && !posted) return name === undefined ? seeList(all.read ? "no_person" : "no_people") : frame.page(200, form(name, saved[name]), `${name}'s birthday`, "Birthday");
  if (!posted || !["/save", "/remove", "/remove/commit"].includes(path)) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (name === undefined) return seeList(all.read ? "no_person" : "no_people");

  if (path === "/save") {
    const typed = { month: posted.get("month") ?? "", day: posted.get("day") ?? "" };
    const b = checkBirthday(typed.month, typed.day);
    const outcome = b ? await room.setBirthday(name, b) : "bad_birthday";
    frame.audit("birthday", outcome);
    if (outcome === "ok") return seeList("saved");
    if (outcome === "bad_birthday") return frame.page(400, form(name, saved[name], typed, frame.errorBox(outcome)), `${name}'s birthday`, "Birthday");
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
