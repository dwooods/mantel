/**
 * Cloudflare Access check, done by the Worker itself.
 *
 * Access sits in front of the Worker and should already have turned away anyone who
 * is not allowed. This check is the second lock: if the Access policy is ever wrong or
 * missing, or the Worker is reached by a route Access does not cover, the request still
 * has to carry a token that Access signed for this application.
 *
 * Fails closed: no configuration, no token, or any doubt about the token is a refusal.
 * The only outbound request made here fetches Access's public signing keys. It carries
 * no credential of any kind.
 */
import type { Env } from "./env";

/**
 * `user` is the Access user id (the token's `sub`) when a person signed in, and null for a
 * service token (which has a `common_name` and no user). `service` is that common name, which
 * for a service token is its Client ID, or null for a person. Who may write is decided by the routes.
 * The email claim is never read: nothing downstream needs it, and it must not reach logs.
 */
export type AccessResult =
  | { ok: true; user: string | null; service: string | null }
  | { ok: false; status: 401 | 503; code: string };

const USER_ID = /^[A-Za-z0-9-]{1,64}$/;

const TEAM_DOMAIN = /^[a-z0-9-]+\.cloudflareaccess\.com$/;
const KEY_TTL_MS = 10 * 60 * 1000;
const REFETCH_FLOOR_MS = 60 * 1000;

interface AccessJwk extends JsonWebKey {
  kid?: string;
}

let cache: { domain: string; fetchedAt: number; keys: Map<string, CryptoKey> } | null = null;

function decodePart(part: string): Uint8Array {
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeJson(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(decodePart(part)));
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function signingKey(domain: string, kid: string, now: number): Promise<CryptoKey | null> {
  const fresh = cache && cache.domain === domain && now - cache.fetchedAt < KEY_TTL_MS;
  const known = fresh ? cache!.keys.get(kid) : undefined;
  if (known) return known;
  // An unknown key id may mean Access rotated its keys. Refetch, but not on every bad token.
  if (fresh && now - cache!.fetchedAt < REFETCH_FLOOR_MS) return null;

  const response = await fetch(`https://${domain}/cdn-cgi/access/certs`);
  if (!response.ok) return null;
  const body = (await response.json()) as { keys?: AccessJwk[] };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    if (typeof jwk.kid !== "string" || jwk.kty !== "RSA") continue;
    try {
      keys.set(
        jwk.kid,
        await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]),
      );
    } catch {
      // Skip a key that will not import; the token check fails closed without it.
    }
  }
  cache = { domain, fetchedAt: now, keys };
  return keys.get(kid) ?? null;
}

export async function requireAccess(request: Request, env: Env, now = Date.now()): Promise<AccessResult> {
  const domain = env.ACCESS_TEAM_DOMAIN;
  const audience = env.ACCESS_AUD;
  if (typeof domain !== "string" || !TEAM_DOMAIN.test(domain) || typeof audience !== "string" || audience === "") {
    return { ok: false, status: 503, code: "access_not_configured" };
  }
  const refused: AccessResult = { ok: false, status: 401, code: "access_required" };

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return refused;
  const parts = token.split(".");
  if (parts.length !== 3) return refused;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  const header = decodeJson(headerPart);
  const claims = decodeJson(payloadPart);
  if (!header || !claims) return refused;
  // Only the algorithm Access uses. Never trust the token to choose its own check.
  if (header.alg !== "RS256" || typeof header.kid !== "string") return refused;

  let key: CryptoKey | null;
  let signature: Uint8Array;
  try {
    key = await signingKey(domain, header.kid, now);
    signature = decodePart(signaturePart);
  } catch {
    return refused;
  }
  if (!key) return refused;
  const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signed))) return refused;

  const seconds = Math.floor(now / 1000);
  if (claims.iss !== `https://${domain}`) return refused;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(audience)) return refused;
  if (typeof claims.exp !== "number" || claims.exp <= seconds) return refused;
  if (typeof claims.nbf === "number" && claims.nbf > seconds) return refused;
  const person = claims.common_name === undefined && typeof claims.sub === "string" && USER_ID.test(claims.sub);
  const service = typeof claims.common_name === "string" && claims.common_name.length <= 100 ? claims.common_name : null;
  return { ok: true, user: person ? (claims.sub as string) : null, service };
}
