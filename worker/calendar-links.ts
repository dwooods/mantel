/**
 * Calendars from a link (David, 2026-12-03/04): a phone page where anyone in the family pastes a calendar link
 * (a school, team or holiday calendar), picks whose it is, sees what will happen and adds it to Skylight, so it
 * shows on the wall and on Skylight's own devices. It also lists those calendars, changes whose they are and
 * removes them. Writes go through the library's feed calls (skylight-mcp 1.30.0) in the session.
 *
 * Routes, all behind Cloudflare Access (index.ts), pages only, no script (the CSP allows none):
 *   GET  /app/calendar-links                 the list, and the add form
 *   POST /app/calendar-links/add/preview     what adding would do (sends the link nowhere)
 *   POST /app/calendar-links/add/commit      add it
 *   POST /app/calendar-links/add/edit        back to the form with what was typed
 *   GET  /app/calendar-links/people?id=      change whose it is (form)
 *   POST /app/calendar-links/people/preview  and /people/commit
 *   GET  /app/calendar-links/remove?id=      remove: the question
 *   POST /app/calendar-links/remove/commit
 *
 * Rules:
 * - Only a signed-in person (not the display's service token). Everyone on the Family list may do everything
 *   (David, 2026-12-03).
 * - Skylight only: WRITE_BACKEND must be "skylight", as for meals. Anything else refuses.
 * - The link is a secret. It comes in only in a POST body, from a text field shown as typed (David, 2026-12-12) with
 *   autofill, autocorrect and password managers off; it is
 *   carried from the preview to the commit in the page itself (a hidden field in a no-store page) and never in an
 *   address, never stored, never logged (the audit line has the action, the outcome and the writer only), never
 *   written into an error. A calendar is shown by its name and host.
 * - Every POST must carry this Worker's own Origin. Bodies are capped.
 * - A calendar is named by the id the list returned, held only while its page is open.
 * - Subscribe and Unsubscribe each carry a one-use ticket from the session (2026-12-11). The pages run no script,
 *   so a double tap sends the commit twice; the second waits for the first and shows the same answer, and writes
 *   nothing (the live run on 2026-12-04 showed "already on the wall" after a double tap that had in fact added it).
 * - Names of calendars and people are family text: escaped on output.
 */
import type { Env } from "./env";
import { isSignedOut } from "./errors";
import { backendOf, readBody, sameOrigin } from "./events";
import { noSkylight } from "./household";
import { backTo, backWith, cancelTo, escape, renderPage } from "./page-shell";
import { sessionFor, type AddFeedOutcome, type AddFeedShown, type FeedShown, type ListedCalendar, type OnceKind, type Result, type SessionError } from "./session";

const BASE = "/app/calendar-links";
/** The list lives on the Calendars page under Settings. */
const LIST = "/app/setup?tab=calendars";
const MAX_BODY = 4096;
const FEED_ID = /^\d{1,20}$/;

/**
 * The list of calendars: one line per calendar in a single card, so a long list stays short (David, 2026-12-04:
 * the first version's card per calendar "doesn't scale"). The whole row is the tap target; Change who and Remove
 * live on the calendar's own page.
 */
export const LIST_STYLE =
  // .list, .item and the bar's place are shared (page-style.ts); a calendar's address may be long, so its line is cut.
  `.item-meta{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}` +
  `.count{color:var(--soft);font-weight:400}` +
  `.help h3{margin:1rem 0 .3rem;font-size:1rem}` +
  `.help dd{font-size:.95rem}`;

/**
 * These pages are listed under More's Settings on a phone, beside Skylight and Home control, so they light More
 * there and Set up in the wide sidebar (the Miro map, 2026-12-05, found them lighting Calendar).
 */
function page(status: number, body: string, heading = "Subscribed calendars"): Response {
  return renderPage(status, { title: "Subscribed calendars", heading, section: "setup", body, style: LIST_STYLE });
}

