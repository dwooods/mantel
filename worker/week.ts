/**
 * GET /app/week: everything the display needs for one redraw, in one response.
 *
 * Each section carries its own status, so one failing read (say chores) leaves the rest
 * usable. The exception is a sign-in failure: then nothing is shown and the display is
 * told it is signed out.
 *
 * Events come from two places. The family's shared Google calendar is read from Google
 * (those events can be changed by Mantel); everything else comes through Skylight and is
 * display-only. `sources` says which of the two could be read.
 *
 * What is deliberately not returned:
 * - Event, chore and meal ids. Event ids change after a time edit, so nothing downstream
 *   may treat one as identity; a read-only display has no use for them. seriesId is kept.
 * - Anything the library already withholds (emails, calendar ids, feed addresses, notes).
 *
 * Titles and locations are whatever the family typed. They are returned as JSON strings;
 * the display must escape them and never treat them as markup.
 */
import type { Env } from "./env";
import { isSignedOut } from "./errors";
import { googleFor, isGoogleSignedOut, type GoogleEventDto } from "./google";
import { sameEventKey } from "./google-events";
import { noSkylight } from "./household";
import { sessionFor, type Result } from "./session";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

type Section<T> = { status: "ok"; items: T[] } | { status: "unavailable" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** Parse YYYY-MM-DD as a real calendar date; null for 2026-02-30 and the like. */
function parseDate(value: string | null): number | null {
  if (value === null || !DATE.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value) return null;
  return time;
}

function todayIn(timezone: string): string | null {
  try {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return null;
  }
}

function section<T, U>(result: Result<T[]>, map: (item: T) => U): Section<U> {
  return result.ok ? { status: "ok", items: result.data.map(map) } : { status: "unavailable" };
}

/** One of an event's people or labels, with the colour Skylight gives it. No ids leave the Worker. */
interface Tag {
  label: string;
  color: string | null;
  person: boolean;
}
type Colours = Map<string, string | null>;
const HEX = /^#[0-9a-fA-F]{6}$/;

function colours(result: Result<{ id: string; color: string | null }[]>): Colours {
  const map: Colours = new Map();
  if (result.ok) for (const c of result.data) map.set(c.id, typeof c.color === "string" && HEX.test(c.color) ? c.color : null);
  return map;
}

/** People first, then labels, each matched to its colour by id (two labels can share a name). */
function tagsFor(e: SkylightEvent, profiles: Colours, labels: Colours): Tag[] {
  const part = (names: unknown, ids: unknown, from: Colours, person: boolean): Tag[] => {
    if (!Array.isArray(names)) return [];
    const list = Array.isArray(ids) ? ids : [];
    return names
      .filter((n): n is string => typeof n === "string")
      .map((label, i) => ({ label, color: typeof list[i] === "string" ? (from.get(list[i]) ?? null) : null, person }));
  };
  return [...part(e.profiles, e.profileIds, profiles, true), ...part(e.labels, e.labelIds, labels, false)];
}

type SourceStatus = "ok" | "signed_out" | "unavailable" | "not_configured";

interface SkylightEvent {
  title: string;
  start: string | null;
  end: string | null;
  allDay: boolean;
  location: unknown;
  profiles: unknown;
  labels: unknown;
  profileIds?: unknown;
  labelIds?: unknown;
  recurring: unknown;
  seriesId: unknown;
  source: string;
}

/**
 * One event list from two reads.
 *
 * The shared calendar is read from Google, because those are the events Mantel can change.
 * Skylight syncs the same calendar, so its copy of each of those events is dropped: a
 * Skylight event marked as coming from Google is left out when Google returned an event
 * with the same title and time. Everything else Skylight has (feeds, other linked
 * calendars, its own events) is kept and is display-only.
 *
 * When Google could not be read, Skylight's list is returned as it is. When Skylight's list could
 * not be read, Google's is returned as "partial", so the wall says some events are missing. That
 * does not apply when Skylight is not set up: Google is then the whole calendar.
 */
function mergeEvents(skylight: Result<SkylightEvent[]>, google: GoogleEventDto[] | null, timezone: string, profiles: Colours, labels: Colours, skylightSetUp: boolean) {
  if (!skylight.ok && google === null) return { status: "unavailable" as const };
  const googleKeys = new Set((google ?? []).map((e) => sameEventKey(e, timezone)));
  // Tags of the Skylight copies that are dropped, so Google's copy can be drawn as Skylight draws it.
  const droppedTags = new Map<string, Tag[]>();
  const fromSkylight = (skylight.ok ? skylight.data : [])
    .filter((e) => {
      if (google === null || e.source !== "google" || e.start === null || e.end === null) return true;
      const key = sameEventKey({ title: e.title, start: e.start, end: e.end, allDay: e.allDay }, timezone);
      if (key === null || !googleKeys.has(key)) return true;
      if (!droppedTags.has(key)) droppedTags.set(key, tagsFor(e, profiles, labels));
      return false;
    })
    .map((e) => ({
      title: e.title,
      start: e.start,
      end: e.end,
      allDay: e.allDay,
      location: e.location,
      profiles: e.profiles,
      labels: e.labels,
      tags: tagsFor(e, profiles, labels),
      recurring: e.recurring,
      seriesId: e.seriesId,
      source: e.source,
      editable: false,
    }));
  const fromGoogle = (google ?? []).map((e) => ({
    title: e.title,
    start: e.start,
    end: e.end,
    allDay: e.allDay,
    location: e.location,
    profiles: [],
    labels: [],
    tags: droppedTags.get(sameEventKey(e, timezone) ?? "") ?? [],
    recurring: e.recurring,
    seriesId: e.seriesId,
    source: "google",
    editable: true,
  }));
  // Events with no readable start go last.
  const when = (start: string | null): number => {
    const time = start === null ? Number.NaN : Date.parse(start);
    return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
  };
  const items = [...fromGoogle, ...fromSkylight].sort((a, b) => when(a.start) - when(b.start));
  return { status: skylight.ok || !skylightSetUp ? ("ok" as const) : ("partial" as const), items };
}

export async function handleWeek(request: Request, env: Env): Promise<Response> {
  const stub = sessionFor(env);
  const google = googleFor(env);
  const timezone = env.SKYLIGHT_TIMEZONE;
  const today = typeof timezone === "string" ? todayIn(timezone) : null;
  // Skylight and Google are independent: either one alone is enough to show a week.
  // With no Skylight the session object reads Google too, so without Google there is nothing.
  if (!today || (!google && (!stub || noSkylight(env)))) return json({ error: "not_configured" }, 503);

  const params = new URL(request.url).searchParams;
  const from = params.get("from") ?? today;
  const fromTime = parseDate(from);
  const to = params.get("to") ?? (fromTime === null ? "" : new Date(fromTime + 6 * DAY_MS).toISOString().slice(0, 10));
  const toTime = parseDate(to);
  if (fromTime === null || toTime === null || toTime < fromTime || (toTime - fromTime) / DAY_MS >= MAX_DAYS) {
    return json({ error: "bad_range" }, 400);
  }

  // With no Skylight frame id there is nothing to ask Skylight: each section is simply unavailable.
  const notRun = { ok: false, error: { name: "NotConfigured", code: "not_configured" } } as const;
  const [profiles, labels, events, meals, chores, googleEvents] = await Promise.all([
    stub ? stub.profiles() : notRun,
    stub ? stub.labels() : notRun,
    stub ? stub.events({ from, to }) : notRun,
    stub ? stub.mealSittings({ from, to }) : notRun,
    stub ? stub.chores({ date: today }) : notRun,
    google ? google.events({ from, to }) : Promise.resolve(null),
  ]);

  const googleStatus: SourceStatus =
    googleEvents === null ? "not_configured" : googleEvents.ok ? "ok" : isGoogleSignedOut(googleEvents.error) ? "signed_out" : "unavailable";
  const results = [profiles, events, meals, chores];
  const skylightSignedOut = results.some((r) => !r.ok && isSignedOut(r.error));
  const skylightStatus: SourceStatus = !stub || noSkylight(env)
    ? "not_configured"
    : skylightSignedOut
      ? "signed_out"
      : results.every((r) => !r.ok)
        ? "unavailable"
        : "ok";

  // With no usable Google read, a Skylight failure is the whole answer, as before.
  if (googleStatus !== "ok") {
    if (skylightStatus === "not_configured") {
      // Google is all there is, and it could not be read.
      if (googleStatus === "signed_out") return json({ error: "signed_out" }, 503);
      if (googleStatus === "unavailable") return json({ error: "google_unavailable" }, 502);
    }
    if (skylightSignedOut) return json({ error: "signed_out" }, 503);
    if (skylightStatus === "unavailable") return json({ error: "skylight_unavailable" }, 502);
  }

  return json({
    generatedAt: new Date().toISOString(),
    timezone,
    today,
    range: { from, to },
    sources: { skylight: skylightStatus, google: googleStatus },
    profiles: section(profiles, (p) => ({ label: p.label, color: p.color })),
    events: mergeEvents(events, googleEvents !== null && googleEvents.ok ? googleEvents.data : null, timezone as string, colours(profiles), colours(labels), stub !== null),
    // Description and note are person-written text (unredacted, may hold links): passed as text for
    // the wall to escape. Ids, profile ids and versions stay here until meal writes need them.
    meals: section(meals, (m) => ({
      dates: m.dates, title: m.title, category: m.category, recurring: m.recurring,
      description: m.description, note: m.note, profiles: m.profiles, repeat: m.repeat,
    })),
    chores: {
      date: today,
      ...section(chores, (c) => ({
        title: c.title,
        time: c.time,
        done: c.done,
        profile: c.profile,
        upForGrabs: c.upForGrabs,
        points: c.points,
      })),
    },
  });
}
