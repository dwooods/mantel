/**
 * The phone's Meals page: /app/meal-plan (David, 2026-12-04: "all the pages we can do actions on the wall"). Two weeks
 * of meals at a time, tonight's dinner first, turned back or ahead by the date in the address (David's brief,
 * 2026-12-22), and the same actions the wall offers: add a meal, change it, delete it. (/app/meals stays the JSON
 * route the wall reads.)
 *
 * Rules (project rules, the meal contract in claude/skylight-mcp-1.27.0-meals.md, ux-standards sections 6, 7 and 12):
 * - Skylight backend only, through runMealWrite: every write is a preview, then a commit that checks again, writes and
 *   reads back. Kind and people go by name and are resolved in the session; Mantel does its own duplicate check there.
 * - A meal is named only by what the list returned (id, date, version), carried in POST bodies while its pages are
 *   open, never in an address and never stored. Each step reads the day again and finds the meal by id; a changed or
 *   missing meal says so and goes back to the list.
 * - A repeating meal's scope is chosen by the person on its own step, never preselected: Only <day>, <day> and later
 *   repeats, All repeats. A detached day is its own meal and takes no scope.
 * - Adding: a one-off, or every week until an end date (at most a year after the first day; daily and weekly need an
 *   end, David 2026-11-24). The preview shows the library's own first and last days; Mantel works no dates out. The
 *   wall's fuller repeat form (every other week, monthly) stays on the wall for now.
 * - Instructions (a recipe link, steps) are one text box on both forms, as in Skylight's own form. Clearing it clears
 *   them. A one-off meal can also move to another day; a repeating one can't (Skylight's app does that).
 * - Only what was changed is sent. Titles, instructions, notes and names are family-typed: escaped, links as text. An https link in
 *   them is also offered as a button that names its site (meal-links.ts).
 * - Thumbs up or down on an open meal (meal-ratings.ts, David 2026-12-24) save on the tap and draw the meal again; they
 *   are not a Skylight write, so there is no preview. The meal is read again first, so its name is never taken from the form.
 * - Photos of the dish (meal-photos.ts, David 2026-12-24) show on the open meal, newest first. A picked photo is added at
 *   once; Remove asks first.
 * - The main action sits under the data, Back last. Add a meal sits above the list (ux-standards section 12's list
 *   exception, as on Calendar).
 */
import type { MealRepeat, MealSittingDto, OtherRepeat } from "@davidwoods/skylight-mcp";
import { FROM_ASK, fromMeals } from "./came-from";
import { dayWords, repeatWords } from "./home-words";

export { dayWords };
import type { Env } from "./env";
import { backendOf, message, peopleOf, readBody, sameOrigin, todayIn } from "./events";
import { addDays, parseDate } from "./google-events";
import { runMealWrite, type MealInput } from "./meals";
import { attentionStrip } from "./setup-status";
import { EVENT_STYLE } from "./event-row";
import { linkButtons, shownMealText } from "./meal-links";
import { roomFor } from "./family-room";
import { mealKey } from "./meal-key";
import { MEAL_KINDS } from "./meal-kinds";
import { addMealPhoto, isMealPhoto, MAX_MEAL_PHOTO, MEAL_PHOTO_STATUS, MEAL_PHOTO_STYLE, mealPhotosOf, photoCard, photosFor, wholePhoto } from "./meal-photos";
import { isVote, ratingCard, ratingCounts, ratingFor, RATING_STYLE, ratingsOf } from "./meal-ratings";
import { backTo, backWith, cancelTo, cancelWith, escape, FAILED_S, icon, LEFT_OPEN_S, renderPage, switchRow } from "./page-shell";
import { sessionFor } from "./session";
import { skylightNames } from "./texts-people";
import { pickedName, whoForm } from "./who";

const BASE = "/app/meal-plan";
const DAYS = 14;
/** How far from today the meals can be turned, in days, as on Calendar. */
const FAR = 365;
/** The library's own limit on a meal's instructions, and room for that much text as a form posts it. */
const TEXT_MAX = 5000;
const MAX_FORM = 64 * 1024;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const VERSION = /^[A-Za-z0-9_+/=:.-]{1,128}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KINDS: readonly string[] = MEAL_KINDS;
type Scope = "one" | "future" | "all";

const OWN_MESSAGES: Record<string, string> = {
  text_too_long: `Keep the instructions under ${TEXT_MAX} characters.`,
  invalid_date: "Check the day.",
  invalid_title: "Give the meal a name (one line, up to 200 characters).",
  duplicate: "That meal is already planned for that day.",
  unknown_meal_category: "There is no meal kind by that name. Pick another.",
  ambiguous_category: "Two meal kinds in Skylight share that name, so it isn't clear which you mean.",
  invalid_repeat: "Pick an end date after the first day and no more than a year later.",
  stale: "This meal changed since the page opened. Here are the meals as they are now.",
  not_found: "That meal is no longer planned.",
  scope_required: "Pick which ones first.",
  scope_not_allowed: "That choice isn't possible for this meal.",
  unsupported: "That can't be changed for this meal.",
  nothing: "Nothing was changed.",
  photo_gone: "That photo isn't on this meal any more.",
  photo_kept: "The photos can't be reached right now. Try again in a minute.",
  rating_failed: "That rating couldn't be saved. Try again in a minute.",
  person_required: "Sign in on your own phone to change meals.",
  not_confirmed: "Sent, but it didn't show afterwards. Check the meals before trying again.",
  outcome_unknown: "No clear answer came back. Check the meals before trying again.",
};
const say = (code: string): string => OWN_MESSAGES[code] ?? message(code);

