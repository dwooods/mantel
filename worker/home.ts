/**
 * HomeSession: the one place Mantel holds its Nest and Smart Life (Tuya) access and talks to them
 * (David, 2026-12-02, Phase 1 of home control). Like SkylightSession and GoogleSession:
 *
 * - No fetch handler. It is reachable only by RPC from Mantel's own Worker.
 * - No method returns a client secret, an access secret, a token, the consent page's one-use code, a
 *   Google device name or a Tuya device id. The screens see opaque keys and labels only.
 * - Errors cross RPC as a code from a fixed list. Google's and Tuya's messages stay inside.
 * - Fail closed: no keys, or keys a vendor refuses, show as not set up or signed out. Never another credential.
 * - The keys are typed on the setup page (behind Access) and live only in this object's storage. They are
 *   never in the repo, a Wrangler var or a log line, and they are never shared with any other holder.
 *
 * Reads: both vendors are read together, at most once every 50 seconds whoever asks (the wall polls only
 * while its Home screen is open). Tuya's free tier allows about 26,000 calls a month, so this object also
 * counts Tuya calls per day and stops at TUYA_DAILY_CAP, showing the lights as busy until the next day (UTC).
 * Nest's Sandbox allows 5 lists a minute; one list a read is well inside it.
 *
 * Writes (David, 2026-12-02: "Direct tap, no preview"): a switch, a set point, Eco on or off, or a fan
 * timer (15, 30 or 60 minutes, only where Google lists a fan) applies on one tap.
 * Each write is checked against the last read, sent, and the device's new state returned. At most
 * WRITE_LIMIT writes in WRITE_WINDOW_MS, counted in storage.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { addDays, wallTimeToIso } from "./google-events";
import {
  consentUrl, exchangeCode, FAN_MINUTES, getThermostat, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, listThermostats, NEST_PROJECT_ID, NestError, refresh,
  sendCommand, SETPOINT_RANGE, shown, toCelsius, type NestClient, type NestCommand, type NestMode, type NestTokens, type Thermostat,
} from "./home-nest";
import { shortDate } from "./home-words";
import { tellPhones } from "./push-box";
import { planWords } from "./push-words";
import { TUYA_ACCESS_ID, TUYA_ACCESS_SECRET, TuyaError, tuyaDevices, tuyaSwitch, tuyaToken, type TuyaDevice, type TuyaKeys, type TuyaToken } from "./home-tuya";

const NEST_CLIENT_KEY = "nest-client";
const NEST_TOKENS_KEY = "nest-tokens";
const NEST_PENDING_KEY = "nest-pending";
const TUYA_KEYS_KEY = "tuya-keys";
const TUYA_TOKEN_KEY = "tuya-token";
const TUYA_RENEW_KEY = "tuya-renew-by";
/** The end date the phones were last told about, so each one is told once. */
const TUYA_TOLD_KEY = "tuya-renew-told";
const TUYA_CALLS_KEY = "tuya-calls";
const KEY_SECRET_KEY = "home-key-secret";
const WRITE_TIMES_KEY = "home-write-times";

const READ_TTL_MS = 50 * 1000;
/** A write finds its device in the last list this old or younger, without reading every device first. */
const LOOKUP_TTL_MS = 10 * 60 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;
const EXPIRY_MARGIN_MS = 60 * 1000;
/** Tuya's free tier: about 26,000 calls a month. 800 a day leaves room for a 31-day month. */
export const TUYA_DAILY_CAP = 800;
const WRITE_LIMIT = 30;
const WRITE_WINDOW_MS = 10 * 60 * 1000;
/**
 * Before Tuya's free tier ends (David, 2026-12-23: "a yellow warning 1 week before and a notification 2 weeks before. it
 * shouldn't be in red"): one phone notification, then the wall and Manage warn in yellow.
 */
