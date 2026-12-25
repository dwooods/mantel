/**
 * Notifications on the phone (David, 2026-12-22). Each device picks for itself, one switch each, and the
 * tap saves it (David, 2026-12-24): an event in 30 minutes, a new note, a poll vote, the Smart Life plan ending. The
 * first one on asks the phone's permission and sends a first notification; the last one off takes the device off. The page is its own, not a tab on Manage, for two reasons: it is about this device
 * rather than the household, and it cannot work without a script (push-script.ts), which Manage does not load.
 *
 * Routes, behind Cloudflare Access (index.ts), a signed-in person only, never the display's token:
 *   GET  /app/notifications                 the page
 *   POST /app/notifications/state|save|off   JSON, from the page's script, about the device it runs on
 *   POST /app/notifications/remove          turn off a listed device: the question; /remove/commit does it
 *
 * The list matters for more than tidiness: a push does not pass through Access, so someone taken off the family list
 * keeps getting them until their device is removed here (docs/family-access.md).
 */
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { localDate } from "./google-events";
import { roomFor } from "./family-room";
import { backTo, cancelTo, escape, renderPage, switchRow } from "./page-shell";
import { pushFor, type PhoneShown } from "./push-box";
import { KIND_WORDS, KINDS } from "./push-words";

const BASE = "/app/notifications";
const MAX_BODY = 4096;
const JSON_HEADERS: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const STYLE = `[hidden]{display:none!important}.steps{margin:.4rem 0;padding-left:1.3rem}.steps li{margin:.3rem 0}.gone{flex:none;min-height:2.75rem;padding:0 .6rem;border:0;background:none;font:inherit;font-weight:700;cursor:pointer}.gone:focus-visible{outline:.15rem solid var(--accent)}`;

const MESSAGES: Record<string, string> = {
  person_required: "Sign in on your own phone to use notifications.",
  not_configured: "Notifications are not set up yet.",
  unavailable: "Notifications could not be read. Try again in a minute.",
  bad_origin: "Request refused. Open this page again and retry.",
  not_found: "That device is already off.",
};
const DONE: Record<string, string> = { removed: "Device removed." };
const errorBox = (code: string): string => `<p class="error">${escape(MESSAGES[code] ?? MESSAGES.unavailable!)}</p>`;
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
const page = (status: number, body: string, script = false, heading = "Notifications"): Response =>
  renderPage(status, { title: "Notifications", heading, section: "notifications", body, style: STYLE, ...(script ? { script: "/app/notifications.js" as const } : {}) });

/** What kind of device, for the list. Fixed words only: the browser's own text is never kept. */
export function deviceOf(agent: string | null): string {
  const a = agent ?? "";
  if (/iPhone/.test(a)) return "iPhone";
  if (/iPad/.test(a)) return "iPad";
  if (/Android/.test(a)) return "Android";
  if (/Macintosh/.test(a)) return "Mac or iPad";
  if (/Windows/.test(a)) return "Windows";
  return "Device";
}

function since(at: number, env: Env): string {
  const [, m, d] = localDate(at, env.SKYLIGHT_TIMEZONE ?? "UTC").split("-").map(Number);
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m! - 1]} ${d}`;
}

const label = (p: PhoneShown): string => `${p.name ?? "No name picked"}, ${p.device}`;

function deviceRow(p: PhoneShown, env: Env): string {
  const what = p.kinds.map((k) => KIND_WORDS[k]).join(", ");
  return (
    `<li><div class="item fixed"><span class="item-text"><span class="item-name">${escape(label(p))}</span><span class="item-meta">${escape(what)}. On since ${escape(since(p.at, env))}</span></span>` +
    `<form method="post" action="${BASE}/remove"><input type="hidden" name="id" value="${escape(p.id)}"><button type="submit" class="gone danger" aria-label="Remove ${escape(label(p))}">Remove</button></form></div></li>`
  );
}

function body(key: string, phones: PhoneShown[], env: Env, notice: string, named: boolean): string {
  return (
    notice +
    `<div id="notify" data-key="${escape(key)}"><div class="card"><h2>This device</h2><p id="n-state" role="status">Checking…</p>` +
    `<noscript><p class="error">Notifications need JavaScript, which is off in this browser.</p></noscript>` +
    `<div id="n-install" hidden><p>On an iPhone or iPad, notifications work only in the Home Screen app.</p><ol class="steps"><li>In Safari, tap Share, then Add to Home Screen.</li><li>Open Mantel from the Home Screen.</li><li>Tap the person at the top right, then Notifications.</li></ol></div>` +
    `<p id="n-old" hidden>This browser can't get notifications. An iPhone needs iOS 16.4 or later.</p>` +
    `<p id="n-blocked" hidden>To allow them on an iPhone, open Settings, then Notifications, then Mantel. Elsewhere, use the browser's site settings. Then open this page again.</p>` +
    `<div id="n-kinds" hidden>${KINDS.map((k) => switchRow(k, KIND_WORDS[k], false)).join("")}</div>` +
    `<p id="n-msg" role="status" hidden></p></div></div>` +
    `<p class="note">Every timed event on the calendar counts; all-day ones don't. ${named ? "Your own notes and votes are left out." : `Your own notes and votes are left out once this phone knows who you are (<a href="/app/more/name">pick your name</a>).`}</p>` +
    // The script draws this part again after a change, so it agrees with the switches.
    `<div id="n-devices">${phones.length ? `<h2>Devices with notifications on</h2><ul class="list">${phones.map((p) => deviceRow(p, env)).join("")}</ul>` : ""}</div>` +
    backTo("/app/more", "Settings")
  );
}

