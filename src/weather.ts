/**
 * Current weather for the screensaver's corner, from a free service that needs no account.
 *
 * Rules kept here:
 * - One fixed host, https only. Redirects are never followed (a 3xx counts as a failure).
 * - The reply is untrusted: every number is checked, and only a closed set of fields leaves this file.
 * - A failed or bad read never replaces a good one, and a reading too old to trust is not shown.
 * - Nothing about the reply, the coordinates or an error is logged or returned.
 */

export type WeatherKind =
  | "clear"
  | "night"
  | "partly"
  | "nightPartly"
  | "cloudy"
  | "fog"
  | "drizzle"
  | "rain"
  | "heavy"
  | "sleet"
  | "snow"
  | "thunder"
  | "hail"
  | "unknown";

/** One day of the forecast (David, 2026-11-27: an icon on each day of the week and the month). */
export interface WeatherDay {
  /** YYYY-MM-DD in the place's own zone. */
  date: string;
  kind: WeatherKind;
  highF: number;
  lowF: number;
  /** The rest of a day is optional: a missing or odd value is null, and the day still shows. */
  /** Highest chance of rain or snow in the day, 0 to 100. */
  rainPct: number | null;
  /** Local clock time, "HH:MM". */
  sunrise: string | null;
  sunset: string | null;
  uvMax: number | null;
  windMaxMph: number | null;
  feelsHighF: number | null;
  feelsLowF: number | null;
}

/** One hour of the forecast (Weather screen, David 2026-11-28). */
export interface WeatherHour {
  /** "YYYY-MM-DDTHH:MM" in the place's own zone. */
  time: string;
  /** With the moon after dark. */
  kind: WeatherKind;
  tempF: number;
  rainPct: number | null;
  humidity: number | null;
}

/** Days of forecast read: today and the six after it, as on a week. */
export const FORECAST_DAYS = 7;

export interface Weather {
  tempF: number;
  highF: number;
  lowF: number;
  kind: WeatherKind;
  feelsF: number | null;
  humidity: number | null;
  windMph: number | null;
  /** Where the wind comes from, degrees from north. */
  windDeg: number | null;
  /** US air quality index now, from a second read; null when that read failed or is old. */
  aqi: number | null;
  /** Today and the days after it, in order; only days whose date, icon, high and low checked out. */
  days: WeatherDay[];
  /** Every hour of those days, in order; only hours whose time, icon and temperature checked out. */
  hours: WeatherHour[];
  /** IANA zone name of the place the weather is for, or null when the reply gave none we trust. */
  tz: string | null;
  /** National Weather Service alerts in force (David, 2026-11-28), most severe first; [] when none or unknown. */
  alerts: WeatherAlert[];
}

/** One weather alert: only its name, how severe, and when it ends. Nothing else from the reply is kept. */
export interface WeatherAlert {
  /** The alert's name as the NWS gives it ("Wind Advisory"). Untrusted display text. */
  event: string;
  severity: "Extreme" | "Severe" | "Moderate" | "Minor" | "Unknown";
  /** When it ends (ISO with offset), or null when the NWS gave no end. */
  until: string | null;
}

export interface WeatherSource {
  current(): Weather | null;
  /** Read again now (after Home changed). Optional so simple fakes still fit. */
  refresh?(): Promise<void>;
}

/** Where the weather is read for: a point, or null for nowhere (no weather). */
export interface Place {
  lat: number;
  lon: number;
}

const HOST = "api.open-meteo.com";
const AQI_HOST = "air-quality-api.open-meteo.com";
const NWS_HOST = "api.weather.gov";

/** WMO weather interpretation codes, folded into a few icons. */
export function kindFor(code: number): WeatherKind {
  if (code === 0 || code === 1) return "clear";
  if (code === 2) return "partly";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 55) return "drizzle";
  // Freezing drizzle and freezing rain fall as ice: shown as sleet.
  if (code === 56 || code === 57 || code === 66 || code === 67) return "sleet";
  if (code === 61 || code === 63 || code === 80 || code === 81) return "rain";
  if (code === 65 || code === 82) return "heavy";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code === 95) return "thunder";
  if (code === 96 || code === 99) return "hail";
  return "unknown";
}

