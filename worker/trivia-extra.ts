/**
 * Extra trivia questions from an optional R2 bucket (binding TRIVIA_EXTRA, wrangler.local.jsonc only). The household
 * may keep a larger question set privately, outside this repo; this file only reads it. Unbound, empty, too big or
 * malformed: the game uses the built-in bank alone, and nothing is shown about it.
 *
 * Layout in the bucket:
 * - `trivia/index.json`: {"v": 1, "credit": "a short credit line for the wall", "chunks": {"<cat>": <how many chunks>}}
 * - `trivia/<cat>-<n>.json`: an array of questions in the built-in bank's shape ({id, c, q, r, w}), n from 0.
 *
 * Chunk 0 of each category is read first (keep the best questions there); a later chunk, picked at random, is read
 * only when fewer than FRESH_WANTED of chunk 0's questions are still unasked. So a game reads the index and one or two
 * chunks per category (Everything uses two categories), and never parses the whole set. Every question
 * is checked as it is read; ones that fail are skipped. Extra ids must start with "x", so they can never be mistaken
 * for a built-in question's id in "asked lately". All of it is display text: every screen escapes it.
 */
import type { BankQuestion } from "./trivia-bank";

export const EXTRA_INDEX = "trivia/index.json";
/** Largest index and chunk the Worker will parse. */
export const MAX_INDEX_BYTES = 16_384;
export const MAX_CHUNK_BYTES = 600_000;
export const MAX_CHUNKS = 1000;
export const MAX_CREDIT = 100;
/** Unasked questions chunk 0 must still have before later chunks are left unread. */
export const FRESH_WANTED = 60;
const MAX_Q = 200;
const MAX_A = 60;
const ID = /^x[0-9a-z]{4,24}$/;
const CAT = /^[a-z]{2,20}$/;
// Control, bidi and zero-width characters: never in text the wall shows.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/;

/** What a bucket needs to offer: R2Bucket has it, and tests can fake it. */
export interface ExtraBucket {
  get(key: string): Promise<{ size: number; text(): Promise<string> } | null>;
}

export interface ExtraIndex {
  credit: string | null;
  chunks: Record<string, number>;
}

export interface Extra {
  questions: BankQuestion[];
  /** The credit line to show, or null when no extra questions were used. */
  credit: string | null;
}

const NONE: Extra = { questions: [], credit: null };

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 && t.length <= max && !HIDDEN.test(t) ? t : null;
}

async function readJson(bucket: ExtraBucket, key: string, max: number): Promise<unknown> {
  const obj = await bucket.get(key);
  if (!obj || obj.size > max) return undefined;
  const raw = await obj.text();
  if (raw.length > max) return undefined;
  return JSON.parse(raw);
}

export function readIndex(v: unknown): ExtraIndex | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (o.v !== 1 || !o.chunks || typeof o.chunks !== "object" || Array.isArray(o.chunks)) return null;
  const chunks: Record<string, number> = {};
  for (const [cat, n] of Object.entries(o.chunks as Record<string, unknown>)) {
    if (CAT.test(cat) && typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_CHUNKS) chunks[cat] = n;
  }
  if (Object.keys(chunks).length === 0) return null;
  return { credit: cleanText(o.credit, MAX_CREDIT), chunks };
}

/** One question as the bucket has it, or null when any part of it is wrong. */
export function readQuestion(v: unknown, cat: string): BankQuestion | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || !ID.test(o.id) || o.c !== cat) return null;
  const q = cleanText(o.q, MAX_Q);
  const r = cleanText(o.r, MAX_A);
  if (!q || !r || !Array.isArray(o.w) || o.w.length !== 3) return null;
  const w = o.w.map((x) => cleanText(x, MAX_A));
  if (w.some((x) => x === null)) return null;
  const all = [r, ...(w as string[])];
  if (new Set(all.map((a) => a.toLowerCase())).size !== 4) return null;
  return { id: o.id, c: cat, q, r, w: w as [string, string, string] };
}

function randomInt(n: number): number {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return (a[0] as number) % n;
}

/**
 * Extra questions for a new game in `cat` ("mix" for Everything). Never throws: any failure is no extra questions.
 * `pick(n)` chooses a chunk (0 to n-1); tests pass their own.
 */
export async function loadExtra(bucket: ExtraBucket | undefined, cat: string, seen: ReadonlySet<string>, pick: (n: number) => number = randomInt): Promise<Extra> {
  if (!bucket) return NONE;
  try {
    const index = readIndex(await readJson(bucket, EXTRA_INDEX, MAX_INDEX_BYTES));
    if (!index) return NONE;
    const cats = Object.keys(index.chunks).sort();
    const wanted: string[] = cat === "mix" ? [cats[pick(cats.length)] as string, cats[pick(cats.length)] as string] : index.chunks[cat] ? [cat] : [];
    const questions: BankQuestion[] = [];
    const ids = new Set<string>();
    const take = async (c: string, chunk: number): Promise<number> => {
      const rows = await readJson(bucket, `trivia/${c}-${chunk}.json`, MAX_CHUNK_BYTES);
      if (!Array.isArray(rows)) return 0;
      let fresh = 0;
      for (const row of rows) {
        const q = readQuestion(row, c);
        if (q && !ids.has(q.id)) {
          ids.add(q.id);
          questions.push(q);
          if (!seen.has(q.id)) fresh++;
        }
      }
      return fresh;
    };
    for (const c of new Set(wanted)) {
      const n = index.chunks[c] as number;
      const fresh = await take(c, 0);
      if (n > 1 && fresh < FRESH_WANTED) await take(c, 1 + pick(n - 1));
    }
    return questions.length > 0 ? { questions, credit: index.credit } : NONE;
  } catch {
    return NONE;
  }
}
