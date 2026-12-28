/**
 * GoogleSession: the one place Mantel holds its Google access and talks to Google Calendar.
 *
 * Mantel writes events to one Google calendar, a calendar made for Mantel, as a Google
 * service account that the calendar is shared with. It never writes to Skylight; Skylight
 * sees these events through its own Google sync once that calendar is linked.
 *
 * How access works: the service account's key is a Wrangler secret (GOOGLE_SERVICE_ACCOUNT_KEY,
 * the downloaded JSON file as one string). Mantel signs a short-lived request with the
 * private key, trades it at the token host for an access token that lasts about an hour,
 * and keeps only that access token in this object's storage. There is no sign-in page and
 * no refresh token.
 *
 * Rules this class keeps:
 * - No fetch handler. It is reachable only by RPC from Mantel's own Worker.
 * - No method returns a token, the key, the service account's address, or any part of them.
 * - Errors cross RPC as a name and a code. Google's response bodies stay inside the object.
 * - Three hosts only, fixed in code: the signed request goes to oauth2.googleapis.com and
 *   an access token to www.googleapis.com (calendar) or docs.googleapis.com (the house guide's Doc). The key's own token_uri field is ignored.
 *   Redirects are not followed (the Workers runtime has no "error" mode, so they are
 *   left unfollowed and the 3xx answer is treated as a failure).
 * - One calendar is written: the configured one. No method takes a calendar, and nothing lists calendars.
 *   household() also reads the calendars in GOOGLE_READ_CALENDARS, for the Skylight fallback; they are never written.
 * - One scope to a token: calendar.events, or documents for the house guide's Doc (David, 2026-12-27). They are asked for
 *   and kept apart, so trouble with one never stops the other, and the calendar's token can't touch a Doc.
 * - One Doc is read and written, by readGuideDoc and writeGuideDoc: only one that is blank or already the guide (guide-doc.ts).
 * - Every write is two methods with the same arguments: a preview that changes nothing,
 *   and a commit that runs every check again, writes, and reads back.
 * - Commits run one at a time, so two taps on the same button cannot both pass the
 *   duplicate check, and two edits of the same event cannot both pass the version check.
 * - An edit or delete names the event's id and the version it was shown. A different
 *   version means someone changed the event since, and the write is refused.
 * - Recurring events are read but never edited or deleted here: one change could hit a
 *   whole series, and Mantel has no screen yet that says so clearly.
 * - At most 20 commits in any ten minutes, counted in storage so a restart does not reset it.
 * - Fail closed: a key that cannot be used, or that Google rejects, reports signed out and
 *   Mantel never falls back to another credential. After Google rejects the key, Mantel
 *   does not ask again for a minute.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { DOC_FIELDS, DOC_ID, docRequests, readDoc, type DocLine, type DocLook, type RawDoc } from "./guide-doc";
import { addDays, localDate, parseDate, sameEventKey, startOfDay, toLocalIso, validateCreate, type CreateEventInput, type NormalizedEvent } from "./google-events";
import type { Result, SessionError, SessionStatus } from "./session";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API_BASE = "https://www.googleapis.com/calendar/v3";
const DOCS_BASE = "https://docs.googleapis.com/v1/documents";
/** Each access: where its token is kept, and the one scope it is asked for with. */
const ACCESS = {
  calendar: { key: "google-token", scope: "https://www.googleapis.com/auth/calendar.events" },
  docs: { key: "google-docs-token", scope: "https://www.googleapis.com/auth/documents" },
} as const;
type Access = keyof typeof ACCESS;
/** After Google rejects the key, do not ask again for this long. */
const REJECTED_BACKOFF_MS = 60 * 1000;
const ASSERTION_LIFETIME_S = 3600;
/** Refresh this long before the access token expires. */
const EXPIRY_MARGIN_MS = 60 * 1000;
const MAX_PAGES = 4;
const MAX_RANGE_DAYS = 45;
const DAY_MS = 24 * 60 * 60 * 1000;
/** At most this many commits (create, edit or delete) in WRITE_WINDOW_MS. */
const WRITE_LIMIT = 20;
const WRITE_WINDOW_MS = 10 * 60 * 1000;
const WRITE_TIMES_KEY = "write-times";

