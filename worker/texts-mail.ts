/**
 * Reading a Google Voice text out of the email that carries it (texts to the wall, David 2026-11-22 and
 * 2026-12-03). Pure functions only: no I/O, so they run the same in workerd and in Node tests.
 *
 * The chain: a family member texts the Google Voice number; Google Voice emails the text to the account's
 * Gmail; a Gmail filter forwards it, unchanged, to the wall's mailbox; Cloudflare Email Routing hands it to
 * the Worker. Nothing here trusts the words: they are untrusted display text, returned as plain text and
 * escaped by whoever draws them.
 *
 * What is assumed about Google's email (to be checked against a real sample before it is relied on):
 * - The header From is `"Name (SMS)" <VOICE.SENDER.code@txt.voice.google.com>`: the household's Voice number first,
 *   then the texter's number, each with its country code (seen in David's first real text, 2026-12-03).
 * - The words are in the text/plain part, after a "Google Voice" line (the logo's text) and before Google's
 *   footer ("To respond to this text message, reply to this email", then "YOUR ACCOUNT ... HELP CENTER").
 */

export const VOICE_DOMAIN = "txt.voice.google.com";
/** Longest text shown on the wall, in characters. Longer ones are cut with an ellipsis. */
export const MAX_TEXT = 300;
/** Largest email read at all. A text email is a few kilobytes; anything bigger is not one. */
export const MAX_RAW = 256 * 1024;

export interface TextsConfig {
  mailbox: string;
  forwarder: string;
  senders: Map<string, string>;
}

/** The mailbox and the forwarding Gmail, or null if either is missing or malformed. */
export function textsBase(env: { TEXTS_MAILBOX?: string; TEXTS_FORWARDER?: string }): { mailbox: string; forwarder: string } | null {
  const mailbox = (env.TEXTS_MAILBOX ?? "").trim().toLowerCase();
  const forwarder = (env.TEXTS_FORWARDER ?? "").trim().toLowerCase();
  return EMAIL.test(mailbox) && EMAIL.test(forwarder) ? { mailbox, forwarder } : null;
}

/** Longest list of people who may text the wall. */
export const MAX_SENDERS = 20;

/** A person's name as it may be listed: letters, spaces, apostrophes, dots and hyphens, 1 to 24 characters. */
export function validName(name: string): boolean {
  return NAME.test(name);
}

/** The three settings, or null if any is missing or malformed (then every email is dropped). */
export function textsConfig(env: { TEXTS_MAILBOX?: string; TEXTS_FORWARDER?: string; TEXTS_SENDERS?: string }): TextsConfig | null {
  const mailbox = (env.TEXTS_MAILBOX ?? "").trim().toLowerCase();
  const forwarder = (env.TEXTS_FORWARDER ?? "").trim().toLowerCase();
  if (!EMAIL.test(mailbox) || !EMAIL.test(forwarder)) return null;
  const senders = parseSenders(env.TEXTS_SENDERS ?? "");
  if (!senders || senders.size === 0) return null;
  return { mailbox, forwarder, senders };
}

