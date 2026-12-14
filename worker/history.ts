/**
 * GET /app/history (David, 2026-12-14): the route. The sources, the filter and the reasons are in history-lines.ts.
 */
import type { Env } from "./env";
import { roomFor } from "./family-room";
import { CREDITS, dayKey, FILTER_VERSION, KEEP_MS, pullDay, readDay, RETRY_MS, type HistDay } from "./history-lines";

export type { HistDay, HistLine, HistSource } from "./history-lines";
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const answer = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: HEADERS });

/**
 * GET /app/history?day=MM-DD, for the wall (the display's token) or a signed-in person. Answers
 * {"status": "ok", "day", "lines": [{y, t}], "credit": string | null, "at": ms | null, "stale": boolean}.
 * A kept day younger than KEEP_MS is answered without a pull. Otherwise one pull (at most once every RETRY_MS per day);
 * if it fails the kept day is answered as stale, and with nothing kept the list is empty.
 */
export async function handleHistory(request: Request, env: Env, reader: string | null, fetchFn: Fetch = fetch, now = Date.now()): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  if (!reader) return answer({ status: "not_allowed" }, 403);
  const day = dayKey(new URL(request.url).searchParams.get("day"));
  if (!day) return answer({ status: "bad_input" }, 400);
  const room = roomFor(env);
  if (!room) return answer({ status: "not_configured" });
  const reply = (d: HistDay | null, stale: boolean) =>
    answer({ status: "ok", day, lines: d ? d.lines : [], credit: d && d.lines.length ? CREDITS[d.source] : null, at: d ? d.at : null, stale });
  let kept: { day: HistDay | null; triedAt: number };
  try {
    const raw = await room.historyGet(day);
    kept = { day: readDay(raw.day), triedAt: raw.triedAt };
  } catch {
    return answer({ status: "unavailable" }, 503);
  }
  if (kept.day && kept.day.v === FILTER_VERSION && now - kept.day.at < KEEP_MS) return reply(kept.day, false);
  if (now - kept.triedAt < RETRY_MS) return reply(kept.day, kept.day !== null);
  const fresh = await pullDay(day, fetchFn, now);
  try {
    await room.historyPut(day, fresh, now);
  } catch {
    // Kept next time instead.
  }
  console.log(JSON.stringify({ mantel: "history-pull", day, outcome: fresh ? "ok" : "failed", source: fresh?.source ?? null, lines: fresh?.lines.length ?? 0 }));
  return fresh ? reply(fresh, false) : reply(kept.day, kept.day !== null);
}
