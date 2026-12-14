/**
 * Today in history, pulled live: the sources and the family filter (no runtime bindings, so plain tests can load it).
 * The route is history.ts.
 *
 * Today in history, pulled live (David, 2026-12-14: "use a DB of pulled and the API to pull if the API is available";
 * "if the API is not available, then we can always not display anything").
 *
 * GET /app/history?day=MM-DD answers the day's lines for the wall's screensaver card. The Worker keeps every day it has
 * pulled in the family room (`history:MM-DD`, family-room.ts), so a day is pulled at most once every KEEP_MS, and an
 * outage still has last pull of that date to show. Sources, in order, each tried only when the one before fails:
 * 1. Wikipedia's own "On this day" feed at en.wikipedia.org (the wikifeeds service; CC BY-SA 4.0).
 * 2. The same feed through Wikimedia's API gateway at api.wikimedia.org (being retired in 2026; a second door only).
 * 3. ZenQuotes' OnThisDay (today.zenquotes.io), which serves Wikipedia's text; its free tier asks for a credit line.
 * Nothing answered and nothing kept: an empty list, and the wall falls back to its bundled, hand-read snapshot.
 *
 * The feeds are not filtered for a family wall, so every line passes familySafe() first. That is a keyword filter: it
 * errs on the side of dropping a line, but it cannot read the way the hand-checked snapshot was read.
 *
 * Fixed hosts, no redirects followed, no credential sent, answers capped in size. The text is untrusted display text:
 * hidden and direction characters are dropped and lengths capped here, and the wall escapes it.
 */

export interface HistLine {
  /** The year; negative for BC. */
  y: number;
  t: string;
}
export type HistSource = "wikipedia" | "zenquotes";
export interface HistDay {
  lines: HistLine[];
  source: HistSource;
  /** When it was pulled. */
  at: number;
  /** The FILTER_VERSION it was pulled with. A day pulled with an older one is pulled again (and shown only as a stale fallback). */
  v?: number;
}

/** Raise when the filter or the choice of lines changes, so kept days are pulled again under the new rules. */
export const FILTER_VERSION = 2;

/** A kept day is pulled again after this long. */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** After a failed pull, the soonest the next one for the same day. */
export const RETRY_MS = 15 * 60 * 1000;
/** The most lines kept for one day: two hours of the card's ten-minute turns before it repeats. */
export const MAX_LINES = 12;
/** Fewer selected lines than this after the filter, and the full events list tops the day up. */
export const MIN_SELECTED = 3;
/** A longer line would not fit the card. */
export const MAX_TEXT = 200;
/** The biggest answer read from a source. Wikipedia's whole-day feed is about 1 MB. */
export const MAX_BYTES = 4_000_000;
const TIMEOUT_MS = 8000;
// Wikimedia's policy asks for a User-Agent that names the client and a way to reach it.
export const USER_AGENT = "Mantel/1.0 (family wall display; https://github.com/dwooods/mantel)";

export const CREDITS: Record<HistSource, string> = {
  wikipedia: "Wikipedia, CC BY-SA 4.0",
  zenquotes: "Wikipedia via ZenQuotes.io, CC BY-SA 4.0",
};

const DAY = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** "MM-DD", or null for anything else. */
export function dayKey(v: unknown): string | null {
  return typeof v === "string" && DAY.test(v) ? v : null;
}

/*
 * The family filter, the snapshot's rules kept as words (design 2026-12-12): no wars, violence, disasters, deaths,
 * crime, religion or party politics. Matched on word starts, case-insensitive. A false drop costs nothing: the day has
 * dozens of lines.
 */