/** "Now" after dark: a clear or partly cloudy sky shows the moon. The days' icons stay daytime. */
export function atNight(kind: WeatherKind, isDay: unknown): WeatherKind {
  if (isDay !== 0) return kind;
  return kind === "clear" ? "night" : kind === "partly" ? "nightPartly" : kind;
}

function degrees(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < -100 || value > 150) return null;
  return Math.round(value);
}

function first(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : undefined;
}

const ZONE_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/;

/** Accept only a short zone name that this runtime knows; anything else is dropped. */
export function zone(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 64 || !ZONE_SHAPE.test(value)) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

function at(list: unknown, i: number): unknown {
  return Array.isArray(list) ? list[i] : undefined;
}

/** A number in [min, max], rounded to `places`; anything else is null. */
export function inRange(value: unknown, min: number, max: number, places = 0): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) return null;
  const f = 10 ** places;
  return Math.round(value * f) / f;
}

const pct = (v: unknown): number | null => inRange(v, 0, 100);
const mph = (v: unknown): number | null => inRange(v, 0, 300);

/** "HH:MM" from a local time on the given day; anything else is null. */
function clockOn(value: unknown, date: string): string | null {
  return typeof value === "string" && CLOCK.test(value) && value.slice(0, 10) === date ? value.slice(11) : null;
}

function code(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 99 ? value : null;
}

/** The forecast's days: a day with any field missing or out of range is left out, never guessed. */
export function forecastDays(daily: unknown): WeatherDay[] {
  if (typeof daily !== "object" || daily === null) return [];
  const d = daily as Record<string, unknown>;
  if (!Array.isArray(d.time)) return [];
  const out: WeatherDay[] = [];
  for (let i = 0; i < Math.min(d.time.length, FORECAST_DAYS); i++) {
    const date = d.time[i];
    const c = code(at(d.weather_code, i));
    const highF = degrees(at(d.temperature_2m_max, i));
    const lowF = degrees(at(d.temperature_2m_min, i));
    if (typeof date !== "string" || !DAY.test(date) || c === null || highF === null || lowF === null) continue;
    out.push({
      date,
      kind: kindFor(c),
      highF,
      lowF,
      rainPct: pct(at(d.precipitation_probability_max, i)),
      sunrise: clockOn(at(d.sunrise, i), date),
      sunset: clockOn(at(d.sunset, i), date),
      uvMax: inRange(at(d.uv_index_max, i), 0, 20, 1),
      windMaxMph: mph(at(d.wind_speed_10m_max, i)),
      feelsHighF: degrees(at(d.apparent_temperature_max, i)),
      feelsLowF: degrees(at(d.apparent_temperature_min, i)),
    });
  }
  return out;
}

/** The forecast's hours: an hour with a bad time, icon or temperature is left out, never guessed. */
export function forecastHours(hourly: unknown): WeatherHour[] {
  if (typeof hourly !== "object" || hourly === null) return [];
  const h = hourly as Record<string, unknown>;
  if (!Array.isArray(h.time)) return [];
  const out: WeatherHour[] = [];
  for (let i = 0; i < Math.min(h.time.length, FORECAST_DAYS * 24); i++) {
    const time = h.time[i];
    const c = code(at(h.weather_code, i));
    const tempF = degrees(at(h.temperature_2m, i));
    if (typeof time !== "string" || !CLOCK.test(time) || c === null || tempF === null) continue;
    out.push({ time, kind: atNight(kindFor(c), at(h.is_day, i)), tempF, rainPct: pct(at(h.precipitation_probability, i)), humidity: pct(at(h.relative_humidity_2m, i)) });
  }
  return out;
}

