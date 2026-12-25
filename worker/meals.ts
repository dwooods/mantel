/**
 * Adding, changing or deleting a meal from Mantel's screens: GET /app/meals (a day's meals with what an
 * edit must name) and POST /app/meals/preview and /app/meals/commit.
 *
 * Rules, as for events (events.ts):
 * - index.ts checks the Cloudflare Access token first. A person may edit and delete meals; so may the
 *   display's service token (David, 2026-11-19: meal Edit and Delete on the wall, built like events).
 * - Meals live only in Skylight, so a meal write needs WRITE_BACKEND=skylight. Unset, "google" or
 *   anything else refuses every meal write: Mantel never writes to Skylight unless told to.
 * - Every POST must carry this Worker's own Origin and a JSON content type. Bodies are capped.
 *   Only known fields are passed on; the session checks them again and the library again after it.
 * - A meal is named by what the list returned: ref {id, date, version}. A repeating meal needs a
 *   scope the person chose; Mantel never supplies one.
 * - Category and people go by name and are resolved inside the session. Ids are never accepted.
 * - Each commit writes one audit line: action, outcome, writer. Never a title, a name or a date.
 * - Titles, instructions and notes are family text: returned as JSON strings for the screen to escape.
 */
import type { MealSittingDto } from "@davidwoods/skylight-mcp";
import type { Env } from "./env";
import { isSignedOut } from "./errors";
import { addDays, parseDate } from "./google-events";
import { backendOf, readBody, sameOrigin, STATUS, todayIn, UNCERTAIN } from "./events";
import { mealPhotosOf, photosFor } from "./meal-photos";
import { ratingFor, ratingsOf, type Rating } from "./meal-ratings";
import { sessionFor, type MealEditWish, type MealRemoveWish, type MealWish, type Result } from "./session";

/** Room for the library's 5,000 characters of instructions, escaped as JSON. */
const MAX_BODY = 32 * 1024;
const MAX_RANGE_DAYS = 14;
const ACTIONS = ["create", "update", "delete"] as const;
type Action = (typeof ACTIONS)[number];
type Mode = "preview" | "commit";

const HEADERS: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: HEADERS });
const fail = (status: number, code: string) => ({ status, body: { ok: false as const, error: { name: "MantelWriteError", code } } });

/** One meal on one date, as the edit screens need it: what to show, and what an edit or delete must name. */
function editableMeal(m: MealSittingDto, date: string, rating: Rating | null, photo: string | undefined) {
  return {
    id: m.id,
    date,
    version: m.version,
    title: m.title ?? "",
    category: m.category,
    recurring: m.recurring,
    detached: m.detached,
    description: m.description,
    note: m.note,
    profiles: m.profiles,
    ...(rating ? { rating } : {}),
    ...(photo ? { photo } : {}),
  };
}

async function listMeals(request: Request, env: Env): Promise<Response> {
  if (backendOf(env) !== "skylight") return json({ status: "not_configured" });
  const session = sessionFor(env);
  if (!session) return json({ status: "not_configured" });
  const params = new URL(request.url).searchParams;
  const from = params.get("from") ?? todayIn(env.SKYLIGHT_TIMEZONE ?? "");
  if (from === null || parseDate(from) === null) return json({ status: "bad_range" }, 400);
  const to = params.get("to") ?? from;
  const fromMs = parseDate(from)!;
  const toMs = parseDate(to);
  if (toMs === null || toMs < fromMs || (toMs - fromMs) / 86_400_000 >= MAX_RANGE_DAYS) return json({ status: "bad_range" }, 400);
  let result: Result<MealSittingDto[]>;
  try {
    result = await session.mealSittings({ from, to });
  } catch {
    return json({ status: "unavailable" }, 503);
  }
  if (!result.ok) return json({ status: isSignedOut(result.error) ? "signed_out" : "unavailable" }, 503);
  const titles = result.data.map((m) => m.title);
  const [ratings, photos] = await Promise.all([ratingsOf(env, titles), mealPhotosOf(env, titles)]);
  const items: ReturnType<typeof editableMeal>[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    for (const m of result.data) if (m.dates.includes(day)) items.push(editableMeal(m, day, ratingFor(ratings, m.title), photosFor(photos, m.title)[0]));
  }
  return json({ status: "ok", from, to, items });
}

export type MealInput = { ref?: { id: string; date: string; version: string }; scope?: unknown; changes?: Record<string, unknown>; add?: Record<string, unknown> };

