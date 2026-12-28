/**
 * The house guide on the phone (David, 2026-12-27: "There is usually 1 page we create, the contacts, things that need to get
 * done and when they need to get done"; anyone in the family edits it). Who is here on top, then the page as a sitter reads
 * it: contacts, instructions, the to-do list, in three blocks that look the same, each with its own Edit or Add beside its
 * name (David, 2026-12-28); then the guest Wi-Fi and the Google Doc. The round + is not here: with three blocks it does not
 * say which it adds to. A task's row opens its own page to change or delete it. A list Mantel keeps
 * itself saves in one tap, no preview; a delete asks first. Nothing here touches Skylight.
 *
 * Apple's guidelines used: a switch lives in a list row and says what it affects (toggles); short row text, with the detail
 * behind the row (lists and tables); a text view for text that is long and edited (text views); choices before typing, and
 * a password field is never filled in (entering data); a toolbar button that shows its style is on (toolbars); a pop-up for one of a few fixed choices (pop-up buttons).
 *
 * Routes, all behind Cloudflare Access (index.ts):
 *   GET  /app/guide                       the page
 *   GET  /app/guide/edit?box=             contacts, or instructions (notes)
 *   GET  /app/guide/add, /change?id=      a task's forms
 *   GET  /app/guide/wifi                  the guest network's form: no script runs on it
 *   GET  /app/guide/stay                  the days of a sitter who stays longer
 *   GET  /app/guide/doc                   the Google Doc that copies the page (guide-doc.ts)
 *   POST /app/guide/sitter                the switch: the tap is the save
 *   POST /app/guide/stay/save, /stay/off
 *   POST /app/guide/edit
 *   POST /app/guide/add, /save, /delete (asks), /delete/commit
 *   POST /app/guide/wifi/save, /wifi/remove (asks), /wifi/remove/commit
 *   POST /app/guide/doc/save, /doc/update, /doc/stop (asks), /doc/stop/commit
 *
 * Rules: a signed-in person only, never the display's token; every POST carries this Worker's own Origin and a capped
 * body; a done POST answers 303, so a reload does nothing twice. The Wi-Fi password is never sent back to a page, not
 * even after a mistake in the form, and never logged.
 */
import { dayText } from "./countdowns-page";
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { guideClock, roomFor } from "./family-room";
import { DOC_TITLE, docUrl, type DocProblem } from "./guide-doc";
import { MAX_GUIDE_AHEAD, MAX_GUIDE_LINES, MAX_GUIDE_TASKS, MAX_GUIDE_TEXT, MAX_GUIDE_TITLE, taskOn, type GuideHere, type GuidePage, type GuideTask } from "./guide";
import { guideHtml } from "./guide-text";
import { backTo, cancelTo, escape, renderPage, switchRow, tapSwitch, type PageOptions } from "./page-shell";

const BASE = "/app/guide";
const WIFI = `${BASE}/wifi`;
const STAY = `${BASE}/stay`;
const DOC = `${BASE}/doc`;
/** Room for both boxes at their fullest. */
const MAX_BODY = 100_000;

