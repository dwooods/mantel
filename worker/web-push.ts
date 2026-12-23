/**
 * Web Push, the sending half: encrypts one message for one phone (RFC 8291, aes128gcm) and signs the request with
 * Mantel's own key pair (VAPID, RFC 8292), using the runtime's WebCrypto and nothing else. It keeps no state and logs
 * nothing: push-box.ts holds the keys and the phones, and decides who gets what.
 *
 * A phone's push address (the endpoint) is a secret: whoever holds it and the keys beside it can send to that phone.
 */

const bytesOf = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(new TextEncoder().encode(text));
const P256 = { name: "ECDH", namedCurve: "P-256" };
const ES256 = { name: "ECDSA", namedCurve: "P-256" };
/** One record holds the whole message; RFC 8291 asks for exactly one. */
const RECORD = 4096;
/** The most words (as bytes) one push may carry: a record, less its tag, delimiter and header (Apple refuses over 4 KB in all). */
export const MAX_PAYLOAD = 3900;

export const b64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Base64url to bytes, or null when it is not base64url. */
export function fromB64url(text: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function join(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** Mantel's own key pair. `publicKey` is the 65-byte point, base64url; `privateJwk` never leaves the object that made it. */
export interface PushKeys {
  publicKey: string;
  privateJwk: JsonWebKey;
}

export async function makeKeys(): Promise<PushKeys> {
  const pair = (await crypto.subtle.generateKey(ES256, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return { publicKey: b64url(raw), privateJwk: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey };
}

/** The signed token a push service asks for: who is sending (`subject`), to which service (`audience`), until when. */
export async function signToken(keys: PushKeys, audience: string, subject: string, expiresAt: number): Promise<string> {
  const part = (v: unknown): string => b64url(bytesOf(JSON.stringify(v)));
  const text = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: audience, exp: Math.floor(expiresAt / 1000), sub: subject })}`;
  const key = await crypto.subtle.importKey("jwk", keys.privateJwk, ES256, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, bytesOf(text));
  return `${text}.${b64url(new Uint8Array(sig))}`;
}

async function hkdf(salt: Uint8Array<ArrayBuffer>, secret: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

/** What the tests fix to check against the RFC's own worked example. Never set when sending. */
export interface FixedForTest {
  salt: Uint8Array<ArrayBuffer>;
  pair: CryptoKeyPair;
}

/** The encrypted body for one phone. `p256dh` and `auth` are the phone's own, as its browser gave them (base64url). */
export async function encrypt(text: string, p256dh: string, auth: string, fixed?: FixedForTest): Promise<Uint8Array<ArrayBuffer>> {
  const phonePublic = fromB64url(p256dh);
  const secret = fromB64url(auth);
  const plain = bytesOf(text);
  if (!phonePublic || !secret || plain.length > MAX_PAYLOAD) throw new Error("bad push input");
  const phoneKey = await crypto.subtle.importKey("raw", phonePublic, P256, false, []);
  // A new key pair and salt for every message, as the RFC requires.
  const pair = fixed?.pair ?? ((await crypto.subtle.generateKey(P256, true, ["deriveBits"])) as CryptoKeyPair);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const own = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  // Workers' types name this field $public; the runtime reads the standard `public`.
  const ecdh = { name: "ECDH", public: phoneKey } as unknown as Parameters<SubtleCrypto["deriveBits"]>[0];
  const shared = new Uint8Array(await crypto.subtle.deriveBits(ecdh, pair.privateKey, 256));
  const ikm = await hkdf(secret, shared, join(bytesOf("WebPush: info\0"), phonePublic, own), 32);
  const [cek, nonce] = await Promise.all([hkdf(salt, ikm, bytesOf("Content-Encoding: aes128gcm\0"), 16), hkdf(salt, ikm, bytesOf("Content-Encoding: nonce\0"), 12)]);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // 0x02 marks the last (only) record.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, join(plain, new Uint8Array([2]))));
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD);
  return join(salt, size, new Uint8Array([own.length]), own, sealed);
}

/** The push services phones use: Apple, Google (Chrome, Android), Mozilla, Microsoft. Mantel sends nowhere else, whatever a page posts. */
const SERVICES = [/^[a-z0-9-]+(\.[a-z0-9-]+)*\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+(\.[a-z0-9-]+)*\.notify\.windows\.com$/];

/** True for an https address on a known push service, with no port, user or password in it. */
export function knownEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length > 1024) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return url.protocol === "https:" && url.port === "" && url.username === "" && url.password === "" && SERVICES.some((s) => s.test(url.hostname));
}
