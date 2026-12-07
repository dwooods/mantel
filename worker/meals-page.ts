/**
 * The phone's Meals page: /app/meal-plan (David, 2026-12-04: "all the pages we can do actions on the wall"). The next
 * two weeks of meals, and the same actions the wall offers: add a meal, change it, delete it. (/app/meals stays the
 * JSON route the wall reads.)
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
 * - Only what was changed is sent. Titles, instructions, notes and names are family-typed: escaped, links as text.
 * - The main action sits under the data, Back last. Add a meal sits above the list (ux-standards section 12's list
 *   exception, as on Calendar).
 */
import type { MealRepeat, MealSittingDto, OtherRepeat } from "@davidwoods/skylight-mcp";
import { dayWords, repeatWords } from "./home-words";

export { dayWords };
import type { Env } from "./env";
import { backendOf, message, peopleOf, readBody, sameOrigin, todayIn } from "./events";
import { addDays, parseDate } from "./google-events";
import { runMealWrite, type MealInput } from "./meals";
import { attentionStrip } from "./setup-status";
import { escape, renderPage } from "./page-shell";
import { sessionFor } from "./session";

const BASE = "/app/meal-plan";
const DAYS = 14;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const VERSION = /^[A-Za-z0-9_+/=:.-]{1,128}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** The wall's four kinds, in the order a day runs (panel-render.mjs MEAL_KINDS). */
const KINDS = ["Breakfast", "Lunch", "Dinner", "Snack"];
type Scope = "one" | "future" | "all";

const OWN_MESSAGES: Record<string, string> = {
  invalid_title: "Give the meal a name (one line, up to 200 characters).",
  duplicate: "That meal is already planned for that day.",
  unknown_meal_category: "Skylight has no meal kind by that name. Pick another.",
  ambiguous_category: "Two meal kinds in Skylight share that name, so Mantel cannot tell which you mean.",
  invalid_repeat: "Pick an end date after the first day and no more than a year later.",
  stale: "This meal changed since the page opened. Here are the meals as they are now.",
  not_found: "That meal is no longer planned.",
  scope_required: "Pick which ones first.",
  scope_not_allowed: "That choice isn't possible for this meal.",
  unsupported: "Skylight doesn't allow that change for this meal.",
  nothing: "Nothing was changed.",
  person_required: "Sign in on your own phone to change meals.",
  not_confirmed: "Sent to Skylight, but Mantel could not see it there afterwards. Check the meals before trying again.",
  outcome_unknown: "Skylight did not answer clearly. Check the meals before trying again.",
};
const say = (code: string): string => OWN_MESSAGES[code] ?? message(code);

const STYLE =
  `.day{margin:1.2rem 0 .3rem;color:var(--soft);font-weight:700;font-size:.9rem}` +
  `.ev-form{margin:0}` +
  `.ev{display:flex;gap:.8rem;align-items:center;width:100%;min-height:3.2rem;padding:.5rem .9rem;margin:.4rem 0;background:var(--card);border:1px solid var(--line);border-radius:.7em;color:var(--ink);font:inherit;text-align:left;cursor:pointer}` +
  `.ev:focus-visible{outline:.15rem solid var(--accent);outline-offset:.1rem}` +
  `.ev .t{flex:none;min-width:4.6rem;color:var(--soft);font-size:.9rem}.ev b{flex:1;min-width:0;overflow-wrap:anywhere;font-weight:400}.ev::after{content:"\\203A";color:var(--soft);font-size:1.4rem}` +
  `.ev.fixed{cursor:default}.ev.fixed::after{content:none}` +
  `.ev.plan{text-decoration:none;border-style:dashed;background:transparent}.ev.plan .none{flex:1;color:var(--soft)}.ev.plan b{flex:none;color:var(--accent)}` +
  `.long{white-space:pre-wrap;overflow-wrap:anywhere}` +
  ``;

