/**
 * Smart Life lights and plugs through Tuya's official cloud API (David, 2026-12-02). Used only inside
 * HomeSession (home.ts); nothing here stores anything.
 *
 * Rules:
 * - One host, fixed in code: Tuya's Western America data centre. Redirects are not followed.
 * - Requests are signed the way Tuya documents (HMAC-SHA256 over the client id, the access token when
 *   there is one, the time, and the method, body hash and path with its query sorted). The access secret
 *   is the HMAC key only: it is never sent, logged or returned.
 * - Tuya's answers are read field by field into a closed shape. Its messages never leave this file.
 * - A device is switched by its own switch code, the first of a fixed list that the device reports as a
 *   true or false value. A device with none is shown but cannot be switched.
 */

export const TUYA_HOST = "openapi.tuyaus.com";
const BASE = `https://${TUYA_HOST}`;
/** The switch codes Mantel will send, in the order it looks for them. */
export const SWITCH_CODES = ["switch_1", "switch", "switch_led", "switch_2"] as const;
const MAX_PAGES = 4;
export const TUYA_DEVICE_ID = /^[A-Za-z0-9]{6,64}$/;
export const TUYA_ACCESS_ID = /^[A-Za-z0-9]{10,64}$/;
export const TUYA_ACCESS_SECRET = /^[A-Za-z0-9]{16,64}$/;

export interface TuyaKeys {
  accessId: string;
  accessSecret: string;
}
export interface TuyaToken {
  accessToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}
export interface TuyaDevice {
  id: string;
  name: string;
  online: boolean;
  /** The code Mantel switches it with, or null if it has none. */
  code: string | null;
  /** On or off, or null when the device does not say. */
  on: boolean | null;
  /** "plug" for Tuya's socket and power-strip categories, else "light". Only picks the icon. */
  kind: "plug" | "light";
}

/**
 * Why a Tuya call failed: "refused" means the keys were turned down; "expired" a token Tuya no longer takes;
 * "lapsed" the cloud project's free plan has ended; "quota" the plan's allowance of calls is used up.
 */
export type TuyaFail = "refused" | "expired" | "unavailable" | "offline" | "lapsed" | "quota";
export class TuyaError extends Error {
  constructor(readonly code: TuyaFail) {
    super(code);
    this.name = "TuyaError";
  }
}

const hex = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

export async function tuyaSign(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message))).toUpperCase();
}