/** A task form's own look, for Ask Mantel's page too. */
export const TASK_STYLE = `.g-once summary{display:flex;align-items:center;justify-content:space-between;min-height:var(--tap);color:var(--accent);font-weight:700;cursor:pointer;list-style:none}.g-once summary::-webkit-details-marker{display:none}.g-once summary::after{content:"\\203A";margin:0 .3rem 0 .8rem;font-size:1.3rem;line-height:1;transform:rotate(90deg)}.g-once[open] summary::after{transform:rotate(-90deg)}`;
const GUIDE_STYLE =
  TASK_STYLE +
  `.em{flex:none;font-size:1.6rem;line-height:1}.g-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;column-gap:1rem}.g-head a{display:inline-flex;align-items:center;min-height:var(--tap);min-width:var(--tap);justify-content:flex-end;color:var(--accent);font-weight:600;text-decoration:none}.g-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.g-sub{margin:.7rem 0 0;font-size:1.1rem;line-height:1.3;overflow-wrap:anywhere}.g-done{font-weight:600}.g-empty{margin:0;color:var(--soft)}.g-tasks{margin:0}.card:has(>.g-tasks){padding-bottom:.4rem}.g-now{border-bottom:1px solid var(--line);padding-bottom:.7rem}.g-now .switch-row{margin:0}.g-now .note{margin:0}.g-part+.g-part{border-top:1px solid var(--line);margin-top:.9rem;padding-top:.3rem}.g-part h3{margin:0;font-size:1.2rem;line-height:1.3}.g-head+.g-sub{margin-top:0}.card:has(>.g-part:last-child>.g-tasks){padding-bottom:.4rem}.g-steps{margin:0 0 1rem;padding-left:1.4rem}.g-steps li{margin:.5rem 0}` +
  // The two boxes with their Bold and Heading buttons (guide-edit-script.ts). The buttons stay in view over a long page.
  `textarea[hidden]{display:none}.fmt{position:sticky;top:calc(env(safe-area-inset-top) + 3.1rem);z-index:1;display:flex;flex-wrap:wrap;gap:.5rem;padding:.4rem 0 .3rem;background:var(--paper)}.fmt button{min-height:var(--tap);min-width:var(--tap);padding:0 1rem;border:1px solid var(--edge);border-radius:var(--r-s);background:var(--card);color:var(--ink);font:inherit;cursor:pointer}.fmt button.fmt-b{font-weight:800}.fmt button.fmt-h{font-weight:700;font-size:1.15rem}.fmt button[aria-pressed=true]{background:var(--fill);border-color:var(--fill);color:var(--on-fill)}.fmt button:disabled{color:var(--soft)}` +
  `.rich{padding:.55rem .8rem;background:var(--card);border:1px solid var(--edge);border-radius:var(--r-s);white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.4}.rich h3{margin:0;font-size:1.25rem;line-height:1.3}.rich.blank{position:relative}.rich.blank::before{content:attr(data-ph);position:absolute;color:var(--soft);white-space:pre-wrap;pointer-events:none}` +
  `@media (min-width:60rem){.fmt{top:0}}` +
  // Only the fields the picked "When" uses show. Without :has() they all do, and the room drops what does not belong.
  `@supports selector(:has(*)){form:has(input[name=open]:checked) .g-pass{display:none}}` +
  `.row-del{display:flex;justify-content:flex-end;margin-top:1.2rem}.row-del .btn{width:auto;min-height:var(--tap);padding:0 1.2rem;font-size:var(--t-small)}.hint{display:block;color:var(--soft);font-size:var(--t-small);margin-top:.2rem}`;

const page = (status: number, body: string, heading = "House guide", more: Partial<PageOptions> = {}): Response => renderPage(status, { title: heading, heading, section: "guide", body, style: GUIDE_STYLE, ...more });

