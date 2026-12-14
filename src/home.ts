/**
 * Home control on the wall (David, 2026-12-02, Phase 1): the Pi's server reads the thermostats and the
 * lights from Mantel's Worker and passes a switch or a set point on, with the display's Access service
 * token. The Worker holds every vendor key; the Pi holds none.
 *
 * Rules, as for meals (meal-edits.ts):
 * - Fixed https host and headers; redirects are never followed; the token is never returned, logged or
 *   put in a URL.
 * - What goes out is a closed set of checked fields; what comes back is rebuilt field by field, or one of
 *   a fixed list of reasons. Labels are family text (a thermostat or light name), length-capped here and
 *   escaped by the page.
 * - A switch, a set point, Eco or a fan timer applies on one tap, with no preview (David, 2026-12-02).
 * - The wall asks only while its Home screen is open (the Worker also caps how often it asks the vendors).
 */

const KEY = /^[0-9a-f]{16}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MODES = ["heat", "cool", "heatcool", "off"] as const;
type Mode = (typeof MODES)[number];
const STATES = ["ok", "not_set_up", "signed_out", "unavailable", "rate_limited", "busy", "lapsed", "quota"] as const;
type SectionState = (typeof STATES)[number];
const REASONS = ["not_set_up", "signed_out", "unavailable", "rate_limited", "busy", "offline", "eco", "off", "invalid", "unknown_device", "no_switch", "no_fan", "not_allowed", "lapsed", "quota"] as const;
export type HomeReason = (typeof REASONS)[number];

export interface Thermostat {
  key: string;
  label: string;
  online: boolean;
  scale: "F" | "C";
  ambient: number | null;
  humidity: number | null;
  mode: Mode | null;
  modes: Mode[];
  eco: boolean;
  canEco: boolean;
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
export interface Light {
  key: string;
  label: string;
  online: boolean;
  on: boolean | null;
  canSwitch: boolean;
  kind: "plug" | "light";
}
export interface HomeData {
  nest: { state: SectionState; thermostats: Thermostat[] };
  lights: { state: SectionState; devices: Light[]; renewBy: string | null; renewSoon: boolean };
}
export type HomeRead = { ok: true; data: HomeData } | { ok: false; reason: "not_configured" | "unavailable" | "not_allowed" };
export type ThermostatResult = { ok: true; thermostat: Thermostat } | { ok: false; reason: HomeReason };
export type LightResult = { ok: true; light: Light } | { ok: false; reason: HomeReason };

export interface HomeControl {
  read(): Promise<HomeRead>;
  setThermostat(input: unknown): Promise<ThermostatResult>;
  setLight(input: unknown): Promise<LightResult>;
}

export interface HomeOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const label = (v: unknown, fallback: string): string =>
  typeof v === "string" && v.trim() !== "" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40) : fallback;
const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const mode = (v: unknown): Mode | null => ((MODES as readonly unknown[]).includes(v) ? (v as Mode) : null);

export function readThermostat(v: unknown): Thermostat | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  if (typeof t.key !== "string" || !KEY.test(t.key)) return null;
  const scale = t.scale === "C" ? "C" : "F";
  const lo = scale === "F" ? 40 : 4;
  const hi = scale === "F" ? 100 : 38;
  return {
    key: t.key,
    label: label(t.label, "Thermostat"),
    online: t.online === true,
    scale,
    ambient: num(t.ambient, -40, 160),
    humidity: num(t.humidity, 0, 100),
    mode: mode(t.mode),
    modes: Array.isArray(t.modes) ? MODES.filter((m) => (t.modes as unknown[]).includes(m)) : [],
    eco: t.eco === true,
    canEco: t.canEco === true,
    ecoHeat: num(t.ecoHeat, lo, hi),
    ecoCool: num(t.ecoCool, lo, hi),
    fan: t.fan === true,
    fanUntil: t.fan === true ? num(t.fanUntil, 1e12, 1e14) : null,
    hvac: t.hvac === "heating" || t.hvac === "cooling" || t.hvac === "off" ? t.hvac : null,
    heat: num(t.heat, lo, hi),
    cool: num(t.cool, lo, hi),
    min: num(t.min, lo, hi) ?? (scale === "F" ? 50 : 9),
    max: num(t.max, lo, hi) ?? (scale === "F" ? 90 : 32),
    step: t.step === 0.5 ? 0.5 : 1,
  };
}

export function readLight(v: unknown): Light | null {
  if (!v || typeof v !== "object") return null;
  const d = v as Record<string, unknown>;
  if (typeof d.key !== "string" || !KEY.test(d.key)) return null;
  const online = d.online === true;
  return { key: d.key, label: label(d.label, "Light"), online, on: online && typeof d.on === "boolean" ? d.on : null, canSwitch: d.canSwitch === true, kind: d.kind === "plug" ? "plug" : "light" };
}

const state = (v: unknown): SectionState => ((STATES as readonly unknown[]).includes(v) ? (v as SectionState) : "unavailable");

