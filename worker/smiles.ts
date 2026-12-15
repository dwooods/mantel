/**
 * GET /app/smiles (David, 2026-12-14): the day's jokes and quotes for the wall's corner card. Sources, filter and
 * limits are in smiles-lines.ts.
 */
import type { Env } from "./env";
import { roomFor } from "./family-room";
import { dateKey, pullSmiles, readSmileDay, RETRY_MS, SMILE_VERSION, type SmileDay } from "./smiles-lines";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const answer = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: HEADERS });

/**
 * GET /app/smiles?date=YYYY-MM-DD, for the wall (the display's token) or a signed-in person. Answers
 * {"status": "ok", "date", "jokes": [string], "quotes": [{q, a}], "at": ms | null, "stale": boolean}, or
 * {"status": "not_configured"} with no key or no family room. The kept day is answered when it is the date asked for.
 * Otherwise one pull (at most once every RETRY_MS); if that fails, the last kept day is answered as stale.
 */
export async function handleSmiles(request: Request, env: Env, reader: string | null, fetchFn: Fetch = fetch, now = Date.now()): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  if (!reader) return answer({ status: "not_allowed" }, 403);
  const date = dateKey(new URL(request.url).searchParams.get("date"), now);
  if (!date) return answer({ status: "bad_input" }, 400);
  const key = typeof env.API_NINJAS_KEY === "string" ? env.API_NINJAS_KEY.trim() : "";
  const room = roomFor(env);
  if (!room || !key) return answer({ status: "not_configured" });
  const reply = (d: SmileDay | null, stale: boolean) =>
    answer({ status: "ok", date, jokes: d ? d.jokes : [], quotes: d ? d.quotes : [], at: d ? d.at : null, stale });
  let kept: { day: SmileDay | null; triedAt: number; triedFor: string | null };
  try {
    const raw = await room.smilesGet();
    kept = { day: readSmileDay(raw.day), triedAt: raw.triedAt, triedFor: raw.triedFor };
  } catch {
    return answer({ status: "unavailable" }, 503);
  }
  if (kept.day && kept.day.date === date && kept.day.v === SMILE_VERSION) return reply(kept.day, false);
  if (kept.triedFor === date && now - kept.triedAt < RETRY_MS) return reply(kept.day, kept.day !== null);
  const pulled = await pullSmiles(date, key, fetchFn, now);
  try {
    await room.smilesPut(date, pulled.day, now);
  } catch {
    // Pulled again next time instead.
  }
  console.log(JSON.stringify({ mantel: "smiles-pull", date, outcome: pulled.outcome, jokes: pulled.day?.jokes.length ?? 0, quotes: pulled.day?.quotes.length ?? 0 }));
  return pulled.day ? reply(pulled.day, false) : reply(kept.day, kept.day !== null);
}