const STYLE =
  EVENT_STYLE +
  RATING_STYLE +
  MEAL_PHOTO_STYLE +
  `.day{margin:1.3rem 0 .3rem;color:var(--soft);font-weight:700;font-size:var(--t-small)}.day.now b{display:inline-block;padding:.1rem .6rem;border-radius:1rem;background:var(--flame);color:var(--on-flame)}` +
  `.tonight{border:2px solid var(--flame);padding-top:1rem}.tonight h2{margin:0;font-size:var(--t-title);overflow-wrap:anywhere}.tonight .note{margin:0}` +
  // A meal's row opens it; Change beside it goes straight to the form.
  `.pair{display:flex;align-items:stretch;margin:.4rem 0;background:var(--card);border:1px solid var(--line);border-radius:var(--r-m)}.pair>:first-child{flex:1;min-width:0}.pair .ev{margin:0;border:0;background:none;height:100%}` +
  `.quick{min-width:var(--tap);height:100%;min-height:var(--tap);padding:0 1rem;border:0;border-radius:var(--r-m);background:none;color:var(--accent);font:inherit;font-weight:700;cursor:pointer}.quick:active{filter:brightness(.92)}` +
  `.two{display:flex;flex-wrap:wrap;gap:0 var(--s3)}.two>*{flex:1 1 7rem;min-width:0}` +
  `.long{white-space:pre-wrap;overflow-wrap:anywhere}`;

function page(status: number, body: string, heading = "Meals", add = false, sub = "", photos = false, refresh = 0): Response {
  return renderPage(status, { title: "Meals", heading, section: "meals", body, sub, style: STYLE, refresh, ...(photos ? { photos, script: "/app/meal-photo.js" as const } : {}), ...(add ? { add: { href: `${BASE}/add`, label: "Add Meal" } } : {}) });
}

interface Ref {
  id: string;
  date: string;
  version: string;
}

function readRef(form: URLSearchParams): Ref | null {
  const id = form.get("id") ?? "";
  const date = form.get("date") ?? "";
  const version = form.get("version") ?? "";
  return ID.test(id) && DATE.test(date) && parseDate(date) !== null && VERSION.test(version) ? { id, date, version } : null;
}

const hidden = (name: string, value: string): string => `<input type="hidden" name="${name}" value="${escape(value)}">`;
const hiddenRef = (r: Ref): string => hidden("id", r.id) + hidden("date", r.date) + hidden("version", r.version);

const back = (to: string, name: string, ref?: Ref): string => (ref ? backWith(to, hiddenRef(ref), name) : backTo(to, name));


/** The last day a weekly repeat may end: a year after the first day (David, 2026-11-21). */
export function aYearAfter(date: string): string {
  const t = new Date(Date.UTC(Number(date.slice(0, 4)) + 1, Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))));
  return t.toISOString().slice(0, 10);
}

function scopeWords(scope: Scope | null, date: string): string | null {
  if (scope === "one") return `Only ${dayWords(date)}`;
  if (scope === "future") return `${dayWords(date)} and later repeats`;
  if (scope === "all") return "All repeats";
  return null;
}

const repeating = (m: MealSittingDto): boolean => m.recurring && !m.detached;
const kindOrder = (c: string | null): number => {
  const i = KINDS.findIndex((k) => k.toLowerCase() === (c ?? "").toLowerCase());
  return i === -1 ? KINDS.length : i;
};

interface Shown {
  title: string;
  date: string;
  category: string | null;
  profiles: string[];
  recurring: boolean;
  repeat?: MealRepeat | OtherRepeat | null;
  description?: string | null;
  note?: string | null;
}

/** A text box posts its line ends as CR LF; Skylight keeps LF, and the library trims the ends. */
const typed = (v: string | null): string => (v ?? "").replace(/\r\n?/g, "\n").trim();

// The first line end after the tag is dropped by the browser, so one is given to it.
const textBox = (value: string): string =>
  `<div class="card"><label class="field" for="text"><span class="field-label">Recipe link or instructions (optional)</span></label><textarea id="text" name="text" rows="4" maxlength="${TEXT_MAX}">\n${escape(value)}</textarea></div>`;

const CHANGED = `<span class="tag">Changed</span>`;

function facts(m: Shown, which: string | null = null, extra = "", changed: ReadonlySet<string> = new Set()): string {
  const mark = (k: string) => (changed.has(k) ? CHANGED : "");
  return (
    `<div class="card"><dl><dt>Meal</dt><dd>${escape(m.title || "Untitled")}${mark("title")}</dd>` +
    `<dt>Day</dt><dd>${escape(dayWords(m.date))}${mark("date")}</dd>` +
    (m.category ? `<dt>Kind</dt><dd>${escape(m.category)}${mark("category")}</dd>` : "") +
    (m.profiles.length ? `<dt>For</dt><dd>${escape(m.profiles.join(", "))}${mark("people")}</dd>` : changed.has("people") ? `<dt>For</dt><dd>No one${CHANGED}</dd>` : "") +
    (which ? `<dt>Which ones</dt><dd>${escape(which)}</dd>` : "") +
    (m.recurring ? `<dt>Repeats</dt><dd>${escape(repeatWords(m.repeat))}</dd>` : "") +
    extra +
    (m.description ? `<dt>Instructions</dt><dd class="long">${escape(m.description)}${mark("description")}</dd>` : changed.has("description") ? `<dt>Instructions</dt><dd>None${CHANGED}</dd>` : "") +
    (m.note ? `<dt>Note</dt><dd class="long">${escape(m.note)}</dd>` : "") +
    `</dl></div>`
  );
}

