/**
 * Shared test plumbing: build a Worker with wrangler, run it in workerd, and answer
 * every outbound request with a fake Skylight that records what it saw.
 * No real token, frame id or network is involved.
 */
import { FakeDoc } from "./google-doc.ts";
import { execFileSync } from "node:child_process";
import { createVerify, generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, Response as MfResponse } from "miniflare";

export const PINNED_HOST = "app.ourskylight.com";

export interface Built {
  script: string;
  compatibilityDate: string;
  compatibilityFlags: string[];
}

/** Bundle the Worker a wrangler config points at, the same way a deploy would. */
export function build(configPath: string): Built {
  const outdir = mkdtempSync(join(tmpdir(), "mantel-build-"));
  try {
    execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--config", configPath, "--outdir", outdir], {
      stdio: "pipe",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    });
    const config = JSON.parse(readFileSync(configPath, "utf8").replace(/^\s*\/\/.*$/gm, "")) as {
      compatibility_date: string;
      compatibility_flags: string[];
    };
    // The bundle is named after the entry file (index.js, harness.js).
    const bundle = readdirSync(outdir).filter((f) => f.endsWith(".js"));
    if (bundle.length !== 1) throw new Error(`expected one bundle, found ${bundle.join(", ") || "none"}`);
    return {
      // Passed as text: a script path outside the working directory breaks workerd module names.
      script: readFileSync(join(outdir, bundle[0]!), "utf8"),
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags,
    };
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
}

export const ACCESS_HOST = "test-team.cloudflareaccess.com";

export interface Seen {
  host: string;
  path: string;
  search: string;
  method: string;
  auth: string | null;
}

/** A Skylight that rotates tokens the way the real one does: each refresh token works once. */
export class FakeSkylight {
  seen: Seen[] = [];
  tokenCalls = 0;
  generation = 0;
  /** Every authorization_code exchange received, as form fields. Test-only; holds fake values. */
  codeGrants: Record<string, string>[] = [];
  /** Milliseconds a refresh takes, so two callers can overlap. */
  tokenDelayMs = 50;

  get access(): string {
    return `test-access-${this.generation}`;
  }
  get refresh(): string {
    return `test-refresh-${this.generation}`;
  }
  /** A credential as the library stores it. */
  credential(expiresInMs: number) {
    return {
      version: 1,
      type: "oauth",
      accessToken: this.access,
      refreshToken: this.refresh,
      fingerprint: "test-fingerprint",
      expiresAt: Date.now() + expiresInMs,
    };
  }
  /** Public signing keys the fake Access serves. */
  accessKeys: { keys: unknown[] } = { keys: [] };
  /** Path endings that answer 500, to fake one failing section. */
  failing = new Set<string>();
  /** Milliseconds a GET of events or meals takes. The answer is what was true when it was asked, as a slow reply's is. */
  readDelayMs = 0;
  /** After any write, every read answers 500 with text that must never reach a caller: a write that landed, then a failed read-back. */
  failReadsAfterWrite = false;
  /** A GET whose path ends with one of these revokes the sign-in: 401 now, and every refresh after is refused. */
  revokeOn = new Set<string>();
  #revoked = false;
  #wrote = false;
  events: unknown = EVENTS;
  /** An all-day series' last day, by event id. Skylight leaves it out when asked from that day on (seen 2027-01-01, New Year's Day). */
  lastDays: Record<string, string> = {};
  /** What /meals/sittings answers. Replace it to fake a different week of meals. Meal writes change it in place. */
  mealSittings: unknown = structuredClone(MEAL_SITTINGS);
  /** What /meals/categories answers. */
  mealCategories: unknown = MEAL_CATEGORIES;
  /** Every PATCH of meals/sittings/{id}/instances/{date}: its body and apply_to. */
  mealUpdates: { id: string; date: string; applyTo: string | null; body: Record<string, any> }[] = [];
  /** Bodies of every POST to meals/sittings, in order. */
  mealCreates: Record<string, any>[] = [];
  /** Every DELETE of meals/sittings/{id}/instances/{date}, with its apply_to. */
  mealDeletes: { id: string; date: string; applyTo: string | null }[] = [];
  /** Answer a meal PATCH or DELETE with this status and a body that must never reach a caller. */
  mealWriteStatus: number | null = null;
  /** A meal delete that Skylight applies but answers with a 500: the write landed, the answer was lost. */
  mealDeleteLandsThen500 = false;
  #nextMealId = 8000;
  /** What /categories answers. Replace it to fake two people with one name. */
  categories: unknown = CATEGORIES;
  /** What /source_calendars answers. */
  sourceCalendars: unknown = SOURCE_CALENDARS;
  /** Bodies of every POST to calendar_events, in order. */
  creates: Record<string, any>[] = [];
  /** Events a POST created, as Skylight lists them. Added to what /calendar_events answers. */
  written: Record<string, any>[] = [];
  /** Answer POST calendar_events with this status and a body that must never reach a caller. */
  createStatus: number | null = null;
  /** The write is accepted, but reading the day back does not show it. */
  hideWritten = false;
  /** Milliseconds a POST takes, so two callers can overlap. */
  createDelayMs = 0;
  #nextEventId = 9000;
  /** Bodies of every PUT to calendar_events/{id}, with the apply_to it carried. */
  updates: { id: string; body: Record<string, any>; applyTo: string | null }[] = [];
  /** Every DELETE of calendar_events/{id}, with its apply_to query parameter. */
  deletes: { id: string; applyTo: string | null }[] = [];
  /** Answer PUT or DELETE with this status and a body that must never reach a caller. */
  updateStatus: number | null = null;
  deleteStatus: number | null = null;
  /** The PUT or DELETE is accepted, but nothing changes, so reading the day back does not show it. */
  hideUpdate = false;
  hideDelete = false;
  /** What a PUT changed, by event id: the attributes it set and the people it set. */
  #patched = new Map<string, { attributes: Record<string, any>; categories?: string[] }>();
  #removed = new Set<string>();
  /** Occurrences an edit of one occurrence split off. */
  #split: Record<string, any>[] = [];

