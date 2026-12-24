/**
 * The wall's own health report (src/wall-health.ts on the Pi), for Manage's Wall and Photos tiles (David, 2026-12-09:
 * in the Pi's Wi-Fi slowdowns every tile stayed green). The wall sends, once a minute, how its calls to this Worker went
 * in the last five minutes, measured on the Pi to the last byte, and what the photo job saw on its last run.
 *
 * - POST /app/wall-health, from the display's service token only. Counts and milliseconds only; anything else is
 *   refused. Stored in the session Durable Object with the Worker's own time of arrival.
 * - No report for 3 minutes means the wall is off or can't get through: red. Reports that show failed or slow calls
 *   are amber, or red when most calls failed. A wall that has never reported (older Pi software) keeps the old check.
 * - The NAS part of Photos only exists when the wall has a NAS set: a home with no NAS never goes red for it.
 */
import type { Level } from "./page-shell";

export const REPORT_QUIET_MS = 3 * 60_000;
/** A call slower than this, start to last byte, is slow. Normal reads take well under a second. */
export const SLOW_MS = 5000;
/** The photo job runs hourly; a NAS not read for this long is a problem, not a blip. */
export const NAS_QUIET_MS = 3 * 3_600_000;
/** Two missed hourly runs. */
export const JOB_QUIET_MS = 2.5 * 3_600_000;
export const MAX_BODY = 4096;
const MAX_MS = 30 * 86_400_000;

export type FailKind = "timeout" | "connect" | "http" | "cut_off";
type Nas = "none" | "ok" | "unreachable" | "empty";

export interface StoredHealth {
  /** When the Worker received it. */
  at: number;
  reads: { calls: number; failed: number; slowestMs: number | null; okAgoMs: number | null; failAgoMs: number | null; lastFail: FailKind | null };
  photos: { agoMs: number; nas: Nas; nasOkAgoMs: number | null; failed: number } | null;
}

const FAILS = new Set<FailKind>(["timeout", "connect", "http", "cut_off"]);
const NASES = new Set<Nas>(["none", "ok", "unreachable", "empty"]);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100_000 ? v : undefined);
const ms = (v: unknown): number | null | undefined => (v === null ? null : typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_MS ? Math.round(v) : undefined);

/** The report as the wall sent it, checked field by field; null if any field is wrong or extra. */
export function parseReport(raw: unknown, now: number): StoredHealth | null {
  if (!isObj(raw) || raw.v !== 1 || Object.keys(raw).some((k) => !["v", "reads", "photos"].includes(k))) return null;
  const r = raw.reads;
  if (!isObj(r) || Object.keys(r).some((k) => !["calls", "failed", "slowestMs", "okAgoMs", "failAgoMs", "lastFail"].includes(k))) return null;
  const calls = count(r.calls);
  const failed = count(r.failed);
  const slowestMs = ms(r.slowestMs);
  const okAgoMs = ms(r.okAgoMs);
  const failAgoMs = ms(r.failAgoMs);
  const lastFail = r.lastFail === null ? null : FAILS.has(r.lastFail as FailKind) ? (r.lastFail as FailKind) : undefined;
  if (calls === undefined || failed === undefined || failed > calls || slowestMs === undefined || okAgoMs === undefined || failAgoMs === undefined || lastFail === undefined) return null;
  let photos: StoredHealth["photos"] = null;
  if (raw.photos !== null && raw.photos !== undefined) {
    const p = raw.photos;
    if (!isObj(p) || Object.keys(p).some((k) => !["agoMs", "nas", "nasOkAgoMs", "failed"].includes(k))) return null;
    const agoMs = ms(p.agoMs);
    const nasOkAgoMs = ms(p.nasOkAgoMs);
    const pf = count(p.failed);
    if (agoMs === undefined || agoMs === null || nasOkAgoMs === undefined || pf === undefined || !NASES.has(p.nas as Nas)) return null;
    photos = { agoMs, nas: p.nas as Nas, nasOkAgoMs, failed: pf };
  }
  return { at: now, reads: { calls, failed, slowestMs, okAgoMs, failAgoMs, lastFail }, photos };
}

/** "0.4 s", "12 s". */
export function seconds(v: number): string {
  return v < 10_000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v / 1000)} s`;
}

function agoWords(v: number): string {
  if (v < 60_000) return "just now";
  if (v < 3_600_000) return `${Math.floor(v / 60_000)} min ago`;
  if (v < 2 * 86_400_000) return `${Math.floor(v / 3_600_000)} h ago`;
  return `${Math.floor(v / 86_400_000)} days ago`;
}

const FAIL_WORDS: Record<FailKind, string> = {
  timeout: "timed out",
  connect: "couldn't connect",
  http: "Mantel answered with an error",
  cut_off: "the answer was cut off",
};

/** The wall's tile from its own report. */
export function wallFromReport(h: StoredHealth, now: number): { level: Level; words: string } {
  const quiet = now - h.at;
  if (quiet > REPORT_QUIET_MS) return { level: "bad", words: `Last reported ${agoWords(quiet)}. Check that it is on and online.` };
  const { calls, failed, slowestMs, lastFail } = h.reads;
  const why = lastFail ? ` (last: ${FAIL_WORDS[lastFail]})` : "";
  if (failed > 0 && failed * 2 >= calls) return { level: "bad", words: `${failed} of ${calls} calls to Cloudflare failed in the last 5 minutes${why}.` };
  if (failed > 0) return { level: "warn", words: `${failed} of ${calls} calls to Cloudflare failed in the last 5 minutes${why}.` };
  if (slowestMs !== null && slowestMs > SLOW_MS) return { level: "warn", words: `Slow: a call to Cloudflare took ${seconds(slowestMs)} in the last 5 minutes.` };
  return { level: "ok", words: `Reported ${agoWords(quiet)}. Slowest call in the last 5 minutes: ${slowestMs === null ? "none made" : seconds(slowestMs)}.` };
}

/** The NAS part of the Photos tile, or null when there is nothing to say (no NAS set, or no report yet). */
export function nasFromReport(h: StoredHealth | null, now: number): { level: Level; words: string } | null {
  const p = h?.photos;
  if (!h || !p || p.nas === "none") return null;
  const since = now - h.at;
  const ran = p.agoMs + since;
  const read = p.nasOkAgoMs === null ? null : p.nasOkAgoMs + since;
  if (p.nas === "empty") return { level: "bad", words: "The NAS photo folder listed no photos on the last run. Check that the share is mounted." };
  if (read === null) return { level: "bad", words: "The NAS hasn't been reached yet." };
  if (read > NAS_QUIET_MS) return { level: "bad", words: `The NAS was last reached ${agoWords(read)}.` };
  if (ran > JOB_QUIET_MS) return { level: "warn", words: `The photo job last ran ${agoWords(ran)}.` };
  if (p.nas === "unreachable") return { level: "warn", words: `The NAS wasn't reached on the last run, ${agoWords(ran)}.` };
  if (p.failed > 0) return { level: "warn", words: `${p.failed} photo${p.failed === 1 ? "" : "s"} failed on the last run.` };
  return { level: "ok", words: `NAS read ${agoWords(read)}.` };
}

const RANK: Record<Level, number> = { off: 0, ok: 1, warn: 2, bad: 3 };
export function worst(a: Level, b: Level): Level {
  return RANK[a] >= RANK[b] ? a : b;
}