const seePage = (code: string): Response => new Response(null, { status: 303, headers: { Location: `${BASE}?m=${code}`, "Cache-Control": "no-store" } });

export async function handleNotifications(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  const url = new URL(request.url);
  const action = pathname.slice(BASE.length + 1);
  const isJson = ["state", "save", "off"].includes(action);
  if (request.method !== (pathname === BASE ? "GET" : "POST")) return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: pathname === BASE ? "GET" : "POST" } });
  const refuse = (status: number, code: string): Response => (isJson ? json(status, { status: code }) : page(status, `${errorBox(code)}${backTo("/app/more", "Settings")}`));
  if (!user) return refuse(403, "person_required");
  const box = pushFor(env);
  if (!box) return refuse(503, "not_configured");
  try {
    if (pathname === BASE) {
      const [key, phones, me] = await Promise.all([
        box.publicKey(),
        box.phones(),
        // A room that can't be read asks for the name, which is harmless.
        (async () => (await roomFor(env)?.whoIs(user)) ?? null)().catch(() => null),
      ]);
      const m = url.searchParams.get("m");
      return page(200, body(key, phones, env, m !== null && Object.hasOwn(DONE, m) ? `<p class="done" role="status">${escape(DONE[m]!)}</p>` : m === "not_found" ? errorBox(m) : "", me !== null), true);
    }
    if (!sameOrigin(request)) return refuse(403, "bad_origin");
    const text = await readBody(request);
    if (text === null || text.length > MAX_BODY) return refuse(413, "too_large");
    if (isJson) {
      let input: Record<string, unknown>;
      try {
        input = JSON.parse(text) as Record<string, unknown>;
        if (input === null || typeof input !== "object") throw new Error("not an object");
      } catch {
        return refuse(400, "bad_input");
      }
      const { endpoint, p256dh, auth, kinds } = input;
      if (action === "state") return json(200, { kinds: await box.kindsOf(endpoint) });
      if (action === "off") {
        await box.off(endpoint);
        return json(200, { status: "ok" });
      }
      const first = (await box.kindsOf(endpoint)) === null;
      let outcome: string = await box.save(user, { endpoint, p256dh, auth, kinds, origin: url.origin, device: deviceOf(request.headers.get("User-Agent")) });
      // On means they arrive: a first one that can't be sent leaves the device off, and its switch goes back.
      if (outcome === "ok" && first && (await box.hello(endpoint)) !== "sent") {
        await box.off(endpoint);
        outcome = "not_sent";
      }
      console.log(JSON.stringify({ mantel: "notifications", action: "save", outcome }));
      return json(outcome === "ok" ? 200 : outcome === "too_many" ? 409 : outcome === "not_sent" ? 502 : 400, { status: outcome, first });
    }
    const id = new URLSearchParams(text).get("id") ?? "";
    if (action === "remove") {
      const phone = (await box.phones()).find((p) => p.id === id);
      if (!phone) return seePage("not_found");
      return page(
        200,
        `<div class="card"><h2>${escape(label(phone))}</h2><p>It stops getting notifications. It can turn them on again from this page while its owner can still sign in.</p></div>` +
          `<form method="post" action="${BASE}/remove/commit"><input type="hidden" name="id" value="${escape(phone.id)}"><button type="submit" class="btn main danger">Remove</button></form>${cancelTo(BASE)}`,
        false,
        "Remove this device?",
      );
    }
    if (action === "remove/commit") return seePage((await box.remove(id)) === "ok" ? "removed" : "not_found");
  } catch {
    return refuse(503, "unavailable");
  }
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}