/** Wet or icy kinds, most severe first; the rest (clear, partly, cloudy, fog) are dry. */
const WET: WeatherKind[] = ["hail", "thunder", "heavy", "sleet", "snow", "rain", "drizzle"];
const DRY: WeatherKind[] = ["fog", "cloudy", "partly", "clear"];
/** Daytime hours used for a day's icon: 8 AM to 7 PM. */
export const DAYTIME_FROM = 8;
export const DAYTIME_TO = 19;
/** Rain or snow in at least this many daytime hours makes it the day's icon. */
export const WET_HOURS = 3;

/**
 * A day's icon from its daytime hours (David, 2026-11-28). Open-Meteo's daily code is the worst weather of
 * the whole day, so fog at 9 PM put fog on a cloudy day. Here: the most severe wet kind if it lasts
 * WET_HOURS or more, else the commonest dry kind (ties to the cloudier one). Null without daytime hours.
 */
export function daytimeKind(hours: WeatherHour[], date: string): WeatherKind | null {
  const counts = new Map<WeatherKind, number>();
  for (const h of hours) {
    if (h.time.slice(0, 10) !== date) continue;
    const hour = Number(h.time.slice(11, 13));
    if (hour < DAYTIME_FROM || hour > DAYTIME_TO) continue;
    const k: WeatherKind = h.kind === "night" ? "clear" : h.kind === "nightPartly" ? "partly" : h.kind;
    if (k === "unknown") continue;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  const wetHours = WET.reduce((n, k) => n + (counts.get(k) ?? 0), 0);
  if (wetHours >= WET_HOURS) return WET.find((k) => counts.has(k))!;
  let best: WeatherKind | null = null;
  for (const k of DRY) if ((counts.get(k) ?? 0) > (best ? counts.get(best)! : 0)) best = k;
  return best ?? WET.find((k) => counts.has(k))!;
}

/** Each day with its daytime icon where its hours allow; the daily code otherwise. */
export function withDaytimeKinds(days: WeatherDay[], hours: WeatherHour[]): WeatherDay[] {
  return days.map((d) => ({ ...d, kind: daytimeKind(hours, d.date) ?? d.kind }));
}

function parse(body: unknown): Weather | null {
  if (typeof body !== "object" || body === null) return null;
  const { current, daily, timezone } = body as { current?: unknown; daily?: unknown; timezone?: unknown };
  if (typeof current !== "object" || current === null) return null;
  if (typeof daily !== "object" || daily === null) return null;
  const c = current as Record<string, unknown>;
  const d = daily as { temperature_2m_max?: unknown; temperature_2m_min?: unknown };
  const tempF = degrees(c.temperature_2m);
  const highF = degrees(first(d.temperature_2m_max));
  const lowF = degrees(first(d.temperature_2m_min));
  const code = c.weather_code;
  if (tempF === null || highF === null || lowF === null) return null;
  if (typeof code !== "number" || !Number.isInteger(code) || code < 0 || code > 99) return null;
  return {
    tempF,
    highF,
    lowF,
    kind: atNight(kindFor(code), c.is_day),
    feelsF: degrees(c.apparent_temperature),
    humidity: pct(c.relative_humidity_2m),
    windMph: mph(c.wind_speed_10m),
    windDeg: inRange(c.wind_direction_10m, 0, 360),
    aqi: null,
    days: withDaytimeKinds(forecastDays(daily), forecastHours((body as { hourly?: unknown }).hourly)),
    hours: forecastHours((body as { hourly?: unknown }).hourly),
    tz: zone(timezone),
    alerts: [],
  };
}

/** The US air quality index from the air-quality reply, or null. */
export function parseAqi(body: unknown): number | null {
  if (typeof body !== "object" || body === null) return null;
  const current = (body as { current?: unknown }).current;
  if (typeof current !== "object" || current === null) return null;
  return inRange((current as { us_aqi?: unknown }).us_aqi, 0, 500);
}

const SEVERITIES = ["Extreme", "Severe", "Moderate", "Minor", "Unknown"] as const;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)$/;
const EVENT_NAME = /^[A-Za-z][A-Za-z ,'/-]{1,79}$/;
/** At most this many alerts are kept. */
export const MAX_ALERTS = 3;

/**
 * The NWS active-alerts reply, cut down to name, severity and end. Only "Actual" alerts; a name that is not
 * plain words is dropped; one entry per name (the most severe, then the latest end). Null when the reply is
 * not an alerts list at all (so the last good list stays); [] when it is a list with nothing in force.
 */
export function parseAlerts(body: unknown, now: number): WeatherAlert[] | null {
  if (typeof body !== "object" || body === null) return null;
  const features = (body as { features?: unknown }).features;
  if (!Array.isArray(features)) return null;
  const byName = new Map<string, WeatherAlert>();
  for (const f of features) {
    const p = typeof f === "object" && f !== null ? (f as { properties?: unknown }).properties : null;
    if (typeof p !== "object" || p === null) continue;
    const { event, severity, status, ends, expires } = p as Record<string, unknown>;
    if (status !== "Actual" || typeof event !== "string" || !EVENT_NAME.test(event)) continue;
    const sev = SEVERITIES.includes(severity as never) ? (severity as WeatherAlert["severity"]) : "Unknown";
    const end = [ends, expires].find((v) => typeof v === "string" && ISO.test(v) && Number.isFinite(Date.parse(v))) as string | undefined;
    if (end && Date.parse(end) <= now) continue;
    const a: WeatherAlert = { event, severity: sev, until: end ?? null };
    const old = byName.get(event);
    if (!old || SEVERITIES.indexOf(sev) < SEVERITIES.indexOf(old.severity) || (sev === old.severity && (a.until ?? "") > (old.until ?? ""))) byName.set(event, a);
  }
  return [...byName.values()].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)).slice(0, MAX_ALERTS);
}

