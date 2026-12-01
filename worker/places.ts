/**
 * Address search for "Where" (David, 2026-11-28): Google Places Autocomplete (New), asked by the Worker only,
 * for the phone page and (through the Pi) the wall.
 *
 * Rules kept here:
 * - One fixed host and path. The key goes in a header, never a URL; redirects are refused.
 * - The key is a Wrangler secret (PLACES_API_KEY) and never leaves the Worker: no route, page, log line or
 *   error returns it, or says anything about it beyond "not set up".
 * - What was typed arrives in a POST body and leaves in a POST body. Nothing about it is logged.
 * - The reply is untrusted: only each suggestion's text is kept, one line, at most 200 characters, at most 5.
 * - A daily cap (PLACES_DAILY_LIMIT, default 250) is counted in the session object, by the household's own
 *   date. At the cap a search is refused before Google is asked. Google's own per-day quota for Autocomplete
 *   (set a little above this in the Cloud console) is the backstop; it answers 429, read as over_limit.
 * - Only Autocomplete is called (never Place Details), so the free monthly allowance is the only cost line.
 */
import type { Env } from "./env";
import { sessionFor } from "./session";

const PLACES_URL = "https://places.googleapis.com/v1/places:autocomplete";
export const MAX_SUGGESTIONS = 5;
export const MAX_TEXT = 200;
export const MIN_QUERY = 3;
export const MAX_QUERY = 100;
export const DEFAULT_DAILY_LIMIT = 250;
/** How far around home the search leans, in metres (a bias, not a fence). */
// 15 km (was 50 km until 2026-11-28: with 50 km, "costco" from Springfield gave San Francisco, Richmond and
// Sunnyvale, ranked by fame inside the circle, and not the store 8 km away).
export const BIAS_RADIUS_M = 15_000;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const BIAS = /^(-?\d{1,2}(?:\.\d{1,6})?),(-?\d{1,3}(?:\.\d{1,6})?)$/;

export type PlacesResult = { ok: true; suggestions: string[] } | { ok: false; code: "not_configured" | "invalid_query" | "over_limit" | "unavailable" };

/** What was typed, trimmed, if it can be searched: 3 to 100 characters, one line. */
export function placesQuery(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const q = raw.trim();
  return q.length >= MIN_QUERY && q.length <= MAX_QUERY && !CONTROL.test(q) ? q : null;
}

/**
 * The suggestions from Google's reply: text only, one line each, no repeats, at most 5, nearest to home first
 * when Google gave each one's distance (it does when the request names an origin); otherwise Google's order.
 */
export function parseSuggestions(body: unknown): string[] | null {
  if (typeof body !== "object" || body === null) return null;
  const list = (body as { suggestions?: unknown }).suggestions;
  if (list === undefined) return [];
  if (!Array.isArray(list)) return null;
  const found: { text: string; far: number; at: number }[] = [];
  for (const s of list) {
    const p = typeof s === "object" && s !== null ? (s as { placePrediction?: unknown }).placePrediction : null;
    const t = typeof p === "object" && p !== null ? (p as { text?: unknown }).text : null;
    const text = typeof t === "object" && t !== null ? (t as { text?: unknown }).text : null;
    if (typeof text !== "string") continue;
    const clean = text.trim();
    if (!clean || clean.length > MAX_TEXT || CONTROL.test(clean) || found.some((f) => f.text === clean)) continue;
    const d = (p as { distanceMeters?: unknown }).distanceMeters;
    found.push({ text: clean, far: typeof d === "number" && Number.isFinite(d) && d >= 0 ? d : Number.POSITIVE_INFINITY, at: found.length });
    if (found.length >= 20) break;
  }
  return found.sort((a, b) => a.far - b.far || a.at - b.at).slice(0, MAX_SUGGESTIONS).map((f) => f.text);
}

function dailyLimit(env: Env): number {
  const n = Number(env.PLACES_DAILY_LIMIT);
  return Number.isInteger(n) && n >= 0 && n <= 5000 ? n : DEFAULT_DAILY_LIMIT;
}

function today(timezone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/** A point with at most 2 decimals inside the globe, or null. */
export function nearPoint(raw: unknown): { lat: number; lon: number } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { lat, lon } = raw as { lat?: unknown; lon?: unknown };
  const ok = (n: unknown, max: number) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= max && Math.round(n * 100) / 100 === n;
  return ok(lat, 90) && ok(lon, 180) ? { lat: lat as number, lon: lon as number } : null;
}

/**
 * Searches Google for what was typed. `near` is the wall's Home (to 2 decimals); it is remembered in the
 * session object, and a search without one (the phone page) uses the remembered point, else PLACES_BIAS.
 * Never throws; never says why beyond the four codes.
 */
export async function searchPlaces(env: Env, raw: unknown, fetchFn: typeof fetch = fetch, near: unknown = null): Promise<PlacesResult> {
  const key = env.PLACES_API_KEY;
  if (typeof key !== "string" || key.trim() === "") return { ok: false, code: "not_configured" };
  const q = placesQuery(raw);
  if (q === null) return { ok: false, code: "invalid_query" };
  const session = sessionFor(env);
  if (!session) return { ok: false, code: "not_configured" };
  try {
    if (!(await session.spendPlacesSearch(today(env.SKYLIGHT_TIMEZONE), dailyLimit(env)))) return { ok: false, code: "over_limit" };
  } catch {
    return { ok: false, code: "unavailable" };
  }
  const body: Record<string, unknown> = { input: q, languageCode: "en" };
  let centre: { lat: number; lon: number } | null = null;
  try {
    centre = await session.placesNear(nearPoint(near));
  } catch {
    centre = nearPoint(near);
  }
  if (!centre) {
    const bias = BIAS.exec((env.PLACES_BIAS ?? "").replace(/\s+/g, ""));
    if (bias) centre = { lat: Number(bias[1]), lon: Number(bias[2]) };
  }
  if (centre) {
    body.locationBias = { circle: { center: { latitude: centre.lat, longitude: centre.lon }, radius: BIAS_RADIUS_M } };
    // The origin makes Google return each suggestion's distance, so the nearest can be put first.
    body.origin = { latitude: centre.lat, longitude: centre.lon };
  }
  try {
    const res = await fetchFn(PLACES_URL, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key.trim(), "X-Goog-FieldMask": "suggestions.placePrediction.text.text,suggestions.placePrediction.distanceMeters" },
      body: JSON.stringify(body),
    });
    if (!res.ok) return { ok: false, code: res.status === 429 ? "over_limit" : "unavailable" };
    const suggestions = parseSuggestions(await res.json());
    return suggestions === null ? { ok: false, code: "unavailable" } : { ok: true, suggestions };
  } catch {
    return { ok: false, code: "unavailable" };
  }
}

/** Whether address search is set up, without saying anything about the key. */
export function placesReady(env: Env): boolean {
  return typeof env.PLACES_API_KEY === "string" && env.PLACES_API_KEY.trim() !== "" && sessionFor(env) !== null;
}
