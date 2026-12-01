/**
 * Finding a town for Home (David, 2026-11-28): Open-Meteo's free geocoding search (the same service the weather
 * comes from; no key). Asked only from the wall's Home sheet, by the Pi.
 *
 * Rules kept here:
 * - One fixed host and path. What was typed goes in the query string: this API has no POST, and a town name is
 *   not family-private. Redirects are refused; a slow or broken answer is "unavailable".
 * - The reply is untrusted: only a label (name, region, country; one line, at most 120 characters) and the
 *   coordinates rounded to 2 decimals (about 1 km) are kept, at most 5, no repeats.
 */
import type { Home } from "./settings.js";

const URL_BASE = "https://geocoding-api.open-meteo.com/v1/search";
export const MAX_RESULTS = 5;
export const MIN_QUERY = 2;
export const MAX_QUERY = 60;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export type GeoResult = { ok: true; results: Home[] } | { ok: false; reason: "invalid_query" | "unavailable" };

const round2 = (n: number): number => Math.round(n * 100) / 100;
const part = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t && t.length <= 60 && !CONTROL.test(t) ? t : null;
};

/** The town's label and rounded point from one result, or null. */
export function toHome(raw: unknown): Home | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const name = part(o.name);
  const lat = o.latitude;
  const lon = o.longitude;
  if (!name || typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const label = [name, part(o.admin1), part(o.country)].filter((x, i, a): x is string => x !== null && a.indexOf(x) === i).join(", ");
  if (label.length > 120) return null;
  return { name: label, lat: round2(lat), lon: round2(lon) };
}

const GONE = new Set(["PPLH", "PPLQ", "PPLW", "PPLCH"]);
/** A populated place (a city, town, village or part of one) by its GeoNames feature code. */
export function isTown(raw: unknown): boolean {
  const code = typeof raw === "object" && raw !== null ? (raw as { feature_code?: unknown }).feature_code : undefined;
  return typeof code === "string" && code.startsWith("PPL") && !GONE.has(code);
}

export async function searchTowns(raw: unknown, fetchFn: typeof fetch = fetch, timeoutMs = 8000): Promise<GeoResult> {
  const q = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (q.length < MIN_QUERY || q.length > MAX_QUERY || CONTROL.test(q)) return { ok: false, reason: "invalid_query" };
  const url = new URL(URL_BASE);
  url.searchParams.set("name", q);
  url.searchParams.set("count", "10");
  url.searchParams.set("language", "en");
  url.searchParams.set("format", "json");
  try {
    const res = await fetchFn(url.toString(), { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } });
    if (!res.ok) return { ok: false, reason: "unavailable" };
    const body = (await res.json()) as { results?: unknown };
    if (body === null || typeof body !== "object") return { ok: false, reason: "unavailable" };
    // No match: Open-Meteo leaves "results" out.
    if (body.results === undefined) return { ok: true, results: [] };
    if (!Array.isArray(body.results)) return { ok: false, reason: "unavailable" };
    // Towns only (David, 2026-11-28: parks and a dam showed for "springfield"): GeoNames populated-place codes,
    // without the historical, abandoned and destroyed ones. When no result carries a town code, all are offered.
    const towns = body.results.filter(isTown);
    const out: Home[] = [];
    for (const r of towns.length ? towns : body.results) {
      const h = toHome(r);
      if (h && !out.some((o) => o.name === h.name)) out.push(h);
      if (out.length >= MAX_RESULTS) break;
    }
    return { ok: true, results: out };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