const shown = (m: MealSittingDto, date: string): Shown => ({
  title: m.title ?? "",
  date,
  category: m.category,
  profiles: m.profiles,
  recurring: repeating(m),
  repeat: m.repeat,
  description: shownMealText(m.description),
  note: shownMealText(m.note),
});

/** Reads the meal's day again and finds it by id. A changed version is "stale". */
async function find(env: Env, ref: Ref): Promise<{ ok: true; meal: MealSittingDto } | { ok: false; code: string }> {
  const session = sessionFor(env);
  if (!session) return { ok: false, code: "not_configured" };
  try {
    const result = await session.mealSittings({ from: ref.date, to: ref.date });
    if (!result.ok) return { ok: false, code: "read_failed" };
    const meal = result.data.find((m) => m.id === ref.id && m.dates.includes(ref.date));
    if (!meal) return { ok: false, code: "not_found" };
    if (meal.version !== ref.version) return { ok: false, code: "stale" };
    return { ok: true, meal };
  } catch {
    return { ok: false, code: "read_failed" };
  }
}

const seeMeals = `<a class="btn main" href="${BASE}">View Meals</a>`;
function problem(status: number, code: string): Response {
  return page(status, `<p class="error">${escape(say(code))}</p>${seeMeals}`);
}

/** The list with this day on it: the first two weeks, or two weeks from a day outside them. */
const listAt = (date: string, today: string): string => (today && (date < today || date > addDays(today, DAYS - 1)) ? `${BASE}?date=${date}` : BASE);

/** A done page that names the meal and ends the same way every time: the list first, then Add a meal. */
function done(verb: string, title: string, what: string, heading: string, date: string, today: string): Response {
  return page(
    200,
    `<p class="done">${escape(verb)} ${escape(title || "the meal")}</p><p>${escape(what)}</p><a class="btn main" href="${listAt(date, today)}">View Meals</a><a class="btn" href="${BASE}/add">Add Meal</a>`,
    heading,
  );
}

async function list(request: Request, env: Env): Promise<Response> {
  const session = sessionFor(env);
  const today = todayIn(env.SKYLIGHT_TIMEZONE ?? "");
  if (!session || !today) return page(200, `<p>Meals aren't set up yet.</p>`);
  const inReach = (d: string): boolean => d >= addDays(today, -FAR) && d <= addDays(today, FAR);
  const asked = new URL(request.url).searchParams.get("date") ?? "";
  const first = DATE.test(asked) && parseDate(asked) !== null && inReach(asked) ? asked : today;
  const last = addDays(first, DAYS - 1);
  const to = (d: string): string => (d === today ? BASE : `${BASE}?date=${d}`);
  // The connection checks are Home's; here they run only when the meals can't be read, to say why.
  const failed = async () => page(503, `${await attentionStrip(env)}<p class="error">The meals couldn't be read right now.</p><a class="btn main" href="${to(first)}">Try Again</a>`, undefined, true, "", false, FAILED_S);
  let meals: MealSittingDto[];
  try {
    const result = await session.pageMeals({ from: first, to: last });
    if (!result.ok) return failed();
    meals = result.data;
  } catch {
    return failed();
  }
  const ratings = await ratingsOf(env, meals.map((m) => m.title));
  const counts = (m: MealSittingDto): string => ratingCounts(ratingFor(ratings, m.title));
  const isDinner = (m: MealSittingDto): boolean => (m.category ?? "").toLowerCase() === "dinner";
  const opens = (m: MealSittingDto, d: string, cls: string, inner: string): string =>
    ID.test(m.id) && VERSION.test(m.version)
      ? `<form method="post" action="${BASE}/meal" class="ev-form">${hiddenRef({ id: m.id, date: d, version: m.version })}<button type="submit" class="${cls}">${inner}</button></form>`
      : cls === "btn" ? "" : `<div class="${cls} fixed">${inner}</div>`;
  const here = fromMeals(first === today ? "" : first);
  const change = (m: MealSittingDto, d: string, cls: string): string =>
    ID.test(m.id) && VERSION.test(m.version)
      ? `<form method="post" action="${BASE}/change?${escape(here)}" class="ev-form">${hiddenRef({ id: m.id, date: d, version: m.version })}<button type="submit" class="${cls}" aria-label="Change ${escape(m.title || "Untitled")}">Change</button></form>`
      : "";
  const plan = (d: string): string => `<a class="ev plan" href="${BASE}/add?date=${d}&amp;kind=Dinner"><span class="none">Nothing planned</span><b>Plan</b></a>`;
  const forWhom = (m: MealSittingDto): string => (m.profiles.length ? `For ${m.profiles.join(", ")}` : "");
  // Tonight's dinner is the reason most people open this page, so it is whole: its recipe opens from here.
  const tonight = (m: MealSittingDto): string =>
    `<div class="card tonight"><p class="note">${escape(["Dinner tonight", forWhom(m)].filter(Boolean).join(". "))}</p><h2>${escape(m.title || "Untitled")}</h2>${counts(m)}${linkButtons(m.description, m.note)}<div class="two">${opens(m, today, "btn", "View Meal")}${change(m, today, "btn")}</div></div>`;
  const row = (m: MealSittingDto, d: string): string => {
    const small = [isDinner(m) ? "" : (m.category ?? "Meal"), forWhom(m)].filter(Boolean).join(". ");
    const opener = opens(m, d, "ev", `<span class="ev-text"><b>${escape(m.title || "Untitled")}</b>${small ? `<small>${escape(small)}</small>` : ""}${counts(m)}</span>`);
    return `<div class="pair">${opener}${change(m, d, "quick")}</div>`;
  };
  const days: string[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);
  // Every day shows, empty ones too, because the gaps are what planning looks for (design review finding 6). The kind
  // shows only when it isn't Dinner (finding 18). A day that is over has nothing left to plan.
  const body = days
    .map((d) => {
      const that = meals.filter((m) => m.dates.includes(d)).sort((a, b) => kindOrder(a.category) - kindOrder(b.category));
      const rows = d === today ? that.filter(isDinner).map(tonight).join("") + that.filter((m) => !isDinner(m)).map((m) => row(m, d)).join("") : that.map((m) => row(m, d)).join("");
      // Tonight's gap shows even when there was a breakfast.
      const gap = d === today ? !that.some(isDinner) : !that.length;
      const empty = !gap ? "" : d < today ? `<p class="note">Nothing planned.</p>` : d === today ? plan(d).replace("Nothing planned", "Dinner: nothing planned") : plan(d);
      return `<p class="day${d === today ? " now" : ""}">${d === today ? `<b>Today, ${dayWords(d)}</b>` : dayWords(d)}</p>${d === today ? empty + rows : rows + empty}`;
    })
    .join("");
  const turn = (n: number, name: string): string => {
    const d = addDays(first, n * DAYS);
    return inReach(d) ? `<a class="${n > 0 ? "fwd" : "bwd"}" href="${to(d)}" aria-label="${name}">${icon("back")}</a>` : "";
  };
  const short = (d: string): string => dayWords(d).slice(5);
  const nav = `<div class="turn">${turn(-1, "Earlier two weeks")}<h2>${short(first)} to ${short(last)}</h2>${first === today ? "" : `<a href="${BASE}">Today</a>`}${turn(1, "Later two weeks")}</div>`;
  return page(200, nav + body, undefined, true, "", false, LEFT_OPEN_S);
}