const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const NAME = /^[\p{L}\p{M}' .-]{1,24}$/u;

/** "+15550100100=Mom;+15550100101=Alex" to a map of number to name. Null if any entry is malformed. */
export function parseSenders(text: string): Map<string, string> | null {
  const map = new Map<string, string>();
  for (const entry of text.split(";")) {
    if (entry.trim() === "") continue;
    const eq = entry.indexOf("=");
    if (eq < 0) return null;
    const number = normalizeNumber(entry.slice(0, eq));
    const name = entry.slice(eq + 1).trim();
    if (!number || !NAME.test(name)) return null;
    map.set(number, name);
  }
  return map;
}

/** Any written form of a North American or international number to "+<digits>". Null if it is not one. */
export function normalizeNumber(text: string): string | null {
  const digits = text.replace(/[^\d]/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
  return null;
}

/** The address part of a From-style header: `"Name" <a@b>` or `a@b`. Lowercased. */
export function addressOf(header: string | null): string | null {
  if (!header) return null;
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(header);
  const bare = angle ? angle[1]! : header.trim();
  return /^[^\s@]+@[^\s@]+$/.test(bare) ? bare.toLowerCase() : null;
}

/** The texter's number from Google Voice's From address (its second part), or null if the address is not Google Voice's. */
export function voiceSender(fromHeader: string | null): string | null {
  const address = addressOf(fromHeader);
  if (!address) return null;
  const at = address.lastIndexOf("@");
  if (address.slice(at + 1) !== VOICE_DOMAIN) return null;
  const [voice = "", sender = ""] = address.slice(0, at).split(".");
  return /^\d{10,15}$/.test(voice) && /^\d{10,15}$/.test(sender) ? normalizeNumber(sender) : null;
}

/**
 * True when the envelope sender is the forwarding Gmail account. Gmail forwards with the envelope
 * `local+caf_=<mailbox with @ as =>@gmail.com`, so the "+caf_" tag is allowed after the forwarder's own local part.
 */
export function isForwarder(envelopeFrom: string, forwarder: string): boolean {
  const from = envelopeFrom.trim().toLowerCase();
  if (from === forwarder) return true;
  const at = forwarder.lastIndexOf("@");
  const local = forwarder.slice(0, at);
  const domain = forwarder.slice(at + 1);
  return from.endsWith(`@${domain}`) && from.startsWith(`${local}+caf_=`);
}

/**
 * What the Authentication-Results headers say. "fail" when one shows DMARC failing, "pass" when one shows a
 * DKIM pass for a Google domain, "none" otherwise. A lone dkim=fail is not a failure: a message can carry
 * several signatures, and a forwarder can break one that does not matter. Cloudflare Email Routing itself
 * rejects mail that fails the From domain's DMARC policy before the Worker sees it.
 */
export function authVerdict(results: string[]): "pass" | "fail" | "none" {
  let pass = false;
  for (const header of results) {
    const h = header.toLowerCase();
    if (/\bdmarc=fail\b/.test(h)) return "fail";
    if (/\bdkim=pass\b[^;]*header\.(?:d|i)=@?(?:[a-z0-9-]+\.)*google\.com\b/.test(h)) pass = true;
  }
  return pass ? "pass" : "none";
}

// ---- MIME ----
// The raw message is a "binary string": one character per byte (the Worker decodes the email as latin1).
// Bodies are turned back into bytes and decoded with their own charset here.

interface Part {
  headers: Map<string, string>;
  body: string;
}

/** Split raw message text into headers (unfolded, names lowercased) and body. */
export function splitMessage(raw: string): Part {
  const text = raw.replace(/\r\n/g, "\n");
  const end = text.indexOf("\n\n");
  const head = end < 0 ? text : text.slice(0, end);
  const body = end < 0 ? "" : text.slice(end + 2);
  const headers = new Map<string, string>();
  let name = "";
  for (const line of head.split("\n")) {
    if (/^[ \t]/.test(line) && name) {
      headers.set(name, `${headers.get(name)} ${line.trim()}`);
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    // Keep the first of a repeated header, except that later ones are not needed here.
    if (!headers.has(name)) headers.set(name, value);
  }
  return { headers, body };
}

function param(header: string, key: string): string | null {
  const m = new RegExp(`;\\s*${key}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(header);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function decodeBody(part: Part): string {
  const encoding = (part.headers.get("content-transfer-encoding") ?? "").toLowerCase();
  const charset = (param(part.headers.get("content-type") ?? "", "charset") ?? "utf-8").toLowerCase();
  let bytes: Uint8Array;
  if (encoding === "base64") {
    try {
      const bin = atob(part.body.replace(/[^A-Za-z0-9+/=]/g, ""));
      bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    } catch {
      return "";
    }
  } else if (encoding === "quoted-printable") {
    const soft = part.body.replace(/=\n/g, "");
    const out: number[] = [];
    for (let i = 0; i < soft.length; i++) {
      const c = soft[i]!;
      if (c === "=" && /^[0-9A-Fa-f]{2}$/.test(soft.slice(i + 1, i + 3))) {
        out.push(parseInt(soft.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        out.push(c.charCodeAt(0) & 0xff);
      }
    }
    bytes = Uint8Array.from(out);
  } else {
    bytes = Uint8Array.from(part.body, (c) => c.charCodeAt(0) & 0xff);
  }
  try {
    return new TextDecoder(charset === "us-ascii" ? "utf-8" : charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** The first text/plain part's decoded text, looking at most three multipart levels down. */
export function plainText(part: Part, depth = 0): string | null {
  const type = (part.headers.get("content-type") ?? "text/plain").toLowerCase();
  if (type.startsWith("text/plain")) return decodeBody(part);
  if (!type.startsWith("multipart/") || depth >= 3) return null;
  const boundary = param(part.headers.get("content-type") ?? "", "boundary");
  if (!boundary) return null;
  const pieces = part.body.split(`--${boundary}`);
  for (const piece of pieces.slice(1)) {
    if (piece.startsWith("--")) break;
    const found = plainText(splitMessage(piece.replace(/^\n/, "")), depth + 1);
    if (found !== null) return found;
  }
  return null;
}

const FOOTER = [/^\s*YOUR ACCOUNT\b/i, /^\s*To respond to this text message\b/i, /^\s*This email was sent to you because\b/i];

/** A note's words as they are kept: control and direction-changing characters dropped, spaces and blank lines tidied. */
export function tidyWords(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Google's wrapper removed: the texted words alone, whitespace tidied, control characters dropped, capped. */
export function textedWords(plain: string): string {
  const lines = plain.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    if (FOOTER.some((re) => re.test(line))) break;
    kept.push(line);
  }
  // Before the words: a line that is only a link in angle brackets, or Google's "Google Voice" logo text.
  while (kept.length > 0 && (kept[0]!.trim() === "" || /^\s*<https?:\/\/[^>]*>\s*$/.test(kept[0]!) || /^\s*Google Voice\s*$/i.test(kept[0]!))) kept.shift();
  const words = tidyWords(kept.filter((line) => !/^\s*<https?:\/\/[^>]*>\s*$/.test(line)).join("\n"));
  const chars = Array.from(words);
  return chars.length > MAX_TEXT ? `${chars.slice(0, MAX_TEXT - 1).join("").trimEnd()}…` : words;
}

export type DropReason = "not_configured" | "wrong_mailbox" | "not_forwarder" | "not_voice" | "auth_failed" | "not_listed" | "too_large" | "no_words";

export interface Envelope {
  to: string;
  from: string;
  rawSize: number;
}

export type Verdict = { ok: true; from: string; text: string; auth: "pass" | "none" } | { ok: false; reason: DropReason };

/** Every check, in order, on one email. The raw text is read only after the envelope checks pass. */
export function readText(config: TextsConfig | null, envelope: Envelope, raw: () => string | null): Verdict {
  if (!config) return { ok: false, reason: "not_configured" };
  if (envelope.to.trim().toLowerCase() !== config.mailbox) return { ok: false, reason: "wrong_mailbox" };
  if (!isForwarder(envelope.from, config.forwarder)) return { ok: false, reason: "not_forwarder" };
  if (envelope.rawSize > MAX_RAW) return { ok: false, reason: "too_large" };
  const text = raw();
  if (text === null) return { ok: false, reason: "too_large" };
  const message = splitMessage(text);
  const number = voiceSender(message.headers.get("from") ?? null);
  if (!number) return { ok: false, reason: "not_voice" };
  const results = allHeaders(text, ["authentication-results", "arc-authentication-results"]);
  const auth = authVerdict(results);
  if (auth === "fail") return { ok: false, reason: "auth_failed" };
  const name = config.senders.get(number);
  if (!name) return { ok: false, reason: "not_listed" };
  const plain = plainText(message);
  const words = plain === null ? "" : textedWords(plain);
  if (!words) return { ok: false, reason: "no_words" };
  return { ok: true, from: name, text: words, auth };
}

/** Every value of the named headers (repeats included), unfolded. */
function allHeaders(raw: string, names: string[]): string[] {
  const text = raw.replace(/\r\n/g, "\n");
  const end = text.indexOf("\n\n");
  const head = (end < 0 ? text : text.slice(0, end)).replace(/\n[ \t]+/g, " ");
  const out: string[] = [];
  for (const line of head.split("\n")) {
    const colon = line.indexOf(":");
    if (colon > 0 && names.includes(line.slice(0, colon).trim().toLowerCase())) out.push(line.slice(colon + 1).trim());
  }
  return out;
}