const MESSAGES: Record<string, string> = {
  invalid_feed_address: "That does not look like a calendar link. Paste the whole link once; it starts with https:// or webcal://.",
  // Why the library refused a link before sending it (skylight-mcp 1.33.0 addressReason). A reason not listed
  // here shows the general line above, never the library's own message.
  "invalid_feed_address:empty": "Paste the calendar link first.",
  "invalid_feed_address:spaces": "That link has spaces in it. Copy the whole link again and paste it with no spaces or line breaks.",
  "invalid_feed_address:scheme": "A calendar link starts with https:// or webcal://. Copy the calendar's subscribe link and paste it here.",
  "invalid_feed_address:pasted_twice": "That looks like the link pasted twice. Clear the box and paste it once.",
  "invalid_feed_address:not_a_url": "That is not a web link. Copy the calendar's subscribe link and paste it here.",
  "invalid_feed_address:credentials": "That link has a user name or password in it, which Skylight cannot use. Look for the calendar's public subscribe link instead.",
  "invalid_feed_address:local_address": "That link only works on a home or office network, and Skylight reads calendars from its own servers. Use the calendar's public link.",
  // One message for every refused add: Skylight answers a dead host and a page that is not a calendar the same way
  // (422 "not a Calendar URL"), so Mantel cannot tell them apart (skylight-mcp captures, 2026-12-11).
  feed_rejected: "Skylight could not read that link as a calendar. Check that it is the calendar's subscribe link (often ending in .ics) and that the link still works.",
  unknown_profile: "Skylight has no one by that name. Pick people from the list.",
  not_a_feed: "That calendar is not a subscription, so it can only be changed in the Skylight app.",
  not_found: "That calendar is no longer in Skylight.",
  unsupported: "That calendar is where new events are saved, so you cannot unsubscribe from it here.",
  bad_input: "Pick at least one person.",
  no_skylight: "Subscribed calendars need Skylight, so they can't be added here.",
  skylight_off: "Subscribed calendars come from Skylight, and Mantel is running without it. They show again when that is turned off in Manage, Skylight tab.",
  rate_limited: "Too many changes in the last ten minutes. Wait a few minutes and try again.",
  person_required: "Only a signed-in person can change calendars.",
  not_configured: "The family calendar is not set up yet.",
  SKYLIGHT_SIGNED_OUT: "Can't reach Skylight right now (signed out).",
  not_confirmed: "Sent to Skylight, but the change didn't show there afterwards. Check the list before trying again.",
  outcome_unknown: "Skylight did not answer clearly. Check the list before trying again.",
  skylight_refused: "Skylight refused the change.",
  read_failed: "Couldn't read the calendars from Skylight. Try again in a minute.",
  bad_origin: "Request refused. Open this page again and retry.",
  too_large: "That is too much text.",
  stale_page: "This page is out of date, so nothing was sent. Check the list, then try again from there.",
};
const message = (code: string): string => MESSAGES[code] ?? "Couldn't reach the family calendar. Try again in a minute.";
const STATUS: Record<string, number> = {
  invalid_feed_address: 400,
  feed_rejected: 422,
  unknown_profile: 400,
  bad_input: 400,
  not_a_feed: 409,
  unsupported: 409,
  skylight_off: 409,
  not_found: 404,
  rate_limited: 429,
  person_required: 403,
  not_configured: 503,
  stale_page: 409,
};
const statusOf = (code: string): number => STATUS[code.split(":")[0]!] ?? 503;
/** The message to show for an error: the refused link's reason when there is a line for it, else the code. */
const errorKey = (e: SessionError): string => (e.code === "invalid_feed_address" && e.reason && MESSAGES[`${e.code}:${e.reason}`] ? `${e.code}:${e.reason}` : e.code);
const errorBox = (code: string): string => `<p class="error">${escape(message(code))}</p>`;