// ----- the add form -----

interface AddValues {
  title: string;
  date: string;
  category: string;
  text: string;
  people: string[];
  weekly: boolean;
  until: string;
}

function readAdd(form: URLSearchParams, today: string): AddValues {
  const one = (k: string) => (form.get(k) ?? "").slice(0, 200);
  return {
    title: one("title"),
    date: one("mealDate") || today,
    category: one("category") || "Dinner",
    text: typed(form.get("text")),
    people: form.getAll("people").slice(0, 10).map((p) => p.slice(0, 60)),
    // "weekly" is what a page opened before the switch still sends: reading it as off would drop the repeat silently.
    weekly: form.get("repeat") === "on" || form.get("repeat") === "weekly",
    until: one("until"),
  };
}

const hiddenAdd = (v: AddValues): string =>
  hidden("title", v.title) + hidden("mealDate", v.date) + hidden("category", v.category) + hidden("text", v.text) + v.people.map((p) => hidden("people", p)).join("") + hidden("repeat", v.weekly ? "on" : "off") + hidden("until", v.until);

function kindChips(chosen: string): string {
  const kinds = KINDS.some((k) => k.toLowerCase() === chosen.toLowerCase()) || !chosen ? KINDS : [...KINDS, chosen];
  return (
    `<fieldset><legend class="field-label">Kind</legend><div class="chips">` +
    kinds.map((k) => `<label class="chip"><input type="radio" name="category" value="${escape(k)}" required${k.toLowerCase() === chosen.toLowerCase() ? " checked" : ""}>${escape(k)}</label>`).join("") +
    `</div></fieldset>`
  );
}

function peopleChips(people: string[], chosen: string[]): string {
  return people.length
    ? `<fieldset><legend class="field-label">For (optional)</legend><div class="chips">${people.map((n) => `<label class="chip"><input type="checkbox" name="people" value="${escape(n)}"${chosen.includes(n) ? " checked" : ""}>${escape(n)}</label>`).join("")}</div></fieldset>`
    : "";
}

/** `asked`: under an answer of Ask Mantel, where there is no page to cancel back to, and the way back is that page. */
function addForm(v: AddValues, people: string[], error?: string, asked = false): string {
  return (
    (error ? `<p class="error">${escape(error)}</p>` : "") +
    `<p class="note">You will see the meal before it is added.</p>` +
    `<form method="post" action="${BASE}/add/preview${asked ? `?${FROM_ASK}` : ""}">` +
    `<div class="card"><label class="field" for="title"><span class="field-label">Meal</span></label><input type="text" id="title" name="title" maxlength="200" required value="${escape(v.title)}">` +
    `<label class="field" for="mealDate"><span class="field-label">Day</span></label><input type="date" id="mealDate" name="mealDate" required value="${escape(v.date)}"></div>` +
    `<div class="card">${kindChips(v.category)}${peopleChips(people, v.people)}</div>` +
    textBox(v.text) +
    `<div class="card">${switchRow("repeat", "Every week", v.weekly)}` +
    // Hidden by CSS while Every week is Off (ux-standards section 6: a field that does not apply is left out).
    `<div class="if-repeat"><label class="field" for="until"><span class="field-label">Repeats until</span></label><input type="date" id="until" name="until" value="${escape(v.until)}"></div></div>` +
    `<button type="submit" class="btn main">Preview</button></form>` +
    (asked ? "" : cancelTo(BASE))
  );
}

/** The meal as the session takes it. A weekly repeat needs an end after the first day and within a year. */
function addInput(v: AddValues): MealInput | "invalid_repeat" | "invalid_date" | "text_too_long" {
  if (!DATE.test(v.date) || parseDate(v.date) === null) return "invalid_date";
  if (v.text.length > TEXT_MAX) return "text_too_long";
  const add: Record<string, unknown> = { title: v.title, date: v.date, category: v.category };
  if (v.text) add.description = v.text;
  if (v.people.length) add.people = v.people;
  if (v.weekly) {
    if (!DATE.test(v.until) || parseDate(v.until) === null || v.until <= v.date || v.until > aYearAfter(v.date)) return "invalid_repeat";
    add.repeat = { every: "week", interval: 1, until: v.until };
  }
  return { add };
}

