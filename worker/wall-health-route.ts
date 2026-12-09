/**
 * POST /app/wall-health: the wall's own health report, once a minute (wall-health.ts has what it holds and how the
 * tiles read it). The display's service token only; the report is checked field by field and nothing else is kept.
 */
import type { Env } from "./env";
import { sessionFor } from "./session";
import { MAX_BODY, parseReport } from "./wall-health";

function reply(status: number, body: Record<string, unknown> | null): Response {
  return new Response(body ? JSON.stringify(body) : null, {
    status,
    headers: { ...(body ? { "Content-Type": "application/json; charset=utf-8" } : {}), "Cache-Control": "no-store" },
  });
}

export async function handleWallHealth(request: Request, env: Env, display: boolean): Promise<Response> {
  if (!display) return reply(403, { error: "forbidden" });
  if (request.method !== "POST") return reply(405, { error: "method_not_allowed" });
  const session = sessionFor(env);
  if (!session) return reply(503, { error: "not_set_up" });
  const text = await request.text();
  if (text.length > MAX_BODY) return reply(413, { error: "too_large" });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return reply(400, { error: "bad_report" });
  }
  const report = parseReport(raw, Date.now());
  if (!report) return reply(400, { error: "bad_report" });
  await session.noteWallHealth(report);
  return reply(204, null);
}