/** "https://calendar.example.com" reads as "calendar.example.com". */
const site = (host: string): string => host.replace(/^[a-z]+:\/\//i, "");
const whose = (people: string[]): string => (people.length ? people.map(escape).join(", ") : "No one (shown under its own name)");

type Session = NonNullable<ReturnType<typeof sessionFor>>;

/** The session when writes are allowed here, or the reason they are not. */
function ready(env: Env, user: string | null): { session: Session } | { code: string } {
  if (user === null) return { code: "person_required" };
  if (backendOf(env) !== "skylight") return { code: "not_configured" };
  const session = sessionFor(env);
  return session ? { session } : { code: "not_configured" };
}

/** A session call, with a thrown RPC error or a signed-out error turned into a code. */
async function run<T>(call: () => Promise<Result<T>>, commit: boolean): Promise<Result<T>> {
  try {
    const r = await call();
    if (!r.ok && isSignedOut(r.error)) return { ok: false, error: { name: "AuthenticationError", code: "SKYLIGHT_SIGNED_OUT" } };
    return r;
  } catch {
    return { ok: false, error: { name: "Error", code: commit ? "outcome_unknown" : "SKYLIGHT_UNAVAILABLE" } };
  }
}

function audit(action: string, outcome: string, user: string | null, repeat = false): void {
  console.log(JSON.stringify({ mantel: "calendar-link-write", action, outcome, user, ...(repeat ? { repeat: true } : {}) }));
}

/** A one-use ticket for a commit page, as a hidden field, or null when the session could not give one. */
async function ticketField(session: Session, kind: OnceKind): Promise<string | null> {
  try {
    const ticket = await session.issueOnce(kind);
    return `<input type="hidden" name="once" value="${escape(ticket)}">`;
  } catch {
    return null;
  }
}
const isRepeat = (r: unknown): boolean => (r as { repeat?: unknown }).repeat === true;

async function peopleOf(session: Session): Promise<string[] | null> {
  const r = await run(() => session.profiles(), false);
  return r.ok ? r.data.map((p) => p.label).filter((l) => typeof l === "string" && l.trim() !== "") : null;
}

function chips(all: string[], picked: string[]): string {
  if (all.length === 0) return `<p class="note">Skylight has no people to pick.</p>`;
  const on = new Set(picked.map((p) => p.toLowerCase()));
  return `<div class="chips">${all.map((name) => `<label class="chip"><input type="checkbox" name="people" value="${escape(name)}"${on.has(name.toLowerCase()) ? " checked" : ""}>${escape(name)}</label>`).join("")}</div>`;
}

const linkField = (value: string): string =>
  `<label class="field"><span class="field-label">Calendar link</span>` +
  // Shown as typed (David's card, 2026-12-12: "Show it as plain text"), so a bad paste can be seen and fixed, and
  // password managers stop offering to save it. Still never stored, logged or shown after the preview; no autofill
  // history, autocorrect or password-manager capture.
  `<input type="text" inputmode="url" name="link" value="${escape(value)}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore data-bwignore required></label>` +
  `<p class="note">Paste the calendar's subscribe link (https:// or webcal://). Anyone with it can see that calendar, so it is only sent to Skylight and never kept.</p>`;

/**
 * Where each service keeps its subscribe link (David, 2026-12-04, after Skylight's own "Sync Calendar" menu).
 * Google and Outlook are account sign-ins and stay in the Skylight app. Steps checked against each service's help 2026-12-04.
 */
const WHERE_HELP =
  // Always open, never folded (David, 2026-12-07: "yes open as well", after the Home tab lost its folds).
  `<div class="help"><h3>Where's the link?</h3><dl>` +
  `<dt>TeamSnap</dt><dd>On a computer, sign in at go.teamsnap.com (the phone app has no link). Schedule tab, Settings, Sync Calendar / Export. Copy the Full Calendar or Games Only link.</dd>` +
  `<dt>Cozi</dt><dd>In the Cozi app: Family tab, Settings, Shared Cozi Calendars. Share all events or one person's, then Copy Cozi URL.</dd>` +
  `<dt>iPhone (iCloud)</dt><dd>Calendar app, Calendars, the ⓘ beside the calendar. Turn on Public Calendar, then Share Link, then Copy.</dd>` +
  `<dt>School or league website</dt><dd>Look for Subscribe, iCal, or a link ending in .ics.</dd>` +
  `<dt>Google or Outlook</dt><dd>Add those in the Skylight app (they need a sign-in). They then show in the list above.</dd>` +
  `</dl></div>`;

function addForm(people: string[], link = "", picked: string[] = [], error?: string): string {
  return (
    `<form method="post" action="${BASE}/add/preview" class="card"><h2>Subscribe to a calendar</h2>${error ? errorBox(error) : ""}${linkField(link)}${WHERE_HELP}` +
    `<fieldset><legend class="field-label">Whose is it? (optional)</legend>${chips(people, picked)}</fieldset>` +
    `<button type="submit" class="btn main">Preview</button></form>`
  );
}

/** A link calendar opens its own page; an account calendar is shown but changed in the Skylight app (David, 2026-12-04). */
function listRow(c: ListedCalendar): string {
  const name = `<span class="item-name">${escape(c.name)}</span>`;
  if (c.kind === "account") return `<li><div class="item fixed"><span class="item-text">${name}<span class="item-meta">View only here</span></span></div></li>`;
  const meta = `${escape(site(c.host))}${c.people.length ? ` · For ${c.people.map(escape).join(", ")}` : ""}`;
  return `<li><a class="item" href="${BASE}/people?id=${encodeURIComponent(c.id)}"><span class="item-text">${name}<span class="item-meta">${meta}</span></span></a></li>`;
}

/** The list with the add form below; Back from a preview returns here with the form as it was (David, 2026-12-04: Back showed the form alone). */
/**
 * The calendars in two groups, so it is plain which rows open (Gemini review, David's pick 2026-12-05): those added
 * by link, which change here, and Google's, which change in the Skylight app. An empty group is left out.
 */
function groupList(title: string, note: string, items: ListedCalendar[]): string {
  if (items.length === 0) return "";
  return `<h2>${title} <span class="count">(${items.length})</span></h2>${note ? `<p class="note">${note}</p>` : ""}<ul class="list">${items.map(listRow).join("")}</ul>`;
}

/** The list and the add form, as the Calendars page under Settings shows them (David's card, 2026-12-05: "Tabs"). */
export async function subscribedPanel(env: Env, user: string | null): Promise<string> {
  const r = ready(env, user);
  if ("code" in r) return errorBox(r.code);
  return listBody(env, r.session, "", []);
}

async function listBody(env: Env, session: Session, link: string, picked: string[]): Promise<string> {
  if (await session.fallback()) return `<p class="note">${escape(message(noSkylight(env) ? "no_skylight" : "skylight_off"))}</p>`;
  const all = await run(() => session.calendarList(), false);
  const people = (await peopleOf(session)) ?? [];
  const list = all.ok
    ? all.data.length
      ? groupList("Subscribed calendars", "", all.data.filter((c) => c.kind === "link")) +
        groupList("From Google", "Change these in the Skylight app.", all.data.filter((c) => c.kind === "account"))
      : `<p class="note">No calendars yet.</p>`
    : errorBox(all.error.code === "SKYLIGHT_SIGNED_OUT" ? "SKYLIGHT_SIGNED_OUT" : "read_failed");
  return `<p class="note">Every calendar here and in Skylight. Anyone in the family can add a school, team or holiday calendar from its link, and change or remove one added that way.</p>${list}${addForm(people, link, picked)}`;
}

async function listPage(env: Env, user: string | null, link = "", picked: string[] = []): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  return page(200, await listBody(env, r.session, link, picked));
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
const pickedOf = (form: URLSearchParams): string[] => form.getAll("people").slice(0, 10);
const hiddenPeople = (people: string[]): string => people.map((p) => `<input type="hidden" name="people" value="${escape(p)}">`).join("");

async function addPreview(env: Env, user: string | null, form: URLSearchParams): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  const link = form.get("link") ?? "";
  const picked = pickedOf(form);
  const p = await run<AddFeedShown>(() => r.session.previewAddFeed(link, picked), false);
  if (!p.ok) return page(statusOf(p.error.code), addForm((await peopleOf(r.session)) ?? [], link, picked, errorKey(p.error)));
  const facts = `<div class="card"><dl><dt>From</dt><dd>${escape(site(p.data.host))}</dd><dt>For</dt><dd>${whose(p.data.people)}</dd></dl></div>`;
  const back = backWith(`${BASE}/add/edit`, `<input type="hidden" name="link" value="${escape(link)}">${hiddenPeople(picked)}`, "Edit");
  if (p.data.alreadySynced) {
    const ex = p.data.existing;
    const there = ex
      ? `<div class="card"><h2>${escape(ex.name)}</h2><dl><dt>From</dt><dd>${escape(site(ex.host))}</dd><dt>For</dt><dd>${whose(ex.people)}</dd></dl></div>`
      : facts;
    const main = ex && FEED_ID.test(ex.id) ? `<a class="btn main" href="${BASE}/people?id=${encodeURIComponent(ex.id)}">Change People</a>` : `<a class="btn main" href="${LIST}">View List</a>`;
    return page(200, `<p class="done">You are already subscribed to that calendar.</p>${there}<p class="note">Nothing will change.</p><div class="bar">${main}</div>${back}`, "Already subscribed");
  }
  const once = await ticketField(r.session, "feed-add");
  if (once === null) return page(503, `${errorBox("SKYLIGHT_UNAVAILABLE")}${back}`);
  return page(
    200,
    `${facts}<p class="note">Skylight will read the calendar and name it. Its events show here and in Skylight.</p>` +
      `<form method="post" action="${BASE}/add/commit">${once}<input type="hidden" name="link" value="${escape(link)}">${hiddenPeople(picked)}<div class="bar"><button type="submit" class="btn main">Subscribe</button></div></form>${back}`,
    "Subscribe to this calendar?",
  );
}

