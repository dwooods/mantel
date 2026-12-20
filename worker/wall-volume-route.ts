/**
 * GET and POST /app/wall-volume (wall-volume.ts has the rules): the display's service token only. GET hands the wall a
 * fresh ask; POST takes the wall's report, {level, seen}, checked exactly.
 */
import type { Env } from "./env";
import { sessionFor } from "./session";
import { forWall, isVolumeLevel, type WallVolume } from "./wall-volume";

function reply(status: number, body: Record<string, unknown> | null): Response {
  return new Response(body ? JSON.stringify(body) : null, {
    status,
    headers: { ...(body ? { "Content-Type": "application/json; charset=utf-8" } : {}), "Cache-Control": "no-store" },
  });
}

/** GET and POST /app/wall-volume: the display's service token only. */
export async function handleWallVolume(request: Request, env: Env, display: boolean): Promise<Response> {
  if (!display) return reply(403, { error: "forbidden" });
  const session = sessionFor(env);
  if (!session) return reply(503, { error: "not_set_up" });
  if (request.method === "GET") return reply(200, forWall((await session.wallVolume()) as WallVolume, Date.now()));
  if (request.method !== "POST") return reply(405, { error: "method_not_allowed" });
  const text = await request.text();
  if (text.length > 256) return reply(413, { error: "too_large" });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return reply(400, { error: "bad_report" });
  }
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object" || Array.isArray(r) || Object.keys(r).some((k) => k !== "level" && k !== "seen")) return reply(400, { error: "bad_report" });
  const seen = r.seen;
  if (!isVolumeLevel(r.level) || typeof seen !== "number" || !Number.isInteger(seen) || seen < 0 || seen > 1e9) return reply(400, { error: "bad_report" });
  await session.reportWallVolume(r.level, seen);
  return reply(204, null);
}