/** Only the fields a meal write may carry, each only if it has the right type. */
function pick(raw: Record<string, unknown>): MealInput {
  const out: MealInput = {};
  // An add: the meal itself. Anything else the body carries is dropped here.
  const add: Record<string, unknown> = {};
  for (const key of ["title", "date", "category"]) if (typeof raw[key] === "string") add[key] = raw[key];
  // A repeat is "weekly" or a rule; whatever it is goes to the session, which refuses what it cannot read.
  if (raw.repeat !== undefined) add.repeat = raw.repeat;
  if (Array.isArray(raw.people) && raw.people.length <= 10 && raw.people.every((p) => typeof p === "string")) add.people = raw.people;
  out.add = add;
  const ref = raw.ref as Record<string, unknown> | null | undefined;
  if (typeof ref === "object" && ref !== null && ["id", "date", "version"].every((k) => typeof ref[k] === "string")) {
    out.ref = { id: ref.id as string, date: ref.date as string, version: ref.version as string };
  }
  if (raw.scope !== undefined) out.scope = raw.scope;
  const c = raw.changes as Record<string, unknown> | null | undefined;
  if (typeof c === "object" && c !== null && !Array.isArray(c)) {
    const changes: Record<string, unknown> = {};
    if (typeof c.title === "string") changes.title = c.title;
    if (typeof c.category === "string") changes.category = c.category;
    // The instructions, from the kitchen screen too (David, 2026-12-24); "" clears them. The library checks the length.
    if (typeof c.description === "string") changes.description = c.description;
    if (Array.isArray(c.people) && c.people.length <= 10 && c.people.every((p) => typeof p === "string")) changes.people = c.people;
    out.changes = changes;
  }
  return out;
}

export async function runMealWrite(env: Env, mode: Mode, action: Action, input: MealInput, user: string | null) {
  let result: { status: number; body: Result<unknown> };
  if (user === null) result = fail(403, "person_required");
  else if (backendOf(env) !== "skylight") result = fail(503, "not_configured");
  else if (action !== "create" && !input.ref) result = fail(400, "bad_request");
  else if (input.scope !== undefined && input.scope !== "one" && input.scope !== "future" && input.scope !== "all") result = fail(409, "scope_not_allowed");
  else if (action === "update" && (!input.changes || Object.keys(input.changes).length === 0)) result = fail(400, "bad_request");
  else {
    const session = sessionFor(env);
    if (!session) result = fail(503, "not_configured");
    else {
      const scope = input.scope === undefined ? {} : { scope: input.scope as "one" | "future" | "all" };
      let body: Result<unknown>;
      try {
        if (action === "create") {
          const wish = (input.add ?? {}) as unknown as MealWish;
          body = mode === "preview" ? await session.previewCreateMeal(wish) : await session.createMeal(wish);
        } else if (action === "update") {
          const wish = { ...input.ref, ...scope, changes: input.changes! } as MealEditWish;
          body = mode === "preview" ? await session.previewUpdateMeal(wish) : await session.updateMeal(wish);
        } else {
          const wish = { ...input.ref, ...scope } as MealRemoveWish;
          body = mode === "preview" ? await session.previewDeleteMeal(wish) : await session.deleteMeal(wish);
        }
        if (!body.ok && isSignedOut(body.error)) body = { ok: false, error: { name: "AuthenticationError", code: "SKYLIGHT_SIGNED_OUT" } };
        result = mode === "commit" && !body.ok && STATUS[body.error.code] === undefined ? UNCERTAIN : { status: body.ok ? 200 : (STATUS[body.error.code] ?? 503), body };
      } catch {
        result = mode === "commit" ? UNCERTAIN : { status: 503, body: { ok: false, error: { name: "Error", code: "SKYLIGHT_UNAVAILABLE" } } };
      }
    }
  }
  if (mode === "commit") {
    const outcome = result.body.ok ? "ok" : result.body.error.code;
    console.log(JSON.stringify({ mantel: "meal-write", action, outcome, user }));
  }
  return result;
}

async function mealWrite(request: Request, env: Env, mode: Mode, user: string | null): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "POST" } });
  if (!sameOrigin(request)) return json(fail(403, "bad_origin").body, 403);
  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) return json(fail(415, "json_required").body, 415);
  const text = await readBody(request, MAX_BODY);
  if (text === null) return json(fail(413, "too_large").body, 413);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return json(fail(400, "bad_request").body, 400);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return json(fail(400, "bad_request").body, 400);
  const action = (raw as { action?: unknown }).action;
  if (!ACTIONS.includes(action as Action)) return json(fail(400, "bad_request").body, 400);
  const r = await runMealWrite(env, mode, action as Action, pick(raw as Record<string, unknown>), user);
  return json(r.body, r.status);
}

export async function handleMeals(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  if (pathname === "/app/meals") {
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
    return listMeals(request, env);
  }
  if (pathname === "/app/meals/preview") return mealWrite(request, env, "preview", user);
  if (pathname === "/app/meals/commit") return mealWrite(request, env, "commit", user);
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}