export interface WeatherOptions {
  /** The fixed point (WEATHER_LAT and WEATHER_LON), used when `place` is not given. */
  lat?: number;
  lon?: number;
  /** Where to read for, asked at every read (Home from the settings, else the fixed point); null reads nothing. */
  place?: () => Place | null;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** A reading older than this is not shown. */
  maxAgeMs?: number;
  timeoutMs?: number;
}

export class WeatherService implements WeatherSource {
  private reading: Weather | null = null;
  private readAt = 0;
  private aqi: number | null = null;
  private aqiAt = 0;
  private alerts: WeatherAlert[] = [];
  private alertsAt = 0;
  /** The point the kept readings were taken for; a reading for another point is never shown. */
  private readFor = "";
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly maxAgeMs: number;
  private readonly timeoutMs: number;

  constructor(private readonly opts: WeatherOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.now = opts.now ?? Date.now;
    this.maxAgeMs = opts.maxAgeMs ?? 3 * 3600_000;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
  }

  /** The point to read for now, or null. */
  private point(): Place | null {
    const p = this.opts.place ? this.opts.place() : typeof this.opts.lat === "number" && typeof this.opts.lon === "number" ? { lat: this.opts.lat, lon: this.opts.lon } : null;
    return p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180 ? p : null;
  }

  private static key(p: Place | null): string {
    return p ? `${p.lat},${p.lon}` : "";
  }

  current(): Weather | null {
    // Home moved: what is kept belongs to the old place, so nothing shows until the new place is read.
    if (WeatherService.key(this.point()) !== this.readFor) return null;
    if (!this.reading || this.now() - this.readAt > this.maxAgeMs) return null;
    const aqi = this.aqi !== null && this.now() - this.aqiAt <= this.maxAgeMs ? this.aqi : null;
    const now = this.now();
    const alerts = now - this.alertsAt <= this.maxAgeMs ? this.alerts.filter((a) => a.until === null || Date.parse(a.until) > now).map((a) => ({ ...a })) : [];
    return { ...this.reading, aqi, alerts, days: this.reading.days.map((d) => ({ ...d })), hours: this.reading.hours.map((h) => ({ ...h })) };
  }

