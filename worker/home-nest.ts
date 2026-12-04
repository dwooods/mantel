/**
 * Nest thermostats through Google's Smart Device Management API (Device Access, David, 2026-12-02).
 * Used only inside HomeSession (home.ts); nothing here stores anything.
 *
 * Rules:
 * - Three hosts, fixed in code: the consent page (nestservices.google.com), the token host
 *   (oauth2.googleapis.com) and the API (smartdevicemanagement.googleapis.com). Redirects are not followed.
 * - One scope: sdm.service.
 * - Google's answers are read field by field into a closed shape. Its messages never leave this file.
 * - Temperatures go to Google in Celsius, as the API takes them. What the screens see is in the
 *   thermostat's own scale (Settings trait), whole degrees in Fahrenheit and half degrees in Celsius.
 */

export const NEST_SCOPE = "https://www.googleapis.com/auth/sdm.service";
const CONSENT_BASE = "https://nestservices.google.com/partnerconnections";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://smartdevicemanagement.googleapis.com/v1";

/** A Device Access project id is a UUID. */
export const NEST_PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const GOOGLE_CLIENT_ID = /^[0-9]{6,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$/;
export const GOOGLE_CLIENT_SECRET = /^[A-Za-z0-9_-]{10,100}$/;
const DEVICE_NAME = /^enterprises\/[0-9a-f-]{36}\/devices\/[A-Za-z0-9_-]{8,200}$/;

export interface NestClient {
  clientId: string;
  clientSecret: string;
  projectId: string;
}
export interface NestTokens {
  refreshToken: string;
  accessToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

export type NestMode = "HEAT" | "COOL" | "HEATCOOL" | "OFF";
const MODES: readonly NestMode[] = ["HEAT", "COOL", "HEATCOOL", "OFF"];

export interface Thermostat {
  /** Google's device name (enterprises/…/devices/…). Never leaves HomeSession. */
  name: string;
  label: string;
  online: boolean;
  scale: "F" | "C";
  /** Temperatures in Celsius, as Google holds them; null when Google does not say. */
  ambientC: number | null;
  humidity: number | null;
  mode: NestMode | null;
  modes: NestMode[];
  eco: boolean;
  /** Whether Google offers Eco on this thermostat (ThermostatEco lists MANUAL_ECO). */
  canEco: boolean;
  /** Eco's own heat and cool points, set in the Google Home app; read only through the API. */
  ecoHeatC: number | null;
  ecoCoolC: number | null;
  /** Google lists the Fan trait only for a thermostat with a fan. */
  fan: boolean;
  /** When a running fan timer ends, epoch milliseconds; null when the timer is off. */
  fanUntil: number | null;
  /** HEATING, COOLING or OFF: what the system is doing now. */
  hvac: "HEATING" | "COOLING" | "OFF" | null;
  heatC: number | null;
  coolC: number | null;
}

export type NestFail = "refused" | "signed_out" | "unavailable" | "rate_limited" | "offline" | "precondition";
export class NestError extends Error {
  constructor(readonly code: NestFail) {
    super(code);
    this.name = "NestError";
  }
}

/** The address of Google's "allow Mantel to see your Nest" page. */
export function consentUrl(client: NestClient, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    redirect_uri: redirectUri,
    access_type: "offline",
    prompt: "consent",
    client_id: client.clientId,
    response_type: "code",
    scope: NEST_SCOPE,
    state,
  });
  return `${CONSENT_BASE}/${client.projectId}/auth?${q.toString()}`;
}

async function token(form: Record<string, string>): Promise<{ access_token: string; expires_in: number; refresh_token?: string }> {
  let response: Response;
  try {
    response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
      redirect: "manual",
    });
  } catch {
    throw new NestError("unavailable");
  }
  if (response.status === 400 || response.status === 401) throw new NestError("refused");
  if (!response.ok) throw new NestError("unavailable");
  let body: { access_token?: unknown; expires_in?: unknown; refresh_token?: unknown };
  try {
    body = (await response.json()) as typeof body;
  } catch {
    throw new NestError("unavailable");
  }
  if (typeof body.access_token !== "string" || body.access_token.length < 10 || body.access_token.length > 4096) throw new NestError("unavailable");
  const expires = typeof body.expires_in === "number" && body.expires_in > 0 ? Math.min(body.expires_in, 3600) : 3000;
  const out: { access_token: string; expires_in: number; refresh_token?: string } = { access_token: body.access_token, expires_in: expires };
  if (typeof body.refresh_token === "string" && body.refresh_token.length >= 10 && body.refresh_token.length <= 4096) out.refresh_token = body.refresh_token;
  return out;
}

