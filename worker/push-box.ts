/**
 * Phone notifications (David, 2026-12-22: "notifications for 30 minutes before an event is happening, get a note, poll
 * vote is made"). One Durable Object, apart from the family room and every Skylight or home credential. It holds:
 * - Mantel's push key pair, made here the first time a phone asks and never returned: only the public half leaves.
 * - the phones that turned notifications on: push address and keys, which kinds, whose sign-in, what device, since when.
 *   The address is a secret (web-push.ts): no method returns it, and no log line has it.
 * - the reminders sent, so each event reminds once, and the events last read, for when Skylight can't be read.
 *
 * Reminders run on this object's alarm, and only while some phone wants them. It wakes every POLL_MS to read today's
 * and tomorrow's events, and at the moment a known event is LEAD_MS away. Each wake reads the calendar again, so a moved
 * or deleted event does not remind at its old time. A reminder is marked before it is sent: at most once, never twice.
 * An event is known by its title and start, never by its id (ids change).
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { roomFor } from "./family-room";
import { googleFor } from "./google";
import { addDays, localDate } from "./google-events";
import { eventWords, KINDS, upcoming, type Kind, type PushWords, type Upcoming } from "./push-words";
import { sessionFor } from "./session";
import { encrypt, fromB64url, knownEndpoint, makeKeys, signToken, type PushKeys } from "./web-push";

export const LEAD_MS = 30 * 60 * 1000;
/** How often the calendar is read while a phone wants reminders: an event added with 40 minutes to go still reminds on time. */
export const POLL_MS = 10 * 60 * 1000;
/** Sooner after a failed read. */
const RETRY_MS = 3 * 60 * 1000;
export const MAX_PHONES = 20;
const TOKEN_MS = 12 * 60 * 60 * 1000;
const SEND_TIMEOUT_MS = 10_000;
/** Who sends, as push services want it: the software's public page, never the household's address or an email. */
const SUBJECT = "https://github.com/dwooods/mantel";
/** How long a push service keeps trying a phone that is off. A reminder is no use once its event starts. */
const TTL_S: Record<Kind, number> = { event: LEAD_MS / 1000, note: 24 * 60 * 60, vote: 6 * 60 * 60, plan: 3 * 24 * 60 * 60 };

interface Phone {
  id: string;
  /** The Access user id that turned it on. */
  sub: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  kinds: Kind[];
  /** The address the phone uses for this site, so a tap opens the same one. */
  origin: string;
  device: string;
  at: number;
}
/** A phone as the page lists it: nothing that could send to it. */
export interface PhoneShown {
  id: string;
  name: string | null;
  device: string;
  kinds: Kind[];
  at: number;
}
export interface SaveInput {
  endpoint: unknown;
  p256dh: unknown;
  auth: unknown;
  kinds: unknown;
  origin: string;
  device: string;
}
export type SendResult = "sent" | "gone" | "failed";

const KEYS = "keys";
const PHONE = "phone:";
const TOKEN = "token:";
const SENT = "sent";
const UPCOMING = "upcoming";

export function pushFor(env: Env): DurableObjectStub<PushBox> | null {
  return env.PUSH ? env.PUSH.get(env.PUSH.idFromName("push")) : null;
}

/** Tell every phone that wants `kind`, except the phones of the person who did it (`by`). Never throws: the note or vote stands either way. */
export async function tellPhones(env: Env, kind: Kind, words: PushWords, by?: string): Promise<void> {
  try {
    await pushFor(env)?.tell(kind, words, by);
  } catch {
    console.log(JSON.stringify({ push: kind, outcome: "unavailable" }));
  }
}

async function idOf(endpoint: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint)));
  return Array.from(hash.slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
}

const keyOf = (e: Upcoming): string => `${e.start}|${e.title.trim().toLowerCase()}`;