// A Google calendar id is an address-like string. No slash, no whitespace.
const CALENDAR_ID = /^[A-Za-z0-9._@#-]{3,254}$/;
const SERVICE_ACCOUNT_EMAIL = /^[A-Za-z0-9._-]{1,100}@[A-Za-z0-9-]{1,100}\.iam\.gserviceaccount\.com$/;
const EVENT_ID = /^[A-Za-z0-9_-]{1,1024}$/;

/** The only thing stored: the current access token. The key is never copied into storage. */
export interface GoogleToken {
  version: 2;
  accessToken: string;
  /** Epoch milliseconds the access token stops working. */
  expiresAt: number;
}

export interface ServiceAccountKey {
  email: string;
  /** PKCS#8 private key bytes. */
  der: Uint8Array;
}

/**
 * Read the service account key file's text. Returns null unless it has the shape of one:
 * a JSON object with a service account address and a PKCS#8 private key. Never throws,
 * and never puts any part of the text in an error.
 */
export function parseServiceAccountKey(raw: unknown): ServiceAccountKey | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 20_000) return null;
  let file: { type?: unknown; client_email?: unknown; private_key?: unknown };
  try {
    file = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof file !== "object" || file === null) return null;
  if (file.type !== undefined && file.type !== "service_account") return null;
  if (typeof file.client_email !== "string" || !SERVICE_ACCOUNT_EMAIL.test(file.client_email)) return null;
  if (typeof file.private_key !== "string") return null;
  const body = file.private_key.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+=*$/.test(body) || body.length < 100) return null;
  try {
    const binary = atob(body);
    return { email: file.client_email, der: Uint8Array.from(binary, (c) => c.charCodeAt(0)) };
  } catch {
    return null;
  }
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const base64urlText = (value: unknown): string => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** An event as Mantel hands it on. No description, attendees, creator, links or account details. */
export interface GoogleEventDto {
  googleEventId: string;
  title: string;
  /** Timed: local ISO with offset. All-day: local midnight of the first day, same format. */
  start: string;
  /** Timed: local ISO with offset. All-day: local midnight after the last day. */
  end: string;
  allDay: boolean;
  location: string | null;
  recurring: boolean;
  seriesId: string | null;
  /** Google's last-changed stamp. An edit or delete must name the one it was shown; a different one means the event changed. */
  version: string;
}

/** An event for the Skylight fallback: also whether it is on the calendar Mantel writes to, and who Mantel said it is for. */
export interface HouseholdEvent {
  event: GoogleEventDto;
  own: boolean;
  profileIds: string[];
}

export interface CreatePreview {
  action: "create";
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
}

export interface CreateOutcome {
  event: GoogleEventDto;
  /** Who the event is for as Google holds it now. Only when the call said who. */
  profileIds?: string[];
  /** False when the write succeeded but the read-back did not. */
  confirmed: boolean;
}

/** An event as it is, for the edit and delete previews. */
export interface EventShape {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
}
export interface UpdateEventInput extends CreateEventInput {
  /** The id and version from the editable-events read. Never stored. */
  eventId: string;
  version: string;
}
export interface DeleteEventInput {
  eventId: string;
  version: string;
}
export interface UpdatePreview {
  action: "update";
  before: EventShape;
  after: EventShape;
}
export interface DeletePreview {
  action: "delete";
  event: EventShape;
}
export interface WriteOutcome {
  event: GoogleEventDto | null;
  /** Who the event is for as Google holds it now. Only when the call said who. */
  profileIds?: string[];
  /** False when the write succeeded but the read-back did not. */
  confirmed: boolean;
}

class GoogleError extends Error {
  constructor(
    public override name: string,
    public code: string,
  ) {
    super(code);
  }
}
const signedOut = (): GoogleError => new GoogleError("GoogleAuthError", "GOOGLE_SIGNED_OUT");
const unavailable = (): GoogleError => new GoogleError("GoogleUnavailableError", "GOOGLE_UNAVAILABLE");
const refused = (code: string): GoogleError => new GoogleError("GoogleWriteRefused", code);

