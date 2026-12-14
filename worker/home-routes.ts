/**
 * Home control for Mantel's screens (David, 2026-12-02, Phase 1): GET /app/home (the thermostats and the
 * lights, as the wall shows them), POST /app/home/thermostat and POST /app/home/switch.
 *
 * Rules:
 * - index.ts checks the Cloudflare Access token first. Any Access-passed caller may read; a signed-in
 *   person or the display's service token may write.
 * - A switch or a set point applies on one tap, with no preview (David, 2026-12-02, "Direct tap, no
 *   preview"). These writes reach only the family's own devices and the next tap undoes them.
 * - Every POST must carry this Worker's own Origin and a JSON content type. Bodies are capped. Devices are
 *   named by the opaque key the read returned, never a vendor id.
 * - Answers carry a code from a fixed list, never a vendor's words. Each write logs one line: what kind,
 *   the outcome code and the writer. Never a device name, a key or a temperature.
 */
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { homeFor, type HomeCode } from "./home";

const HEADERS: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: HEADERS });

const STATUS: Record<HomeCode, number> = {
  not_set_up: 503, signed_out: 503, unavailable: 502, rate_limited: 429, busy: 429, offline: 409, eco: 409, off: 409, invalid: 400,
  unknown_device: 404, refused: 400, no_pending: 400, expired: 400, state_mismatch: 400, no_switch: 409, no_fan: 409,
  lapsed: 503, quota: 429,
};
const fail = (code: HomeCode | "not_allowed" | "bad_request") =>
  json({ ok: false, error: { code } }, code === "not_allowed" ? 403 : code === "bad_request" ? 400 : STATUS[code]);

export async function handleHome(request: Request, env: Env, pathname: string, writer: string | null): Promise<Response> {
  const route = pathname.slice("/app/home".length);
  if (route !== "" && route !== "/thermostat" && route !== "/switch") return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const allowed = route === "" ? "GET" : "POST";
  if (request.method !== allowed) return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: allowed } });
  const home = homeFor(env);

  if (route === "") {
    if (!home) return json({ status: "not_configured" });
    try {
      return json({ status: "ok", ...(await home.home()) });
    } catch {
      return json({ status: "unavailable" }, 503);
    }
  }

  if (!writer) return fail("not_allowed");
  if (!sameOrigin(request) || !/^application\/json\b/i.test(request.headers.get("Content-Type") ?? "")) return fail("not_allowed");
  const text = await readBody(request);
  if (text === null) return fail("bad_request");
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail("bad_request");
    body = parsed as Record<string, unknown>;
  } catch {
    return fail("bad_request");
  }
  if (!home) return fail("not_set_up");

  const kind = route === "/thermostat" ? "thermostat" : "switch";
  let result;
  try {
    result =
      kind === "thermostat"
        ? await home.setThermostat(body.key, {
            ...(body.mode !== undefined ? { mode: body.mode as string } : {}),
            ...(body.heat !== undefined ? { heat: body.heat as number } : {}),
            ...(body.cool !== undefined ? { cool: body.cool as number } : {}),
            ...(body.eco !== undefined ? { eco: body.eco as boolean } : {}),
            ...(body.fan !== undefined ? { fan: body.fan as number } : {}),
          })
        : await home.setLight(body.key, body.on);
  } catch {
    result = { ok: false as const, code: "unavailable" as const };
  }
  console.log(JSON.stringify({ home: kind, outcome: result.ok ? "ok" : result.code, writer: writer === "display" ? "display" : "person" }));
  return result.ok ? json({ ok: true, data: result.data }) : fail(result.code);
}