async function handleAdd(request: Request, env: Env, route: string, user: string): Promise<Response> {
  const today = todayIn(env.SKYLIGHT_TIMEZONE ?? "") ?? "";
  if (request.method === "GET") {
    // A day's Plan link fills in that day and Dinner (only a date and one of the four kinds are taken from the address).
    const q = new URL(request.url).searchParams;
    const start = new URLSearchParams();
    const date = q.get("date") ?? "";
    if (DATE.test(date) && parseDate(date) !== null) start.set("mealDate", date);
    const kind = KINDS.find((k) => k === q.get("kind"));
    if (kind) start.set("category", kind);
    return page(200, addForm(readAdd(start, today), await peopleOf(env)), "Add a meal");
  }
  if (!sameOrigin(request)) return problem(403, "bad_origin");
  const text = await readBody(request, MAX_FORM);
  if (text === null) return problem(413, "too_large");
  const v = readAdd(new URLSearchParams(text), today);
  const again = async (code: string, status: number) => page(status, addForm(v, await peopleOf(env), say(code)), "Add a meal");
  if (route === "/add") return page(200, addForm(v, await peopleOf(env)), "Add a meal");
  const input = addInput(v);
  if (typeof input === "string") return again(input, 400);
  if (route === "/add/preview") {
    const result = await runMealWrite(env, "preview", "create", input, user);
    if (!result.body.ok) return again(result.body.error.code, result.status);
    const p = result.body.data as { title: string; date: string; category: string; profiles: string[]; occurrences: { first: string[]; last: string | null } | null };
    const days = p.occurrences
      ? `<dt>Repeats</dt><dd>Every week</dd><dt>First days</dt><dd>${escape(p.occurrences.first.filter((d) => DATE.test(d)).map(dayWords).join("; "))}</dd>` +
        (p.occurrences.last && DATE.test(p.occurrences.last) ? `<dt>Last day</dt><dd>${escape(dayWords(p.occurrences.last))}</dd>` : "")
      : "";
    return page(
      200,
      facts({ title: p.title, date: p.date, category: p.category, profiles: p.profiles, recurring: false, description: v.text }, null, days) +
        `<form method="post" action="${BASE}/add/commit">${hiddenAdd(v)}<button type="submit" class="btn main">Add</button></form>` +
        backWith(`${BASE}/add`, hiddenAdd(v), "Edit"),
      "Add this meal?",
    );
  }
  const result = await runMealWrite(env, "commit", "create", input, user);
  if (!result.body.ok) {
    const code = result.body.error.code;
    if (code === "outcome_unknown" || code === "not_confirmed") return page(502, `<p class="error">${escape(say(code))}</p>${seeMeals}`, "Not sure it was added");
    return again(code, result.status);
  }
  return done("Added", v.title, `${dayWords(v.date)}${v.weekly && DATE.test(v.until) ? `, every week until ${dayWords(v.until)}` : ""}.`, "Added", v.date, today);
}

// ----- change and delete -----

/** Only a one-off moves to another day: the library refuses an occurrence of a series, detached or not. */
const movable = (m: MealSittingDto): boolean => !m.recurring && !m.detached;

function editForm(m: MealSittingDto, ref: Ref, v: { title: string; date: string; category: string; text: string; people: string[] }, people: string[], error?: string, from: "list" | "meal" | "ask" = "meal"): string {
  const scope = repeating(m)
    ? `<fieldset><legend class="field-label">Which ones?</legend><div class="chips">` +
      `<label class="chip"><input type="radio" name="scope" value="one" required>Only ${escape(dayWords(ref.date))}</label>` +
      `<label class="chip"><input type="radio" name="scope" value="future" required>${escape(dayWords(ref.date))} and later repeats</label>` +
      `<label class="chip"><input type="radio" name="scope" value="all" required>All repeats</label></div></fieldset>`
    : "";
  return (
    (error ? `<p class="error">${escape(error)}</p>` : "") +
    `<p class="note">You will see the change before it is saved.</p>` +
    `<form method="post" action="${BASE}/change/preview${from === "ask" ? `?${FROM_ASK}` : ""}">${hiddenRef(ref)}` +
    `<div class="card"><label class="field" for="title"><span class="field-label">Meal</span></label><input type="text" id="title" name="title" maxlength="200" required value="${escape(v.title)}">` +
    (movable(m) ? `<label class="field" for="mealDate"><span class="field-label">Day</span></label><input type="date" id="mealDate" name="mealDate" required value="${escape(v.date)}">` : "") +
    `</div><div class="card">${kindChips(v.category)}${peopleChips(people, v.people)}</div>` +
    textBox(v.text) +
    (scope ? `<div class="card">${scope}</div>` : "") +
    `<button type="submit" class="btn main">Preview</button></form>` +
    // Opened from its row, Back is the list (came-from.ts fills in which weeks); from the meal's page, that page.
    (from === "ask" ? "" : from === "list" ? cancelTo(BASE) : cancelWith(`${BASE}/meal`, hiddenRef(ref)))
  );
}

/** The add form with what someone asked Ask Mantel for in it (ask-page.ts), under its answer. Preview and Add save it, as here. */
export const askedMeal = async (env: Env, d: { title: string; date: string; category: string; text: string }): Promise<string> =>
  `<h2>New meal</h2>${addForm({ ...d, people: [], weekly: false, until: "" }, await peopleOf(env), undefined, true)}`;

