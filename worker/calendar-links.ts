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
 * - The link is a secret. It comes in only in a POST body, from a password-type field with autofill off; it is
 *   carried from the preview to the commit in the page itself (a hidden field in a no-store page) and never in an
 *   address, never stored, never logged (the audit line has the action, the outcome and the writer only), never
 *   written into an error. A calendar is shown by its name and host.
 * - Every POST must carry this Worker's own Origin. Bodies are capped.
 * - A calendar is named by the id the list returned, held only while its page is open.
 * - Names of calendars and people are family text: escaped on output.
 */
import type { Env } from "./env";
import { isSignedOut } from "./errors";
import { backendOf, readBody, sameOrigin } from "./events";
import { PAGE_STYLE } from "./page-style";
import { sessionFor, type AddFeedOutcome, type AddFeedShown, type FeedShown, type ListedCalendar, type Result } from "./session";

const BASE = "/app/calendar-links";
const MAX_BODY = 4096;
const FEED_ID = /^\d{1,20}$/;

const PAGE_HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

const escape = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * The list of calendars: one line per calendar in a single card, so a long list stays short (David, 2026-12-04:
 * the first version's card per calendar "doesn't scale"). The whole row is the tap target; Change who and Remove
 * live on the calendar's own page.
 */
const LIST_STYLE =
  `.list{list-style:none;margin:.8rem 0;padding:0;background:var(--card);border:1px solid var(--line);border-radius:.8em;overflow:hidden}` +
  `.list li+li{border-top:1px solid var(--line)}` +
  `.item{display:flex;align-items:center;gap:.75rem;min-height:3.5rem;padding:.55rem 1rem;color:var(--ink);text-decoration:none}` +
  `.item:focus-visible{outline:.15rem solid var(--accent);outline-offset:-.15rem}` +
  `.item-text{flex:1;min-width:0}.item-name{display:block;font-weight:700;overflow-wrap:anywhere}` +
  `.item-meta{display:block;color:var(--soft);font-size:.85rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}` +
  `.item.fixed::after{content:none}.item::after{content:"\\203A";color:var(--soft);font-size:1.5rem;line-height:1}` +
  `.count{color:var(--soft);font-weight:400}` +
  `.help summary{display:flex;align-items:center;min-height:2.75rem;color:var(--accent);font-weight:700;cursor:pointer}` +
  `.help dd{font-size:.95rem}`;

function page(status: number, body: string, heading = "Calendars"): Response {
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Calendars</title>` +
    `<style>${PAGE_STYLE}${LIST_STYLE}</style>` +
    `</head><body><main><h1>${escape(heading)}</h1>${body}</main></body></html>`;
  return new Response(html, { status, headers: PAGE_HEADERS });
}

const MESSAGES: Record<string, string> = {
  invalid_feed_address: "That does not look like a calendar link. Paste the whole link once; it starts with https:// or webcal://.",
  feed_rejected: "Skylight could not read that link as a calendar. Check it is the calendar's subscribe link (often ending in .ics).",
  unknown_profile: "Skylight has no one by that name. Pick people from the list.",
  not_a_feed: "That calendar was not added from a link, so it can only be changed in the Skylight app.",
  not_found: "That calendar is no longer in Skylight.",
  unsupported: "That calendar is where new events are saved, so it cannot be removed here.",
  bad_input: "Pick at least one person.",
  rate_limited: "Too many changes in the last ten minutes. Wait a few minutes and try again.",
  person_required: "Only a signed-in person can change calendars.",
  not_configured: "The family calendar is not set up yet.",
  SKYLIGHT_SIGNED_OUT: "Mantel cannot reach Skylight right now (signed out).",
  not_confirmed: "Sent to Skylight, but Mantel could not see the change there afterwards. Check the list before trying again.",
  outcome_unknown: "Skylight did not answer clearly. Check the list before trying again.",
  skylight_refused: "Skylight refused the change.",
  read_failed: "Mantel could not read the calendars from Skylight. Try again in a minute.",
  bad_origin: "Request refused. Open this page again and retry.",
  too_large: "That is too much text.",
};
const message = (code: string): string => MESSAGES[code] ?? "Mantel could not reach the family calendar. Try again in a minute.";
const STATUS: Record<string, number> = {
  invalid_feed_address: 400,
  feed_rejected: 422,
  unknown_profile: 400,
  bad_input: 400,
  not_a_feed: 409,
  unsupported: 409,
  not_found: 404,
  rate_limited: 429,
  person_required: 403,
  not_configured: 503,
};
const statusOf = (code: string): number => STATUS[code] ?? 503;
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

function audit(action: string, outcome: string, user: string | null): void {
  console.log(JSON.stringify({ mantel: "calendar-link-write", action, outcome, user }));
}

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
  `<input type="password" name="link" value="${escape(value)}" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>` +
  `<p class="note">Paste the calendar's subscribe link (https:// or webcal://). It works like a password, so it stays hidden and is only sent to Skylight.</p>`;

/**
 * Where each service keeps its subscribe link (David, 2026-12-04, after Skylight's own "Sync Calendar" menu).
 * Google and Outlook are account sign-ins and stay in the Skylight app. Steps checked against each service's help 2026-12-04.
 */
const WHERE_HELP =
  `<details class="help"><summary>Where's the link?</summary><dl>` +
  `<dt>TeamSnap</dt><dd>On a computer, sign in at go.teamsnap.com (the phone app has no link). Schedule tab, Settings, Sync Calendar / Export. Copy the Full Calendar or Games Only link.</dd>` +
  `<dt>Cozi</dt><dd>In the Cozi app: Family tab, Settings, Shared Cozi Calendars. Share all events or one person's, then Copy Cozi URL.</dd>` +
  `<dt>iPhone (iCloud)</dt><dd>Calendar app, Calendars, the ⓘ beside the calendar. Turn on Public Calendar, then Share Link, then Copy.</dd>` +
  `<dt>School or league website</dt><dd>Look for Subscribe, iCal, or a link ending in .ics.</dd>` +
  `<dt>Google or Outlook</dt><dd>Add those in the Skylight app (they need a sign-in). They then show in the list above.</dd>` +
  `</dl></details>`;

function addForm(people: string[], link = "", picked: string[] = [], error?: string): string {
  return (
    `<form method="post" action="${BASE}/add/preview" class="card"><h2>Add a calendar</h2>${error ? errorBox(error) : ""}${linkField(link)}${WHERE_HELP}` +
    `<fieldset><legend class="field-label">Whose is it? (optional)</legend>${chips(people, picked)}</fieldset>` +
    `<button type="submit" class="btn main">Check it</button></form>`
  );
}

/** A link calendar opens its own page; an account calendar is shown but changed in the Skylight app (David, 2026-12-04). */
function listRow(c: ListedCalendar): string {
  const name = `<span class="item-name">${escape(c.name)}</span>`;
  if (c.kind === "account") return `<li><div class="item fixed"><span class="item-text">${name}<span class="item-meta">From Google · change it in the Skylight app</span></span></div></li>`;
  const meta = `${escape(site(c.host))}${c.people.length ? ` · For ${c.people.map(escape).join(", ")}` : ""}`;
  return `<li><a class="item" href="${BASE}/people?id=${encodeURIComponent(c.id)}"><span class="item-text">${name}<span class="item-meta">${meta}</span></span></a></li>`;
}

async function listPage(env: Env, user: string | null): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  const all = await run(() => r.session.calendarList(), false);
  const people = (await peopleOf(r.session)) ?? [];
  const list = all.ok
    ? all.data.length
      ? `<h2>On the calendar <span class="count">(${all.data.length})</span></h2><ul class="list">${[...all.data.filter((c) => c.kind === "link"), ...all.data.filter((c) => c.kind === "account")].map(listRow).join("")}</ul>`
      : `<p class="note">No calendars yet.</p>`
    : errorBox(all.error.code === "SKYLIGHT_SIGNED_OUT" ? "SKYLIGHT_SIGNED_OUT" : "read_failed");
  return page(
    200,
    `<p class="note">Every calendar on the wall and in Skylight. Anyone in the family can add a school, team or holiday calendar from its link, and change or remove one added that way.</p>${list}${addForm(people)}`,
  );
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
  if (!p.ok) return page(statusOf(p.error.code), addForm((await peopleOf(r.session)) ?? [], link, picked, p.error.code));
  const facts = `<div class="card"><dl><dt>From</dt><dd>${escape(site(p.data.host))}</dd><dt>For</dt><dd>${whose(p.data.people)}</dd></dl></div>`;
  const back = `<form method="post" action="${BASE}/add/edit"><input type="hidden" name="link" value="${escape(link)}">${hiddenPeople(picked)}<button type="submit" class="btn">Back</button></form>`;
  if (p.data.alreadySynced) {
    const ex = p.data.existing;
    const there = ex
      ? `<div class="card"><h2>${escape(ex.name)}</h2><dl><dt>From</dt><dd>${escape(site(ex.host))}</dd><dt>For</dt><dd>${whose(ex.people)}</dd></dl></div>`
      : facts;
    const main = ex && FEED_ID.test(ex.id) ? `<a class="btn main" href="${BASE}/people?id=${encodeURIComponent(ex.id)}">Change who it is for</a>` : `<a class="btn main" href="${BASE}">See the list</a>`;
    return page(200, `<p class="done">That calendar is already on the wall.</p>${there}<p class="note">Nothing will be added.</p>${back}<div class="bar">${main}</div>`, "Already added");
  }
  return page(
    200,
    `${facts}<p class="note">Skylight will read the calendar and name it. Its events show on the wall and in Skylight.</p>${back}` +
      `<form method="post" action="${BASE}/add/commit"><input type="hidden" name="link" value="${escape(link)}">${hiddenPeople(picked)}<div class="bar"><button type="submit" class="btn main">Add it</button></div></form>`,
    "Add this calendar?",
  );
}

async function addCommit(env: Env, user: string | null, form: URLSearchParams): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  const link = form.get("link") ?? "";
  const picked = pickedOf(form);
  const c = await run<AddFeedOutcome>(() => r.session.addFeed(link, picked), true);
  audit("add", c.ok ? c.data.status : c.error.code, user);
  if (!c.ok) {
    // After an unclear answer, never offer the same add again: the list is the place to look.
    if (c.error.code === "outcome_unknown" || c.error.code === "not_confirmed") return page(502, `${errorBox(c.error.code)}<div class="bar"><a class="btn main" href="${BASE}">See the list</a></div>`);
    return page(statusOf(c.error.code), addForm((await peopleOf(r.session)) ?? [], link, picked, c.error.code));
  }
  const d = c.data;
  if (d.status === "people_not_linked") {
    const fix = d.id ? `<a class="btn main" href="${BASE}/people?id=${encodeURIComponent(d.id)}">Pick who it is for</a>` : `<a class="btn main" href="${BASE}">See the list</a>`;
    return page(502, `<p class="done">Added, but who it is for did not save.</p><p>The calendar is on the wall. Pick who it is for again.</p><div class="bar">${fix}</div>`, "Almost done");
  }
  const name = d.name ? escape(d.name) : "That calendar";
  const already = d.status === "already_synced";
  return page(
    200,
    `<p class="done">${already ? `${name} was already on the wall.` : `Added ${d.name ? escape(d.name) : "the calendar"}.`}</p>` +
      `<div class="card"><dl><dt>From</dt><dd>${escape(site(d.host))}</dd><dt>For</dt><dd>${whose(d.people)}</dd></dl></div>` +
      (already ? `<p class="note">Nothing was changed. To change whose it is, use Change who on the list.</p>` : `<p class="note">Its events can take a minute to show on the wall.</p>`) +
      `<div class="bar"><a class="btn main" href="${BASE}">Done</a></div>`,
    already ? "Already added" : "Added",
  );
}

