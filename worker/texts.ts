/**
 * Texts to the wall (David, 2026-11-22 design, 2026-12-03 "let's finish building this out").
 *
 * - The Worker's `email` handler takes each email Cloudflare Email Routing hands it, runs every check in
 *   texts-mail.ts, and keeps the texted words in TextsBox. Anything that fails a check is dropped with no
 *   reply and no bounce. One log line per email: the outcome code only, never a number, name or word.
 * - GET /app/texts returns the recent notes to a signed-in person or the display's service token. The display's read
 *   marks each note as reached (wallAt), which is how a phone can say "The wall has it".
 * - Phones write notes too, on /app/notes (notes-page.ts), into the same box and under the same daily cap.
 * - TextsBox is its own Durable Object, apart from every credential store. It holds only names (from the
 *   list of people who may text), the words and a time. Ids are random and mean nothing outside this object.
 * - Who may text (David, 2026-12-04: edit it "in the phone app", live, no deploy): the list starts as TEXTS_SENDERS;
 *   once saved from /app/texts/people (texts-people.ts) the saved list is used and TEXTS_SENDERS is ignored.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { tellPhones } from "./push-box";
import { noteWords } from "./push-words";
import { MAX_RAW, MAX_SENDERS, normalizeNumber, parseSenders, readText, textsBase, validName, type DropReason, type TextsConfig } from "./texts-mail";

export interface Note {
  id: string;
  /** When the email reached the Worker, ms since the epoch. */
  at: number;
  /** The sender's name from TEXTS_SENDERS. */
  from: string;
  /** The texted words, plain text, at most MAX_TEXT characters. Untrusted: escape when drawn. */
  text: string;
  /** When the wall's own read first returned this note. Unset until then. Never sent to the wall. */
  wallAt?: number;
}

/** One person who may text the wall: their number ("+<digits>") and the name shown on their notes. */
export interface Sender {
  number: string;
  name: string;
}
/** The list in use, and whether it was saved here (true) or is still TEXTS_SENDERS (false). Null: TEXTS_SENDERS is malformed and nothing was saved. */
export interface SenderList {
  saved: boolean;
  senders: Sender[];
}

const NOTES_KEY = "notes";
const SENDERS_KEY = "senders";
const ARRIVALS_KEY = "arrivals";
/** Notes older than this are forgotten. The wall shows a note until it is dismissed or its day ends. */
export const KEEP_MS = 48 * 60 * 60 * 1000;
/** At most this many notes are kept; the oldest go first. */
export const KEEP_MAX = 20;
/** At most this many notes are taken in a rolling day, so a stuck forward or a runaway sender cannot flood the wall. */
export const DAY_CAP = 40;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The same words from the same person within this long are one note: a double tap, or a retry after no answer. */
export const SAME_MS = 2 * 60 * 1000;
/** The read returns notes from this long ago at most. */
export const SHOW_MS = 36 * 60 * 60 * 1000;

export function textsFor(env: Env): DurableObjectStub<TextsBox> | null {
  if (!env.TEXTS) return null;
  return env.TEXTS.get(env.TEXTS.idFromName("texts"));
}

export class TextsBox extends DurableObject<Env> {
  get #kv() {
    return this.ctx.storage.kv;
  }

  #notes(now: number): Note[] {
    const all = this.#kv.get<Note[]>(NOTES_KEY) ?? [];
    return all.filter((n) => now - n.at < KEEP_MS);
  }

  /** Keep one texted note. False when today's cap is reached (the note is dropped). */
  async add(input: { from: string; text: string }, now = Date.now()): Promise<boolean> {
    return this.#keep(input, now) !== null;
  }

  /** Keep one note written on a phone (notes-page.ts). "again": it is already here, and `id` is the one kept. */
  async send(input: { from: string; text: string }, now = Date.now()): Promise<{ outcome: "kept" | "again"; id: string } | { outcome: "day_cap" }> {
    const same = this.#notes(now).find((n) => n.from === input.from && n.text === input.text && now - n.at < SAME_MS);
    if (same) return { outcome: "again", id: same.id };
    const id = this.#keep(input, now);
    return id ? { outcome: "kept", id } : { outcome: "day_cap" };
  }

  #keep(input: { from: string; text: string }, now: number): string | null {
    // Counted apart from the notes, which are trimmed to KEEP_MAX: the cap must see every arrival.
    const arrivals = (this.#kv.get<number[]>(ARRIVALS_KEY) ?? []).filter((t) => now - t < DAY_MS);
    if (arrivals.length >= DAY_CAP) return null;
    arrivals.push(now);
    this.#kv.put(ARRIVALS_KEY, arrivals);
    const notes = this.#notes(now);
    const id = crypto.randomUUID();
    notes.push({ id, at: now, from: input.from, text: input.text });
    notes.sort((a, b) => b.at - a.at);
    this.#kv.put(NOTES_KEY, notes.slice(0, KEEP_MAX));
    return id;
  }

  /** Who may text: the saved list, else TEXTS_SENDERS (`fallback`). Null when neither gives a list. */
  async senders(fallback: string): Promise<SenderList | null> {
    const saved = this.#kv.get<Sender[]>(SENDERS_KEY);
    if (Array.isArray(saved)) return { saved: true, senders: saved };
    const parsed = parseSenders(fallback);
    if (!parsed) return null;
    return { saved: false, senders: [...parsed].map(([number, name]) => ({ number, name })) };
  }

  /**
   * Save the list of who may text, if the list in use is still `expected` (so two phones cannot overwrite each
   * other's change unseen). Every entry is checked again here. Returns the outcome code.
   */
  async saveSenders(next: Sender[], expected: Sender[], fallback: string): Promise<"saved" | "changed" | "bad_input"> {
    const now = await this.senders(fallback);
    if (JSON.stringify(now?.senders ?? null) !== JSON.stringify(expected)) return "changed";
    if (!Array.isArray(next) || next.length > MAX_SENDERS) return "bad_input";
    const seen = new Set<string>();
    for (const s of next) {
      if (!s || typeof s.number !== "string" || typeof s.name !== "string") return "bad_input";
      if (normalizeNumber(s.number) !== s.number || !validName(s.name) || seen.has(s.number)) return "bad_input";
      seen.add(s.number);
    }
    this.#kv.put(SENDERS_KEY, next.map((s) => ({ number: s.number, name: s.name })));
    return "saved";
  }

  /** Recent notes, newest first. */
  async list(now = Date.now()): Promise<Note[]> {
    return this.#notes(now).filter((n) => now - n.at < SHOW_MS && n.at <= now + 60_000);
  }

  /** The same list for the wall, marking each note the first time the wall gets it. Writes only when there is a new one. */
  async listForWall(now = Date.now()): Promise<Note[]> {
    const shown = await this.list(now);
    const fresh = new Set(shown.filter((n) => n.wallAt === undefined).map((n) => n.id));
    if (fresh.size) this.#kv.put(NOTES_KEY, this.#notes(now).map((n) => (fresh.has(n.id) ? { ...n, wallAt: now } : n)));
    return shown;
  }
}