/**
 * A planned meal's change form with what someone asked Ask Mantel to change in it. Its note and who it is for stay as they
 * were. `off`: it is a different dish, so the old one's recipe is out of the form, and the page says so.
 */
export async function askedMealChange(env: Env, m: MealSittingDto, day: string, d: { title: string; date: string; category: string; text: string; off: boolean }): Promise<string> {
  const ref = { id: m.id, date: day, version: m.version };
  if (!ID.test(ref.id) || !VERSION.test(ref.version)) return `<p class="error" role="alert">${escape(say("read_failed"))}</p>`;
  const was = m.title || "Untitled";
  const old = d.off ? `<p class="note">The recipe for ${escape(was)} comes off when you save.</p>` : "";
  return (
    `<h2>Change the meal</h2><p class="note">Planned now: ${escape([was, m.category, dayWords(day)].filter(Boolean).join(", "))}</p>${old}` +
    editForm(m, ref, { ...d, people: [...m.profiles] }, await peopleOf(env), undefined, "ask")
  );
}

/** The question before a delete: the meal as it is now, and the button. `asked` as on the add form. */
const deleteThis = (m: MealSittingDto, ref: Ref, scope: Scope | null, asked = false): string =>
  facts(shown(m, ref.date), scopeWords(scope, ref.date)) +
  `<form method="post" action="${BASE}/delete/commit${asked ? `?${FROM_ASK}` : ""}">${hiddenRef(ref)}${scope ? hidden("scope", scope) : ""}<button type="submit" class="btn main danger">Delete</button></form>`;

/** The step before it for a repeating meal: which ones, with nothing chosen. */
const deleteWhich = (m: MealSittingDto, ref: Ref, error?: string, asked = false): string =>
  facts(shown(m, ref.date)) +
  (error ? `<p class="error">${escape(error)}</p>` : "") +
  `<form method="post" action="${BASE}/delete/preview${asked ? `?${FROM_ASK}` : ""}">${hiddenRef(ref)}<div class="card"><fieldset><legend class="field-label">Which ones?</legend><div class="chips">` +
  `<label class="chip"><input type="radio" name="scope" value="one" required>Only ${escape(dayWords(ref.date))}</label>` +
  `<label class="chip"><input type="radio" name="scope" value="future" required>${escape(dayWords(ref.date))} and later repeats</label>` +
  `<label class="chip"><input type="radio" name="scope" value="all" required>All repeats</label></div></fieldset></div>` +
  `<button type="submit" class="btn main">Preview</button></form>`;

/**
 * A planned meal someone asked Ask Mantel to remove (David, 2026-12-28: "say remove a meal as well and it removes it"): the
 * same question as here, checked by the same preview, so one tap on Delete removes it. A repeating one asks which ones first.
 */
export async function askedMealDelete(env: Env, m: MealSittingDto, day: string, user: string): Promise<string> {
  const ref = { id: m.id, date: day, version: m.version };
  const wrong = (code: string): string => `<p class="error" role="alert">${escape(say(code))}</p>`;
  if (!ID.test(ref.id) || !VERSION.test(ref.version)) return wrong("read_failed");
  if (repeating(m)) return `<h2>Delete which ones?</h2>${deleteWhich(m, ref, undefined, true)}`;
  const result = await runMealWrite(env, "preview", "delete", { ref }, user);
  return result.body.ok ? `<h2>Delete this meal?</h2>${deleteThis(m, ref, null, true)}` : wrong(result.body.error.code);
}

const sameSet = (a: string[], b: string[]): boolean => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

