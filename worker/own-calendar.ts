/**
 * The calendar read from Google, used only while the Skylight fallback is on. It answers the same calls as the
 * library's `calendar`, through GoogleSession, so every page and check in session.ts works on it unchanged.
 *
 * - Shown: the calendar Mantel writes to (GOOGLE_CALENDAR_ID) and any others shared with it (GOOGLE_READ_CALENDARS).
 *   If one of them can't be read the whole read fails: a list with events missing never passes for a full one.
 * - Changed: one-off events on GOOGLE_CALENDAR_ID only. A repeating event, or one on another calendar, is read only;
 *   a new repeating event is refused (repeat_unsupported), never made a one-off instead.
 * - Google's ids and versions become digits and hex, the forms the kitchen screen accepts. An edit or delete reads the
 *   day again and matches them there; nothing is stored.
 * - Subscribed calendars are Skylight's, so those calls are refused (skylight_off).
 */
import type { CreateEventInput, CreatePreview, EventDto, ProfileDto, SourceDto, UpdateEventInput, UpdatePreview } from "@davidwoods/skylight-mcp";
import type { GoogleEventDto, GoogleSession, HouseholdEvent } from "./google";
import { addDays, parseDate, wallTimeToIso } from "./google-events";
import { refused } from "./refusal";
import type { Result } from "./session";
import type { Skylight } from "./skylight-used";

/** The one calendar an event can go to. Not Google's id: that never leaves the Google object. */
export const OWN_CALENDAR = "google";
const LABEL = "Google Calendar";
/** GoogleSession reads at most 45 days at a time. */
const CHUNK_DAYS = 40;
const WALL_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/;

/** How a Google refusal reads here. Anything else passes on as it is. */
const CODES: Record<string, string> = {
  recurring_not_supported: "not_editable",
  invalid_event: "bad_input",
  // Google said no before anything was written, so nothing changed.
  GOOGLE_SIGNED_OUT: "read_failed",
  GOOGLE_FORBIDDEN: "read_failed",
};
/** `writing`: the call may already have written, so no clear answer means the outcome is unknown. */
async function ask<T>(call: () => Promise<Result<T>>, writing = false, missing = "read_failed"): Promise<T> {
  const unclear = writing ? "outcome_unknown" : "read_failed";
  let r: Result<T>;
  try {
    r = await call();
  } catch {
    throw refused(unclear);
  }
  if (r.ok) return r.data;
  const { code } = r.error;
  if (code === "GOOGLE_NOT_FOUND") throw refused(missing);
  throw refused(code === "GOOGLE_UNAVAILABLE" || code === "ERROR" ? unclear : (CODES[code] ?? code));
}

/** A Google id as up to 20 digits. */
async function digits(googleId: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(googleId));
  return new DataView(hash).getBigUint64(0).toString();
}
/** Google's last-changed time as hex, or "" when there is none (then the event can't be changed). */
function hexVersion(updated: string): string {
  const ms = Date.parse(updated);
  return Number.isNaN(ms) ? "" : ms.toString(16).padStart(12, "0");
}

type Google = Pick<DurableObjectStub<GoogleSession>, "household" | "previewCreateEvent" | "createEvent" | "previewUpdateEvent" | "updateEvent" | "previewDeleteEvent" | "deleteEvent">;
interface Times {
  start: string;
  end: string;
  allDay: boolean;
}

/** All-day times as dates (the end is the day after the last), timed ones as they are: the library's form for a preview. */
const plain = <T extends Times>(e: T): T => (e.allDay ? { ...e, start: e.start.slice(0, 10), end: e.end.slice(0, 10) } : e);