function page(status: number, body: string, heading = "Meals", actions?: string): Response {
  return renderPage(status, { title: "Meals", heading, section: "meals", body, style: STYLE, actions });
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

const back = (to: string, ref?: Ref, label = "Back"): string =>
  ref ? `<form method="post" action="${to}">${hiddenRef(ref)}<button type="submit" class="btn">${label}</button></form>` : `<a class="btn" href="${to}">${label}</a>`;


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

const CHANGED = `<span class="tag">Changed</span>`;

function facts(m: Shown, which: string | null = null, extra = "", changed: ReadonlySet<string> = new Set()): string {
  const mark = (k: string) => (changed.has(k) ? CHANGED : "");
  return (
    `<div class="card"><dl><dt>Meal</dt><dd>${escape(m.title || "Untitled")}${mark("title")}</dd>` +
    `<dt>Day</dt><dd>${escape(dayWords(m.date))}</dd>` +
    (m.category ? `<dt>Kind</dt><dd>${escape(m.category)}${mark("category")}</dd>` : "") +
    (m.profiles.length ? `<dt>For</dt><dd>${escape(m.profiles.join(", "))}${mark("people")}</dd>` : changed.has("people") ? `<dt>For</dt><dd>No one${CHANGED}</dd>` : "") +
    (which ? `<dt>Which ones</dt><dd>${escape(which)}</dd>` : "") +
    (m.recurring ? `<dt>Repeats</dt><dd>${escape(repeatWords(m.repeat))}</dd>` : "") +
    extra +
    (m.description ? `<dt>Instructions</dt><dd class="long">${escape(m.description)}</dd>` : "") +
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
  description: m.description,
  note: m.note,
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

/** A done page that names the meal and ends the same way every time: the list first, then Add a meal. */
function done(verb: string, title: string, what: string, heading: string): Response {
  return page(
    200,
    `<p class="done">${escape(verb)} ${escape(title || "the meal")}</p><p>${escape(what)}</p>${seeMeals}<a class="btn" href="${BASE}/add">Add Meal</a>`,
    heading,
  );
}

async function list(env: Env): Promise<Response> {
  const strip = await attentionStrip(env);
  // The list's main actions sit beside the heading (redesign 2026-12-05), above the list as before on a phone.
  const acts = `<a class="btn main" href="${BASE}/add">Add Meal</a>`;
  const session = sessionFor(env);
  const today = todayIn(env.SKYLIGHT_TIMEZONE ?? "");
  if (!session || !today) return page(200, `${strip}<p>Meals aren't set up yet.</p>`, undefined, acts);
  const last = addDays(today, DAYS - 1);
  let meals: MealSittingDto[];
  try {
    const result = await session.mealSittings({ from: today, to: last });
    if (!result.ok) return page(503, `${strip}<p class="error">The meals couldn't be read right now.</p><a class="btn" href="${BASE}">Try Again</a>`, undefined, acts);
    meals = result.data;
  } catch {
    return page(503, `${strip}<p class="error">The meals couldn't be read right now.</p><a class="btn" href="${BASE}">Try Again</a>`, undefined, acts);
  }
  const days: string[] = [];
  for (let d = today; d <= last; d = addDays(d, 1)) days.push(d);
  // Every day shows, empty ones too, because the gaps are what planning looks for (design review finding 6). The kind
  // shows only when it isn't Dinner (finding 18).
  const body = days
    .map((d) => {
      const that = meals.filter((m) => m.dates.includes(d)).sort((a, b) => kindOrder(a.category) - kindOrder(b.category));
      const rows = that
        .map((m) => {
          const kind = (m.category ?? "").toLowerCase() === "dinner" ? "" : `<span class="t">${escape(m.category ?? "Meal")}</span>`;
          const t = `${kind}<b>${escape(m.title || "Untitled")}</b>`;
          return ID.test(m.id) && VERSION.test(m.version)
            ? `<form method="post" action="${BASE}/meal" class="ev-form">${hiddenRef({ id: m.id, date: d, version: m.version })}<button type="submit" class="ev">${t}</button></form>`
            : `<div class="ev fixed">${t}</div>`;
        })
        .join("");
      const empty = that.length ? "" : `<a class="ev plan" href="${BASE}/add?date=${d}&amp;kind=Dinner"><span class="none">Nothing planned</span><b>Plan</b></a>`;
      return `<p class="day">${d === today ? `Today, ${dayWords(d)}` : dayWords(d)}</p>${rows}${empty}`;
    })
    .join("");
  return page(200, `${strip}${body}`, undefined, acts);
}

// ----- the add form -----

interface AddValues {
  title: string;
  date: string;
  category: string;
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
    people: form.getAll("people").slice(0, 10).map((p) => p.slice(0, 60)),
    weekly: form.get("repeat") === "weekly",
    until: one("until"),
  };
}

const hiddenAdd = (v: AddValues): string =>
  hidden("title", v.title) + hidden("mealDate", v.date) + hidden("category", v.category) + v.people.map((p) => hidden("people", p)).join("") + hidden("repeat", v.weekly ? "weekly" : "off") + hidden("until", v.until);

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

function addForm(v: AddValues, people: string[], error?: string): string {
  const seg = (value: string, word: string, on: boolean) => `<label class="seg-btn"><input type="radio" name="repeat" value="${value}"${on ? " checked" : ""}>${word}</label>`;
  return (
    (error ? `<p class="error">${escape(error)}</p>` : "") +
    `<p class="note">You will see the meal before it is added.</p>` +
    `<form method="post" action="${BASE}/add/preview">` +
    `<div class="card"><label class="field" for="title"><span class="field-label">Meal</span></label><input type="text" id="title" name="title" maxlength="200" required value="${escape(v.title)}">` +
    `<label class="field" for="mealDate"><span class="field-label">Day</span></label><input type="date" id="mealDate" name="mealDate" required value="${escape(v.date)}"></div>` +
    `<div class="card">${kindChips(v.category)}${peopleChips(people, v.people)}</div>` +
    `<div class="card"><fieldset><legend class="field-label">Every week</legend><div class="seg">${seg("off", "Off", !v.weekly)}${seg("weekly", "On", v.weekly)}</div></fieldset>` +
    // Hidden by CSS while Every week is Off (ux-standards section 6: a field that does not apply is left out).
    `<div class="if-repeat"><label class="field" for="until"><span class="field-label">Repeats until</span></label><input type="date" id="until" name="until" value="${escape(v.until)}"></div></div>` +
    `<button type="submit" class="btn main">Preview</button></form>` +
    back(BASE)
  );
}

/** The meal as the session takes it. A weekly repeat needs an end after the first day and within a year. */
function addInput(v: AddValues): MealInput | "invalid_repeat" | "invalid_date" {
  if (!DATE.test(v.date) || parseDate(v.date) === null) return "invalid_date";
  const add: Record<string, unknown> = { title: v.title, date: v.date, category: v.category };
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
  const text = await readBody(request);
  if (text === null) return problem(413, "too_large");
  const v = readAdd(new URLSearchParams(text), today);
  const again = async (code: string, status: number) => page(status, addForm(v, await peopleOf(env), code === "invalid_date" ? "Check the day." : say(code)), "Add a meal");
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
      facts({ title: p.title, date: p.date, category: p.category, profiles: p.profiles, recurring: false }, null, days) +
        `<form method="post" action="${BASE}/add/commit">${hiddenAdd(v)}<button type="submit" class="btn main">Add</button></form>` +
        `<form method="post" action="${BASE}/add">${hiddenAdd(v)}<button type="submit" class="btn">Back</button></form>`,
      "Add this meal?",
    );
  }
  const result = await runMealWrite(env, "commit", "create", input, user);
  if (!result.body.ok) {
    const code = result.body.error.code;
    if (code === "outcome_unknown" || code === "not_confirmed") return page(502, `<p class="error">${escape(say(code))}</p>${seeMeals}`, "Not sure it was added");
    return again(code, result.status);
  }
  return done("Added", v.title, `${dayWords(v.date)}${v.weekly && DATE.test(v.until) ? `, every week until ${dayWords(v.until)}` : ""}.`, "Added");
}