export async function handleMealsPage(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  const route = pathname.slice(BASE.length);
  const posts = ["/meal", "/rate", "/rate/name", "/photo", "/photo/add", "/photo/remove", "/photo/remove/commit", "/change", "/change/preview", "/change/commit", "/delete", "/delete/preview", "/delete/commit", "/add/preview", "/add/commit"];
  const allowed = route === "" ? ["GET"] : route === "/add" ? ["GET", "POST"] : posts.includes(route) ? ["POST"] : null;
  if (allowed === null) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (!allowed.includes(request.method)) return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: allowed.join(", ") } });
  if (route === "/photo/add") return addPhoto(request, env, user);
  if (user === null) return problem(403, "person_required");
  if (backendOf(env) !== "skylight") return page(200, `<p class="note">Meals on the phone work with the Skylight calendar only.</p>`);
  if (route === "") return list(request, env);
  if (route.startsWith("/add")) return handleAdd(request, env, route, user);

  const today = todayIn(env.SKYLIGHT_TIMEZONE ?? "") ?? "";
  if (!sameOrigin(request)) return problem(403, "bad_origin");
  const text = await readBody(request, MAX_FORM);
  if (text === null) return problem(413, "too_large");
  const form = new URLSearchParams(text);
  const ref = readRef(form);
  if (!ref) return problem(400, "bad_request");
  const found = await find(env, ref);
  if (!found.ok) return problem(found.code === "not_found" ? 404 : found.code === "stale" ? 409 : 503, found.code);
  const m = found.meal;

  let problemSaid = "";
  let status = 200;
  if (route.startsWith("/rate")) {
    const vote = form.get("vote");
    const key = mealKey(m.title);
    if (!isVote(vote) || !key) return problem(400, "bad_request");
    const saved = await rate(env, user, key, vote, route === "/rate/name" ? form : null);
    if (saved === "ask") {
      return page(200, whoForm(`${BASE}/rate`, await skylightNames(env), null, "Picked once on this phone, so your ratings carry your name.", "", hiddenRef(ref) + hidden("vote", vote)) + backWith(`${BASE}/meal`, hiddenRef(ref), "Meal"), "Rate the meal");
    }
    if (saved === "failed") problemSaid = `<p class="error" role="alert">${escape(say("rating_failed"))}</p>`;
    if (problemSaid) status = 503;
  }

  if (route.startsWith("/photo")) {
    const name = form.get("photo");
    const key = mealKey(m.title);
    const all = await mealPhotosOf(env, [m.title]);
    const trouble = (code: string, as: number): void => {
      problemSaid = `<p class="error" role="alert">${escape(say(code))}</p>`;
      status = as;
    };
    if (all === null) trouble("photo_kept", 503);
    else if (!key || !isMealPhoto(name) || !photosFor(all, m.title).includes(name)) trouble("photo_gone", 404);
    else if (route !== "/photo/remove/commit") {
      const carry = hiddenRef(ref) + hidden("photo", name);
      const asking = route === "/photo/remove";
      return page(
        200,
        wholePhoto(name) +
          (asking ? `<p>It comes off every "${escape(m.title ?? "")}".</p>` : "") +
          `<form method="post" action="${BASE}/photo/remove${asking ? "/commit" : ""}">${carry}<button type="submit" class="btn ${asking ? "main danger" : "danger"}">${asking ? "Yes, Remove" : "Remove Photo"}</button></form>` +
          (asking ? cancelWith(`${BASE}/photo`, carry) : backWith(`${BASE}/meal`, hiddenRef(ref), "Meal")),
        asking ? "Remove this photo?" : "Photo",
        false,
        "",
        true,
      );
    } else {
      try {
        await roomFor(env)!.removeMealPhoto(key, name);
      } catch {
        trouble("photo_kept", 503);
      }
      console.log(JSON.stringify({ mantel: "meal-photo", outcome: problemSaid ? "store_failed" : "removed", user }));
    }
  }

  if (route === "/meal" || route.startsWith("/rate") || route.startsWith("/photo")) {
    const [ratings, me, photos] = await Promise.all([ratingsOf(env, [m.title]), nameOf(env, user), mealPhotosOf(env, [m.title])]);
    return page(
      status,
      facts(shown(m, ref.date)) +
        linkButtons(m.description, m.note) +
        problemSaid +
        (mealKey(m.title) ? ratingCard(`${BASE}/rate`, hiddenRef(ref), ratingFor(ratings, m.title), me, ratings !== null) : "") +
        (mealKey(m.title) && env.PHOTO_BACKUP ? photoCard(BASE, hiddenRef(ref), photosFor(photos, m.title), photos !== null) : "") +
        `<form method="post" action="${BASE}/change">${hiddenRef(ref)}<button type="submit" class="btn main">Change</button></form>` +
        `<form method="post" action="${BASE}/delete">${hiddenRef(ref)}<button type="submit" class="btn danger">Delete</button></form>` +
        back(listAt(ref.date, today), "Meals"),
      "Meal",
      false,
      "",
      true,
    );
  }

  const before = { title: m.title ?? "", date: ref.date, text: typed(m.description), category: m.category ?? "", people: [...m.profiles] };
  if (route.startsWith("/change")) {
    const after = {
      title: (form.get("title") ?? "").slice(0, 200),
      date: movable(m) ? (form.get("mealDate") ?? ref.date).slice(0, 10) : ref.date,
      // A form without the box says nothing about the instructions; only an empty box clears them.
      text: form.has("text") ? typed(form.get("text")) : before.text,
      category: (form.get("category") ?? "").slice(0, 60), people: form.getAll("people").slice(0, 10).map((p) => p.slice(0, 60)),
    };
    // Which meal this is stays in sight above the fields: the day matters as much as the name.
    const on = `${m.category || "Meal"}, ${dayWords(ref.date)}`;
    const from = new URL(request.url).searchParams.get("from") === "meals" ? "list" : "meal";
    // Back from the preview brings what was typed with it.
    if (route === "/change") return page(200, editForm(m, ref, form.has("title") ? after : before, await peopleOf(env), undefined, from), "Change the meal", false, on);
    const scope = form.get("scope");
    const again = async (code: string, status: number) => page(status, editForm(m, ref, after, await peopleOf(env), say(code), from), "Change the meal", false, on);
    if (repeating(m) && scope !== "one" && scope !== "future" && scope !== "all") return again("scope_required", 400);
    if (after.date !== before.date && (!DATE.test(after.date) || parseDate(after.date) === null)) return again("invalid_date", 400);
    if (after.text !== before.text && after.text.length > TEXT_MAX) return again("text_too_long", 400);
    const changes: Record<string, unknown> = {};
    if (after.title !== before.title) changes.title = after.title;
    if (after.category && after.category.toLowerCase() !== before.category.toLowerCase()) changes.category = after.category;
    if (after.text !== before.text) changes.description = after.text;
    if (after.date !== before.date) changes.date = after.date;
    if (!sameSet(after.people, before.people)) changes.people = after.people;
    if (!Object.keys(changes).length) return page(200, `${facts(shown(m, ref.date))}<p class="note">${escape(say("nothing"))}</p>${seeMeals}`, "No change");
    const chosen = repeating(m) ? (scope as Scope) : null;
    const input: MealInput = { ref, changes, ...(chosen ? { scope: chosen } : {}) };
    const carry = hiddenRef(ref) + hidden("title", after.title) + hidden("category", after.category) + (movable(m) ? hidden("mealDate", after.date) : "") + hidden("text", after.text) + after.people.map((p) => hidden("people", p)).join("") + (chosen ? hidden("scope", chosen) : "");
    if (route === "/change/preview") {
      const result = await runMealWrite(env, "preview", "update", input, user);
      if (!result.body.ok) return again(result.body.error.code, result.status);
      const next: Shown = { ...shown(m, after.date), title: after.title, ...(changes.description === undefined ? {} : { description: after.text }), category: after.category || m.category, profiles: after.people };
      return page(
        200,
        facts(next, scopeWords(chosen, ref.date), "", new Set(Object.keys(changes))) +
          `<form method="post" action="${BASE}/change/commit">${carry}<button type="submit" class="btn main">Save</button></form>` +
          backWith(`${BASE}/change`, carry, "Edit"),
        "Save this change?",
      );
    }
    const result = await runMealWrite(env, "commit", "update", input, user);
    if (!result.body.ok) {
      const code = result.body.error.code;
      if (code === "outcome_unknown" || code === "not_confirmed") return page(502, `<p class="error">${escape(say(code))}</p>${seeMeals}`, "Not sure it saved");
      return again(code, result.status);
    }
    return done("Changed", after.title, `${scopeWords(chosen, ref.date) ?? dayWords(after.date)}.`, "Changed", after.date, today);
  }

  // Delete: a repeating meal asks which ones first, as its own step, with nothing chosen.
  const scope = form.get("scope");
  if (route === "/delete" || (repeating(m) && scope !== "one" && scope !== "future" && scope !== "all")) {
    if (!repeating(m)) return deletePreview(env, m, ref, null, user);
    return page(
      route === "/delete" ? 200 : 400,
      deleteWhich(m, ref, route === "/delete" ? undefined : say("scope_required")) + cancelWith(`${BASE}/meal`, hiddenRef(ref)),
      "Delete which ones?",
    );
  }
  const chosen = repeating(m) ? (scope as Scope) : null;
  if (route === "/delete/preview") return deletePreview(env, m, ref, chosen, user);
  const result = await runMealWrite(env, "commit", "delete", { ref, ...(chosen ? { scope: chosen } : {}) }, user);
  if (!result.body.ok) {
    const code = result.body.error.code;
    if (code === "outcome_unknown" || code === "not_confirmed") return page(502, `<p class="error">${escape(say(code))}</p>${seeMeals}`, "Not sure it was deleted");
    return problem(result.status, code);
  }
  return done("Deleted", m.title ?? "", `${scopeWords(chosen, ref.date) ?? dayWords(ref.date)}.`, "Deleted", ref.date, today);
}