const PROBLEMS: Record<string, [status: number, words: string]> = {
  person_required: [403, "Only a signed-in person can change the house guide."],
  not_configured: [503, "The house guide isn't set up yet."],
  store_failed: [503, "Couldn't reach the house guide. Try again in a minute."],
  bad_origin: [403, "Request refused. Open this page again and retry."],
  too_large: [413, "That is too much text."],
  not_found: [404, "That one is gone. Someone may have deleted it."],
  bad_title: [400, `Type what to do, up to ${MAX_GUIDE_TITLE} letters a line.`],
  too_long: [400, `That is too long. Keep each box under ${MAX_GUIDE_TEXT.toLocaleString("en-US")} letters.`],
  bad_stay: [400, "Pick a first and a last day, from today to a year ahead."],
  bad_both: [400, "Pick days of the week or one date, not both."],
  bad_date: [400, "Pick a date from today to a year ahead."],
  bad_time: [400, "Pick a time, or leave it blank."],
  bad_input: [400, "That didn't work. Open this page again and retry."],
  too_many: [409, `The list holds ${MAX_GUIDE_TASKS} tasks. Delete some first.`],
  bad_link: [400, "Paste the Doc's link. It starts with https://docs.google.com/document/"],
  bad_wifi_name: [400, "Type the network's name as it shows on a phone, with no space at either end."],
  bad_wifi_password: [400, "Type the password: 8 to 63 letters, with no space at either end."],
};
const problem = (code: string): [number, string] => PROBLEMS[code] ?? PROBLEMS.store_failed!;
const errorBox = (code: string): string => `<p class="error">${escape(problem(code)[1])}</p>`;
const DONE: Record<string, string> = { stay: "Days saved.", added: "Added.", saved: "Saved.", deleted: "Deleted.", wifi: "Guest Wi-Fi saved.", nowifi: "Guest Wi-Fi removed.", nodoc: "Mantel stopped updating the Google Doc." };

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "7:30 AM" for "07:30". */
function clock(time: string): string {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** "Every day, 7:30 AM", "Mon and Thu", "Today". */
export function whenWords(i: Pick<GuideTask, "when" | "days" | "date" | "time">, today: string): string {
  const day =
    i.when === "weekly" ? (i.days ?? []).map((d) => DAYS[d]).join(", ").replace(/, (\w+)$/, " and $1")
    : i.when === "once" ? (i.date === today ? "Today" : dayText(i.date ?? ""))
    : "Every day";
  return i.time ? `${day}, ${clock(i.time)}` : day;
}

const stayWords = (s: { from: string; to: string }): string => (s.from === s.to ? dayText(s.from) : `${dayText(s.from)} to ${dayText(s.to)}`);

/** Until when a sitter is here today, or null when none is. The later of the two, when the switch and the days are both on. */
export function hereWords(h: GuideHere, today: string): string | null {
  const stay = h.housesitter && h.housesitter.from <= today ? h.housesitter.to : null;
  if (stay && (!h.babysitter || stay >= h.babysitter.slice(0, 10))) return stay === today ? "On through today" : `On through ${dayText(stay)}`;
  return h.babysitter ? `On until 6 AM ${h.babysitter.slice(0, 10) === today ? "today" : "tomorrow"}` : null;
}

interface Draft {
  title: string;
  days: string[];
  date: string;
  time: string;
}
const BLANK: Draft = { title: "", days: [], date: "", time: "" };
const draftOf = (t: GuideTask): Draft => ({ title: t.title, days: (t.days ?? []).map(String), date: t.date ?? "", time: t.time ?? "" });
const typed = (f: URLSearchParams): Draft => ({ title: f.get("title") ?? "", days: f.getAll("day"), date: f.get("date") ?? "", time: f.get("time") ?? "" });

const hidden = (name: string, value: string): string => `<input type="hidden" name="${name}" value="${escape(value)}">`;

function fields(d: Draft, today: string, adding: boolean): string {
  const last = new Date(Date.parse(`${today}T12:00:00Z`) + MAX_GUIDE_AHEAD * 86_400_000).toISOString().slice(0, 10);
  return (
    (adding
      ? `<label class="field"><span class="field-label">What to do</span><textarea name="title" rows="3" placeholder="Trash out on Thursday&#10;Feed the dog at 7:30 AM" autocomplete="off" required>\n${escape(d.title)}</textarea><span class="hint">Put each task on its own line. You can type its day and time too.</span></label>`
      : `<label class="field"><span class="field-label">What to do</span><input type="text" name="title" value="${escape(d.title)}" maxlength="${MAX_GUIDE_TITLE}" autocomplete="off" required></label>`) +
    `<fieldset class="field"><legend class="field-label">Which days</legend><div class="chips">${DAYS.map((n, k) => `<label class="chip"><input type="checkbox" name="day" value="${k}"${d.days.includes(String(k)) ? " checked" : ""}>${n}</label>`).join("")}</div><span class="hint">It repeats every week. Pick none for every day.</span></fieldset>` +
    `<label class="field"><span class="field-label">Time (optional)</span><input type="time" name="time" value="${escape(d.time)}"></label>` +
    // Rare in a weekly list, so out of the way: https://developer.apple.com/design/human-interface-guidelines/disclosure-controls
    `<details class="g-once"${d.date ? " open" : ""}><summary>Only on one date</summary><label class="field"><span class="field-label">Date</span><input type="date" name="date" value="${escape(d.date)}" min="${today}" max="${last}"><span class="hint">It goes from the list the day after.</span></label></details>`
  );
}

const addPage = (status: number, today: string, d: Draft, error?: string): Response =>
  page(status, `<form method="post" action="${BASE}/add">${error ? errorBox(error) : ""}<div class="card">${fields(d, today, true)}</div><button type="submit" class="btn main">Add</button></form>${cancelTo(BASE)}`, "Add a task");

/** The add form with what someone asked Ask Mantel for in it (ask-page.ts), under its answer. Add adds it, as here. */
export const askedTask = (today: string, d: Draft): string => `<h2>New task</h2><form method="post" action="${BASE}/add"><div class="card">${fields(d, today, true)}</div><button type="submit" class="btn main">Add</button></form>`;

const changePage = (status: number, today: string, id: string, d: Draft, error?: string): Response =>
  page(
    status,
    `<form method="post" action="${BASE}/save">${error ? errorBox(error) : ""}${hidden("id", id)}<div class="card">${fields(d, today, false)}</div><button type="submit" class="btn main">Save</button>` +
      `<div class="row-del"><button type="submit" class="btn danger" formaction="${BASE}/delete" formnovalidate>Delete</button></div></form>${cancelTo(BASE)}`,
    "Change this",
  );

/** One box to type in or paste a page they already have: contacts, or instructions. Both, where a link names neither. */
function editPage(status: number, d: { contacts?: string | undefined; notes?: string | undefined }, error?: string): Response {
  const box = (name: string, words: string, value: string | undefined, rows: number, example: string): string =>
    // A line break first: a browser drops the first one inside a textarea.
    value === undefined ? "" : `<div class="field" id="${name}"><label class="field-label" for="${name}-box">${words}</label><textarea id="${name}-box" name="${name}" rows="${rows}" maxlength="${MAX_GUIDE_TEXT}" data-lines="${MAX_GUIDE_LINES}" data-rich placeholder="${example}">\n${escape(value)}</textarea></div>`;
  return page(
    status,
    `<form method="post" action="${BASE}/edit">${error ? errorBox(error) : ""}<div class="card">` +
      box("contacts", "Contacts", d.contacts, 6, "Avery, 555-0100&#10;Vet, 555-0123") +
      box("notes", "Instructions", d.notes, 14, "The dog eats one scoop. The food is in the pantry.&#10;The spare key is in the blue bowl.") +
      `</div><p class="note">Type it, or paste a page you already have. A web address becomes a link by itself.</p><button type="submit" class="btn main">Save</button></form>${cancelTo(BASE)}`,
    d.notes === undefined ? "Contacts" : d.contacts === undefined ? "Instructions" : "Contacts and instructions",
    { script: "/app/guide-edit.js" },
  );
}

function row(t: GuideTask, today: string, done: string | undefined): string {
  return `<li><a class="item" href="${BASE}/change?id=${encodeURIComponent(t.id)}"><span class="item-text"><span class="item-name">${escape(t.title)}</span><span class="item-meta">${escape(whenWords(t, today))}${done && taskOn(t, today) ? ` \u00b7 <span class="g-done">Done today at ${clock(done)}</span>` : ""}</span></span></a></li>`;
}

type Doc = { id: string; at: number | null; problem: DocProblem | null } | null;

/** "Dec 27 at 5:12 PM", on the household's clock. */
const stamp = (at: number, tz: string): string => {
  const p = (o: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(new Date(at)).replace(/\u202F/g, " ");
  return `${p({ month: "short", day: "numeric" })} at ${p({ hour: "numeric", minute: "2-digit" })}`;
};
const docWords = (d: Doc, tz: string): string =>
  d === null ? "Share the guide by a link, and edit it there" : d.problem !== null ? "Not up to date" : d.at === null ? "Not written yet" : `Checked ${stamp(d.at, tz)}`;

const DOC_WHY: Record<DocProblem, string> = {
  docs_off: "Google Docs isn't turned on for Mantel's Google project yet. Turn it on, wait a few minutes, then tap Update Now.",
  doc_not_shared: "Mantel can't change this Doc. In Google Docs, share it with Mantel's Google account as an Editor, then tap Update Now.",
  doc_not_found: "Google can't find this Doc. It may have been deleted. Tap Disconnect, then add a new one.",
  doc_not_ours: `This Doc has something else in it, so Mantel left it alone. If it is the guide, make its first line \u201C${DOC_TITLE}\u201D again. If not, tap Disconnect, then add a blank one.`,
  doc_too_long: `The Doc holds more than Mantel can show, so nothing was taken from it. Contacts and Instructions hold ${MAX_GUIDE_TEXT.toLocaleString("en-US")} letters each, a line of To do ${MAX_GUIDE_TITLE}, and the list ${MAX_GUIDE_TASKS}.`,
  google_signed_out: "Mantel's Google access isn't working, so the Doc can't be updated.",
  unavailable: "Couldn't reach Google. Mantel tries again by itself.",
};

function docPage(status: number, d: Doc, tz: string, link = "", error?: string): Response {
  const setUp =
    `<form method="post" action="${DOC}/save">${error ? errorBox(error) : ""}<ol class="g-steps"><li>In Google Docs, make a blank document.</li><li>Tap Share. Add Mantel's Google account as an Editor. It is the address the family calendar is shared with, ending in gserviceaccount.com.</li><li>Copy the document's link and paste it here.</li></ol>` +
    `<div class="card"><label class="field"><span class="field-label">Link to the document</span><input type="text" inputmode="url" name="link" value="${escape(link)}" maxlength="400" placeholder="https://docs.google.com/document/" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" required></label></div>` +
    `<p class="note">Mantel fills it with the contacts, instructions and to-do list. After that, change them here or in the document. Mantel never puts the Wi-Fi password in it.</p><button type="submit" class="btn main">Save</button></form>`;
  const kept = (doc: NonNullable<Doc>): string =>
    (doc.problem === null ? `<p class="done" role="status">${escape(docWords(doc, tz))}.</p>` : `<p class="error" role="alert">${DOC_WHY[doc.problem]}</p>`) +
    `<a class="btn main" href="${escape(docUrl(doc.id))}" target="_blank" rel="noopener noreferrer">Open the Google Doc</a>` +
    `<p class="note">To give it to a sitter, open it and tap Share. Add them by name as a Viewer: anyone who can open it can read your contacts.</p>` +
    `<p class="note">Change the guide here or in the document. What you type there shows on Mantel in about two minutes. Keep the title and the headings.</p>` +
    `<form method="post" action="${DOC}/update"><button type="submit" class="btn">Update Now</button><div class="row-del"><button type="submit" class="btn danger" formaction="${DOC}/stop">Disconnect</button></div></form>`;
  return page(status, d === null ? setUp + cancelTo(BASE) : kept(d) + backTo(BASE, "House guide"), "Google Doc");
}

function listPage(g: GuidePage & { done: Record<string, string>; here: GuideHere; wifi: string | null }, doc: Doc, tz: string, today: string, m: string): Response {
  const full = g.tasks.length >= MAX_GUIDE_TASKS;
  const here = hereWords(g.here, today);
  // Every block looks the same: a name, and one card for all that belongs to it (David, 2026-12-28).
  const block = (words: string, inside: string): string => `<h2>${words}</h2><div class="card">${inside}</div>`;
  /** A part of the guide's card: its name, what changes it beside the name, and what it says. */
  const part = (words: string, to: string, act: "Edit" | "Add" | null, inside: string): string =>
    `<div class="g-part"><div class="g-head"><h3>${words}</h3>${act ? `<a href="${to}" aria-label="${act === "Add" ? "Add a task" : `Edit ${words.toLowerCase()}`}">${act}</a>` : ""}</div>${inside}</div>`;
  const empty = (words: string): string => `<p class="g-empty">${words}</p>`;
  const text = (name: "contacts" | "notes", words: string, hint: string): string => part(words, `${BASE}/edit?box=${name}`, "Edit", g[name] ? guideHtml(g[name]) : empty(hint));
  return page(
    200,
    (DONE[m] ? `<p class="done" role="status">${DONE[m]}</p>` : m in PROBLEMS ? errorBox(m) : "") +
      block("Sitter", `<div class="g-now">${tapSwitch(`${BASE}/sitter`, "on", "Here now", here !== null)}<p class="note">${here === null ? "Shows the guide on Calendar until 6 AM" : escape(here)}</p></div>` +
      `<ul class="list g-tasks"><li><a class="item" href="${STAY}"><span class="item-text"><span class="item-name">Staying longer</span><span class="item-meta">${escape(g.here.housesitter ? stayWords(g.here.housesitter) : "Pick the days, and it turns itself off")}</span></span></a></li></ul>`) +
      block("Guide", text("contacts", "Contacts", "You, a neighbor, the vet") +
      text("notes", "Instructions", "Anything else they need to know") +
      part("To do", `${BASE}/add`, full ? null : "Add", g.tasks.length ? `<ul class="list g-tasks">${g.tasks.map((t) => row(t, today, g.done[t.id])).join("")}</ul>` : empty("Feed the dog every day, trash out on Thursday"))) +
      (full && m !== "too_many" ? `<p class="note">${escape(PROBLEMS.too_many![1])}</p>` : "") +
      block("Share", `<ul class="list g-tasks"><li><a class="item" href="${WIFI}"><span class="em" aria-hidden="true">\u{1F4F6}</span><span class="item-text"><span class="item-name">Guest Wi-Fi</span><span class="item-meta">${g.wifi === null ? "Add it, and a guest scans a code to join" : escape(g.wifi)}</span></span></a></li>` +
      `<li><a class="item" href="${DOC}"><span class="em" aria-hidden="true">\u{1F4C4}</span><span class="item-text"><span class="item-name">Google Doc</span><span class="item-meta">${escape(docWords(doc, tz))}</span></span></a></li></ul>`),
  );
}

/** The network's form. The saved password is never shown: changing the network means typing it again. */
function wifiPage(status: number, saved: string | null, name: string, open: boolean, error?: string): Response {
  return page(
    status,
    `<form method="post" action="${WIFI}/save" autocomplete="off">${error ? errorBox(error) : ""}<div class="card">` +
      `<label class="field"><span class="field-label">Network name</span><input type="text" name="ssid" value="${escape(name)}" maxlength="32" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" required></label>` +
      switchRow("open", "No password", open) +
      // A text field, so it can be checked while typing. It is the family's own network, typed on the family's own phone.
      `<label class="field g-pass"><span class="field-label">Password</span><input type="text" name="key" maxlength="64" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-1p-ignore data-lpignore="true">${saved !== null ? `<span class="hint">One is saved but not shown. To change anything, type it again.</span>` : ""}</label></div>` +
      `<p class="note">Mantel shows a code that joins this network, on House and in the House guide. Anyone in the kitchen can scan it, so use your guest network, not your main one.</p>` +
      `<button type="submit" class="btn main">Save</button>` +
      (saved !== null ? `<div class="row-del"><button type="submit" class="btn danger" formaction="${WIFI}/remove" formnovalidate>Remove</button></div>` : "") +
      `</form>${cancelTo(BASE)}`,
    "Guest Wi-Fi",
    { noScript: true },
  );
}

function stayPage(status: number, today: string, on: boolean, d: { from: string; to: string }, error?: string): Response {
  const last = new Date(Date.parse(`${today}T12:00:00Z`) + MAX_GUIDE_AHEAD * 86_400_000).toISOString().slice(0, 10);
  // A stay under way keeps its first day, which is before today.
  const day = (name: string, words: string, value: string): string =>
    `<label class="field"><span class="field-label">${words}</span><input type="date" name="${name}" value="${escape(value)}" min="${name === "from" && value && value < today ? escape(value) : today}" max="${last}" required></label>`;
  return page(
    status,
    `<form method="post" action="${STAY}/save">${error ? errorBox(error) : ""}<div class="card">${day("from", "First day", d.from)}${day("to", "Last day", d.to)}</div>` +
      `<p class="note">The guide is on the kitchen calendar from the first day through the last, then turns itself off.</p>` +
      `<button type="submit" class="btn main">Save</button>${on ? `<div class="row-del"><button type="submit" class="btn" formaction="${STAY}/off" formnovalidate>Remove Days</button></div>` : ""}</form>${cancelTo(BASE)}`,
    "Staying longer",
  );
}

const see = (code: string): Response => new Response(null, { status: 303, headers: { Location: `${BASE}?m=${code}`, "Cache-Control": "no-store" } });
const toDoc = (): Response => new Response(null, { status: 303, headers: { Location: DOC, "Cache-Control": "no-store" } });
const missing = (): Response => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

/** Never a word of the page or anything of the Wi-Fi: only what was done and how it ended. */
function audit(action: string, outcome: string, user: string | null): void {
  console.log(JSON.stringify({ mantel: "guide-write", action, outcome, user }));
}

const question = (what: string, words: string, action: string, fieldsHtml: string, button: string, back: string): Response =>
  page(200, `<div class="card"><h2>${what}</h2></div><p>${words}</p><form method="post" action="${action}">${fieldsHtml}<button type="submit" class="btn main danger">${button}</button></form>${cancelTo(back)}`, `${button} this?`);

export async function handleGuide(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  const url = new URL(request.url);
  const room = user === null ? null : roomFor(env);
  const refuse = (code: string): Response => page(problem(code)[0], errorBox(code));
  const code = user === null ? "person_required" : "not_configured";
  const clock = guideClock(env);
  const today = clock.slice(0, 10);
  const part = pathname.slice(BASE.length);
  const tz = env.SKYLIGHT_TIMEZONE || "UTC";
  if (request.method === "GET") {
    if (!["", "/edit", "/add", "/change", "/stay", "/wifi", "/doc"].includes(part)) return missing();
    if (!room) return refuse(code);
    try {
      if (part === "/doc") return docPage(200, await room.guideDoc(), tz);
      const g = await room.guide(clock);
      if (part === "/edit") {
        const box = url.searchParams.get("box");
        return editPage(200, box === "contacts" ? { contacts: g.contacts } : box === "notes" ? { notes: g.notes } : { contacts: g.contacts, notes: g.notes });
      }
      if (part === "/add") return g.tasks.length < MAX_GUIDE_TASKS ? addPage(200, today, BLANK) : see("too_many");
      if (part === "/wifi") return wifiPage(200, g.wifi, g.wifi ?? "", false);
      if (part === "/stay") return stayPage(200, today, g.here.housesitter !== null, g.here.housesitter ?? { from: today, to: "" });
      if (part === "/change") {
        const i = g.tasks.find((x) => x.id === url.searchParams.get("id"));
        return i ? changePage(200, today, i.id, draftOf(i)) : see("not_found");
      }
      return listPage(g, await room.guideDoc(), tz, today, url.searchParams.get("m") ?? "");
    } catch {
      return refuse("store_failed");
    }
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET, POST" } });
  if (!sameOrigin(request)) return refuse("bad_origin");
  const text = await readBody(request, MAX_BODY);
  if (text === null) return refuse("too_large");
  if (!room) return refuse(code);
  const form = new URLSearchParams(text);
  const id = form.get("id") ?? "";
  try {
    switch (part) {
      case "/sitter": {
        const to = form.get("on");
        if (to !== "on" && to !== "off") return see("bad_input");
        await room.setSitter(to === "on", clock);
        audit(`sitter_${to}`, "ok", user);
        return new Response(null, { status: 303, headers: { Location: BASE, "Cache-Control": "no-store" } });
      }
      case "/stay/save": {
        const d = { from: form.get("from") ?? "", to: form.get("to") ?? "" };
        const outcome = await room.setStay(d, clock);
        audit("stay_on", outcome, user);
        return outcome === "ok" ? see("stay") : stayPage(400, today, (await room.guide(clock)).here.housesitter !== null, d, outcome);
      }
      case "/stay/off": {
        await room.setStay(null, clock);
        audit("stay_off", "ok", user);
        return new Response(null, { status: 303, headers: { Location: BASE, "Cache-Control": "no-store" } });
      }
      case "/edit": {
        const d = { contacts: form.get("contacts") ?? undefined, notes: form.get("notes") ?? undefined };
        if (d.contacts === undefined && d.notes === undefined) return see("bad_input");
        const outcome = await room.setGuideText(d, today);
        audit("text", outcome, user);
        return outcome === "ok" ? see("saved") : editPage(400, d, outcome);
      }
      case "/add": {
        const d = typed(form);
        const outcome = await room.addTasks(d, today);
        audit("add", outcome, user);
        return outcome === "ok" ? see("added") : addPage(problem(outcome)[0], today, d, outcome);
      }
      case "/save": {
        const d = typed(form);
        const outcome = await room.editTask(id, d, today);
        audit("save", outcome, user);
        return outcome === "ok" ? see("saved") : outcome === "not_found" ? see(outcome) : changePage(problem(outcome)[0], today, id, d, outcome);
      }
      case "/delete": {
        const i = (await room.guide(clock)).tasks.find((x) => x.id === id);
        return i ? question(escape(i.title), "It goes from the to-do list for everyone. This can't be undone.", `${BASE}/delete/commit`, hidden("id", i.id), "Delete", BASE) : see("not_found");
      }
      case "/delete/commit": {
        const outcome = await room.deleteTask(id, today);
        audit("delete", outcome, user);
        return see(outcome === "ok" ? "deleted" : outcome);
      }
      case "/wifi/save": {
        const name = form.get("ssid") ?? "";
        const open = form.get("open") === "on";
        const outcome = await room.setGuestWifi({ name, password: form.get("key") ?? "", open });
        audit("wifi", outcome, user);
        return outcome === "ok" ? see("wifi") : wifiPage(problem(outcome)[0], (await room.guide(clock)).wifi, name, open, outcome);
      }
      case "/wifi/remove": {
        const { wifi } = await room.guide(clock);
        return wifi === null ? see("nowifi") : question(`\u{1F4F6} ${escape(wifi)}`, "Guests can't scan a code to join any more. The network itself doesn't change.", `${WIFI}/remove/commit`, "", "Remove", BASE);
      }
      case "/wifi/remove/commit": {
        await room.clearGuestWifi();
        audit("wifi_remove", "ok", user);
        return see("nowifi");
      }
      case "/doc/save": {
        const link = form.get("link") ?? "";
        const outcome = await room.setGuideDoc(link);
        audit("doc", outcome, user);
        return outcome === "ok" ? toDoc() : docPage(400, null, tz, link, outcome);
      }
      case "/doc/update": {
        await room.syncGuideDoc();
        audit("doc_update", "ok", user);
        return toDoc();
      }
      case "/doc/stop":
        return question("Disconnect this Google Doc?", "The document and the guide will no longer update each other. The document stays in Google Drive, and anyone it is shared with can still open it.", `${DOC}/stop/commit`, "", "Disconnect", DOC);
      case "/doc/stop/commit": {
        await room.clearGuideDoc();
        audit("doc_stop", "ok", user);
        return see("nodoc");
      }
    }
  } catch {
    audit(part.slice(1), "store_failed", user);
    return see("store_failed");
  }
  return missing();
}