// ----- change and delete -----

function editForm(m: MealSittingDto, ref: Ref, v: { title: string; category: string; people: string[] }, people: string[], error?: string): string {
  const scope = repeating(m)
    ? `<fieldset><legend class="field-label">Which ones?</legend><div class="chips">` +
      `<label class="chip"><input type="radio" name="scope" value="one" required>Only ${escape(dayWords(ref.date))}</label>` +
      `<label class="chip"><input type="radio" name="scope" value="future" required>${escape(dayWords(ref.date))} and later repeats</label>` +
      `<label class="chip"><input type="radio" name="scope" value="all" required>All repeats</label></div></fieldset>`
    : "";
  return (
    (error ? `<p class="error">${escape(error)}</p>` : "") +
    `<p class="note">You will see the change before it is saved.</p>` +
    `<form method="post" action="${BASE}/change/preview">${hiddenRef(ref)}` +
    `<div class="card"><label class="field" for="title"><span class="field-label">Meal</span></label><input type="text" id="title" name="title" maxlength="200" required value="${escape(v.title)}"></div>` +
    `<div class="card">${kindChips(v.category)}${peopleChips(people, v.people)}</div>` +
    (scope ? `<div class="card">${scope}</div>` : "") +
    `<button type="submit" class="btn main">Preview</button></form>` +
    back(`${BASE}/meal`, ref)
  );
}