async function addCommit(env: Env, user: string | null, form: URLSearchParams): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  const link = form.get("link") ?? "";
  const picked = pickedOf(form);
  const c = await run<AddFeedOutcome>(() => r.session.addFeedOnce(form.get("once"), link, picked), true);
  audit("add", c.ok ? c.data.status : c.error.code, user, isRepeat(c));
  if (!c.ok) {
    if (c.error.code === "stale_page") return page(409, `${errorBox("stale_page")}<div class="bar"><a class="btn main" href="${LIST}">View List</a></div>`);
    // After an unclear answer, never offer the same add again: the list is the place to look.
    if (c.error.code === "outcome_unknown" || c.error.code === "not_confirmed") return page(502, `${errorBox(c.error.code)}<div class="bar"><a class="btn main" href="${LIST}">View List</a></div>`);
    return page(statusOf(c.error.code), addForm((await peopleOf(r.session)) ?? [], link, picked, errorKey(c.error)));
  }
  const d = c.data;
  if (d.status === "people_not_linked") {
    const fix = d.id ? `<a class="btn main" href="${BASE}/people?id=${encodeURIComponent(d.id)}">Pick People</a>` : `<a class="btn main" href="${LIST}">View List</a>`;
    return page(502, `<p class="done">Subscribed, but who it is for did not save.</p><p>The calendar is added. Pick who it is for again.</p><div class="bar">${fix}</div>`, "Almost done");
  }
  const name = d.name ? escape(d.name) : "That calendar";
  const already = d.status === "already_synced";
  return page(
    200,
    `<p class="done">${already ? `${name} was already subscribed.` : `Subscribed to ${d.name ? escape(d.name) : "the calendar"}.`}</p>` +
      `<div class="card"><dl><dt>From</dt><dd>${escape(site(d.host))}</dd><dt>For</dt><dd>${whose(d.people)}</dd></dl></div>` +
      (already ? `<p class="note">Nothing was changed. To change whose it is, tap it in the list.</p>` : `<p class="note">Its events can take a minute to show.</p>`) +
      `<div class="bar"><a class="btn main" href="${LIST}">Done</a></div>`,
    already ? "Already subscribed" : "Subscribed",
  );
}