export function readHome(body: Record<string, unknown>): HomeData {
  const nest = (body.nest && typeof body.nest === "object" ? body.nest : {}) as Record<string, unknown>;
  const lights = (body.lights && typeof body.lights === "object" ? body.lights : {}) as Record<string, unknown>;
  return {
    nest: {
      state: state(nest.state),
      thermostats: (Array.isArray(nest.thermostats) ? nest.thermostats : []).slice(0, 8).map(readThermostat).filter((t): t is Thermostat => t !== null),
    },
    lights: {
      state: state(lights.state),
      devices: (Array.isArray(lights.devices) ? lights.devices : []).slice(0, 24).map(readLight).filter((d): d is Light => d !== null),
      renewBy: typeof lights.renewBy === "string" && DATE.test(lights.renewBy) ? lights.renewBy : null,
      renewSoon: lights.renewSoon === true,
    },
  };
}

export const FAN_MINUTES = [0, 15, 30, 60] as const;

/** Only {key, mode}, {key, heat?, cool?}, {key, eco} or {key, fan}: checked here, and again by the Worker. */
export function checkThermostat(input: unknown): { key: string; mode?: Mode; heat?: number; cool?: number; eco?: boolean; fan?: number } | null {
  if (!input || typeof input !== "object") return null;
  const i = input as Record<string, unknown>;
  if (typeof i.key !== "string" || !KEY.test(i.key)) return null;
  const others = (...names: string[]) => names.every((n) => i[n] === undefined);
  if (i.eco !== undefined) return typeof i.eco === "boolean" && others("mode", "heat", "cool", "fan") ? { key: i.key, eco: i.eco } : null;
  if (i.fan !== undefined) return (FAN_MINUTES as readonly unknown[]).includes(i.fan) && others("mode", "heat", "cool") ? { key: i.key, fan: i.fan as number } : null;
  if (i.mode !== undefined) {
    const m = mode(i.mode);
    return m && i.heat === undefined && i.cool === undefined ? { key: i.key, mode: m } : null;
  }
  const out: { key: string; heat?: number; cool?: number } = { key: i.key };
  if (i.heat !== undefined) {
    if (num(i.heat, 4, 100) === null) return null;
    out.heat = i.heat as number;
  }
  if (i.cool !== undefined) {
    if (num(i.cool, 4, 100) === null) return null;
    out.cool = i.cool as number;
  }
  return out.heat === undefined && out.cool === undefined ? null : out;
}

export function checkLight(input: unknown): { key: string; on: boolean } | null {
  if (!input || typeof input !== "object") return null;
  const i = input as Record<string, unknown>;
  return typeof i.key === "string" && KEY.test(i.key) && typeof i.on === "boolean" ? { key: i.key, on: i.on } : null;
}

export class WorkerHome implements HomeControl {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: HomeOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  /** Never throws. Any doubt is a fixed reason; the Worker's own text is never passed on. */
  private async ask(path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> } | null> {
    try {
      const url = new URL(path, this.opts.baseUrl);
      const res = await this.fetchFn(url.toString(), {
        method: body === undefined ? "GET" : "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: {
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json", Origin: url.origin }),
          "CF-Access-Client-Id": this.opts.clientId,
          "CF-Access-Client-Secret": this.opts.clientSecret,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if ((res.status >= 300 && res.status < 400) || res.status === 401) return { status: 401, body: {} };
      const raw = await res.text();
      if (raw.length > 100_000) return null;
      const parsed: unknown = JSON.parse(raw);
      return { status: res.status, body: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {} };
    } catch {
      return null;
    }
  }

  async read(): Promise<HomeRead> {
    const r = await this.ask("/app/home");
    if (!r) return { ok: false, reason: "unavailable" };
    if (r.status === 401) return { ok: false, reason: "not_allowed" };
    if (r.body.status === "not_configured") return { ok: false, reason: "not_configured" };
    if (r.status !== 200 || r.body.status !== "ok") return { ok: false, reason: "unavailable" };
    return { ok: true, data: readHome(r.body) };
  }

  private reason(r: { status: number; body: Record<string, unknown> } | null): HomeReason {
    if (!r) return "unavailable";
    if (r.status === 401 || r.status === 403) return "not_allowed";
    const error = (r.body.error && typeof r.body.error === "object" ? r.body.error : {}) as Record<string, unknown>;
    return (REASONS as readonly unknown[]).includes(error.code) ? (error.code as HomeReason) : "unavailable";
  }

  async setThermostat(input: unknown): Promise<ThermostatResult> {
    const change = checkThermostat(input);
    if (!change) return { ok: false, reason: "invalid" };
    const r = await this.ask("/app/home/thermostat", change);
    const t = r && r.status === 200 && r.body.ok === true ? readThermostat(r.body.data) : null;
    return t ? { ok: true, thermostat: t } : { ok: false, reason: this.reason(r) };
  }

  async setLight(input: unknown): Promise<LightResult> {
    const change = checkLight(input);
    if (!change) return { ok: false, reason: "invalid" };
    const r = await this.ask("/app/home/switch", change);
    const l = r && r.status === 200 && r.body.ok === true ? readLight(r.body.data) : null;
    return l ? { ok: true, light: l } : { ok: false, reason: this.reason(r) };
  }
}