export class PushBox extends DurableObject<Env> {
  get #kv() {
    return this.ctx.storage.kv;
  }

  #phones(): Phone[] {
    return [...this.#kv.list<Phone>({ prefix: PHONE })].map(([, p]) => p);
  }

  #making: Promise<PushKeys> | null = null;
  /** Mantel's key pair, made once. Two first callers share one making. */
  async #keys(): Promise<PushKeys> {
    const kept = this.#kv.get<PushKeys>(KEYS);
    if (kept) return kept;
    this.#making ??= makeKeys().then((k) => {
      this.#kv.put(KEYS, k);
      return k;
    });
    return this.#making;
  }

  /** The public half, which a phone needs to turn notifications on. */
  async publicKey(): Promise<string> {
    return (await this.#keys()).publicKey;
  }

  /** Turn a phone on, or change what it is told about. */
  async save(sub: string, input: SaveInput): Promise<"ok" | "bad_input" | "too_many"> {
    const { endpoint, p256dh, auth, origin, device } = input;
    if (typeof sub !== "string" || sub === "" || sub.length > 200) return "bad_input";
    if (!knownEndpoint(endpoint) || fromB64url(p256dh)?.length !== 65 || fromB64url(auth)?.length !== 16) return "bad_input";
    const kinds = Array.isArray(input.kinds) ? KINDS.filter((k) => (input.kinds as unknown[]).includes(k)) : [];
    if (kinds.length === 0) return "bad_input";
    const id = await idOf(endpoint);
    const before = this.#kv.get<Phone>(PHONE + id);
    if (!before && this.#phones().length >= MAX_PHONES) return "too_many";
    this.#kv.put<Phone>(PHONE + id, { id, sub, endpoint, p256dh: p256dh as string, auth: auth as string, kinds, origin, device, at: before?.at ?? Date.now() });
    if (kinds.includes("event") && (await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 1000);
    return "ok";
  }

  /** What this phone is told about, or null when it is off. */
  async kindsOf(endpoint: unknown): Promise<Kind[] | null> {
    if (typeof endpoint !== "string") return null;
    return this.#kv.get<Phone>(PHONE + (await idOf(endpoint)))?.kinds ?? null;
  }

  async off(endpoint: unknown): Promise<void> {
    if (typeof endpoint === "string") this.#kv.delete(PHONE + (await idOf(endpoint)));
  }

  /** Turn off a phone from the list (a lost phone, or someone who left the family list). */
  async remove(id: string): Promise<"ok" | "not_found"> {
    return this.#kv.delete(PHONE + id) ? "ok" : "not_found";
  }

  async phones(): Promise<PhoneShown[]> {
    const list = this.#phones().sort((a, b) => a.at - b.at);
    const names = await this.#names(list);
    return list.map((p) => ({ id: p.id, name: names.get(p.sub) ?? null, device: p.device, kinds: p.kinds, at: p.at }));
  }

  /** The person each phone's sign-in picked in the family room. A failed read leaves them out. */
  async #names(phones: Phone[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const room = roomFor(this.env);
    if (!room) return names;
    await Promise.all(
      [...new Set(phones.map((p) => p.sub))].map(async (sub) => {
        try {
          const name = await room.whoIs(sub);
          if (name) names.set(sub, name);
        } catch {
          // Unnamed.
        }
      }),
    );
    return names;
  }

  /** The first push, sent as a phone turns on: it shows that they arrive, and an address nothing can reach is found at once. */
  async hello(endpoint: unknown): Promise<SendResult | "off"> {
    const phone = typeof endpoint === "string" ? this.#kv.get<Phone>(PHONE + (await idOf(endpoint))) : undefined;
    if (!phone) return "off";
    return this.#send(phone, { title: "Notifications are on", body: "You will see the ones you picked here.", path: "/app/notifications" }, 300);
  }

  async tell(kind: Kind, words: PushWords, by?: string): Promise<void> {
    let phones = this.#phones().filter((p) => p.kinds.includes(kind));
    if (phones.length === 0) return;
    if (by) {
      const names = await this.#names(phones);
      phones = phones.filter((p) => names.get(p.sub)?.toLowerCase() !== by.toLowerCase());
    }
    const results = await Promise.all(phones.map((p) => this.#send(p, words, TTL_S[kind])));
    const count = (r: SendResult): number => results.filter((x) => x === r).length;
    console.log(JSON.stringify({ push: kind, sent: count("sent"), gone: count("gone"), failed: count("failed") }));
  }

  /** The signed token for a push service, kept half a day: Apple asks for no more than one an hour. */
  async #token(audience: string, keys: PushKeys): Promise<string> {
    const now = Date.now();
    const kept = this.#kv.get<{ token: string; until: number }>(TOKEN + audience);
    if (kept && kept.until - now > 60 * 60 * 1000) return kept.token;
    const until = now + TOKEN_MS;
    const token = await signToken(keys, audience, SUBJECT, until);
    this.#kv.put(TOKEN + audience, { token, until });
    return token;
  }

  async #send(phone: Phone, words: PushWords, ttl: number): Promise<SendResult> {
    try {
      const keys = await this.#keys();
      const navigate = `${phone.origin}${words.path}`;
      // Declarative Web Push (iOS 18.4 and later) shows this by itself, with no help from the page's worker; older
      // iPhones and other browsers hand the same JSON to push-worker.js, which shows it.
      const text = JSON.stringify({ web_push: 8030, notification: { title: words.title, body: words.body, navigate } });
      const body = await encrypt(text, phone.p256dh, phone.auth);
      const token = await this.#token(new URL(phone.endpoint).origin, keys);
      const res = await fetch(phone.endpoint, {
        method: "POST",
        headers: {
          Authorization: `vapid t=${token}, k=${keys.publicKey}`,
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: String(Math.max(0, Math.round(ttl))),
          Urgency: "high",
        },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      await res.body?.cancel();
      if (res.ok) return "sent";
      // The phone turned notifications off or deleted the app: forget it.
      if (res.status === 404 || res.status === 410) {
        this.#kv.delete(PHONE + phone.id);
        return "gone";
      }
      console.log(JSON.stringify({ push: "refused", status: res.status }));
      return "failed";
    } catch {
      return "failed";
    }
  }

  /** Timed events from today and tomorrow that have not started, or null when the calendar can't be read. */
  async #read(now: number, tz: string): Promise<Upcoming[] | null> {
    const from = localDate(now, tz);
    const range = { from, to: addDays(from, 1) };
    try {
      // Skylight is the whole calendar when it is set up (it syncs the Google one); Google alone otherwise.
      const session = sessionFor(this.env);
      const result = session ? await session.events(range) : await googleFor(this.env)?.events(range);
      if (!result?.ok) return null;
      return upcoming(result.data, now);
    } catch {
      return null;
    }
  }

  override async alarm(): Promise<void> {
    if (!this.#phones().some((p) => p.kinds.includes("event"))) {
      // Nobody wants reminders: stop reading the calendar. Turning a phone on starts it again.
      this.#kv.delete(UPCOMING);
      return;
    }
    let next = Date.now() + RETRY_MS;
    try {
      const tz = this.env.SKYLIGHT_TIMEZONE ?? "UTC";
      const read = await this.#read(Date.now(), tz);
      if (read) this.#kv.put(UPCOMING, read);
      const events = read ?? this.#kv.get<Upcoming[]>(UPCOMING) ?? [];
      // From here to the put there is no await, so two wakes cannot both take one event.
      const now = Date.now();
      const sent = Object.fromEntries(Object.entries(this.#kv.get<Record<string, number>>(SENT) ?? {}).filter(([, start]) => start > now));
      const due: Upcoming[] = [];
      next = now + (read ? POLL_MS : RETRY_MS);
      for (const e of events) {
        const key = keyOf(e);
        if (e.start <= now || key in sent) continue;
        if (e.start - LEAD_MS <= now) {
          sent[key] = e.start;
          due.push(e);
        } else {
          next = Math.min(next, e.start - LEAD_MS);
        }
      }
      this.#kv.put(SENT, sent);
      for (const e of due) await this.tell("event", eventWords(e, now, tz));
    } finally {
      await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
    }
  }
}