export const RENEW_NOTICE_DAYS = 14;
export const RENEW_WARN_DAYS = 7;
/** When that notification goes out, at home. */
const RENEW_NOTICE_TIME = "09:00";
/** Nest refuses a heat and cool pair closer than this. */
const MIN_RANGE_GAP_C = 1.5;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATE = /^[0-9a-f]{32}$/;
const CODE = /^[A-Za-z0-9/_.-]{10,512}$/;
const KEY = /^[0-9a-f]{16}$/;

export type HomeCode =
  | "not_set_up" | "signed_out" | "unavailable" | "rate_limited" | "busy" | "offline" | "eco" | "off" | "invalid" | "unknown_device"
  | "refused" | "no_pending" | "expired" | "state_mismatch" | "no_switch" | "no_fan" | "lapsed" | "quota";
export type HomeResult<T> = { ok: true; data: T } | { ok: false; code: HomeCode };

/** "lapsed" and "quota" are the lights' only: Tuya's free plan has ended, or its calls are used up. */
export type SectionState = "ok" | "not_set_up" | "signed_out" | "unavailable" | "rate_limited" | "busy" | "lapsed" | "quota";

/** A thermostat as the screens show it. Temperatures are in its own scale. */
export interface ThermostatView {
  key: string;
  label: string;
  online: boolean;
  scale: "F" | "C";
  ambient: number | null;
  humidity: number | null;
  mode: "heat" | "cool" | "heatcool" | "off" | null;
  modes: ("heat" | "cool" | "heatcool" | "off")[];
  eco: boolean;
  canEco: boolean;
  /** Eco's heat and cool points, in the thermostat's scale; set only in the Google Home app. */
  ecoHeat: number | null;
  ecoCool: number | null;
  fan: boolean;
  /** When a running fan timer ends, epoch milliseconds; null when it is off. */
  fanUntil: number | null;
  hvac: "heating" | "cooling" | "off" | null;
  heat: number | null;
  cool: number | null;
  min: number;
  max: number;
  step: number;
}

export interface LightView {
  key: string;
  label: string;
  online: boolean;
  on: boolean | null;
  canSwitch: boolean;
  kind: "plug" | "light";
}

export interface HomeView {
  nest: { state: SectionState; thermostats: ThermostatView[] };
  lights: { state: SectionState; devices: LightView[]; renewBy: string | null; renewSoon: boolean };
}

export interface HomeSetupStatus {
  nest: { client: boolean; connected: boolean };
  tuya: { keys: boolean; renewBy: string | null; daysLeft: number | null };
}

/** One of: {mode}, {heat?, cool?}, {eco: boolean}, or {fan: minutes} where 0 stops the fan timer. */
export type ThermostatChange = { mode?: string; heat?: number; cool?: number; eco?: boolean; fan?: number };

const toMode = (m: NestMode | null) => (m === null ? null : (m.toLowerCase() as ThermostatView["mode"]));
const fromMode = (m: string): NestMode | null => ({ heat: "HEAT", cool: "COOL", heatcool: "HEATCOOL", off: "OFF" } as const)[m as "heat"] ?? null;