/** Whether an error from this object means "no usable Google access". */
export function isGoogleSignedOut(error: { code?: unknown } | null | undefined): boolean {
  return error?.code === "GOOGLE_SIGNED_OUT";
}

/** The household's Google object. Null unless the calendar, the timezone and a service account key are all configured. */
export function googleFor(env: Env): DurableObjectStub<GoogleSession> | null {
  if (!env.GOOGLE) return null;
  if (typeof env.GOOGLE_CALENDAR_ID !== "string" || !CALENDAR_ID.test(env.GOOGLE_CALENDAR_ID)) return null;
  if (parseServiceAccountKey(env.GOOGLE_SERVICE_ACCOUNT_KEY) === null) return null;
  if (typeof env.SKYLIGHT_TIMEZONE !== "string" || env.SKYLIGHT_TIMEZONE.length === 0) return null;
  return env.GOOGLE.get(env.GOOGLE.idFromName("household"));
}

/** Where Mantel keeps who an event is for: a private property only this service account's project can see. */
const PEOPLE_PROPERTY = "mantelPeople";
const PEOPLE_IDS = /^\d{1,20}(,\d{1,20}){0,9}$/;
function peopleOn(raw: RawEvent): string[] {
  const value = (raw.extendedProperties as { private?: Record<string, unknown> } | undefined)?.private?.[PEOPLE_PROPERTY];
  return typeof value === "string" && PEOPLE_IDS.test(value) ? value.split(",") : [];
}
/** Who a write says the event is for, as the property's value; undefined when it does not say. */
function peopleAsked(input: unknown): string | undefined {
  const ids = (input as { profileIds?: unknown } | null)?.profileIds;
  if (ids === undefined) return undefined;
  const value = Array.isArray(ids) ? ids.join(",") : null;
  if (value === null || (value !== "" && !PEOPLE_IDS.test(value))) throw refused("bad_input");
  return value;
}

/** The extra calendars to read, from GOOGLE_READ_CALENDARS: ids with commas between. Null when any of them is malformed. */
export function readCalendars(env: Env): string[] | null {
  const ids = (env.GOOGLE_READ_CALENDARS ?? "").split(",").map((id) => id.trim()).filter((id) => id !== "");
  return ids.every((id) => CALENDAR_ID.test(id)) ? [...new Set(ids)].filter((id) => id !== env.GOOGLE_CALENDAR_ID) : null;
}

interface RawEvent {
  extendedProperties?: unknown;
  iCalUID?: unknown;
  id?: unknown;
  status?: unknown;
  summary?: unknown;
  location?: unknown;
  recurringEventId?: unknown;
  recurrence?: unknown;
  updated?: unknown;
  start?: { date?: unknown; dateTime?: unknown };
  end?: { date?: unknown; dateTime?: unknown };
}

const shape = (e: GoogleEventDto | CreatePreview): EventShape => ({ title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location });

export class GoogleSession extends DurableObject<Env> {
  /** One refresh at a time for each access, shared by every caller that needs it. */
  #refreshing: Partial<Record<Access, Promise<string>>> = {};
  #imported: { email: string; key: CryptoKey } | null = null;
  /** Epoch milliseconds before which Mantel will not ask Google for a token again. */
  #rejectedUntil: Record<Access, number> = { calendar: 0, docs: 0 };
  /** Commits wait on this, so they run one after another. */
  #writes: Promise<unknown> = Promise.resolve();