export function ownCalendar(google: Google, people: () => ProfileDto[], timezone: string): Skylight["calendar"] {
  const known = (ids: readonly string[]): ProfileDto[] => ids.flatMap((id) => people().find((p) => p.id === id) ?? []);

  const dto = async (e: GoogleEventDto, own: boolean, profileIds: readonly string[]): Promise<EventDto> => {
    const who = known(profileIds);
    const version = hexVersion(e.version);
    return {
      id: await digits(e.googleEventId), title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location,
      profiles: who.map((p) => p.label), profileIds: who.map((p) => p.id), labels: [], labelIds: [],
      recurring: e.recurring, seriesId: e.seriesId === null ? null : await digits(e.seriesId), detached: false, countdown: false,
      repeat: e.recurring ? { every: "other" } : null, editable: own && !e.recurring && version !== "", source: "google", version,
    };
  };

  const read = async (from: string, to: string): Promise<{ raw: HouseholdEvent; event: EventDto }[]> => {
    if (parseDate(from) === null || parseDate(to) === null || to < from) throw refused("bad_range");
    const found = new Map<string, { raw: HouseholdEvent; event: EventDto }>();
    for (let start = from; start <= to; start = addDays(start, CHUNK_DAYS)) {
      const last = addDays(start, CHUNK_DAYS - 1);
      for (const raw of await ask(() => google.household({ from: start, to: last < to ? last : to }) as Promise<Result<HouseholdEvent[]>>)) {
        const event = await dto(raw.event, raw.own, raw.profileIds);
        // An event across two chunks comes back twice.
        found.set(`${raw.own}|${event.id}`, { raw, event });
      }
    }
    return [...found.values()].sort((a, b) => Date.parse(a.raw.event.start) - Date.parse(b.raw.event.start));
  };

  /** The event an edit or delete names, read again now. */
  const find = async (ref: { id: string; date: string; version: string; scope?: unknown }) => {
    const that = (await read(ref.date, ref.date)).filter((x) => x.event.id === ref.id);
    if (that.length !== 1) throw refused("not_found");
    const { raw, event } = that[0]!;
    if (!event.editable) throw refused("not_editable");
    if (event.version !== ref.version) throw refused("stale");
    if (ref.scope !== undefined) throw refused("scope_not_allowed");
    return { event, ref: { eventId: raw.event.googleEventId, version: raw.event.version } };
  };

  const instant = (wall: unknown): string => {
    const m = typeof wall === "string" ? WALL_TIME.exec(wall) : null;
    const iso = m && wallTimeToIso(m[1]!, m[2]!, timezone);
    if (!iso) throw refused("invalid_time");
    return iso;
  };
  const checkPeople = (ids: readonly string[]): ProfileDto[] => {
    const who = known(ids);
    if (who.length !== ids.length) throw refused("unknown_profile");
    return who;
  };

  const newEvent = (input: CreateEventInput) => {
    if (input.calendar !== OWN_CALENDAR) throw refused("unknown_calendar");
    if (input.repeat !== undefined) throw refused("repeat_unsupported");
    const allDay = input.allDay === true;
    return {
      title: input.title,
      start: allDay ? input.start : instant(input.start),
      end: allDay ? (input.end ?? input.start) : instant(input.end),
      allDay,
      ...(input.location !== undefined ? { location: input.location } : {}),
      profileIds: checkPeople(input.profileIds ?? []).map((p) => p.id),
    };
  };

  /** The whole event as an edit leaves it, which is what Google is sent. */
  const edited = (now: EventDto, c: UpdateEventInput["changes"]) => {
    const allDay = c.allDay ?? now.allDay;
    if (allDay !== now.allDay && c.start === undefined) throw refused("invalid_time");
    let start: string;
    let end: string;
    if (allDay) {
      const first = now.start!.slice(0, 10);
      start = c.start ?? first;
      if (parseDate(start) === null) throw refused("invalid_time");
      // An event of several days keeps its length when only its first day moves.
      const length = now.allDay ? Math.round((parseDate(now.end!.slice(0, 10))! - parseDate(first)!) / 86_400_000) - 1 : 0;
      end = c.end ?? addDays(start, length);
    } else {
      start = c.start === undefined ? now.start! : instant(c.start);
      end = c.end === undefined && !now.allDay ? now.end! : instant(c.end);
    }
    const who = c.profileIds === undefined ? undefined : checkPeople(c.profileIds);
    return { event: { title: c.title ?? now.title, start, end, allDay, location: c.location ?? now.location ?? "", ...(who ? { profileIds: who.map((p) => p.id) } : {}) }, who };
  };

  /** What Google holds after a write, only when it reads back as asked. */
  const confirmed = async (written: { event: GoogleEventDto | null; confirmed: boolean; profileIds?: string[] }, asked: Times & { title: string; location: string | null }, ids: readonly string[]): Promise<EventDto> => {
    const e = written.event;
    const as = (x: typeof asked) => JSON.stringify([x.title, Date.parse(x.start), Date.parse(x.end), x.allDay, x.location]);
    const who = written.profileIds ?? ids;
    if (!written.confirmed || !e || as(e) !== as(asked) || who.join() !== ids.join()) throw refused("not_confirmed");
    return dto(e, true, who);
  };
  const off = (): Promise<never> => Promise.reject(refused("skylight_off"));

  return {
    events: async ({ from, to }) => (await read(from, to)).map((x) => x.event),
    async sources(): Promise<SourceDto[]> {
      return [{ id: OWN_CALENDAR, label: LABEL, kind: "google", role: "owner", editable: true, host: null, writable: true, skylightDefault: false, people: [] }];
    },
    async previewCreate(input): Promise<CreatePreview> {
      const event = newEvent(input);
      const p = plain(await ask(() => google.previewCreateEvent(event)));
      return {
        action: "create", title: p.title, start: p.start, end: p.end, allDay: p.allDay, location: p.location, notes: null,
        profileIds: event.profileIds, profiles: known(event.profileIds).map((x) => x.label), labelIds: [], labels: [],
        calendar: { id: OWN_CALENDAR, label: LABEL, kind: "google" }, timezone, countdown: false, repeat: null, warnings: [],
      };
    },
    async create(input) {
      const event = newEvent(input);
      const asked = await ask(() => google.previewCreateEvent(event));
      return confirmed(await ask(() => google.createEvent(event), true), asked, event.profileIds);
    },
    async previewUpdate(input): Promise<UpdatePreview<EventDto>> {
      const { event: now, ref } = await find(input);
      const { event, who } = edited(now, input.changes);
      const { after } = await ask(() => google.previewUpdateEvent({ ...event, ...ref }), false, "not_found");
      const c = input.changes;
      const times = plain(after);
      return {
        action: "update", event: now, scope: null, effect: "", warnings: [], google: true,
        changes: {
          ...(c.title !== undefined ? { title: after.title } : {}),
          ...(c.start !== undefined || c.end !== undefined ? { start: times.start, end: times.end } : {}),
          ...(c.allDay !== undefined ? { allDay: after.allDay } : {}),
          ...(c.location !== undefined ? { location: after.location } : {}),
          ...(who ? { profileIds: who.map((p) => p.id), profiles: who.map((p) => p.label) } : {}),
        },
      } as UpdatePreview<EventDto>;
    },
    async update(input) {
      const { event: now, ref } = await find(input);
      const { event, who } = edited(now, input.changes);
      const { after } = await ask(() => google.previewUpdateEvent({ ...event, ...ref }), false, "not_found");
      return confirmed(await ask(() => google.updateEvent({ ...event, ...ref }), true, "not_found"), after, who ? who.map((p) => p.id) : now.profileIds);
    },
    async previewDelete(input) {
      const { event, ref } = await find(input);
      await ask(() => google.previewDeleteEvent(ref), false, "not_found");
      return { action: "delete", event, scope: null, effect: "", google: true } as Awaited<ReturnType<Skylight["calendar"]["previewDelete"]>>;
    },
    async delete(input) {
      const { event, ref } = await find(input);
      if (!(await ask(() => google.deleteEvent(ref), true, "not_found")).confirmed) throw refused("not_confirmed");
      return { deleted: true, id: event.id, scope: null };
    },
    previewAddFeed: off,
    addFeed: off,
    previewRemoveFeed: off,
    removeFeed: off,
    previewSetFeedPeople: off,
    setFeedPeople: off,
  };
}