/** Trade the one-use code from the consent page for tokens. A grant with no refresh token is refused. */
export async function exchangeCode(client: NestClient, code: string, redirectUri: string, now = Date.now()): Promise<NestTokens> {
  const t = await token({ client_id: client.clientId, client_secret: client.clientSecret, code, grant_type: "authorization_code", redirect_uri: redirectUri });
  if (!t.refresh_token) throw new NestError("refused");
  return { refreshToken: t.refresh_token, accessToken: t.access_token, expiresAt: now + t.expires_in * 1000 };
}

/** A new access token from the refresh token. A refused refresh means the family must connect again. */
export async function refresh(client: NestClient, tokens: NestTokens, now = Date.now()): Promise<NestTokens> {
  try {
    const t = await token({ client_id: client.clientId, client_secret: client.clientSecret, refresh_token: tokens.refreshToken, grant_type: "refresh_token" });
    return { refreshToken: t.refresh_token ?? tokens.refreshToken, accessToken: t.access_token, expiresAt: now + t.expires_in * 1000 };
  } catch (e) {
    if (e instanceof NestError && e.code === "refused") throw new NestError("signed_out");
    throw e;
  }
}

async function api(accessToken: string, method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${API}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${accessToken}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
  } catch {
    throw new NestError("unavailable");
  }
  if (response.status === 401) throw new NestError("signed_out");
  if (response.status === 429) throw new NestError("rate_limited");
  if (response.status === 400 || response.status === 412 || response.status === 403) {
    // Google refuses a command the thermostat's state does not allow with FAILED_PRECONDITION (a set point in
    // Eco, Eco while off on some models, a fan timer with no fan). home.ts says which, from the command it sent.
    let status = "";
    try {
      status = String(((await response.json()) as { error?: { status?: unknown } })?.error?.status ?? "");
    } catch {
      status = "";
    }
    if (status === "FAILED_PRECONDITION") throw new NestError("precondition");
    if (status === "PERMISSION_DENIED" && response.status === 403) throw new NestError("signed_out");
    throw new NestError("unavailable");
  }
  if (response.status === 404) throw new NestError("unavailable");
  if (response.status >= 500 && response.status !== 503) throw new NestError("unavailable");
  if (response.status === 503) throw new NestError("offline");
  if (!response.ok) throw new NestError("unavailable");
  try {
    return await response.json();
  } catch {
    throw new NestError("unavailable");
  }
}

const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

const cleanLabel = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 40) : null;