// Whole words (with an optional plural or tense ending) and word starts. Short stems are whole words, so "explorer",
// "Goddard", "Christmas" and "Hangzhou" stay.
const WORDS = [
  // war and violence
  "war", "wars", "warfare", "warship", "battle", "army", "armies", "troops", "soldier", "military", "navy", "naval", "invade", "invaded", "invasion",
  "siege", "besieged", "conquer", "conquered", "conquest", "bomb", "bombs", "bombed", "bombing", "missile", "weapon", "weapons", "gun", "guns", "gunman",
  "shoot", "shooting", "shot", "attack", "attacks", "attacked", "raid", "ambush", "massacre", "kill", "kills", "killed", "killing", "murder", "murdered",
  "slay", "slain", "assassin", "assassinated", "assassination", "execute", "executed", "execution", "behead", "beheaded", "hang", "hanged", "lynch",
  "lynched", "lynching", "genocide", "holocaust", "nazi", "nazis", "terror", "terrorist", "terrorism", "hostage", "hostages", "hijack", "hijacked",
  "kidnap", "kidnapped", "torture", "tortured", "violence", "violent", "riot", "riots", "revolt", "rebel", "rebels", "rebellion", "uprising",
  "insurgent", "insurgency", "coup", "guerrilla", "militia", "fighting", "combat", "surrender", "surrendered", "armistice", "allied", "axis",
  "blitz", "casualties", "wounded", "injured", "injuries", "blood", "bloody", "stab", "stabbed",
  // death and disaster
  "death", "deaths", "dead", "die", "dies", "died", "dying", "fatal", "fatalities", "funeral", "buried", "burial", "corpse", "suicide", "drown", "drowned",
  "earthquake", "tsunami", "hurricane", "typhoon", "cyclone", "tornado", "flood", "floods", "flooding", "famine", "epidemic", "pandemic", "plague",
  "disaster", "crash", "crashed", "crashes", "collapse", "collapsed", "explosion", "explosions", "explode", "exploded", "fire", "fires", "blaze",
  "sank", "sink", "sinks", "sunk", "shipwreck", "derail", "derailed", "accident", "victim", "victims", "tragedy", "eruption",
  // crime
  "crime", "crimes", "criminal", "arrest", "arrested", "prison", "prisoner", "prisoners", "jail", "jailed", "convict", "convicted", "sentenced",
  "trial", "indicted", "rape", "raped", "abuse", "assault", "robbery", "robbed", "theft", "stole", "stolen", "smuggling", "drug", "drugs", "cartel",
  "mafia", "gang", "fraud", "scandal", "impeach", "impeached", "impeachment", "slave", "slaves", "slavery", "enslaved",
  // religion and party politics
  "pope", "papal", "church", "bishop", "archbishop", "cardinal", "saint", "religion", "religious", "christ", "christian", "christians", "christianity",
  "catholic", "protestant", "muslim", "muslims", "islam", "islamic", "jewish", "jews", "judaism", "hindu", "buddhist", "heresy", "heretic", "crusade",
  "jihad", "mosque", "temple", "synagogue", "god", "gods", "jesus", "prophet", "election", "elections", "elected", "vote", "votes", "voted", "voting", "referendum",
  "party", "communist", "communism", "fascist", "fascism", "socialist", "dictator", "regime", "junta", "apartheid", "segregation", "protest",
  "protests", "protesters", "sanctions", "annexed", "annexation", "conflict", "conflicts", "law", "laws", "ratify", "ratified", "ratifies",
  "ratification", "legislation", "legislature", "parliament", "knesset", "congress", "senate", "government", "minister", "president", "treaty", "sovereignty",
  "territory", "territories", "border", "dispute", "ceasefire", "occupied",
  // adult
  "sex", "sexual", "sexuality", "homosexual", "homosexuality", "abortion", "psychiatric", "insurrection", "anarchist", "anarchists", "anarchy",
  "chernobyl", "fukushima", "radiation", "fighter", "bomber", "warplane", "jet fighter", "capital punishment", "death penalty", "electric chair", "porn", "nude", "naked", "alcohol", "prostitute", "prostitution",
];
// Word starts: anything that begins with one of these.
const STARTS = ["catastroph", "genocid", "massacr", "murderer", "terroris", "wehrmacht", "luftwaffe", "u-boat", "nuclear weap", "occupation", "militar", "concentration camp"];
const BLOCK = new RegExp(`\\b(?:(?:${WORDS.join("|")})\\b|(?:${STARTS.join("|")}))`, "i");

const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

/** Whether a line may go on the family wall. */
export function familySafe(text: string): boolean {
  return !BLOCK.test(text);
}

/** One line cleaned for the wall: hidden characters dropped, notes such as "(pictured)" or "(poster pictured)" removed, spaces collapsed. Null when empty or too long. */
export function cleanText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v
    .replace(HIDDEN, " ")
    .replace(/\s*\([^)]*\b(?:pictured|shown|illustrated|depicted)\b[^)]*\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length < 10 || s.length > MAX_TEXT) return null;
  return s;
}

function keep(out: HistLine[], seen: Set<string>, y: unknown, t: unknown): void {
  if (out.length >= MAX_LINES) return;
  if (typeof y !== "number" || !Number.isInteger(y) || y === 0 || y < -5000 || y > 3000) return;
  const text = cleanText(t);
  if (!text || !familySafe(text)) return;
  // One line per year: Wikipedia's "selected" and full lists often tell the same event twice in other words.
  const k = `year:${y}`;
  if (seen.has(k)) return;
  seen.add(k);
  out.push({ y, t: text });
}