/** The path and query as Tuya signs them: keys in alphabetical order, not URL-encoded. */
export function signedPath(path: string, query: Record<string, string> = {}): { signed: string; sent: string } {
  const keys = Object.keys(query).sort();
  if (keys.length === 0) return { signed: path, sent: path };
  return {
    signed: `${path}?${keys.map((k) => `${k}=${query[k]}`).join("&")}`,
    sent: `${path}?${keys.map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(query[k]!)}`).join("&")}`,
  };
}

interface Envelope {
  success?: unknown;
  code?: unknown;
  result?: unknown;
}

/** Tuya's codes for a token it no longer accepts. */
const TOKEN_CODES = new Set([1010, 1011]);
/** Tuya's codes for keys or a signature it refuses. */
const KEY_CODES = new Set([1004, 1005, 1106, 2009, 2017]);
/**
 * Tuya's plan codes (2026-12-14, from the messages Tuya sends with them as other projects' users report them;
 * never seen on this wall): 28841002 "Your subscription to cloud development plan has expired", and 28841004
 * "Your quota of Trial Edition is used up" (the plan's monthly calls).
 */
const PLAN_LAPSED = 28841002;
const PLAN_QUOTA = 28841004;

async function call(
  keys: TuyaKeys,
  token: string | null,
  method: "GET" | "POST",
  path: string,
  query: Record<string, string> = {},
  body?: unknown,
  now = Date.now(),
): Promise<unknown> {
  const text = body === undefined ? "" : JSON.stringify(body);
  const { signed, sent } = signedPath(path, query);
  const t = String(now);
  const toSign = `${method}\n${await sha256(text)}\n\n${signed}`;
  const sign = await tuyaSign(keys.accessSecret, keys.accessId + (token ?? "") + t + toSign);
  const headers: Record<string, string> = { client_id: keys.accessId, sign, t, sign_method: "HMAC-SHA256" };
  if (token) headers.access_token = token;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(`${BASE}${sent}`, { method, headers, body: body === undefined ? undefined : text, redirect: "manual" });
  } catch {
    throw new TuyaError("unavailable");
  }
  if (response.status >= 300) throw new TuyaError("unavailable");
  let envelope: Envelope;
  try {
    envelope = (await response.json()) as Envelope;
  } catch {
    throw new TuyaError("unavailable");
  }
  if (envelope === null || typeof envelope !== "object") throw new TuyaError("unavailable");
  if (envelope.success === true) return envelope.result;
  const code = typeof envelope.code === "number" ? envelope.code : Number(envelope.code);
  if (TOKEN_CODES.has(code)) throw new TuyaError("expired");
  if (KEY_CODES.has(code)) throw new TuyaError("refused");
  if (code === 2001 || code === 1114) throw new TuyaError("offline");
  if (code === PLAN_LAPSED) throw new TuyaError("lapsed");
  if (code === PLAN_QUOTA) throw new TuyaError("quota");
  throw new TuyaError("unavailable");
}

/** A fresh access token for the project's keys. */
export async function tuyaToken(keys: TuyaKeys, now = Date.now()): Promise<TuyaToken> {
  const result = (await call(keys, null, "GET", "/v1.0/token", { grant_type: "1" }, undefined, now)) as { access_token?: unknown; expire_time?: unknown } | null;
  if (!result || typeof result.access_token !== "string" || !/^[A-Za-z0-9]{8,128}$/.test(result.access_token)) throw new TuyaError("unavailable");
  const seconds = typeof result.expire_time === "number" && result.expire_time > 0 ? Math.min(result.expire_time, 7200) : 3600;
  return { accessToken: result.access_token, expiresAt: now + seconds * 1000 };
}

function switchOf(status: unknown): { code: string | null; on: boolean | null } {
  if (!Array.isArray(status)) return { code: null, on: null };
  for (const code of SWITCH_CODES) {
    const hit = status.find((s) => s && typeof s === "object" && (s as { code?: unknown }).code === code && typeof (s as { value?: unknown }).value === "boolean");
    if (hit) return { code, on: (hit as { value: boolean }).value };
  }
  return { code: null, on: null };
}

/**
 * Tuya category codes: cz is a socket, pc a power strip. Everything else shows as a light.
 * A socket named for a light ("Outdoor lights" on an outdoor plug) shows as the light it runs.
 */
const PLUG_CATEGORIES = new Set(["cz", "pc"]);
const kindOf = (category: unknown, name: string): "plug" | "light" =>
  typeof category === "string" && PLUG_CATEGORIES.has(category) && !/\b(lights?|lamps?)\b/i.test(name) ? "plug" : "light";

const cleanName = (value: unknown): string =>
  typeof value === "string" && value.trim() !== "" ? value.trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 40) : "Light";

/** Every device linked to the project's Smart Life account. Status comes with the list; no device is read on its own. */
export async function tuyaDevices(keys: TuyaKeys, token: string): Promise<TuyaDevice[]> {
  const out: TuyaDevice[] = [];
  const query: Record<string, string> = { size: "50" };
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = (await call(keys, token, "GET", "/v1.0/iot-01/associated-users/devices", query)) as
      | { devices?: unknown; has_more?: unknown; last_row_key?: unknown }
      | null;
    const devices = result && Array.isArray(result.devices) ? result.devices : [];
    for (const d of devices) {
      if (!d || typeof d !== "object") continue;
      const raw = d as { id?: unknown; name?: unknown; online?: unknown; status?: unknown; category?: unknown };
      if (typeof raw.id !== "string" || !TUYA_DEVICE_ID.test(raw.id)) continue;
      const name = cleanName(raw.name);
      out.push({ id: raw.id, name, online: raw.online === true, kind: kindOf(raw.category, name), ...switchOf(raw.status) });
    }
    if (!result || result.has_more !== true || typeof result.last_row_key !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(result.last_row_key)) break;
    query.last_row_key = result.last_row_key;
  }
  return out;
}

/** Switch one device on or off. Tuya answers true when the device took the command. */
export async function tuyaSwitch(keys: TuyaKeys, token: string, id: string, code: string, on: boolean): Promise<void> {
  if (!TUYA_DEVICE_ID.test(id) || !(SWITCH_CODES as readonly string[]).includes(code)) throw new TuyaError("unavailable");
  const result = await call(keys, token, "POST", `/v1.0/iot-03/devices/${id}/commands`, {}, { commands: [{ code, value: on }] });
  if (result !== true) throw new TuyaError("unavailable");
}

/** One device's switch, read back after a command. */
export async function tuyaStatus(keys: TuyaKeys, token: string, id: string): Promise<{ code: string | null; on: boolean | null }> {
  if (!TUYA_DEVICE_ID.test(id)) throw new TuyaError("unavailable");
  return switchOf(await call(keys, token, "GET", `/v1.0/iot-03/devices/${id}/status`));
}