  private async getJson(url: URL, headers: Record<string, string> = { Accept: "application/json" }): Promise<unknown> {
    const res = await this.fetchFn(url.toString(), {
      redirect: "manual",
      signal: AbortSignal.timeout(this.timeoutMs),
      headers,
    });
    if (!res.ok) return null;
    return res.json();
  }

  /** Never throws. A failure leaves the last good reading as it was. */
  async refresh(): Promise<void> {
    const p = this.point();
    const key = WeatherService.key(p);
    if (key !== this.readFor) {
      // A new place starts empty: no forecast, air quality or alert from the old one carries over.
      this.reading = null;
      this.readAt = 0;
      this.aqi = null;
      this.aqiAt = 0;
      this.alerts = [];
      this.alertsAt = 0;
      this.readFor = key;
    }
    if (!p) return;
    await this.refreshForecast(p);
    await this.refreshAqi(p);
    await this.refreshAlerts(p);
  }

  /**
   * NWS alerts for the point (US only; elsewhere the read fails and there are none). The NWS asks for a
   * User-Agent that names the caller; the point is rounded to 4 decimals, as it requires (more redirects).
   */
  private async refreshAlerts(p: Place): Promise<void> {
    try {
      const url = new URL(`https://${NWS_HOST}/alerts/active`);
      url.searchParams.set("point", `${Number(p.lat.toFixed(4))},${Number(p.lon.toFixed(4))}`);
      const list = parseAlerts(await this.getJson(url, { Accept: "application/geo+json", "User-Agent": "Mantel family display" }), this.now());
      if (list === null) return;
      if (this.readFor !== WeatherService.key(p)) return; // Home moved while this was read.
      this.alerts = list;
      this.alertsAt = this.now();
    } catch {
      // Keep the last good list; it stops showing once it is too old.
    }
  }

  private async refreshAqi(p: Place): Promise<void> {
    try {
      const url = new URL(`https://${AQI_HOST}/v1/air-quality`);
      url.searchParams.set("latitude", String(p.lat));
      url.searchParams.set("longitude", String(p.lon));
      url.searchParams.set("current", "us_aqi");
      url.searchParams.set("timezone", "auto");
      const aqi = parseAqi(await this.getJson(url));
      if (aqi === null) return;
      if (this.readFor !== WeatherService.key(p)) return; // Home moved while this was read.
      this.aqi = aqi;
      this.aqiAt = this.now();
    } catch {
      // Keep the last good value; it stops showing once it is too old.
    }
  }

  private async refreshForecast(p: Place): Promise<void> {
    try {
      const url = new URL(`https://${HOST}/v1/forecast`);
      url.searchParams.set("latitude", String(p.lat));
      url.searchParams.set("longitude", String(p.lon));
      url.searchParams.set("current", "temperature_2m,weather_code,is_day,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_direction_10m");
      url.searchParams.set(
        "daily",
        "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,uv_index_max,wind_speed_10m_max,apparent_temperature_max,apparent_temperature_min",
      );
      url.searchParams.set("hourly", "temperature_2m,weather_code,is_day,precipitation_probability,relative_humidity_2m");
      url.searchParams.set("temperature_unit", "fahrenheit");
      url.searchParams.set("wind_speed_unit", "mph");
      url.searchParams.set("timezone", "auto");
      url.searchParams.set("forecast_days", String(FORECAST_DAYS));
      const parsed = parse(await this.getJson(url));
      if (!parsed) return;
      if (this.readFor !== WeatherService.key(p)) return; // Home moved while this was read.
      this.reading = parsed;
      this.readAt = this.now();
    } catch {
      // Offline, timed out or unreadable: keep what we have.
    }
  }

  /**
   * Reads now, then every `everyMs`; while there is no reading (the first read failed, or the last
   * one is too old) it tries again after `retryMs` instead. The timer does not keep the process alive.
   */
  start(everyMs: number, retryMs = 60_000): void {
    const tick = async (): Promise<void> => {
      await this.refresh();
      setTimeout(() => void tick(), this.current() ? everyMs : retryMs).unref();
    };
    void tick();
  }
}