const sameSet = (a: string[], b: string[]): boolean => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

export async function handleMealsPage(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  const route = pathname.slice(BASE.length);
  const posts = ["/meal", "/change", "/change/preview", "/change/commit", "/delete", "/delete/preview", "/delete/commit", "/add/preview", "/add/commit"];
  const allowed = route === "" ? ["GET"] : route === "/add" ? ["GET", "POST"] : posts.includes(route) ? ["POST"] : null;
  if (allowed === null) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (!allowed.includes(request.method)) return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: allowed.join(", ") } });
  if (user === null) return problem(403, "person_required");
  if (backendOf(env) !== "skylight") return page(200, `<p class="note">Meals on the phone work with the Skylight calendar only.</p>`);
  if (route === "") return list(env);
  if (route.startsWith("/add")) return handleAdd(request, env, route, user);

  if (!sameOrigin(request)) return problem(403, "bad_origin");
  const text = await readBody(request);
  if (text === null) return problem(413, "too_large");
  const form = new URLSearchParams(text);
  const ref = readRef(form);
  if (!ref) return problem(400, "bad_request");
  const found = await find(env, ref);
  if (!found.ok) return problem(found.code === "not_found" ? 404 : found.code === "stale" ? 409 : 503, found.code);
  const m = found.meal;

  if (route === "/meal") {
    return page(
      200,
      facts(shown(m, ref.date)) +
        `<form method="post" action="${BASE}/change">${hiddenRef(ref)}<button type="submit" class="btn main">Change</button></form>` +
        `<form method="post" action="${BASE}/delete">${hiddenRef(ref)}<button type="submit" class="btn danger">Delete</button></form>` +
        back(BASE),
      "Meal",
    );
  }

  const before = { title: m.title ?? "", category: m.category ?? "", people: [...m.profiles] };
  if (route === "/change") return page(200, editForm(m, ref, before, await peopleOf(env)), "Change the meal");

  if (route === "/change/preview" || route === "/change/commit") {
    const after = { title: (form.get("title") ?? "").slice(0, 200), category: (form.get("category") ?? "").slice(0, 60), people: form.getAll("people").slice(0, 10).map((p) => p.slice(0, 60)) };
    const scope = form.get("scope");
    const again = async (code: string, status: number) => page(status, editForm(m, ref, after, await peopleOf(env), say(code)), "Change the meal");
    if (repeating(m) && scope !== "one" && scope !== "future" && scope !== "all") return again("scope_required", 400);
    const changes: Record<string, unknown> = {};
    if (after.title !== before.title) changes.title = after.title;
    if (after.category && after.category.toLowerCase() !== before.category.toLowerCase()) changes.category = after.category;
    if (!sameSet(after.people, before.people)) changes.people = after.people;
    if (!Object.keys(changes).length) return page(200, `${facts(shown(m, ref.date))}<p class="note">${escape(say("nothing"))}</p>${seeMeals}`, "No change");
    const chosen = repeating(m) ? (scope as Scope) : null;
    const input: MealInput = { ref, changes, ...(chosen ? { scope: chosen } : {}) };
    const carry = hiddenRef(ref) + hidden("title", after.title) + hidden("category", after.category) + after.people.map((p) => hidden("people", p)).join("") + (chosen ? hidden("scope", chosen) : "");
    if (route === "/change/preview") {
      const result = await runMealWrite(env, "preview", "update", input, user);
      if (!result.body.ok) return again(result.body.error.code, result.status);
      const next: Shown = { ...shown(m, ref.date), title: after.title, category: after.category || m.category, profiles: after.people };
      return page(
        200,
        facts(next, scopeWords(chosen, ref.date), "", new Set(Object.keys(changes))) +
          `<form method="post" action="${BASE}/change/commit">${carry}<button type="submit" class="btn main">Save</button></form>` +
          `<form method="post" action="${BASE}/change">${hiddenRef(ref)}<button type="submit" class="btn">Back</button></form>`,
        "Save this change?",
      );
    }
    const result = await runMealWrite(env, "commit", "update", input, user);
    if (!result.body.ok) {
      const code = result.body.error.code;
      if (code === "outcome_unknown" || code === "not_confirmed") return page(502, `<p class="error">${escape(say(code))}</p>${seeMeals}`, "Not sure it saved");
      return again(code, result.status);
    }
    return done("Changed", after.title, `${scopeWords(chosen, ref.date) ?? dayWords(ref.date)}.`, "Changed");
  }

  // Delete: a repeating meal asks which ones first, as its own step, with nothing chosen.
  const scope = form.get("scope");
  if (route === "/delete" || (repeating(m) && scope !== "one" && scope !== "future" && scope !== "all")) {
    if (!repeating(m)) return deletePreview(env, m, ref, null, user);
    return page(
      route === "/delete" ? 200 : 400,
      facts(shown(m, ref.date)) +
        (route === "/delete" ? "" : `<p class="error">${escape(say("scope_required"))}</p>`) +
        `<form method="post" action="${BASE}/delete/preview">${hiddenRef(ref)}<div class="card"><fieldset><legend class="field-label">Which ones?</legend><div class="chips">` +
        `<label class="chip"><input type="radio" name="scope" value="one" required>Only ${escape(dayWords(ref.date))}</label>` +
        `<label class="chip"><input type="radio" name="scope" value="future" required>${escape(dayWords(ref.date))} and later repeats</label>` +
        `<label class="chip"><input type="radio" name="scope" value="all" required>All repeats</label></div></fieldset></div>` +
        `<button type="submit" class="btn main">Preview</button></form>` +
        back(`${BASE}/meal`, ref),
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
  return done("Deleted", m.title ?? "", `${scopeWords(chosen, ref.date) ?? dayWords(ref.date)}.`, "Deleted");
}

async function deletePreview(env: Env, m: MealSittingDto, ref: Ref, scope: Scope | null, user: string): Promise<Response> {
  const result = await runMealWrite(env, "preview", "delete", { ref, ...(scope ? { scope } : {}) }, user);
  if (!result.body.ok) return problem(result.status, result.body.error.code);
  return page(
    200,
    facts(shown(m, ref.date), scopeWords(scope, ref.date)) +
      `<form method="post" action="${BASE}/delete/commit">${hiddenRef(ref)}${scope ? hidden("scope", scope) : ""}<button type="submit" class="btn main danger">Delete</button></form>` +
      back(`${BASE}/meal`, ref),
    "Delete this meal?",
  );
}