async function addEdit(env: Env, user: string | null, form: URLSearchParams): Promise<Response> {
  return listPage(env, user, form.get("link") ?? "", pickedOf(form));
}

const idOf = (value: string | null): string | null => (value !== null && FEED_ID.test(value) ? value : null);

/** A calendar's own page, opened from its row: whose it is, and Remove. */
function peopleForm(f: FeedShown, all: string[], picked: string[], error?: string): string {
  return (
    `<p class="note">From ${escape(site(f.host))}</p>` +
    `<form method="post" action="${BASE}/people/preview" class="card">${error ? errorBox(error) : ""}` +
    `<input type="hidden" name="id" value="${escape(f.id)}"><fieldset><legend class="field-label">Who is it for?</legend>${chips(all, picked)}</fieldset>` +
    `<button type="submit" class="btn main">Preview</button></form>` +
    `<a class="btn danger" href="${BASE}/remove?id=${encodeURIComponent(f.id)}">Unsubscribe</a>${cancelTo(LIST)}`
  );
}

async function feedById(session: Session, id: string): Promise<Result<FeedShown>> {
  const r = await run(() => session.feeds(), false);
  if (!r.ok) return r;
  const f = r.data.find((x) => x.id === id);
  return f ? { ok: true, data: f } : { ok: false, error: { name: "MantelWriteError", code: "not_found" } };
}