/** One device as Google lists it, reduced to a thermostat, or null if it is not one. */
export function readThermostat(d: unknown): Thermostat | null {
  if (!d || typeof d !== "object") return null;
  const dev = d as { name?: unknown; type?: unknown; traits?: Record<string, any>; parentRelations?: unknown };
  if (dev.type !== "sdm.devices.types.THERMOSTAT" || typeof dev.name !== "string" || !DEVICE_NAME.test(dev.name)) return null;
  const t = dev.traits && typeof dev.traits === "object" ? dev.traits : {};
  const info = t["sdm.devices.traits.Info"] ?? {};
  const room = Array.isArray(dev.parentRelations) ? cleanLabel((dev.parentRelations[0] as { displayName?: unknown } | undefined)?.displayName) : null;
  const modeTrait = t["sdm.devices.traits.ThermostatMode"] ?? {};
  const modes = Array.isArray(modeTrait.availableModes) ? MODES.filter((m) => modeTrait.availableModes.includes(m)) : [];
  const mode = MODES.includes(modeTrait.mode) ? (modeTrait.mode as NestMode) : null;
  const set = t["sdm.devices.traits.ThermostatTemperatureSetpoint"] ?? {};
  const hvac = t["sdm.devices.traits.ThermostatHvac"]?.status;
  const ecoTrait = t["sdm.devices.traits.ThermostatEco"] ?? {};
  const fanTrait = t["sdm.devices.traits.Fan"];
  const fanEnd = fanTrait && fanTrait.timerMode === "ON" && typeof fanTrait.timerTimeout === "string" ? Date.parse(fanTrait.timerTimeout) : NaN;
  return {
    name: dev.name,
    label: cleanLabel(info.customName) ?? room ?? "Thermostat",
    online: t["sdm.devices.traits.Connectivity"]?.status === "ONLINE",
    scale: t["sdm.devices.traits.Settings"]?.temperatureScale === "CELSIUS" ? "C" : "F",
    ambientC: num(t["sdm.devices.traits.Temperature"]?.ambientTemperatureCelsius, -40, 70),
    humidity: num(t["sdm.devices.traits.Humidity"]?.ambientHumidityPercent, 0, 100),
    mode,
    modes,
    eco: ecoTrait.mode === "MANUAL_ECO",
    canEco: Array.isArray(ecoTrait.availableModes) && ecoTrait.availableModes.includes("MANUAL_ECO"),
    ecoHeatC: num(ecoTrait.heatCelsius, 0, 40),
    ecoCoolC: num(ecoTrait.coolCelsius, 0, 40),
    fan: !!fanTrait && typeof fanTrait === "object",
    fanUntil: Number.isFinite(fanEnd) ? fanEnd : null,
    hvac: hvac === "HEATING" || hvac === "COOLING" || hvac === "OFF" ? hvac : null,
    heatC: num(set.heatCelsius, 0, 40),
    coolC: num(set.coolCelsius, 0, 40),
  };
}

export async function listThermostats(client: NestClient, accessToken: string): Promise<Thermostat[]> {
  const body = (await api(accessToken, "GET", `enterprises/${client.projectId}/devices`)) as { devices?: unknown } | null;
  const devices = body && Array.isArray(body.devices) ? body.devices : [];
  return devices.map(readThermostat).filter((t): t is Thermostat => t !== null);
}

export async function getThermostat(accessToken: string, name: string): Promise<Thermostat | null> {
  if (!DEVICE_NAME.test(name)) throw new NestError("unavailable");
  return readThermostat(await api(accessToken, "GET", name));
}

export type NestCommand =
  | { command: "sdm.devices.commands.ThermostatMode.SetMode"; params: { mode: NestMode } }
  | { command: "sdm.devices.commands.ThermostatTemperatureSetpoint.SetHeat"; params: { heatCelsius: number } }
  | { command: "sdm.devices.commands.ThermostatTemperatureSetpoint.SetCool"; params: { coolCelsius: number } }
  | { command: "sdm.devices.commands.ThermostatTemperatureSetpoint.SetRange"; params: { heatCelsius: number; coolCelsius: number } }
  | { command: "sdm.devices.commands.ThermostatEco.SetMode"; params: { mode: "MANUAL_ECO" | "OFF" } }
  | { command: "sdm.devices.commands.Fan.SetTimer"; params: { timerMode: "ON"; duration: string } | { timerMode: "OFF" } };

/** Fan run times the screens offer, in minutes (David, 2026-12-02). Google's default is 15. */
export const FAN_MINUTES = [15, 30, 60] as const;

export async function sendCommand(accessToken: string, name: string, command: NestCommand): Promise<void> {
  if (!DEVICE_NAME.test(name)) throw new NestError("unavailable");
  await api(accessToken, "POST", `${name}:executeCommand`, command);
}

/** Degrees as the screens show them, in the thermostat's scale: whole °F, half °C. */
export function shown(celsius: number | null, scale: "F" | "C"): number | null {
  if (celsius === null) return null;
  return scale === "F" ? Math.round((celsius * 9) / 5 + 32) : Math.round(celsius * 2) / 2;
}

/** Degrees from a screen, in the thermostat's scale, to Celsius for Google (one decimal). */
export function toCelsius(value: number, scale: "F" | "C"): number {
  const c = scale === "F" ? ((value - 32) * 5) / 9 : value;
  return Math.round(c * 10) / 10;
}

/** What a set point may be, in the thermostat's scale (Nest's own range: 9 to 32 °C). */
export const SETPOINT_RANGE = { F: { min: 50, max: 90 }, C: { min: 9, max: 32 } } as const;