const HEADERS: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

export async function handleTexts(request: Request, env: Env, pathname: string, reader: string | null, wall = false): Promise<Response> {
  if (pathname !== "/app/texts") return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  if (!reader) return new Response(JSON.stringify({ error: "not_allowed" }), { status: 403, headers: HEADERS });
  const box = textsFor(env);
  if (!box || !textsBase(env)) return new Response(JSON.stringify({ status: "not_configured", notes: [] }), { headers: HEADERS });
  try {
    const notes = await (wall ? box.listForWall() : box.list());
    return new Response(JSON.stringify({ status: "ok", notes: notes.map(({ id, at, from, text }) => ({ id, at, from, text })) }), { headers: HEADERS });
  } catch {
    return new Response(JSON.stringify({ status: "unavailable", notes: [] }), { status: 503, headers: HEADERS });
  }
}

export type EmailOutcome = "kept" | "day_cap" | "store_failed" | DropReason;

/** The shape of Cloudflare's ForwardableEmailMessage that this handler uses. */
export interface IncomingEmail {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
}

/** Take one email. Never replies, never rejects (a rejection would bounce to the forwarding Gmail). */
export async function handleTextEmail(message: IncomingEmail, env: Env): Promise<EmailOutcome> {
  const base = textsBase(env);
  const box = textsFor(env);
  const envelope = { to: message.to, from: message.from, rawSize: message.rawSize };
  // Envelope checks first, with no raw text and no list: nothing is read from an email that is not ours.
  const early = readText(base && box ? { ...base, senders: new Map() } : null, envelope, () => null);
  let outcome: EmailOutcome;
  if (!early.ok && early.reason !== "too_large") {
    outcome = early.reason;
  } else if (message.rawSize > MAX_RAW) {
    outcome = "too_large";
  } else {
    let config: TextsConfig | null = null;
    let listRead = true;
    try {
      const list = await box!.senders(env.TEXTS_SENDERS ?? "");
      if (list) config = { ...base!, senders: new Map(list.senders.map((s) => [s.number, s.name])) };
    } catch {
      listRead = false;
    }
    if (!listRead) {
      outcome = "store_failed";
    } else {
      const raw = await readCapped(message.raw, MAX_RAW);
      const verdict = readText(config, envelope, () => raw);
      if (!verdict.ok) {
        outcome = verdict.reason;
      } else {
        try {
          outcome = (await box!.add({ from: verdict.from, text: verdict.text })) ? "kept" : "day_cap";
        } catch {
          outcome = "store_failed";
        }
        if (outcome === "kept") {
          console.log(JSON.stringify({ texts: outcome, auth: verdict.auth }));
          await tellPhones(env, "note", noteWords(verdict), verdict.from);
        }
      }
    }
  }
  if (outcome !== "kept") console.log(JSON.stringify({ texts: outcome }));
  return outcome;
}

/** The stream as text, or null if it is longer than `max` bytes. */
async function readCapped(stream: ReadableStream<Uint8Array>, max: number): Promise<string | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  // Headers and the 7-bit body of a MIME message; encoded parts are decoded later from this text.
  return new TextDecoder("latin1").decode(all);
}