function hex(bytes: ArrayBuffer | Uint8Array): string {
  return [...(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function daysUntil(date: string, now = Date.now()): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const today = new Date(now);
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((Date.UTC(y, m - 1, d) - start) / 86_400_000);
}

export function homeFor(env: Env): DurableObjectStub<HomeSession> | null {
  if (!env.HOME) return null;
  return env.HOME.get(env.HOME.idFromName("home"));
}

interface Read<T> {
  at: number;
  state: SectionState;
  items: T[];
}

export class HomeSession extends DurableObject<Env> {
  #nest: Read<Thermostat> | null = null;
  #tuya: Read<TuyaDevice> | null = null;
  #reading: Promise<void> | null = null;
  #refreshing: Promise<NestTokens> | null = null;
  #writes: Promise<unknown> = Promise.resolve();

  get #kv() {
    return this.ctx.storage.kv;
  }

  // ---- Setup ----

  async setupStatus(now = Date.now()): Promise<HomeSetupStatus> {
    const renewBy = this.#kv.get<string>(TUYA_RENEW_KEY) ?? null;
    return {
      nest: { client: this.#kv.get(NEST_CLIENT_KEY) !== undefined, connected: this.#kv.get(NEST_TOKENS_KEY) !== undefined },
      tuya: { keys: this.#kv.get(TUYA_KEYS_KEY) !== undefined, renewBy, daysLeft: renewBy ? daysUntil(renewBy, now) : null },
    };
  }

  /** Save the Google client and Device Access project. A new client ends any Nest connection made with the old one. */
  async saveNestClient(input: { clientId?: unknown; clientSecret?: unknown; projectId?: unknown }): Promise<HomeResult<null>> {
    const clientId = typeof input.clientId === "string" ? input.clientId.trim() : "";
    const clientSecret = typeof input.clientSecret === "string" ? input.clientSecret.trim() : "";
    const projectId = typeof input.projectId === "string" ? input.projectId.trim().toLowerCase() : "";
    if (!GOOGLE_CLIENT_ID.test(clientId) || !GOOGLE_CLIENT_SECRET.test(clientSecret) || !NEST_PROJECT_ID.test(projectId)) return { ok: false, code: "invalid" };
    this.#kv.put(NEST_CLIENT_KEY, { clientId, clientSecret, projectId } satisfies NestClient);
    this.#kv.delete(NEST_TOKENS_KEY);
    this.#kv.delete(NEST_PENDING_KEY);
    this.#nest = null;
    return { ok: true, data: null };
  }

  /** Save Tuya's Access ID and secret, but only after Tuya gives a token for them. */
  async saveTuyaKeys(input: { accessId?: unknown; accessSecret?: unknown }): Promise<HomeResult<null>> {
    const accessId = typeof input.accessId === "string" ? input.accessId.trim() : "";
    const accessSecret = typeof input.accessSecret === "string" ? input.accessSecret.trim() : "";
    if (!TUYA_ACCESS_ID.test(accessId) || !TUYA_ACCESS_SECRET.test(accessSecret)) return { ok: false, code: "invalid" };
    const keys: TuyaKeys = { accessId, accessSecret };
    let token: TuyaToken;
    try {
      this.#countTuya();
      token = await tuyaToken(keys);
    } catch (e) {
      return { ok: false, code: e instanceof TuyaError && e.code === "refused" ? "refused" : "unavailable" };
    }
    this.#kv.put(TUYA_KEYS_KEY, keys);
    this.#kv.put(TUYA_TOKEN_KEY, token);
    this.#tuya = null;
    return { ok: true, data: null };
  }

  /** The day Tuya's free tier ends, as the Tuya site shows it. Today to about 13 months ahead. */
  async setTuyaRenewBy(date: unknown, now = Date.now()): Promise<HomeResult<null>> {
    if (typeof date !== "string" || !DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return { ok: false, code: "invalid" };
    const days = daysUntil(date, now);
    if (days < 0 || days > 400) return { ok: false, code: "invalid" };
    this.#kv.put(TUYA_RENEW_KEY, date);
    await this.#armPlanNotice(now);
    return { ok: true, data: null };
  }

  /** The end date still to tell the phones about and when to, or null: none saved, already told, or passed. */
  #planNotice(now: number): { renewBy: string; at: number } | null {
    const renewBy = this.#kv.get<string>(TUYA_RENEW_KEY);
    if (!renewBy || this.#kv.get(TUYA_TOLD_KEY) === renewBy || daysUntil(renewBy, now) < 0) return null;
    const at = Date.parse(wallTimeToIso(addDays(renewBy, -RENEW_NOTICE_DAYS), RENEW_NOTICE_TIME, this.env.SKYLIGHT_TIMEZONE ?? "UTC") ?? "");
    return Number.isNaN(at) ? null : { renewBy, at };
  }

  /** This object's alarm is only for that notice. Also set from a read, for a date saved before the notice existed. */
  async #armPlanNotice(now = Date.now()): Promise<void> {
    const notice = this.#planNotice(now);
    const have = await this.ctx.storage.getAlarm();
    if (!notice) {
      if (have !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    const want = Math.max(notice.at, now + 1000);
    // An overdue notice's time moves with the clock: don't keep pushing its alarm back.
    if (have === null || Math.abs(have - want) > 60_000) await this.ctx.storage.setAlarm(want);
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const notice = this.#planNotice(now);
    if (notice && notice.at <= now) {
      // Marked before it is sent, with no await between: at most once. The yellow warning a week later is the backup.
      this.#kv.put(TUYA_TOLD_KEY, notice.renewBy);
      await tellPhones(this.env, "plan", planWords(shortDate(notice.renewBy, Number(notice.renewBy.slice(0, 4)))));
    }
    await this.#armPlanNotice();
  }

  /** Start connecting Nest: the address of Google's consent page. The state is kept here, once, for ten minutes. */
  async beginNest(redirectUri: string, now = Date.now()): Promise<HomeResult<{ url: string }>> {
    const client = this.#kv.get<NestClient>(NEST_CLIENT_KEY);
    if (!client) return { ok: false, code: "not_set_up" };
    if (!/^https:\/\/[a-z0-9.-]+(:\d+)?\/app\/setup\/home\/nest\/done$/.test(redirectUri) && !/^http:\/\/[a-z0-9.-]+(:\d+)?\/app\/setup\/home\/nest\/done$/.test(redirectUri)) {
      return { ok: false, code: "invalid" };
    }
    const state = hex(crypto.getRandomValues(new Uint8Array(16)));
    this.#kv.put(NEST_PENDING_KEY, { state, redirectUri, at: now });
    return { ok: true, data: { url: consentUrl(client, redirectUri, state) } };
  }

  /** Finish connecting Nest with the code Google sent back. The pending state is used up whatever happens. */
  async completeNest(code: unknown, state: unknown, now = Date.now()): Promise<HomeResult<null>> {
    const pending = this.#kv.get<{ state: string; redirectUri: string; at: number }>(NEST_PENDING_KEY);
    this.#kv.delete(NEST_PENDING_KEY);
    if (!pending) return { ok: false, code: "no_pending" };
    if (now - pending.at > PENDING_TTL_MS) return { ok: false, code: "expired" };
    if (typeof state !== "string" || !STATE.test(state) || state !== pending.state) return { ok: false, code: "state_mismatch" };
    if (typeof code !== "string" || !CODE.test(code)) return { ok: false, code: "refused" };
    const client = this.#kv.get<NestClient>(NEST_CLIENT_KEY);
    if (!client) return { ok: false, code: "not_set_up" };
    try {
      this.#kv.put(NEST_TOKENS_KEY, await exchangeCode(client, code, pending.redirectUri, now));
    } catch (e) {
      return { ok: false, code: e instanceof NestError && e.code === "refused" ? "refused" : "unavailable" };
    }
    this.#nest = null;
    return { ok: true, data: null };
  }

  // ---- Reads ----

  async home(now = Date.now()): Promise<HomeView> {
    await this.#fresh(now);
    await this.#armPlanNotice(now);
    const renewBy = this.#kv.get<string>(TUYA_RENEW_KEY) ?? null;
    const secret = this.#keySecret();
    const thermostats = await Promise.all((this.#nest?.items ?? []).map((t) => this.#viewThermostat(t, secret)));
    const devices = await Promise.all((this.#tuya?.items ?? []).map((d) => this.#viewLight(d, secret)));
    return {
      nest: { state: this.#nest?.state ?? "not_set_up", thermostats },
      lights: {
        state: this.#tuya?.state ?? "not_set_up",
        devices,
        renewBy,
        renewSoon: renewBy !== null && daysUntil(renewBy, now) <= RENEW_WARN_DAYS,
      },
    };
  }

  /**
   * A write looks its device up in the last good list if it is under ten minutes old, so a tap goes straight to
   * the vendor instead of waiting for every device to be read again. A device that went offline since then is
   * refused by the vendor itself; a device not in the list makes the write read again first.
   */
  #usable(r: Read<unknown> | null, now = Date.now()): boolean {
    return r !== null && r.state === "ok" && now - r.at < LOOKUP_TTL_MS;
  }

  async #fresh(now: number): Promise<void> {
    const stale = (r: Read<unknown> | null) => r === null || now - r.at >= READ_TTL_MS;
    if (!stale(this.#nest) && !stale(this.#tuya)) return;
    // Callers who arrive together share one read.
    if (!this.#reading) {
      this.#reading = Promise.all([stale(this.#nest) ? this.#readNest(now) : null, stale(this.#tuya) ? this.#readTuya(now) : null]).then(
        () => undefined,
        () => undefined,
      );
      this.#reading.finally(() => (this.#reading = null));
    }
    await this.#reading;
  }

  async #readNest(now: number): Promise<void> {
    const client = this.#kv.get<NestClient>(NEST_CLIENT_KEY);
    if (!client || !this.#kv.get(NEST_TOKENS_KEY)) {
      this.#nest = { at: now, state: "not_set_up", items: [] };
      return;
    }
    try {
      const items = await this.#withNest(client, (token) => listThermostats(client, token));
      this.#nest = { at: now, state: "ok", items };
    } catch (e) {
      const code = e instanceof NestError ? e.code : "unavailable";
      const state: SectionState = code === "signed_out" ? "signed_out" : code === "rate_limited" ? "rate_limited" : "unavailable";
      // A failed read never shows the last one as current.
      this.#nest = { at: now, state, items: [] };
    }
  }

  async #readTuya(now: number): Promise<void> {
    const keys = this.#kv.get<TuyaKeys>(TUYA_KEYS_KEY);
    if (!keys) {
      this.#tuya = { at: now, state: "not_set_up", items: [] };
      return;
    }
    try {
      const items = await this.#withTuya(keys, (token) => tuyaDevices(keys, token));
      this.#tuya = { at: now, state: "ok", items };
    } catch (e) {
      const code = e instanceof TuyaError ? e.code : e instanceof Error && e.message === "busy" ? "busy" : "unavailable";
      const state: SectionState = code === "refused" ? "signed_out" : code === "busy" || code === "lapsed" || code === "quota" ? code : "unavailable";
      this.#tuya = { at: now, state, items: [] };
    }
  }

  /** Runs a Nest call with a live access token; refreshes once (shared by callers) when it is due or refused. */
  async #withNest<T>(client: NestClient, run: (token: string) => Promise<T>): Promise<T> {
    let tokens = this.#kv.get<NestTokens>(NEST_TOKENS_KEY);
    if (!tokens) throw new NestError("signed_out");
    if (tokens.expiresAt - EXPIRY_MARGIN_MS <= Date.now()) tokens = await this.#refreshNest(client, tokens);
    try {
      return await run(tokens.accessToken);
    } catch (e) {
      if (!(e instanceof NestError) || e.code !== "signed_out") throw e;
      tokens = await this.#refreshNest(client, tokens);
      return run(tokens.accessToken);
    }
  }

  async #refreshNest(client: NestClient, tokens: NestTokens): Promise<NestTokens> {
    if (!this.#refreshing) {
      this.#refreshing = refresh(client, tokens).then(
        (next) => {
          this.#kv.put(NEST_TOKENS_KEY, next);
          return next;
        },
        (e) => {
          // Google refused the refresh token: the connection is gone. Forget it, so the setup page says so.
          if (e instanceof NestError && e.code === "signed_out") this.#kv.delete(NEST_TOKENS_KEY);
          throw e;
        },
      );
      this.#refreshing.finally(() => (this.#refreshing = null)).catch(() => undefined);
    }
    return this.#refreshing;
  }

  /** Counts one Tuya call against today's cap, or throws "busy" if the cap is reached. */
  #countTuya(now = Date.now()): void {
    const day = new Date(now).toISOString().slice(0, 10);
    const seen = this.#kv.get<{ day: string; n: number }>(TUYA_CALLS_KEY);
    const n = seen && seen.day === day ? seen.n : 0;
    if (n >= TUYA_DAILY_CAP) throw new Error("busy");
    this.#kv.put(TUYA_CALLS_KEY, { day, n: n + 1 });
  }

  async #withTuya<T>(keys: TuyaKeys, run: (token: string) => Promise<T>): Promise<T> {
    let token = this.#kv.get<TuyaToken>(TUYA_TOKEN_KEY);
    const fresh = async () => {
      this.#countTuya();
      token = await tuyaToken(keys);
      this.#kv.put(TUYA_TOKEN_KEY, token);
      return token;
    };
    if (!token || token.expiresAt - EXPIRY_MARGIN_MS <= Date.now()) token = await fresh();
    try {
      this.#countTuya();
      return await run(token.accessToken);
    } catch (e) {
      if (!(e instanceof TuyaError) || e.code !== "expired") throw e;
      const next = await fresh();
      this.#countTuya();
      return run(next.accessToken);
    }
  }

  #keySecret(): string {
    let secret = this.#kv.get<string>(KEY_SECRET_KEY);
    if (!secret) {
      secret = hex(crypto.getRandomValues(new Uint8Array(32)));
      this.#kv.put(KEY_SECRET_KEY, secret);
    }
    return secret;
  }

  async #keyOf(secret: string, kind: string, id: string): Promise<string> {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${kind}:${id}`))).slice(0, 16);
  }

  async #viewThermostat(t: Thermostat, secret: string): Promise<ThermostatView> {
    const range = SETPOINT_RANGE[t.scale];
    return {
      key: await this.#keyOf(secret, "nest", t.name),
      label: t.label,
      online: t.online,
      scale: t.scale,
      ambient: shown(t.ambientC, t.scale),
      humidity: t.humidity === null ? null : Math.round(t.humidity),
      mode: toMode(t.mode),
      modes: t.modes.map((m) => toMode(m)!) as ThermostatView["modes"],
      eco: t.eco,
      canEco: t.canEco,
      ecoHeat: shown(t.ecoHeatC, t.scale),
      ecoCool: shown(t.ecoCoolC, t.scale),
      fan: t.fan,
      fanUntil: t.fan && t.fanUntil !== null && t.fanUntil > Date.now() ? t.fanUntil : null,
      hvac: t.hvac === null ? null : (t.hvac.toLowerCase() as ThermostatView["hvac"]),
      heat: t.mode === "HEAT" || t.mode === "HEATCOOL" ? shown(t.heatC, t.scale) : null,
      cool: t.mode === "COOL" || t.mode === "HEATCOOL" ? shown(t.coolC, t.scale) : null,
      min: range.min,
      max: range.max,
      step: t.scale === "F" ? 1 : 0.5,
    };
  }

  async #viewLight(d: TuyaDevice, secret: string): Promise<LightView> {
    return { key: await this.#keyOf(secret, "tuya", d.id), label: d.name, online: d.online, on: d.online ? d.on : null, canSwitch: d.code !== null, kind: d.kind };
  }

  // ---- Writes ----

  #allowWrite(now = Date.now()): boolean {
    const times = (this.#kv.get<number[]>(WRITE_TIMES_KEY) ?? []).filter((t) => now - t < WRITE_WINDOW_MS);
    if (times.length >= WRITE_LIMIT) return false;
    times.push(now);
    this.#kv.put(WRITE_TIMES_KEY, times);
    return true;
  }

  /** Writes run one at a time, so two taps cannot both pass the same check. */
  #serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#writes.then(run, run);
    this.#writes = next.catch(() => undefined);
    return next;
  }

  async setThermostat(key: unknown, change: ThermostatChange): Promise<HomeResult<ThermostatView>> {
    return this.#serial(async () => {
      if (typeof key !== "string" || !KEY.test(key) || !change || typeof change !== "object") return { ok: false, code: "invalid" };
      const client = this.#kv.get<NestClient>(NEST_CLIENT_KEY);
      if (!client || !this.#kv.get(NEST_TOKENS_KEY)) return { ok: false, code: "not_set_up" };
      const secret = this.#keySecret();
      const find = async (): Promise<Thermostat | null> => {
        for (const t of this.#nest?.items ?? []) if ((await this.#keyOf(secret, "nest", t.name)) === key) return t;
        return null;
      };
      let target = this.#usable(this.#nest) ? await find() : null;
      if (!target) {
        await this.#fresh(Date.now());
        target = await find();
      }
      if (!target) return this.#nest?.state === "ok" ? { ok: false, code: "unknown_device" } : { ok: false, code: (this.#nest?.state as HomeCode) ?? "unavailable" };
      if (!target.online) return { ok: false, code: "offline" };

      const keys = Object.keys(change).filter((k) => (change as Record<string, unknown>)[k] !== undefined);
      let command: NestCommand;
      let applied: Partial<Thermostat>;
      if (keys.length === 1 && keys[0] === "mode") {
        const mode = typeof change.mode === "string" ? fromMode(change.mode) : null;
        if (!mode || !target.modes.includes(mode)) return { ok: false, code: "invalid" };
        command = { command: "sdm.devices.commands.ThermostatMode.SetMode", params: { mode } };
        applied = { mode };
      } else if (keys.length >= 1 && keys.every((k) => k === "heat" || k === "cool")) {
        if (target.eco) return { ok: false, code: "eco" };
        const range = SETPOINT_RANGE[target.scale];
        const valid = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= range.min && v <= range.max && (target!.scale === "C" ? Number.isInteger(v * 2) : Number.isInteger(v));
        if ((change.heat !== undefined && !valid(change.heat)) || (change.cool !== undefined && !valid(change.cool))) return { ok: false, code: "invalid" };
        if (target.mode === "OFF" || target.mode === null) return { ok: false, code: "off" };
        if (target.mode === "HEAT") {
          if (change.heat === undefined || change.cool !== undefined) return { ok: false, code: "invalid" };
          const heatCelsius = toCelsius(change.heat, target.scale);
          command = { command: "sdm.devices.commands.ThermostatTemperatureSetpoint.SetHeat", params: { heatCelsius } };
          applied = { heatC: heatCelsius };
        } else if (target.mode === "COOL") {
          if (change.cool === undefined || change.heat !== undefined) return { ok: false, code: "invalid" };
          const coolCelsius = toCelsius(change.cool, target.scale);
          command = { command: "sdm.devices.commands.ThermostatTemperatureSetpoint.SetCool", params: { coolCelsius } };
          applied = { coolC: coolCelsius };
        } else {
          const heatCelsius = change.heat !== undefined ? toCelsius(change.heat, target.scale) : target.heatC;
          const coolCelsius = change.cool !== undefined ? toCelsius(change.cool, target.scale) : target.coolC;
          if (heatCelsius === null || coolCelsius === null || coolCelsius - heatCelsius < MIN_RANGE_GAP_C - 0.05) return { ok: false, code: "invalid" };
          command = { command: "sdm.devices.commands.ThermostatTemperatureSetpoint.SetRange", params: { heatCelsius, coolCelsius } };
          applied = { heatC: heatCelsius, coolC: coolCelsius };
        }
      } else if (keys.length === 1 && keys[0] === "eco") {
        if (typeof change.eco !== "boolean" || !target.canEco) return { ok: false, code: "invalid" };
        // Some models refuse Eco while the system is off (Google's FAILED_PRECONDITION); say so first.
        if (change.eco && (target.mode === "OFF" || target.mode === null)) return { ok: false, code: "off" };
        command = { command: "sdm.devices.commands.ThermostatEco.SetMode", params: { mode: change.eco ? "MANUAL_ECO" : "OFF" } };
        applied = { eco: change.eco };
      } else if (keys.length === 1 && keys[0] === "fan") {
        const minutes = change.fan;
        if (typeof minutes !== "number" || (minutes !== 0 && !(FAN_MINUTES as readonly number[]).includes(minutes))) return { ok: false, code: "invalid" };
        if (!target.fan) return { ok: false, code: "no_fan" };
        command =
          minutes === 0
            ? { command: "sdm.devices.commands.Fan.SetTimer", params: { timerMode: "OFF" } }
            : { command: "sdm.devices.commands.Fan.SetTimer", params: { timerMode: "ON", duration: `${minutes * 60}s` } };
        applied = { fanUntil: minutes === 0 ? null : Date.now() + minutes * 60_000 };
      } else {
        return { ok: false, code: "invalid" };
      }
      if (!this.#allowWrite()) return { ok: false, code: "rate_limited" };

      const name = target.name;
      let after: Thermostat;
      try {
        after = await this.#withNest(client, async (token) => {
          await sendCommand(token, name, command);
          // Read the device back. Google can take a moment to show a new set point, so what was sent
          // and accepted is laid over what it shows; the next read shows Google's own value.
          const read = await getThermostat(token, name).catch(() => null);
          return { ...(read ?? target!), ...applied };
        });
      } catch (e) {
        const code = e instanceof NestError ? e.code : "unavailable";
        if (code === "precondition") {
          // Google refused it in the thermostat's current state; which state follows from what was sent.
          const sent = command.command;
          return { ok: false, code: sent === "sdm.devices.commands.Fan.SetTimer" ? "no_fan" : sent === "sdm.devices.commands.ThermostatEco.SetMode" ? "off" : "eco" };
        }
        return { ok: false, code: code === "refused" ? "unavailable" : code };
      }
      if (this.#nest) this.#nest = { ...this.#nest, items: this.#nest.items.map((t) => (t.name === name ? after : t)) };
      return { ok: true, data: await this.#viewThermostat(after, secret) };
    });
  }

  async setLight(key: unknown, on: unknown): Promise<HomeResult<LightView>> {
    return this.#serial(async () => {
      if (typeof key !== "string" || !KEY.test(key) || typeof on !== "boolean") return { ok: false, code: "invalid" };
      const keys = this.#kv.get<TuyaKeys>(TUYA_KEYS_KEY);
      if (!keys) return { ok: false, code: "not_set_up" };
      const secret = this.#keySecret();
      const find = async (): Promise<TuyaDevice | null> => {
        for (const d of this.#tuya?.items ?? []) if ((await this.#keyOf(secret, "tuya", d.id)) === key) return d;
        return null;
      };
      let target = this.#usable(this.#tuya) ? await find() : null;
      if (!target) {
        await this.#fresh(Date.now());
        target = await find();
      }
      if (!target) return this.#tuya?.state === "ok" ? { ok: false, code: "unknown_device" } : { ok: false, code: (this.#tuya?.state as HomeCode) ?? "unavailable" };
      if (!target.online) return { ok: false, code: "offline" };
      if (target.code === null) return { ok: false, code: "no_switch" };
      if (!this.#allowWrite()) return { ok: false, code: "rate_limited" };
      const { id, code } = target;
      try {
        // Tuya answers true once the device has taken the command. No separate read: each call counts
        // against the free tier, and the next read shows the device's own state.
        await this.#withTuya(keys, (token) => tuyaSwitch(keys, token, id, code, on));
      } catch (e) {
        const c = e instanceof TuyaError ? e.code : e instanceof Error && e.message === "busy" ? "busy" : "unavailable";
        return { ok: false, code: c === "refused" ? "signed_out" : c === "expired" ? "unavailable" : c };
      }
      const after: TuyaDevice = { ...target, on };
      if (this.#tuya) this.#tuya = { ...this.#tuya, items: this.#tuya.items.map((d) => (d.id === id ? after : d)) };
      return { ok: true, data: await this.#viewLight(after, secret) };
    });
  }
}