  skylightCalls(): Seen[] {
    return this.seen.filter((s) => s.host === PINNED_HOST);
  }
  apiCalls(): Seen[] {
    return this.seen.filter((s) => s.path.startsWith("/api/frames/"));
  }

  handle = async (request: Request): Promise<MfResponse> => {
    const slow = request.method === "GET" && /\/(calendar_events|meals\/sittings)$/.test(new URL(request.url).pathname) ? this.readDelayMs : 0;
    if (slow === 0) return this.#answer(request);
    const answer = await this.#answer(request);
    const { status } = answer;
    const text = await answer.text();
    await new Promise((r) => setTimeout(r, slow));
    return new MfResponse(text, { status, headers: { "Content-Type": "application/json" } });
  };

  #answer = async (request: Request): Promise<MfResponse> => {
    const url = new URL(request.url);
    const auth = request.headers.get("Authorization");
    this.seen.push({ host: url.host, path: url.pathname, search: url.search, method: request.method, auth });
    if (url.host === ACCESS_HOST && url.pathname === "/cdn-cgi/access/certs") return MfResponse.json(this.accessKeys);
    if (url.host !== PINNED_HOST) return new MfResponse("unexpected host", { status: 599 });

    if (url.pathname === "/oauth/token") {
      this.tokenCalls++;
      const form = new URLSearchParams(await request.text());
      await new Promise((r) => setTimeout(r, this.tokenDelayMs));
      if (form.get("grant_type") === "authorization_code") {
        this.codeGrants.push(Object.fromEntries(form));
        // The code "good-code" is the only one the fake accepts; anything else is refused.
        if (form.get("code") !== "good-code") return MfResponse.json({ error: "invalid_grant" }, { status: 400 });
        this.generation++;
        return MfResponse.json({ access_token: this.access, refresh_token: this.refresh, expires_in: 86400 });
      }
      if (this.#revoked || form.get("refresh_token") !== this.refresh) {
        return MfResponse.json({ error: "invalid_grant" }, { status: 400 });
      }
      this.generation++;
      return MfResponse.json({ access_token: this.access, refresh_token: this.refresh, expires_in: 86400 });
    }
    if (url.pathname === "/api/plus_access") return new MfResponse("", { status: 404 });
    if (this.#revoked) return MfResponse.json({ error: "unauthorized" }, { status: 401 });
    for (const ending of this.revokeOn) {
      if (request.method === "GET" && url.pathname.endsWith(ending)) {
        this.#revoked = true;
        return MfResponse.json({ error: "unauthorized" }, { status: 401 });
      }
    }
    if (auth !== `Bearer ${this.access}`) return MfResponse.json({ error: "unauthorized" }, { status: 401 });
    for (const ending of this.failing) {
      if (url.pathname.endsWith(ending)) return new MfResponse("upstream error", { status: 500 });
    }
    if (this.failReadsAfterWrite && this.#wrote && request.method === "GET") return new MfResponse("readback-leak-check", { status: 500 });
    if (request.method !== "GET") this.#wrote = true;
    if (url.pathname.endsWith("/meals/categories")) return MfResponse.json(this.mealCategories);
    if (url.pathname.endsWith("/meals/sittings") && request.method === "POST") return this.#mealCreate(request);
    if (url.pathname.endsWith("/meals/sittings")) return MfResponse.json(this.#mealsWithPeople());
    const meal = /\/meals\/sittings\/(\d+)\/instances\/(\d{4}-\d{2}-\d{2})$/.exec(url.pathname);
    if (meal && request.method === "PATCH") return this.#mealPatch(meal[1]!, meal[2]!, request, url);
    if (meal && request.method === "DELETE") return this.#mealDelete(meal[1]!, meal[2]!, url);
    if (url.pathname.endsWith("/categories")) return MfResponse.json(this.categories);
    if (url.pathname.endsWith("/webcal_accounts") && request.method === "POST") return this.#feedAdd(request);
    const feedLinks = /\/source_calendars\/(\d+)\/source_calendar_categorizations$/.exec(url.pathname);
    if (feedLinks && request.method === "PUT") return this.#feedLink(feedLinks[1]!, request);
    const feedOne = /\/source_calendars\/(\d+)$/.exec(url.pathname);
    if (feedOne && request.method === "DELETE") return this.#feedRemove(feedOne[1]!);
    if (url.pathname.endsWith("/source_calendars")) return MfResponse.json(this.sourceCalendars);
    if (url.pathname.endsWith("/calendar_events") && request.method === "POST") return this.#create(request);
    const one = /\/calendar_events\/(\d+(?:-\d+)?)$/.exec(url.pathname);
    if (one && request.method === "PUT") return this.#update(one[1]!, request, url);
    if (one && request.method === "DELETE") return this.#delete(one[1]!, url);
    if (url.pathname.endsWith("/calendar_events")) {
      const asked = url.searchParams.get("date_min") ?? "";
      const last = Object.keys(this.lastDays).filter((id) => asked >= this.lastDays[id]!);
      if (last.length) return MfResponse.json({ data: (this.events as { data: { id: string }[] }).data.filter((e) => !last.includes(e.id)) });
      if (this.written.length === 0 && this.#patched.size === 0 && this.#removed.size === 0 && this.#split.length === 0) return MfResponse.json(this.events);
      const shown = this.hideWritten ? [] : this.written;
      return MfResponse.json({ data: this.#current([...(this.events as { data: unknown[] }).data, ...shown, ...this.#split] as Record<string, any>[]) });
    }
    if (url.pathname.endsWith("/chores")) return MfResponse.json(CHORES);
    return new MfResponse("not faked", { status: 404 });
  };

  /** Calendars from a link. Every add, link change and remove as sent (the body of an add holds the link). */
  feedWrites: { method: string; path: string; body: string }[] = [];
  /** The name Skylight gives the next calendar added from a link. */
  feedName = "Spring league";
  /** When true, Skylight refuses the next add as unreadable (422), as it does a link that is not a calendar. */
  feedReject = false;
  /** When true, a change of people answers 200 but does not stick, so the library's read-back fails. */
  feedLinksIgnored = false;
  /** How long an add or a remove takes to answer, so two commits can overlap (Skylight reads the feed during an add). */
  feedDelayMs = 0;
  #nextFeedId = 60;

  #sources(): Record<string, any>[] {
    if (this.sourceCalendars === SOURCE_CALENDARS) this.sourceCalendars = structuredClone(SOURCE_CALENDARS);
    return (this.sourceCalendars as { data: Record<string, any>[] }).data;
  }
  #cats(): Record<string, any>[] {
    if (this.categories === CATEGORIES) this.categories = structuredClone(CATEGORIES);
    return (this.categories as { data: Record<string, any>[] }).data;
  }

  async #feedAdd(request: Request): Promise<MfResponse> {
    const body = await request.text();
    this.feedWrites.push({ method: "POST", path: "webcal_accounts", body });
    if (this.feedDelayMs > 0) await new Promise((r) => setTimeout(r, this.feedDelayMs));
    const url = String((JSON.parse(body) as { sync_url?: unknown }).sync_url ?? "");
    if (this.feedReject) return MfResponse.json({ errors: [`That URL is not a Calendar URL: ${url}`] }, { status: 422 });
    if (this.#sources().some((c) => c.attributes.source_id === url)) return MfResponse.json({ errors: ["That URL is already synced to your Calendar"] }, { status: 422 });
    const id = String(this.#nextFeedId++);
    const labelId = String(this.#nextFeedId++);
    this.#cats().push({ id: labelId, type: "category", attributes: { label: this.feedName, color: "#123456", linked_to_profile: false } });
    this.#sources().push({ id, type: "source_calendar", attributes: { kind: "webcal", editable: false, role: "reader", label: this.feedName, source_id: url }, relationships: { categories: { data: [{ id: labelId }] } } });
    return MfResponse.json({ data: { id: "900", type: "webcal_account", attributes: { sync_url: url, name: this.feedName } } });
  }

  async #feedLink(id: string, request: Request): Promise<MfResponse> {
    const body = await request.text();
    this.feedWrites.push({ method: "PUT", path: `source_calendars/${id}/categorizations`, body });
    const cal = this.#sources().find((c) => String(c.id) === id);
    if (!cal) return MfResponse.json({ errors: ["not found"] }, { status: 404 });
    const wanted = ((JSON.parse(body) as { categorizations?: { category_id: string }[] }).categorizations ?? []).map((c) => ({ id: String(c.category_id) }));
    if (!this.feedLinksIgnored) cal.relationships = { ...(cal.relationships ?? {}), categories: { data: wanted } };
    return MfResponse.json({ data: cal });
  }

  async #feedRemove(id: string): Promise<MfResponse> {
    this.feedWrites.push({ method: "DELETE", path: `source_calendars/${id}`, body: "" });
    if (this.feedDelayMs > 0) await new Promise((r) => setTimeout(r, this.feedDelayMs));
    const list = this.#sources();
    const at = list.findIndex((c) => String(c.id) === id);
    if (at === -1) return MfResponse.json({ errors: ["not found"] }, { status: 404 });
    list.splice(at, 1);
    return MfResponse.json({ success: true });
  }

  #meals(): Record<string, any>[] {
    return (this.mealSittings as { data: Record<string, any>[] }).data;
  }

  /** The sittings, with each assigned person's name in `included` the way Skylight sends it. */
  #mealsWithPeople(): unknown {
    const m = this.mealSittings as { data: Record<string, any>[]; included?: Record<string, any>[] };
    const included = [...(m.included ?? [])];
    const people = (this.categories as { data: Record<string, any>[] }).data;
    for (const s of m.data) {
      for (const p of s.relationships?.profiles?.data ?? []) {
        const found = people.find((c) => c.id === String(p.id));
        if (found && !included.some((i) => i.id === found.id)) included.push(found);
      }
    }
    return { ...m, included };
  }

  /** POST meals/sittings: stores the sitting from either body shape the library sends, answers it in a list. */
  async #mealCreate(request: Request): Promise<MfResponse> {
    const body = JSON.parse(await request.text()) as Record<string, any>;
    if (this.mealWriteStatus !== null) return new MfResponse("leak-check-skylight-text", { status: this.mealWriteStatus });
    this.mealCreates.push(body);
    const rrule = typeof body.rrule === "string" ? body.rrule : null;
    const sitting = {
      id: String(this.#nextMealId++),
      type: "meal_sitting",
      attributes: { summary: body.summary ?? "", description: body.description || null, note: body.note || null, instances: [body.date], recurring: rrule !== null, rrule },
      relationships: {
        meal_category: { data: { id: String(body.meal_category_id) } },
        meal_recipe: { data: body.meal_recipe_id == null ? null : { id: String(body.meal_recipe_id) } },
        profiles: { data: (body.profile_ids ?? []).map((p: string) => ({ id: String(p), type: "category" })) },
      },
    };
    this.#meals().push(sitting);
    return MfResponse.json({ data: [sitting] });
  }

  /**
   * PATCH meals/sittings/{id}/instances/{date}, after the library's reading of the app (not observed
   * here): no apply_to edits a one-off or a detached meal; "one" splits the day off as a new detached
   * sitting; "future" ends the series before the day and starts a new one; "all" edits the series.
   */
  async #mealPatch(id: string, date: string, request: Request, url: URL): Promise<MfResponse> {
    const body = JSON.parse(await request.text()) as Record<string, any>;
    const applyTo = url.searchParams.get("apply_to");
    if (this.mealWriteStatus !== null) return new MfResponse("leak-check-skylight-text", { status: this.mealWriteStatus });
    this.mealUpdates.push({ id, date, applyTo, body });
    const list = this.#meals();
    const found = list.find((s) => s.id === id);
    if (!found) return new MfResponse("not found", { status: 404 });
    const attrs = { summary: body.summary, description: body.description, note: body.note };
    const rel = {
      meal_category: { data: body.meal_category_id == null ? null : { id: String(body.meal_category_id) } },
      meal_recipe: { data: body.meal_recipe_id == null ? null : { id: String(body.meal_recipe_id) } },
      profiles: { data: (body.profile_ids ?? []).map((p: string) => ({ id: String(p), type: "category" })) },
    };
    if (applyTo === "one" && found.attributes.rrule) {
      found.attributes.instances = found.attributes.instances.filter((d: string) => d !== date);
      const split = { id: String(this.#nextMealId++), type: "meal_sitting", attributes: { ...attrs, instances: [date], recurring: true, rrule: null }, relationships: rel };
      list.push(split);
      return MfResponse.json({ data: [found, split] });
    }
    if (applyTo === "future" && found.attributes.rrule) {
      const later = found.attributes.instances.filter((d: string) => d >= date);
      found.attributes.instances = found.attributes.instances.filter((d: string) => d < date);
      const next = { id: String(this.#nextMealId++), type: "meal_sitting", attributes: { ...attrs, instances: later, recurring: true, rrule: found.attributes.rrule }, relationships: rel };
      list.push(next);
      return MfResponse.json({ data: [found, next] });
    }
    found.attributes = { ...found.attributes, ...attrs, ...(!found.attributes.rrule && body.date ? { instances: [body.date] } : {}) };
    found.relationships = { ...found.relationships, ...rel };
    return MfResponse.json({ data: [found] });
  }

  /** DELETE meals/sittings/{id}/instances/{date}: "one" drops the day, "future" the day and after, else the whole sitting. */
  #mealDelete(id: string, date: string, url: URL): MfResponse {
    const applyTo = url.searchParams.get("apply_to");
    if (this.mealWriteStatus !== null) return new MfResponse("leak-check-skylight-text", { status: this.mealWriteStatus });
    this.mealDeletes.push({ id, date, applyTo });
    const list = this.#meals();
    const at = list.findIndex((s) => s.id === id);
    if (at < 0) return new MfResponse("not found", { status: 404 });
    const found = list[at]!;
    if (found.attributes.rrule && (applyTo === "one" || applyTo === "future")) {
      found.attributes.instances = found.attributes.instances.filter((d: string) => (applyTo === "one" ? d !== date : d < date));
      return MfResponse.json({ data: [found], meta: { deleted_sitting_ids: [] } });
    }
    list.splice(at, 1);
    if (this.mealDeleteLandsThen500) return new MfResponse("leak-check-skylight-text", { status: 500 });
    return MfResponse.json({ data: [], meta: { deleted_sitting_ids: [Number(id)] } });
  }

  /** The events as Skylight lists them now: edits applied, deleted ones gone. */
  #current(all: Record<string, any>[]): Record<string, any>[] {
    return all
      .filter((e) => !this.#removed.has(String(e.id)))
      .map((e) => {
        const patch = this.#patched.get(String(e.id));
        if (!patch) return e;
        return {
          ...e,
          attributes: { ...e.attributes, ...patch.attributes },
          ...(patch.categories ? { relationships: { ...e.relationships, categories: { data: patch.categories.map((id) => ({ id })) } } } : {}),
        };
      });
  }

  #everything(): Record<string, any>[] {
    return [...(this.events as { data: Record<string, any>[] }).data, ...this.written, ...this.#split];
  }

  /**
   * PUT calendar_events/{id}. Fake assumptions, not verified against real Skylight: scope "all" edits
   * every occurrence of the series; scope "one" splits the occurrence off as a new plain id that points
   * back at the series and removes the old occurrence.
   */
  async #update(id: string, request: Request, url: URL): Promise<MfResponse> {
    const body = JSON.parse(await request.text()) as Record<string, any>;
    const applyTo = typeof body.apply_to === "string" ? (body.apply_to as string) : null;
    if (this.updateStatus !== null) return new MfResponse("leak-check-skylight-text", { status: this.updateStatus });
    this.updates.push({ id, body, applyTo });
    const found = this.#everything().find((e) => String(e.id) === id);
    if (!found) return new MfResponse("not found", { status: 404 });
    if (this.hideUpdate) return MfResponse.json({ data: found });
    const local = (value: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00-08:00` : value);
    const attributes: Record<string, any> = {};
    if (body.summary !== undefined) attributes.summary = body.summary;
    if (body.starts_at !== undefined) attributes.starts_at = local(body.starts_at);
    if (body.ends_at !== undefined) attributes.ends_at = local(body.ends_at);
    if (body.all_day !== undefined) attributes.all_day = body.all_day;
    if (body.location !== undefined) attributes.location = body.location;
    if (body.description !== undefined) attributes.description = body.description;
    const categories = Array.isArray(body.category_ids) ? (body.category_ids as string[]).map(String) : undefined;
    const series = id.split("-")[0]!;
    if (applyTo === "one") {
      const split = {
        ...found,
        id: String(this.#nextEventId++),
        attributes: { ...found.attributes, ...attributes, recurring: false, master_event_id: series },
        ...(categories ? { relationships: { ...found.relationships, categories: { data: categories.map((c) => ({ id: c })) } } } : {}),
      };
      this.#removed.add(id);
      this.#split.push(split);
      return MfResponse.json({ data: split });
    }
    const targets = applyTo === "all" ? this.#everything().filter((e) => String(e.id).split("-")[0] === series) : [found];
    for (const e of targets) this.#patched.set(String(e.id), { attributes, ...(categories ? { categories } : {}) });
    return MfResponse.json({ data: found });
  }

  /** DELETE calendar_events/{id}[?apply_to=one|future|all]: "one" removes that id; "future" and "all" remove the series. */
  #delete(id: string, url: URL): MfResponse {
    const applyTo = url.searchParams.get("apply_to");
    if (this.deleteStatus !== null) return new MfResponse("leak-check-skylight-text", { status: this.deleteStatus });
    this.deletes.push({ id, applyTo });
    if (this.hideDelete) return new MfResponse(null, { status: 204 });
    const series = id.split("-")[0]!;
    if (applyTo === "future" || applyTo === "all") {
      for (const e of this.#everything()) if (String(e.id).split("-")[0] === series) this.#removed.add(String(e.id));
    } else this.#removed.add(id);
    return new MfResponse(null, { status: 204 });
  }

  /** POST calendar_events as Skylight answers it: stores the event, returns it, lists it later. */
  async #create(request: Request): Promise<MfResponse> {
    const body = JSON.parse(await request.text()) as Record<string, any>;
    if (this.createStatus !== null) return new MfResponse("leak-check-skylight-text", { status: this.createStatus });
    if (this.createDelayMs > 0) await new Promise((r) => setTimeout(r, this.createDelayMs));
    this.creates.push(body);
    // All-day records come back as local midnights with an offset (November in Pacific time).
    const local = (value: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00-08:00` : value);
    const event = {
      id: String(this.#nextEventId++),
      type: "calendar_event",
      attributes: {
        summary: body.summary,
        starts_at: local(body.starts_at),
        ends_at: local(body.ends_at),
        all_day: body.all_day,
        location: body.location,
        description: body.description,
        // A series comes back marked recurring, with the rule it was given (as Skylight's web app shows it).
        recurring: Array.isArray(body.rrule),
        ...(Array.isArray(body.rrule) ? { rrule: body.rrule } : {}),
        editable: true,
        source: body.calendar_id ? "google" : "skylight",
      },
      relationships: { categories: { data: (body.category_ids ?? []).map((id: string) => ({ id })) } },
    };
    this.written.push(event);
    return MfResponse.json({ data: event });
  }
}

export const SOURCE_CALENDARS = {
  data: [
    {
      id: "21",
      type: "source_calendar",
      attributes: { kind: "gmail", editable: true, role: "owner", label: "Mantel example calendar", source_id: "your_calendar_id@calendar.example.com" },
      relationships: { calendar_account: { data: { id: "31", type: "calendar_account" } } },
    },
    // Not writable: a feed, and a Google calendar shared read-only.
    { id: "22", type: "source_calendar", attributes: { kind: "webcal", editable: false, role: "reader", label: "Team schedule", source_id: "webcal://example.com/feed" } },
    {
      id: "23",
      type: "source_calendar",
      attributes: { kind: "gmail", editable: false, role: "reader", label: "Shared with us", source_id: "someone_else@calendar.example.com" },
      relationships: { calendar_account: { data: { id: "31", type: "calendar_account" } } },
    },
  ],
};

export const CATEGORIES = {
  data: [
    { id: "11", type: "category", attributes: { label: "Parent One", color: "#112233", linked_to_profile: true } },
    { id: "12", type: "category", attributes: { label: "Sports", color: "#AbCdEf", linked_to_profile: false } },
    // A second label with the same name and another colour: only the id tells them apart.
    { id: "13", type: "category", attributes: { label: "Sports", color: "#fdb305", linked_to_profile: false } },
    { id: "14", type: "category", attributes: { label: "Odd", color: "red", linked_to_profile: false } },
  ],
};

export const EVENTS = {
  data: [
    {
      id: "501-1794268800",
      type: "calendar_event",
      attributes: {
        summary: "Practice",
        starts_at: "2026-11-09T18:00:00-08:00",
        ends_at: "2026-11-09T19:00:00-08:00",
        all_day: false,
        location: "Gym",
        recurring: true,
        editable: true,
        source: "skylight",
        // Fields the library must not pass through.
        uid: "uid-should-not-appear",
        description: "note-should-not-appear",
        organizer_email: "person@example.com",
      },
      relationships: { categories: { data: [{ id: "11" }, { id: "12" }] } },
    },
  ],
};

export const CHORES = {
  data: [
    {
      id: "901",
      type: "chore",
      attributes: { summary: "Feed the dog", start: "2026-11-09", start_time: "07:30", status: "pending", up_for_grabs: false, routine: false, recurring: false, reward_points: 2 },
      relationships: { category: { data: { id: "11" } } },
    },
  ],
  included: CATEGORIES.data,
};

export const MEAL_CATEGORIES = { data: [{ id: "31", type: "meal_category", attributes: { label: "Dinner" } }] };

export const MEAL_SITTINGS = {
  data: [
    {
      id: "701",
      type: "meal_sitting",
      attributes: { summary: "Tacos", instances: ["2026-11-10"], recurring: false },
      relationships: { meal_category: { data: { id: "31" } }, meal_recipe: { data: { id: "77" } } },
    },
  ],
};

export const GOOGLE_TOKEN_HOST = "oauth2.googleapis.com";
export const GOOGLE_API_HOST = "www.googleapis.com";
export const GOOGLE_DOCS_HOST = "docs.googleapis.com";
export const GOOGLE_CALENDAR = "your_calendar_id@calendar.example.com";
export const SERVICE_ACCOUNT_EMAIL = "test-agent@your-project.iam.gserviceaccount.com";
export const GOOGLE_SCOPE = "https://www.googleapis.com/auth/calendar.events";
export const GOOGLE_DOCS_SCOPE = "https://www.googleapis.com/auth/documents";

/** A key file the way Google hands it out, made fresh for each test run. Never written to disk. */
export function makeServiceAccountKey(): { file: string; publicKey: KeyObject; privateBody: string } {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const body = pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  return { file: keyFile(pem), publicKey, privateBody: body };
}
/** The text of a key file around a PEM string. */
export function keyFile(pem: string, email = SERVICE_ACCOUNT_EMAIL): string {
  return JSON.stringify({ type: "service_account", client_email: email, private_key: pem, token_uri: "https://elsewhere.example.com/token" });
}
/** PEM text around some bytes, built in pieces so no key-looking line sits in the source. */
export function pemOf(bodyBase64: string): string {
  const mark = (word: string) => `-----${word} ${"PRIVATE"} KEY-----`;
  return `${mark("BEGIN")}\n${bodyBase64}\n${mark("END")}\n`;
}
const SIGNING = makeServiceAccountKey();
export const SERVICE_ACCOUNT_KEY = SIGNING.file;

export interface GoogleSeen {
  host: string;
  path: string;
  search: string;
  method: string;
  auth: string | null;
  /** Whether the request body carried a signed assertion, or any part of the private key. */
  hadAssertion: boolean;
}

/**
 * A Google that behaves as Mantel needs it to: a token endpoint that checks the signed
 * request the way Google does (algorithm, signature, issuer, scope, audience, lifetime)
 * and hands out a new access token each time, and one calendar.
 */
export class FakeGoogle {
  seen: GoogleSeen[] = [];
  tokenCalls = 0;
  generation = 0;
  /** Milliseconds a token request or an insert takes, so two callers can overlap. */
  delayMs = 50;
  /** Google has disabled the key. */
  revoked = false;
  /** Whose public key Google checks signatures against. */
  publicKey: KeyObject = SIGNING.publicKey;
  /** What each accepted token request claimed, for tests to look at. */
  claims: Record<string, unknown>[] = [];
  /** Why the last token request was refused, for tests to look at. */
  lastRefusal: string | null = null;
  /** Answer every calendar call with this status. */
  apiStatus: number | null = null;
  /** Answer the read-back of one event with this status. */
  getStatus: number | null = null;
  /** Answer calendar calls with a redirect to this address. */
  redirectTo: string | null = null;
  /** Hand list results out this many at a time, with a page token. */
  pageSize: number | null = null;
  items: Record<string, unknown>[] = [];
  /** Other calendars shared with the service account, by id: lists only. Any calendar not here answers 404. */
  others: Record<string, Record<string, unknown>[]> = {};
  inserts: Record<string, unknown>[] = [];
  /** The house guide's Doc, with a token of its own. */
  doc = new FakeDoc();
  docsToken = "";
  /** Refuse a token for Docs only. */
  docsRevoked = false;
  /** Bodies of PATCH requests and ids of DELETE requests, in order. */
  patches: Record<string, unknown>[] = [];
  deletes: string[] = [];
  /** Ids Google has deleted: a read of one answers 410, as Google does. */
  gone = new Set<string>();
  nextId = 1;
  private clock = 0;
  /** A last-changed stamp that always moves forward, like Google's `updated`. */
  stamp(): string {
    return new Date(Date.UTC(2026, 10, 11, 12, 0, this.clock++)).toISOString();
  }

  get access(): string {
    return `test-google-access-${this.generation}`;
  }
  /** A stored access token, as the object would have kept it. */
  token(expiresInMs: number) {
    return { version: 2, accessToken: this.access, expiresAt: Date.now() + expiresInMs };
  }
  calendarCalls(): GoogleSeen[] {
    return this.seen.filter((s) => s.host === GOOGLE_API_HOST);
  }
  posts(): GoogleSeen[] {
    return this.seen.filter((s) => s.host === GOOGLE_API_HOST && s.method === "POST");
  }

  /** Null when the signed request is one Google would accept, otherwise what was wrong with it. */
  checkAssertion(form: URLSearchParams): string | null {
    if (form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer") return "grant_type";
    const parts = (form.get("assertion") ?? "").split(".");
    if (parts.length !== 3) return "shape";
    let header: any;
    let claims: any;
    try {
      header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString());
      claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString());
    } catch {
      return "json";
    }
    if (header.alg !== "RS256") return "alg";
    const verify = createVerify("RSA-SHA256");
    verify.update(`${parts[0]}.${parts[1]}`);
    if (!verify.verify(this.publicKey, Buffer.from(parts[2]!, "base64url"))) return "signature";
    if (claims.iss !== SERVICE_ACCOUNT_EMAIL) return "iss";
    if (claims.scope !== GOOGLE_SCOPE && claims.scope !== GOOGLE_DOCS_SCOPE) return "scope";
    if (claims.aud !== `https://${GOOGLE_TOKEN_HOST}/token`) return "aud";
    const now = Date.now() / 1000;
    if (typeof claims.iat !== "number" || Math.abs(claims.iat - now) > 60) return "iat";
    if (typeof claims.exp !== "number" || claims.exp <= now || claims.exp - claims.iat > 3600) return "exp";
    this.claims.push(claims);
    return null;
  }

  handles(host: string): boolean {
    return host === GOOGLE_TOKEN_HOST || host === GOOGLE_API_HOST || host === GOOGLE_DOCS_HOST;
  }

  handle = async (request: Request): Promise<MfResponse> => {
    const url = new URL(request.url);
    const auth = request.headers.get("Authorization");
    const text = request.method === "GET" ? "" : await request.text();
    this.seen.push({ host: url.host, path: url.pathname, search: url.search, method: request.method, auth, hadAssertion: text.includes("assertion=") || text.includes(SIGNING.privateBody.slice(0, 40)) });

    if (url.host === GOOGLE_TOKEN_HOST) {
      if (url.pathname !== "/token" || request.method !== "POST") return new MfResponse("not found", { status: 404 });
      this.tokenCalls++;
      const form = new URLSearchParams(text);
      await new Promise((r) => setTimeout(r, this.delayMs));
      const refusal = this.checkAssertion(form);
      this.lastRefusal = refusal;
      if (refusal !== null || this.revoked) {
        return MfResponse.json({ error: "invalid_grant", error_description: "leak-check-token-description" }, { status: 400 });
      }
      if (this.claims.at(-1)?.scope === GOOGLE_DOCS_SCOPE) {
        if (this.docsRevoked) return MfResponse.json({ error: "invalid_grant" }, { status: 400 });
        this.docsToken = `test-google-docs-access-${this.tokenCalls}`;
        return MfResponse.json({ access_token: this.docsToken, expires_in: 3600, token_type: "Bearer" });
      }
      this.generation++;
      return MfResponse.json({ access_token: this.access, expires_in: 3600, token_type: "Bearer" });
    }

    if (url.host === GOOGLE_DOCS_HOST) return auth === `Bearer ${this.docsToken}` ? this.doc.handle(request.method, url.pathname, text) : MfResponse.json({ error: { code: 401 } }, { status: 401 });
    if (auth !== `Bearer ${this.access}`) return MfResponse.json({ error: { code: 401 } }, { status: 401 });
    if (this.redirectTo !== null) return new MfResponse(null, { status: 302, headers: { Location: this.redirectTo } });
    if (this.apiStatus !== null) return MfResponse.json({ error: { code: this.apiStatus, message: "leak-check-google-message" } }, { status: this.apiStatus });
    const base = `/calendar/v3/calendars/${encodeURIComponent(GOOGLE_CALENDAR)}/events`;
    const other = Object.entries(this.others).find(([id]) => url.pathname === `/calendar/v3/calendars/${encodeURIComponent(id)}/events`);
    if ((url.pathname === base || other) && request.method === "GET") {
      const min = Date.parse(url.searchParams.get("timeMin") ?? "");
      const max = Date.parse(url.searchParams.get("timeMax") ?? "");
      const startOf = (e: any): number => Date.parse(e.start?.dateTime ?? `${e.start?.date}T08:00:00Z`);
      const endOf = (e: any): number => Date.parse(e.end?.dateTime ?? `${e.end?.date}T08:00:00Z`);
      const matching = (other ? other[1] : this.items).filter((e) => endOf(e) > min && startOf(e) < max);
      if (this.pageSize === null) return MfResponse.json({ items: matching });
      const from = Number(url.searchParams.get("pageToken") ?? "0");
      const page = matching.slice(from, from + this.pageSize);
      const next = from + this.pageSize < matching.length ? String(from + this.pageSize) : undefined;
      return MfResponse.json({ items: page, ...(next ? { nextPageToken: next } : {}) });
    }
    if (url.pathname === base && request.method === "POST") {
      await new Promise((r) => setTimeout(r, this.delayMs));
      const body = JSON.parse(text) as Record<string, unknown>;
      const created = { id: `created${this.nextId++}`, status: "confirmed", updated: this.stamp(), ...body, creator: { email: "mantel-account@example.com" }, htmlLink: "https://example.com/leak-check-link" };
      this.inserts.push(body);
      this.items.push(created);
      return MfResponse.json(created);
    }
    if (url.pathname.startsWith(`${base}/`) && request.method === "GET") {
      if (this.getStatus !== null) return new MfResponse("upstream error", { status: this.getStatus });
      const id = decodeURIComponent(url.pathname.slice(base.length + 1));
      if (this.gone.has(id)) return MfResponse.json({ error: { code: 410 } }, { status: 410 });
      const found = this.items.find((e) => e.id === id);
      return found ? MfResponse.json(found) : MfResponse.json({ error: { code: 404 } }, { status: 404 });
    }
    if (url.pathname.startsWith(`${base}/`) && request.method === "PATCH") {
      await new Promise((r) => setTimeout(r, this.delayMs));
      const id = decodeURIComponent(url.pathname.slice(base.length + 1));
      const found = this.items.find((e) => e.id === id) as Record<string, any> | undefined;
      if (!found) return MfResponse.json({ error: { code: 404 } }, { status: 404 });
      const body = JSON.parse(text) as Record<string, any>;
      this.patches.push(body);
      for (const [key, value] of Object.entries(body)) {
        if (value === null) delete found[key];
        else if ((key === "start" || key === "end") && typeof value === "object") {
          const merged = { ...found[key], ...value };
          for (const k of Object.keys(merged)) if (merged[k] === null) delete merged[k];
          found[key] = merged;
        } else if (key === "extendedProperties") found[key] = { private: { ...found[key]?.private, ...value.private } };
        else found[key] = value;
      }
      found.updated = this.stamp();
      return MfResponse.json(found);
    }
    if (url.pathname.startsWith(`${base}/`) && request.method === "DELETE") {
      await new Promise((r) => setTimeout(r, this.delayMs));
      const id = decodeURIComponent(url.pathname.slice(base.length + 1));
      const at = this.items.findIndex((e) => e.id === id);
      if (at < 0 || this.gone.has(id)) return MfResponse.json({ error: { code: 410 } }, { status: 410 });
      this.items.splice(at, 1);
      this.gone.add(id);
      this.deletes.push(id);
      return new MfResponse(null, { status: 204 });
    }
    return MfResponse.json({ error: { code: 404 } }, { status: 404 });
  };
}

/**
 * A fake of Places Autocomplete (New). Records each request (method, path, headers, body) and answers with
 * `status` and `body`. Holds no real key: tests set a placeholder.
 */
export class FakePlaces {
  seen: { method: string; path: string; headers: Record<string, string>; body: string }[] = [];
  status = 200;
  body: unknown = { suggestions: [] };
  handles(host: string): boolean {
    return host === "places.googleapis.com";
  }
  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => (headers[k] = v));
    this.seen.push({ method: request.method, path: url.pathname + url.search, headers, body: await request.text() });
    return new Response(typeof this.body === "string" ? this.body : JSON.stringify(this.body), { status: this.status, headers: { "content-type": "application/json" } });
  }
}