async function peopleStart(env: Env, user: string | null, id: string | null): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  if (id === null) return page(404, errorBox("not_found"));
  const f = await feedById(r.session, id);
  if (!f.ok) return page(statusOf(f.error.code), `${errorBox(f.error.code)}${backTo(LIST, "Calendars")}`);
  return page(200, peopleForm(f.data, (await peopleOf(r.session)) ?? [], f.data.people), f.data.name);
}

async function peoplePreview(env: Env, user: string | null, form: URLSearchParams): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  const id = idOf(form.get("id"));
  if (id === null) return page(404, errorBox("not_found"));
  const picked = pickedOf(form);
  const p = await run(() => r.session.previewSetFeedPeople(id, picked), false);
  if (!p.ok) {
    const f = await feedById(r.session, id);
    if (!f.ok) return page(statusOf(p.error.code), `${errorBox(p.error.code)}${backTo(LIST, "Calendars")}`);
    return page(statusOf(p.error.code), peopleForm(f.data, (await peopleOf(r.session)) ?? [], picked, p.error.code), f.data.name);
  }
  const { feed, people, changes } = p.data;
  const facts = `<div class="card"><h2>${escape(feed.name)}</h2><dl><dt>Now for</dt><dd>${whose(feed.people)}</dd><dt>Change to</dt><dd>${whose(people)}</dd></dl></div>`;
  if (!changes) return page(200, `${facts}<p class="note">That is who it is for already. Nothing to change.</p><div class="bar"><a class="btn main" href="${LIST}">Done</a></div>`, "No change");
  return page(
    200,
    `${facts}<form method="post" action="${BASE}/people/commit"><input type="hidden" name="id" value="${escape(id)}">${hiddenPeople(picked)}<div class="bar"><button type="submit" class="btn main">Save</button></div></form>` +
      backTo(`${BASE}/people?id=${encodeURIComponent(id)}`, "Edit"),
    "Change who it is for?",
  );
}