  get #timezone(): string {
    return this.env.SKYLIGHT_TIMEZONE ?? "";
  }

  #calendarPath(id = this.env.GOOGLE_CALENDAR_ID ?? ""): string {
    if (!CALENDAR_ID.test(id)) throw unavailable();
    return `/calendars/${encodeURIComponent(id)}/events`;
  }

  #stored(access: Access = "calendar"): GoogleToken | null {
    return this.ctx.storage.kv.get<GoogleToken>(ACCESS[access].key) ?? null;
  }

  /** The key, imported once per object lifetime. A key that cannot be imported counts as signed out. */
  async #signingKey(): Promise<{ email: string; key: CryptoKey }> {
    const parsed = parseServiceAccountKey(this.env.GOOGLE_SERVICE_ACCOUNT_KEY);
    if (!parsed) throw signedOut();
    if (!this.#imported || this.#imported.email !== parsed.email) {
      try {
        const key = await crypto.subtle.importKey("pkcs8", parsed.der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
        this.#imported = { email: parsed.email, key };
      } catch {
        throw signedOut();
      }
    }
    return this.#imported;
  }

  async #accessToken(access: Access): Promise<string> {
    const stored = this.#stored(access);
    if (stored && stored.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return stored.accessToken;
    if (this.#rejectedUntil[access] > Date.now()) throw signedOut();
    return (this.#refreshing[access] ??= this.#refresh(access).finally(() => {
      delete this.#refreshing[access];
    }));
  }

  async #refresh(access: Access): Promise<string> {
    const { email, key } = await this.#signingKey();
    const issuedAt = Math.floor(Date.now() / 1000);
    const unsigned = `${base64urlText({ alg: "RS256", typ: "JWT" })}.${base64urlText({ iss: email, scope: ACCESS[access].scope, aud: TOKEN_URL, iat: issuedAt, exp: issuedAt + ASSERTION_LIFETIME_S })}`;
    let signature: ArrayBuffer;
    try {
      signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
    } catch {
      throw signedOut();
    }
    let response: Response;
    try {
      response = await fetch(TOKEN_URL, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: `${unsigned}.${base64url(new Uint8Array(signature))}`,
        }).toString(),
      });
    } catch {
      throw unavailable();
    }
    if (response.status === 400 || response.status === 401) {
      const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
      if (body?.error === "invalid_grant" || body?.error === "invalid_client") {
        // Google does not accept this key (deleted, disabled or wrong). Drop the token and wait before asking again.
        this.ctx.storage.kv.delete(ACCESS[access].key);
        this.#rejectedUntil[access] = Date.now() + REJECTED_BACKOFF_MS;
        throw signedOut();
      }
      throw unavailable();
    }
    if (!response.ok) throw unavailable();
    const body = (await response.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (typeof body?.access_token !== "string" || typeof body.expires_in !== "number") throw unavailable();
    this.ctx.storage.kv.put<GoogleToken>(ACCESS[access].key, { version: 2, accessToken: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 });
    return body.access_token;
  }

  async #api(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<unknown> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.#accessToken("calendar");
      let response: Response;
      try {
        response = await fetch(`${API_BASE}${path}`, {
          method,
          redirect: "manual",
          headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        throw unavailable();
      }
      if (response.status === 401 && attempt === 0) {
        // The access token was rejected early. Drop it and get a new one once.
        this.ctx.storage.kv.delete(ACCESS.calendar.key);
        continue;
      }
      if (response.status === 403) throw new GoogleError("GoogleCalendarError", "GOOGLE_FORBIDDEN");
      if (response.status === 404 || response.status === 410) throw new GoogleError("GoogleCalendarError", "GOOGLE_NOT_FOUND");
      if (!response.ok) throw unavailable();
      if (response.status === 204) return null;
      return response.json().catch(() => {
        throw unavailable();
      });
    }
    throw unavailable();
  }

  /** One call to Google Docs. Why Google said no matters here, because a person has to put it right. */
  async #docs(path: string, body?: unknown): Promise<unknown> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.#accessToken("docs");
      let response: Response;
      try {
        response = await fetch(`${DOCS_BASE}/${path}`, {
          method: body === undefined ? "GET" : "POST",
          redirect: "manual",
          headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        throw unavailable();
      }
      if (response.status === 401 && attempt === 0) {
        this.ctx.storage.kv.delete(ACCESS.docs.key);
        continue;
      }
      if (response.status === 403) {
        const said = (await response.json().catch(() => null)) as { error?: { details?: unknown } } | null;
        const details = Array.isArray(said?.error?.details) ? (said.error.details as { reason?: unknown }[]) : [];
        throw new GoogleError("GoogleDocError", details.some((d) => d?.reason === "SERVICE_DISABLED") ? "docs_off" : "doc_not_shared");
      }
      if (response.status === 404) throw new GoogleError("GoogleDocError", "doc_not_found");
      if (!response.ok) throw unavailable();
      return response.json().catch(() => {
        throw unavailable();
      });
    }
    throw unavailable();
  }

  #toDto(raw: RawEvent): GoogleEventDto | null {
    if (typeof raw.id !== "string" || !EVENT_ID.test(raw.id) || raw.status === "cancelled") return null;
    const tz = this.#timezone;
    let start: string;
    let end: string;
    let allDay: boolean;
    if (typeof raw.start?.date === "string" && typeof raw.end?.date === "string") {
      if (parseDate(raw.start.date) === null || parseDate(raw.end.date) === null) return null;
      allDay = true;
      start = toLocalIso(startOfDay(raw.start.date, tz), tz);
      end = toLocalIso(startOfDay(raw.end.date, tz), tz);
    } else if (typeof raw.start?.dateTime === "string" && typeof raw.end?.dateTime === "string") {
      const startMs = Date.parse(raw.start.dateTime);
      const endMs = Date.parse(raw.end.dateTime);
      if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null;
      allDay = false;
      start = toLocalIso(startMs, tz);
      end = toLocalIso(endMs, tz);
    } else {
      return null;
    }
    return {
      googleEventId: raw.id,
      title: typeof raw.summary === "string" ? raw.summary : "",
      start,
      end,
      allDay,
      location: typeof raw.location === "string" && raw.location.length > 0 ? raw.location : null,
      recurring: typeof raw.recurringEventId === "string" || Array.isArray(raw.recurrence),
      seriesId: typeof raw.recurringEventId === "string" ? raw.recurringEventId : null,
      version: typeof raw.updated === "string" ? raw.updated : "",
    };
  }

  /** Events on the configured calendar from the start of `from` to the end of `to`, both local days. */
  async #list(from: string, to: string): Promise<GoogleEventDto[]> {
    return (await this.#listRaw(from, to, this.#calendarPath())).map((e) => e.dto);
  }

  async #listRaw(from: string, to: string, path: string): Promise<{ dto: GoogleEventDto; raw: RawEvent }[]> {
    const fromTime = parseDate(from);
    const toTime = parseDate(to);
    if (fromTime === null || toTime === null || toTime < fromTime || (toTime - fromTime) / DAY_MS >= MAX_RANGE_DAYS) {
      throw new GoogleError("GoogleRangeError", "bad_range");
    }
    const tz = this.#timezone;
    const query = new URLSearchParams({
      timeMin: new Date(startOfDay(from, tz)).toISOString(),
      timeMax: new Date(startOfDay(addDays(to, 1), tz)).toISOString(),
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: "250",
      timeZone: tz,
    });
    const events: { dto: GoogleEventDto; raw: RawEvent }[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      if (pageToken) query.set("pageToken", pageToken);
      const body = (await this.#api("GET", `${path}?${query.toString()}`)) as { items?: unknown; nextPageToken?: unknown };
      for (const raw of Array.isArray(body.items) ? (body.items as RawEvent[]) : []) {
        const dto = this.#toDto(raw);
        if (dto) events.push({ dto, raw });
      }
      if (typeof body.nextPageToken !== "string") return events;
      pageToken = body.nextPageToken;
    }
    // More pages than Mantel will read. An incomplete list must not pass for a complete one.
    throw unavailable();
  }

  async #run<T>(fn: () => Promise<T>): Promise<Result<T>> {
    try {
      return { ok: true, data: await fn() };
    } catch (error) {
      // Only this object's own errors carry a name and code out. Anything else is opaque.
      const safe: SessionError = error instanceof GoogleError ? { name: error.name, code: error.code } : { name: "Error", code: "ERROR" };
      return { ok: false, error: safe };
    }
  }

  /** What a create would write, as the display should show it. */
  #describe(event: NormalizedEvent): CreatePreview {
    const tz = this.#timezone;
    if (event.allDay) {
      return {
        action: "create",
        title: event.title,
        start: toLocalIso(startOfDay(event.startDate!, tz), tz),
        end: toLocalIso(startOfDay(addDays(event.endDate!, 1), tz), tz),
        allDay: true,
        location: event.location,
      };
    }
    return {
      action: "create",
      title: event.title,
      start: toLocalIso(event.startMs!, tz),
      end: toLocalIso(event.endMs!, tz),
      allDay: false,
      location: event.location,
    };
  }

  /** Every check a create must pass. Used by both the preview and the commit. */
  async #checkCreate(input: unknown): Promise<{ event: NormalizedEvent; preview: CreatePreview }> {
    const valid = validateCreate(input);
    if (!valid.ok) throw refused(valid.code);
    const tz = this.#timezone;
    const preview = this.#describe(valid.event);
    const day = valid.event.allDay ? valid.event.startDate! : localDate(valid.event.startMs!, tz);
    const wanted = sameEventKey(preview, tz);
    const existing = await this.#list(day, day);
    if (existing.some((e) => sameEventKey(e, tz) === wanted)) throw refused("duplicate");
    return { event: valid.event, preview };
  }

  // ----- reads -----

  events(range: { from: string; to: string }): Promise<Result<GoogleEventDto[]>> {
    return this.#run(() => this.#list(range?.from, range?.to));
  }

  /**
   * Everything the Skylight fallback shows: the calendar Mantel writes to, and the ones it only reads. One that can't
   * be read fails the whole read. An event that is on two of them (an invitation) is given once, Mantel's own copy first.
   */
  household(range: { from: string; to: string }): Promise<Result<HouseholdEvent[]>> {
    return this.#run(async () => {
      const others = readCalendars(this.env);
      if (others === null) throw unavailable();
      const paths = [this.#calendarPath(), ...others.map((id) => this.#calendarPath(id))];
      const lists = await Promise.all(paths.map((path) => this.#listRaw(range?.from, range?.to, path)));
      const seen = new Set<string>();
      const out: HouseholdEvent[] = [];
      lists.forEach((list, i) => {
        for (const { dto, raw } of list) {
          const key = typeof raw.iCalUID === "string" ? `${raw.iCalUID}|${dto.start}` : null;
          if (key !== null && seen.has(key)) continue;
          if (key !== null) seen.add(key);
          out.push({ event: dto, own: i === 0, profileIds: i === 0 ? peopleOn(raw) : [] });
        }
      });
      return out;
    });
  }

  // ----- the house guide's Doc -----

  /** What one Doc says. Refused for a Doc that holds anything but the guide. */
  readGuideDoc(id: string): Promise<Result<DocLook & { revision: string }>> {
    return this.#run(async () => {
      if (typeof id !== "string" || !DOC_ID.test(id)) throw new GoogleError("GoogleDocError", "doc_not_found");
      const doc = (await this.#docs(`${id}?fields=${encodeURIComponent(DOC_FIELDS)}`)) as RawDoc;
      const look = readDoc(doc);
      if (look === null) throw unavailable();
      if (look === "not_ours") throw new GoogleError("GoogleDocError", "doc_not_ours");
      // Google gives a revision only to an account that may edit.
      if (typeof doc.revisionId !== "string" || !doc.revisionId) throw new GoogleError("GoogleDocError", "doc_not_shared");
      return { ...look, revision: doc.revisionId };
    });
  }

  /**
   * Put `lines` in the Doc in place of the guide that was there at `look`, or change nothing: Google refuses when someone
   * typed in it since. There is no preview: it is a copy of a page already saved.
   */
  writeGuideDoc(id: string, lines: DocLine[], look: Pick<DocLook, "end" | "keepFrom"> & { revision: string }): Promise<Result<null>> {
    return this.#run(async () => {
      if (typeof id !== "string" || !DOC_ID.test(id)) throw new GoogleError("GoogleDocError", "doc_not_found");
      await this.#docs(`${id}:batchUpdate`, { requests: docRequests(lines, look.end, look.keepFrom), writeControl: { requiredRevisionId: look.revision } });
      return null;
    });
  }

  // ----- writes: preview, then commit, same arguments -----

  /** Changes nothing. Returns exactly what createEvent would write, or why it would be refused. */
  previewCreateEvent(input: CreateEventInput): Promise<Result<CreatePreview>> {
    return this.#run(async () => (await this.#checkCreate(input)).preview);
  }

  /** Runs every check again, writes one event to the configured calendar, and reads it back. */
  createEvent(input: CreateEventInput): Promise<Result<CreateOutcome>> {
    return this.#commit(async () => {
      const { event } = await this.#checkCreate(input);
      const people = peopleAsked(input);
      this.#spend();
      const written = this.#toDto((await this.#api("POST", this.#calendarPath(), this.#body(event, false, people))) as RawEvent);
      if (!written) throw unavailable();
      try {
        const raw = await this.#getRaw(written.googleEventId);
        const readBack = this.#toDto(raw);
        if (readBack) return { event: readBack, confirmed: true, ...(people !== undefined ? { profileIds: peopleOn(raw) } : {}) };
      } catch {
        // The write happened. Say so, and say it was not confirmed.
      }
      return { event: written, confirmed: false };
    });
  }

  /** Changes nothing. Returns the event as it is and as updateEvent would leave it, or why it would be refused. */
  previewUpdateEvent(input: UpdateEventInput): Promise<Result<UpdatePreview>> {
    return this.#run(async () => (await this.#checkUpdate(input)).preview);
  }

  /** Runs every check again, changes that one event, and reads it back. */
  updateEvent(input: UpdateEventInput): Promise<Result<WriteOutcome>> {
    return this.#commit(async () => {
      const { eventId, event } = await this.#checkUpdate(input);
      const people = peopleAsked(input);
      this.#spend();
      const written = this.#toDto((await this.#api("PATCH", this.#eventPath(eventId), this.#body(event, true, people))) as RawEvent);
      try {
        const raw = await this.#getRaw(eventId);
        const readBack = this.#toDto(raw);
        if (readBack) return { event: readBack, confirmed: true, ...(people !== undefined ? { profileIds: peopleOn(raw) } : {}) };
      } catch {
        // The write happened. Say so, and say it was not confirmed.
      }
      return { event: written, confirmed: false };
    });
  }

  /** Changes nothing. Returns the event that deleteEvent would remove, or why it would be refused. */
  previewDeleteEvent(input: DeleteEventInput): Promise<Result<DeletePreview>> {
    return this.#run(async () => ({ action: "delete" as const, event: shape(await this.#checkExisting(input)) }));
  }

  /** Runs every check again, deletes that one event, and checks it is gone. */
  deleteEvent(input: DeleteEventInput): Promise<Result<WriteOutcome>> {
    return this.#commit(async () => {
      const existing = await this.#checkExisting(input);
      this.#spend();
      await this.#api("DELETE", this.#eventPath(existing.googleEventId));
      try {
        const still = await this.#get(existing.googleEventId);
        return { event: null, confirmed: still === null };
      } catch (error) {
        return { event: null, confirmed: error instanceof GoogleError && error.code === "GOOGLE_NOT_FOUND" };
      }
    });
  }

  // ----- write helpers -----

  /** Commits wait for the one before, so each one's checks see the last one's result. */
  #commit<T>(fn: () => Promise<T>): Promise<Result<T>> {
    const commit = this.#writes.then(() => this.#run(fn));
    this.#writes = commit.catch(() => undefined);
    return commit;
  }

  /** Counts one commit against the limit, or refuses it. Called after the checks pass, just before the write. */
  #spend(): void {
    const now = Date.now();
    const recent = (this.ctx.storage.kv.get<number[]>(WRITE_TIMES_KEY) ?? []).filter((t) => typeof t === "number" && t > now - WRITE_WINDOW_MS && t <= now);
    if (recent.length >= WRITE_LIMIT) throw refused("rate_limited");
    recent.push(now);
    this.ctx.storage.kv.put(WRITE_TIMES_KEY, recent);
  }

  #eventPath(eventId: string): string {
    return `${this.#calendarPath()}/${encodeURIComponent(eventId)}`;
  }

  /** One event by id, or null if Google has it as cancelled. Throws GOOGLE_NOT_FOUND if it is not there. */
  async #get(eventId: string): Promise<GoogleEventDto | null> {
    return this.#toDto(await this.#getRaw(eventId));
  }
  async #getRaw(eventId: string): Promise<RawEvent> {
    return (await this.#api("GET", this.#eventPath(eventId))) as RawEvent;
  }

  /** The request body for a create, or for an edit that replaces every field Mantel sets. `people`: who it is for, when said. */
  #body(event: NormalizedEvent, replacing = false, people?: string): Record<string, unknown> {
    const tz = this.#timezone;
    // In a PATCH, a null clears a field. An edit sets both forms of each time so a timed
    // event can become all-day and back, and clears a location that was removed.
    const clear = replacing ? null : undefined;
    const start = event.allDay
      ? { date: event.startDate, dateTime: clear, timeZone: clear }
      : { dateTime: new Date(event.startMs!).toISOString(), timeZone: tz, date: clear };
    // Google's all-day end is the day after the last day.
    const end = event.allDay
      ? { date: addDays(event.endDate!, 1), dateTime: clear, timeZone: clear }
      : { dateTime: new Date(event.endMs!).toISOString(), timeZone: tz, date: clear };
    const drop = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
    // Google merges these properties in a PATCH, so other apps' are kept, and an empty value clears Mantel's.
    const extendedProperties = people === undefined ? undefined : { private: { [PEOPLE_PROPERTY]: people } };
    return drop({ summary: event.title, location: event.location ?? clear, start: drop(start), end: drop(end), extendedProperties });
  }

  /** The event an edit or delete names, if it may be changed: a one-off, at the version the caller was shown. */
  async #checkExisting(input: unknown): Promise<GoogleEventDto> {
    const raw = (input ?? {}) as { eventId?: unknown; version?: unknown };
    if (typeof raw.eventId !== "string" || !EVENT_ID.test(raw.eventId)) throw refused("invalid_event");
    if (typeof raw.version !== "string" || raw.version.length === 0 || raw.version.length > 64) throw refused("stale");
    const existing = await this.#get(raw.eventId);
    if (!existing) throw new GoogleError("GoogleCalendarError", "GOOGLE_NOT_FOUND");
    if (existing.recurring) throw refused("recurring_not_supported");
    if (existing.version.length === 0 || existing.version !== raw.version) throw refused("stale");
    return existing;
  }

  /** Every check an edit must pass. Used by both the preview and the commit. */
  async #checkUpdate(input: unknown): Promise<{ eventId: string; event: NormalizedEvent; preview: UpdatePreview }> {
    const valid = validateCreate(input);
    if (!valid.ok) throw refused(valid.code);
    const existing = await this.#checkExisting(input);
    const tz = this.#timezone;
    const { action: _action, ...after } = this.#describe(valid.event);
    const day = valid.event.allDay ? valid.event.startDate! : localDate(valid.event.startMs!, tz);
    const wanted = sameEventKey(after, tz);
    const others = (await this.#list(day, day)).filter((e) => e.googleEventId !== existing.googleEventId);
    if (others.some((e) => sameEventKey(e, tz) === wanted)) throw refused("duplicate");
    return { eventId: existing.googleEventId, event: valid.event, preview: { action: "update", before: shape(existing), after } };
  }

  // ----- access state -----

  /** Whether a usable-looking key is configured and when the cached access token expires. Never any token material. */
  status(): SessionStatus {
    const stored = this.#stored();
    const signedIn = parseServiceAccountKey(this.env.GOOGLE_SERVICE_ACCOUNT_KEY) !== null && this.#rejectedUntil.calendar <= Date.now();
    return { signedIn, expired: !stored || stored.expiresAt <= Date.now(), expiresAt: stored?.expiresAt ?? null };
  }
}