/**
 * Lines from Wikipedia's whole-day feed (`/feed/onthisday/all/MM/DD`): its editors' "selected" anniversaries, topped
 * up from the full events list only when fewer than MIN_SELECTED are left after the filter.
 */
export function fromWikipedia(body: unknown): HistLine[] {
  const out: HistLine[] = [];
  const seen = new Set<string>();
  if (!body || typeof body !== "object") return out;
  const b = body as Record<string, unknown>;
  const take = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (item && typeof item === "object") keep(out, seen, (item as Record<string, unknown>).year, (item as Record<string, unknown>).text);
    }
  };
  // Wikipedia's editors pick the "selected" lines for the Main Page; the full list is everything, and far more of it
  // slips past a keyword filter (2026-12-14). The full list is read only when too few selected lines are left.
  take(b.selected);
  if (out.length < MIN_SELECTED) take(b.events);
  return out;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—" };
/** Decodes the few HTML entities ZenQuotes leaves in its plain text. Never produces markup: the wall escapes it all again. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Lines from ZenQuotes' OnThisDay: `data.Events[].text`, each "1911 – Roald Amundsen ..." (or "44 BC – ..."). */
export function fromZenQuotes(body: unknown): HistLine[] {
  const out: HistLine[] = [];
  const seen = new Set<string>();
  const data = body && typeof body === "object" ? (body as Record<string, unknown>).data : null;
  const events = data && typeof data === "object" ? (data as Record<string, unknown>).Events : null;
  if (!Array.isArray(events)) return out;
  for (const item of events) {
    const raw = item && typeof item === "object" ? (item as Record<string, unknown>).text : null;
    if (typeof raw !== "string") continue;
    const m = /^\s*(\d{1,4})(\s*BC)?\s*[–—-]\s*(.+)$/.exec(decodeEntities(raw));
    if (!m) continue;
    const y = Number(m[1]) * (m[2] ? -1 : 1);
    keep(out, seen, y, m[3]);
  }
  return out;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

async function getJson(fetchFn: Fetch, url: string): Promise<unknown> {
  const res = await fetchFn(url, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
  });
  if (res.status !== 200) throw new Error(`status ${res.status}`);
  const raw = await res.text();
  if (raw.length > MAX_BYTES) throw new Error("too large");
  return JSON.parse(raw) as unknown;
}

/** The sources, in order. Each is a URL for the day and a reader for its answer. */
export function sources(day: string): { source: HistSource; url: string; read: (b: unknown) => HistLine[] }[] {
  const [mm, dd] = day.split("-");
  return [
    { source: "wikipedia", url: `https://en.wikipedia.org/api/rest_v1/feed/onthisday/all/${mm}/${dd}`, read: fromWikipedia },
    { source: "wikipedia", url: `https://api.wikimedia.org/feed/v1/wikipedia/en/onthisday/all/${mm}/${dd}`, read: fromWikipedia },
    { source: "zenquotes", url: `https://today.zenquotes.io/api/${Number(mm)}/${Number(dd)}`, read: fromZenQuotes },
  ];
}

/** Pulls one day from the first source that answers with at least one line, or null when none does. */
export async function pullDay(day: string, fetchFn: Fetch, now: number): Promise<HistDay | null> {
  for (const s of sources(day)) {
    try {
      const lines = s.read(await getJson(fetchFn, s.url));
      if (lines.length > 0) return { lines, source: s.source, at: now, v: FILTER_VERSION };
    } catch {
      // The next source.
    }
  }
  return null;
}

/** A kept day as read back from storage, rebuilt field by field and filtered again; null when it is not one. */
export function readDay(v: unknown): HistDay | null {
  if (!v || typeof v !== "object") return null;
  const d = v as Record<string, unknown>;
  if (d.source !== "wikipedia" && d.source !== "zenquotes") return null;
  if (typeof d.at !== "number" || !Array.isArray(d.lines)) return null;
  // Kept lines go through today's filter again, so a filter fix reaches days pulled before it.
  const lines: HistLine[] = [];
  const seen = new Set<string>();
  for (const l of d.lines) if (l && typeof l === "object") keep(lines, seen, (l as HistLine).y, (l as HistLine).t);
  return { lines, source: d.source, at: d.at, ...(typeof d.v === "number" ? { v: d.v } : {}) };
}