/** One photo from meal-photos-script.ts. Its answer is for that script: `{ "outcome": "…" }`. */
async function addPhoto(request: Request, env: Env, user: string | null): Promise<Response> {
  const answer = (status: number, outcome: string): Response => {
    if (user) console.log(JSON.stringify({ mantel: "meal-photo", outcome, user }));
    return new Response(JSON.stringify({ outcome }), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  };
  if (!user || !sameOrigin(request)) return answer(403, "refused");
  if (backendOf(env) !== "skylight") return answer(503, "not_set_up");
  if (!(request.headers.get("Content-Type") ?? "").startsWith("multipart/form-data")) return answer(400, "bad_request");
  const declared = Number(request.headers.get("Content-Length") ?? "NaN");
  if (!Number.isInteger(declared) || declared <= 0) return answer(411, "bad_request");
  if (declared > MAX_MEAL_PHOTO + 4096) return answer(413, "too_large");
  let sent: FormData;
  try {
    sent = await request.formData();
  } catch {
    return answer(400, "bad_request");
  }
  const photo: unknown = sent.get("photo");
  const words = new URLSearchParams();
  for (const n of ["id", "date", "version"]) words.set(n, String(sent.get(n) ?? ""));
  const ref = readRef(words);
  if (!ref || !(photo instanceof File)) return answer(400, "bad_request");
  // The meal is read again, so its name is never taken from the form.
  const found = await find(env, ref);
  if (!found.ok) return found.code === "stale" || found.code === "not_found" ? answer(409, "stale") : answer(503, "storage_failed");
  const key = mealKey(found.meal.title);
  if (!key) return answer(400, "bad_request");
  try {
    const outcome = await addMealPhoto(env, key, new Uint8Array(await photo.arrayBuffer()));
    return answer(MEAL_PHOTO_STATUS[outcome] ?? 502, outcome);
  } catch {
    return answer(502, "storage_failed");
  }
}

async function nameOf(env: Env, user: string): Promise<string | null> {
  try {
    return (await roomFor(env)?.whoIs(user)) ?? null;
  } catch {
    return null;
  }
}

/** Saves the rating as this phone's person. `picked`: the form that says who that is, the first time. */
async function rate(env: Env, user: string, key: string, vote: "up" | "down" | "none", picked: URLSearchParams | null): Promise<"ok" | "ask" | "failed"> {
  const room = roomFor(env);
  if (!room) return "failed";
  let outcome: string;
  try {
    if (picked) {
      const name = pickedName(picked, await skylightNames(env));
      if (!name) return "ask";
      await room.setName(user, name);
    }
    outcome = await room.rateMeal(user, key, vote);
  } catch {
    outcome = "store_failed";
  }
  console.log(JSON.stringify({ mantel: "meal-rating", outcome, user }));
  return outcome === "ok" ? "ok" : outcome === "no_name" ? "ask" : "failed";
}

async function deletePreview(env: Env, m: MealSittingDto, ref: Ref, scope: Scope | null, user: string): Promise<Response> {
  const result = await runMealWrite(env, "preview", "delete", { ref, ...(scope ? { scope } : {}) }, user);
  if (!result.body.ok) return problem(result.status, result.body.error.code);
  return page(
    200,
    deleteThis(m, ref, scope) +
      cancelWith(`${BASE}/meal`, hiddenRef(ref)),
    "Delete this meal?",
  );
}
