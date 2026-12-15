/**
 * Jokes and quotes for the wall's corner card (David, 2026-12-14: "add this as well" for API Ninjas' dad jokes and
 * random quotes; "swap between the daily facts, with jokes and quotes"). The card takes turns: a history line, a
 * joke, a quote. No runtime bindings here, so plain tests can load it; the route is smiles.ts.
 *
 * Source: API Ninjas (api.api-ninjas.com), with the household's own key in the Worker secret API_NINJAS_KEY. The free
 * plan is 3,000 calls a month, personal use only; one joke or one quote per call (`limit` is premium). So each day is
 * pulled once: JOKE_CALLS + QUOTE_CALLS calls (8, about 240 a month), and only the newest day is kept in the family
 * room, so storage never grows. Quotes skip the categories a family wall does not want, and every joke and quote also
 * goes through the history card's keyword filter (familySafe).
 *
 * Fixed host, no redirects followed, answers capped in size. The key goes only in the request header to that host;
 * no answer, log line or error carries it. The text is untrusted display text: cleaned here, escaped on the wall.
 */
import { cleanText, familySafe, HIDDEN } from "./history-lines";

export interface Quote {
  q: string;
  /** The author, or "" when the answer had none. */
  a: string;
}
export interface SmileDay {
  /** "YYYY-MM-DD", the household's day the wall asked for. */
  date: string;
  jokes: string[];
  quotes: Quote[];
  /** When it was pulled. */
  at: number;
  /** The SMILE_VERSION it was pulled with; an older one is pulled again (and kept only as a stale fallback). */
  v: number;
}

/** Raise when the filter or the choice changes, so the kept day is pulled again. */
export const SMILE_VERSION = 1;
/**
 * No jokes are pulled (David, 2026-12-14: API Ninjas' free jokes were "not as good as i thought"; he chose a
 * hand-picked list, public/jokes/jokes.json, read on the wall). Quotes only: 4 calls a day.
 */
export const JOKE_CALLS = 0;
export const QUOTE_CALLS = 4;
/** After a failed pull, the soonest the next one. */
export const RETRY_MS = 15 * 60 * 1000;
export const MAX_AUTHOR = 60;
const MAX_BYTES = 100_000;
const TIMEOUT_MS = 8000;
export const HOST = "api.api-ninjas.com";
export const JOKES_URL = `https://${HOST}/v1/dadjokes`;
/** Categories a family wall leaves out (API Ninjas' own tags). */
export const SKIP_CATEGORIES = ["death", "faith", "love", "relationships", "fear"];
export const QUOTES_URL = `https://${HOST}/v2/randomquotes?exclude_categories=${SKIP_CATEGORIES.join(",")}`;

const DATE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** "YYYY-MM-DD" within a day and a half of `now` (any household time zone), or null. */
export function dateKey(v: unknown, now: number): string | null {
  if (typeof v !== "string" || !DATE.test(v)) return null;
  const t = Date.parse(`${v}T12:00:00Z`);
  if (!Number.isFinite(t) || Math.abs(t - now) > 36 * 60 * 60 * 1000) return null;
  return v;
}

/** A joke fit for the wall, or null. */
export function cleanJoke(v: unknown): string | null {
  const t = cleanText(v);
  return t && familySafe(t) ? t : null;
}

/** A quote fit for the wall, or null. The author is checked by the filter too. */
export function cleanQuote(q: unknown, a: unknown): Quote | null {
  const t = cleanText(q);
  if (!t || !familySafe(t)) return null;
  const who = typeof a === "string" ? a.replace(HIDDEN, " ").replace(/\s+/g, " ").trim() : "";
  if (who.length > MAX_AUTHOR || (who && !familySafe(who))) return null;
  return { q: t, a: who };
}

/** The first item of API Ninjas' answer (an array), or null. */
function first(body: unknown): Record<string, unknown> | null {
  if (!Array.isArray(body) || body.length === 0) return null;
  const x = body[0];
  return x && typeof x === "object" ? (x as Record<string, unknown>) : null;
}
export function readJoke(body: unknown): string | null {
  const x = first(body);
  return x ? cleanJoke(x.joke) : null;
}
export function readQuote(body: unknown): Quote | null {
  const x = first(body);
  return x ? cleanQuote(x.quote, x.author) : null;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Why a pull came back empty, for the log line: "denied" means the key was refused (wrong, or rotated). */
export type PullOutcome = "ok" | "denied" | "failed";

async function getJson(fetchFn: Fetch, url: string, key: string): Promise<{ status: number; body: unknown }> {
  const res = await fetchFn(url, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Accept: "application/json", "X-Api-Key": key },
  });
  if (res.status !== 200) return { status: res.status, body: null };
  const raw = await res.text();
  if (raw.length > MAX_BYTES) return { status: 0, body: null };
  return { status: 200, body: JSON.parse(raw) as unknown };
}

/**
 * One day's jokes and quotes: JOKE_CALLS calls for jokes and QUOTE_CALLS for quotes, one after the other, each kept
 * when it passes the filter and is not a repeat. A refused key stops at once (no more calls spent). Null day when
 * nothing passed.
 */
export async function pullSmiles(date: string, key: string, fetchFn: Fetch, now: number): Promise<{ day: SmileDay | null; outcome: PullOutcome }> {
  const jokes: string[] = [];
  const quotes: Quote[] = [];
  const plan: ("joke" | "quote")[] = [...Array<"joke">(JOKE_CALLS).fill("joke"), ...Array<"quote">(QUOTE_CALLS).fill("quote")];
  for (const kind of plan) {
    let r: { status: number; body: unknown };
    try {
      r = await getJson(fetchFn, kind === "joke" ? JOKES_URL : QUOTES_URL, key);
    } catch {
      continue;
    }
    if (r.status === 401 || r.status === 403) return { day: null, outcome: "denied" };
    if (kind === "joke") {
      const j = readJoke(r.body);
      if (j && !jokes.includes(j)) jokes.push(j);
    } else {
      const q = readQuote(r.body);
      if (q && !quotes.some((x) => x.q === q.q)) quotes.push(q);
    }
  }
  if (jokes.length === 0 && quotes.length === 0) return { day: null, outcome: "failed" };
  return { day: { date, jokes, quotes, at: now, v: SMILE_VERSION }, outcome: "ok" };
}

/** A kept day as read back from storage, rebuilt and filtered again; null when it is not one. */
export function readSmileDay(v: unknown): SmileDay | null {
  if (!v || typeof v !== "object") return null;
  const d = v as Record<string, unknown>;
  if (typeof d.date !== "string" || !DATE.test(d.date) || typeof d.at !== "number") return null;
  const jokes: string[] = [];
  if (Array.isArray(d.jokes)) for (const j of d.jokes.slice(0, JOKE_CALLS)) {
    const c = cleanJoke(j);
    if (c && !jokes.includes(c)) jokes.push(c);
  }
  const quotes: Quote[] = [];
  if (Array.isArray(d.quotes)) for (const x of d.quotes.slice(0, QUOTE_CALLS)) {
    const c = x && typeof x === "object" ? cleanQuote((x as Quote).q, (x as Quote).a) : null;
    if (c && !quotes.some((y) => y.q === c.q)) quotes.push(c);
  }
  return { date: d.date, jokes, quotes, at: d.at, v: typeof d.v === "number" ? d.v : 0 };
}