async function addEdit(env: Env, user: string | null, form: URLSearchParams): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  return page(200, addForm((await peopleOf(r.session)) ?? [], form.get("link") ?? "", pickedOf(form)));
}

const idOf = (value: string | null): string | null => (value !== null && FEED_ID.test(value) ? value : null);

/** A calendar's own page, opened from its row: whose it is, and Remove. */
function peopleForm(f: FeedShown, all: string[], picked: string[], error?: string): string {
  return (
    `<p class="note">From ${escape(site(f.host))}</p>` +
    `<form method="post" action="${BASE}/people/preview" class="card">${error ? errorBox(error) : ""}` +
    `<input type="hidden" name="id" value="${escape(f.id)}"><fieldset><legend class="field-label">Who is it for?</legend>${chips(all, picked)}</fieldset>` +
    `<button type="submit" class="btn main">Check it</button></form>` +
    `<a class="btn" href="${BASE}/remove?id=${encodeURIComponent(f.id)}">Remove this calendar</a><a class="btn" href="${BASE}">Back</a>`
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
  if (!f.ok) return page(statusOf(f.error.code), `${errorBox(f.error.code)}<a class="btn" href="${BASE}">Back</a>`);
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
    if (!f.ok) return page(statusOf(p.error.code), `${errorBox(p.error.code)}<a class="btn" href="${BASE}">Back</a>`);
    return page(statusOf(p.error.code), peopleForm(f.data, (await peopleOf(r.session)) ?? [], picked, p.error.code), f.data.name);
  }
  const { feed, people, changes } = p.data;
  const facts = `<div class="card"><h2>${escape(feed.name)}</h2><dl><dt>Now for</dt><dd>${whose(feed.people)}</dd><dt>Will be for</dt><dd>${whose(people)}</dd></dl></div>`;
  if (!changes) return page(200, `${facts}<p class="note">That is who it is for already. Nothing to change.</p><div class="bar"><a class="btn main" href="${BASE}">Done</a></div>`, "No change");
  return page(
    200,
    `${facts}<a class="btn" href="${BASE}/people?id=${encodeURIComponent(id)}">Back</a>` +
      `<form method="post" action="${BASE}/people/commit"><input type="hidden" name="id" value="${escape(id)}">${hiddenPeople(picked)}<div class="bar"><button type="submit" class="btn main">Save</button></div></form>`,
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
  if (!c.ok) return page(statusOf(c.error.code), `${errorBox(c.error.code)}<div class="bar"><a class="btn main" href="${BASE}">See the list</a></div>`);
  return page(200, `<p class="done">Saved.</p><div class="card"><h2>${escape(c.data.name)}</h2><dl><dt>For</dt><dd>${whose(c.data.people)}</dd></dl></div><div class="bar"><a class="btn main" href="${BASE}">Done</a></div>`, "Saved");
}

async function removeStart(env: Env, user: string | null, id: string | null): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  if (id === null) return page(404, errorBox("not_found"));
  const p = await run(() => r.session.previewRemoveFeed(id), false);
  if (!p.ok) return page(statusOf(p.error.code), `${errorBox(p.error.code)}<a class="btn" href="${BASE}">Back</a>`);
  return page(
    200,
    `<div class="card"><h2>${escape(p.data.name)}</h2><dl><dt>From</dt><dd>${escape(site(p.data.host))}</dd><dt>For</dt><dd>${whose(p.data.people)}</dd></dl></div>` +
      `<p>Its events leave the wall and Skylight. To get them back, add the link again.</p><a class="btn" href="${BASE}">Back</a>` +
      `<form method="post" action="${BASE}/remove/commit"><input type="hidden" name="id" value="${escape(id)}"><div class="bar"><button type="submit" class="btn main">Remove</button></div></form>`,
    "Remove this calendar?",
  );
}

async function removeCommit(env: Env, user: string | null, form: URLSearchParams): Promise<Response> {
  const r = ready(env, user);
  if ("code" in r) return page(statusOf(r.code), errorBox(r.code));
  const id = idOf(form.get("id"));
  if (id === null) return page(404, errorBox("not_found"));
  const c = await run(() => r.session.removeFeed(id), true);
  audit("remove", c.ok ? "ok" : c.error.code, user);
  if (!c.ok) return page(statusOf(c.error.code), `${errorBox(c.error.code)}<div class="bar"><a class="btn main" href="${BASE}">See the list</a></div>`);
  return page(200, `<p class="done">Removed.</p><p>Its events are gone from the wall.</p><div class="bar"><a class="btn main" href="${BASE}">Done</a></div>`, "Removed");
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