async function peopleCommit(env: Env, user: string | null, form: URLSearchParams): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  const id = idOf(form.get("id"));
  if (id === null) return page(404, errorBox("not_found"));
  const c = await run(() => r.session.setFeedPeople(id, pickedOf(form)), true);
  audit("people", c.ok ? "ok" : c.error.code, user);
  if (!c.ok) return page(statusOf(c.error.code), `${errorBox(c.error.code)}<div class="bar"><a class="btn main" href="${LIST}">View List</a></div>`);
  return page(200, `<div class="card"><h2>${escape(c.data.name)}</h2><dl><dt>For</dt><dd>${whose(c.data.people)}</dd></dl></div><div class="bar"><a class="btn main" href="${LIST}">Done</a></div>`, "Saved");
}

async function removeStart(env: Env, user: string | null, id: string | null): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  if (id === null) return page(404, errorBox("not_found"));
  const p = await run(() => r.session.previewRemoveFeed(id), false);
  if (!p.ok) return page(statusOf(p.error.code), `${errorBox(p.error.code)}${backTo(LIST, "Calendars")}`);
  const once = await ticketField(r.session, "feed-remove");
  if (once === null) return page(503, `${errorBox("SKYLIGHT_UNAVAILABLE")}${backTo(LIST, "Calendars")}`);
  return page(
    200,
    `<div class="card"><h2>${escape(p.data.name)}</h2><dl><dt>From</dt><dd>${escape(site(p.data.host))}</dd><dt>For</dt><dd>${whose(p.data.people)}</dd></dl></div>` +
      `<p>Its events leave this calendar and Skylight. To get them back, subscribe again.</p>` +
      `<form method="post" action="${BASE}/remove/commit">${once}<input type="hidden" name="id" value="${escape(id)}"><div class="bar"><button type="submit" class="btn main danger">Unsubscribe</button></div></form>${cancelTo(LIST)}`,
    "Unsubscribe from this calendar?",
  );
}

async function removeCommit(env: Env, user: string | null, form: URLSearchParams): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  const id = idOf(form.get("id"));
  if (id === null) return page(404, errorBox("not_found"));
  const c = await run(() => r.session.removeFeedOnce(form.get("once"), id), true);
  audit("remove", c.ok ? "ok" : c.error.code, user, isRepeat(c));
  if (!c.ok) return page(statusOf(c.error.code), `${errorBox(c.error.code)}<div class="bar"><a class="btn main" href="${LIST}">View List</a></div>`);
  return page(200, `<p>Its events are gone.</p><div class="bar"><a class="btn main" href="${LIST}">Done</a></div>`, "Unsubscribed");
}

/** `user` is the signed-in person from Access, or null (a service token, or no person). */
export async function handleCalendarLinks(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  const get = (fn: () => Promise<Response>): Promise<Response> | Response =>
    request.method === "GET" ? fn() : new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  const params = new URL(request.url).searchParams;
  if (pathname === BASE) return get(() => listPage(env, user));
  if (pathname === `${BASE}/people`) return get(() => peopleStart(env, user, idOf(params.get("id"))));
  if (pathname === `${BASE}/remove`) return get(() => removeStart(env, user, idOf(params.get("id"))));
  const posts: Record<string, (env: Env, user: string | null, form: URLSearchParams) => Promise<Response>> = {
    [`${BASE}/add/preview`]: addPreview,
    [`${BASE}/add/commit`]: addCommit,
    [`${BASE}/add/edit`]: addEdit,
    [`${BASE}/people/preview`]: peoplePreview,
    [`${BASE}/people/commit`]: peopleCommit,
    [`${BASE}/remove/commit`]: removeCommit,
  };
  const handler = posts[pathname];
  if (!handler) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const p = await posted(request);
  if (p instanceof Response) return p;
  return handler(env, user, p.form);
}