export function start(
  built: Built,
  options: { fake: FakeSkylight; claude?: { handles(host: string): boolean; handle(request: Request): Promise<MfResponse> }; push?: { handles(host: string): boolean; handle(request: Request): Promise<MfResponse> }; google?: FakeGoogle; places?: FakePlaces; bindings?: Record<string, string>; sessionClass: string; googleClass?: string; logs?: string[]; r2Buckets?: string[]; home?: { handles(host: string): boolean; handle(request: Request): Promise<MfResponse> } },
): Miniflare {
  const logs = options.logs;
  return new Miniflare({
    ...(logs ? { handleStructuredLogs: ({ message }: { message: string }) => void logs.push(message) } : {}),
    modules: true,
    script: built.script,
    compatibilityDate: built.compatibilityDate,
    compatibilityFlags: built.compatibilityFlags,
    bindings: options.bindings ?? {},
    ...(options.r2Buckets ? { r2Buckets: options.r2Buckets } : {}),
    durableObjects: {
      SESSION: { className: options.sessionClass, useSQLite: true },
      GOOGLE: { className: options.googleClass ?? "TestGoogle", useSQLite: true },
      HOME: { className: "TestHome", useSQLite: true },
      TEXTS: { className: "TextsBox", useSQLite: true },
      ROOM: { className: "FamilyRoom", useSQLite: true },
      PUSH: { className: "PushBox", useSQLite: true },
    },
    outboundService: (request) => {
      const google = options.google;
      const places = options.places;
      const home = options.home;
      const push = options.push;
      const claude = options.claude;
      if (claude && claude.handles(new URL(request.url).host)) return claude.handle(request as unknown as Request);
      if (push && push.handles(new URL(request.url).host)) return push.handle(request as unknown as Request);
      if (home && home.handles(new URL(request.url).host)) return home.handle(request as unknown as Request);
      if (places && places.handles(new URL(request.url).host)) return places.handle(request as unknown as Request);
      if (google && google.handles(new URL(request.url).host)) return google.handle(request as unknown as Request);
      return options.fake.handle(request as unknown as Request);
    },
  });
}
