/**
 * After a deploy: is the wall's own server up, reading the week and offering calendars?
 *
 *   node /opt/mantel/dist/smoke.js        (on the Pi; `npm run deploy:pi` runs it last)
 *
 * Rules kept here:
 * - Read-only. Only GET, only to the Pi's own server on this machine, only the paths in READS.
 *   It never writes to Skylight, Google, the Worker or the Pi's settings.
 * - No more Skylight traffic than a person at the wall makes. Version, settings and week are served
 *   from the Pi's memory (no Skylight call). The calendar list is one read through the Worker, the
 *   same read a person makes by opening Add. Nothing is retried against Skylight.
 * - Nothing that reaches Skylight runs during the Sleep hours, when the wall itself reads nothing.
 * - It prints counts and states only: no calendar names, keys, titles or people.
 * - "Not checked" is its own result, never shown as a pass.
 */
import { readsPaused, type Settings } from "./settings.js";

export const READS = ["/api/version", "/api/settings", "/api/week", "/api/calendars"] as const;
type Read = (typeof READS)[number];

export type Outcome = "ok" | "fail" | "not_checked";
export interface Check {
  name: "version" | "week" | "calendars";
  outcome: Outcome;
  detail: string;
}

export interface SmokeOptions {
  /** Base address of the Pi's own server, e.g. http://127.0.0.1:8787. */
  base: string;
  fetchFn?: typeof fetch;
  now?: () => Date;
  /** How long to wait for the first week read after a restart. Polls the Pi's memory, not Skylight. */
  weekWaitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const FRESH_MS = 10 * 60_000;

async function get(o: SmokeOptions, path: Read): Promise<{ status: number; body: unknown } | null> {
  const f = o.fetchFn ?? fetch;
  try {
    const res = await f(new URL(path, o.base), { method: "GET", headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(20_000) });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } catch {
    return null;
  }
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function sleepOf(body: unknown): Settings["sleep"] | null {
  const s = obj(obj(obj(body)?.settings)?.sleep);
  if (!s || typeof s.enabled !== "boolean" || typeof s.from !== "number" || typeof s.to !== "number") return null;
  return { enabled: s.enabled, from: s.from, to: s.to };
}

export async function smoke(o: SmokeOptions): Promise<Check[]> {
  const now = o.now ?? (() => new Date());
  const wait = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const checks: Check[] = [];

  const v = await get(o, "/api/version");
  const build = obj(v?.body)?.build;
  if (!v) checks.push({ name: "version", outcome: "fail", detail: "the wall's server does not answer" });
  else if (v.status === 200 && typeof build === "string" && /^[0-9a-f]{12}$/.test(build)) checks.push({ name: "version", outcome: "ok", detail: `build ${build}` });
  else checks.push({ name: "version", outcome: "fail", detail: `unexpected reply (${v.status})` });
  if (!v) return [...checks, { name: "week", outcome: "not_checked", detail: "server down" }, { name: "calendars", outcome: "not_checked", detail: "server down" }];

  const s = await get(o, "/api/settings");
  const sleep = s && s.status === 200 ? sleepOf(s.body) : null;
  if (!sleep) {
    return [...checks, { name: "week", outcome: "fail", detail: "settings unreadable" }, { name: "calendars", outcome: "not_checked", detail: "settings unreadable, so not asked" }];
  }
  if (readsPaused(sleep, now())) {
    return [
      ...checks,
      { name: "week", outcome: "not_checked", detail: "Sleep hours: the wall reads nothing from Skylight now" },
      { name: "calendars", outcome: "not_checked", detail: "Sleep hours: not asked" },
    ];
  }

  const deadline = now().getTime() + (o.weekWaitMs ?? 45_000);
  let week: Check;
  for (;;) {
    const w = await get(o, "/api/week");
    const b = obj(w?.body);
    const state = typeof b?.state === "string" ? b.state : "no reply";
    const at = typeof b?.fetchedAt === "string" ? Date.parse(b.fetchedAt) : Number.NaN;
    if (w?.status === 200 && state === "ok" && obj(b?.data) && Number.isFinite(at)) {
      week = now().getTime() - at <= FRESH_MS ? { name: "week", outcome: "ok", detail: `read ${Math.max(0, Math.round((now().getTime() - at) / 1000))} s ago` } : { name: "week", outcome: "fail", detail: "the last read is over 10 minutes old" };
      break;
    }
    if (state !== "starting" && state !== "no reply") {
      week = { name: "week", outcome: "fail", detail: `state ${state}` };
      break;
    }
    if (now().getTime() >= deadline) {
      week = { name: "week", outcome: "fail", detail: `no week yet (${state})` };
      break;
    }
    await wait(o.pollMs ?? 3_000);
  }
  checks.push(week);

  const c = await get(o, "/api/calendars");
  const cb = obj(c?.body);
  if (!c) checks.push({ name: "calendars", outcome: "fail", detail: "no reply" });
  else if (cb?.ok === true && cb.picker === false) checks.push({ name: "calendars", outcome: "not_checked", detail: "this backend has no picker" });
  else if (c.status === 200 && cb?.ok === true && Array.isArray(cb.choices)) {
    const n = cb.choices.length;
    const keys = cb.choices.map((x) => obj(x)?.key);
    const lit = typeof cb.defaultKey === "string" && keys.includes(cb.defaultKey);
    if (n === 0) checks.push({ name: "calendars", outcome: "fail", detail: "no calendars offered" });
    else if (!lit) checks.push({ name: "calendars", outcome: "fail", detail: `${n} offered, but no default is set (${typeof cb.defaultState === "string" ? cb.defaultState : "unknown"}): set one on the setup page` });
    else checks.push({ name: "calendars", outcome: "ok", detail: `${n} offered, a default is set` });
  } else checks.push({ name: "calendars", outcome: "fail", detail: `${typeof cb?.reason === "string" ? cb.reason : "unexpected reply"} (${c.status})` });

  return checks;
}

export function report(checks: Check[]): { lines: string[]; failed: boolean } {
  const word: Record<Outcome, string> = { ok: "ok", fail: "FAIL", not_checked: "not checked" };
  const lines = checks.map((c) => `smoke: ${c.name} ${word[c.outcome]} - ${c.detail}`);
  const failed = checks.some((c) => c.outcome === "fail");
  lines.push(failed ? "smoke: FAILED" : "smoke: passed (nothing was written)");
  return { lines, failed };
}

async function main(): Promise<void> {
  const port = Number(process.env.SCREENSAVER_PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("smoke: SCREENSAVER_PORT is not a port");
    process.exit(64);
  }
  const { lines, failed } = report(await smoke({ base: `http://127.0.0.1:${port}` }));
  for (const l of lines) console.log(l);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && /smoke\.js$/.test(process.argv[1])) void main();
