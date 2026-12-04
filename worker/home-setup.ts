/**
 * The home control setup page: /app/setup/home (David, 2026-12-02, Phase 1).
 *
 * Where the Google client, the Device Access project and Tuya's keys are typed, where Nest is connected,
 * and where Tuya's free-tier end date is kept with a warning before it lapses. Behind Cloudflare Access
 * (index.ts checks it first), with the same rules as the Skylight sign-in page (setup.ts):
 * - Every POST must carry this Worker's own Origin. Secrets come from POST bodies of password inputs,
 *   never a query string, and are never echoed, logged or shown again: the page says only whether one is saved.
 * - Messages are fixed text picked by a code. Nothing a vendor wrote reaches the page.
 * - Static HTML, no script, strict CSP. Connecting Nest is a link the person follows to Google's own page;
 *   Google sends them back to /app/setup/home/nest/done with a one-use code and the state this object
 *   keeps. That address is then replaced by /app/setup/home, so the code does not stay in the address bar.
 */
import { PAGE_STYLE } from "./page-style";
import type { Env } from "./env";
import { homeFor, RENEW_WARN_DAYS, type HomeSetupStatus } from "./home";

const MAX_BODY = 4096;
const BASE = "/app/setup/home";

const HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

const escape = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function page(status: number, body: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Mantel home control</title><style>${PAGE_STYLE}ol{padding-left:1.3rem}.status{display:flex;align-items:center;gap:.5em;font-weight:700;margin:.2rem 0 .2rem}.status::before{content:"";width:.7em;height:.7em;border-radius:50%;background:var(--status,var(--soft))}.status.ok{--status:var(--accent)}.status.warn{--status:var(--bad)}main>h2{margin-top:1.8rem}li{margin:.4rem 0}code{font-size:.9em;overflow-wrap:anywhere}a{color:var(--accent);font-weight:700}.card+.card{margin-top:.8rem}</style></head><body><main><h1>Home control</h1>${body}</main></body></html>`;
  return new Response(html, { status, headers: HEADERS });
}

/** Fixed messages, picked by the code in ?m= or by a result. */
const MESSAGES: Record<string, { text: string; good: boolean }> = {
  nest_saved: { text: "Google keys saved. Now connect Nest.", good: true },
  nest_connected: { text: "Nest connected. The wall shows the thermostats within a minute.", good: true },
  tuya_saved: { text: "Tuya keys saved. The wall shows the lights within a minute.", good: true },
  renew_saved: { text: "Date saved.", good: true },
  invalid: { text: "That does not look right. Check each field and save again.", good: false },
  refused: { text: "The service did not accept those keys. Check them and save again.", good: false },
  unavailable: { text: "The service could not be reached. Try again in a minute.", good: false },
  not_set_up: { text: "Save the Google keys first.", good: false },
  no_pending: { text: "There is no Nest connection in progress. Press Connect Nest again.", good: false },
  expired: { text: "That took too long. Press Connect Nest again.", good: false },
  state_mismatch: { text: "That answer belongs to a different try. Press Connect Nest again.", good: false },
  denied: { text: "Google was not given access. Press Connect Nest again and allow the thermostats.", good: false },
  bad_date: { text: "Pick a date from today to a year ahead.", good: false },
};

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  return origin !== null && origin === new URL(request.url).origin;
}

async function form(request: Request): Promise<URLSearchParams | null> {
  if (!(request.headers.get("Content-Type") ?? "").startsWith("application/x-www-form-urlencoded")) return null;
  const text = await request.text();
  return text.length <= MAX_BODY ? new URLSearchParams(text) : null;
}

const redirectUri = (request: Request): string => `${new URL(request.url).origin}${BASE}/nest/done`;

function see(code: string): Response {
  return new Response(null, { status: 303, headers: { Location: `${BASE}?m=${code}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

function nestCard(status: HomeSetupStatus, uri: string): string {
  const state = status.nest.connected
    ? `<p class="status ok">Connected</p>`
    : status.nest.client
      ? `<p class="status warn">Keys saved, not connected</p>`
      : `<p class="status warn">Not set up</p>`;
  const connect = status.nest.client
    ? `<form method="post" action="${BASE}/nest/begin"><button type="submit" class="btn${status.nest.connected ? "" : " main"}">${status.nest.connected ? "Connect Nest again" : "Connect Nest"}</button></form>` +
      `<p class="note">Only needed once, or if the wall says the thermostats are signed out.</p>`
    : "";
  return (
    `<h2>Thermostats (Nest)</h2>${state}` +
    `<p>The address Google must send you back to. Add it under Authorized redirect URIs on the Google web client:</p><p><code>${escape(uri)}</code></p>` +
    connect +
    `<form method="post" action="${BASE}/nest-keys" autocomplete="off"><div class="card">` +
    `<label class="field" for="clientId"><span class="field-label">Google client ID</span></label><input type="text" id="clientId" name="clientId" autocomplete="off" spellcheck="false" required>` +
    `<label class="field" for="clientSecret"><span class="field-label">Google client secret</span></label><input type="password" id="clientSecret" name="clientSecret" autocomplete="off" required>` +
    `<label class="field" for="projectId"><span class="field-label">Device Access project ID</span></label><input type="text" id="projectId" name="projectId" autocomplete="off" spellcheck="false" required>` +
    `</div><button type="submit" class="btn">${status.nest.client ? "Replace Google keys" : "Save Google keys"}</button></form>` +
    (status.nest.client ? `<p class="note">Replacing the keys ends the Nest connection; connect again after.</p>` : "")
  );
}

/** How to renew, always shown under the plan's status (David, 2026-12-02). */
const TUYA_RENEW_HELP =
  `<p class="note">To renew: on <a href="https://us.platform.tuya.com/cloud/products" rel="noreferrer">Tuya Cloud Services</a> (or Cloud, then Cloud Services), open IoT Core and apply to extend. Then save the new date here.</p>`;

function tuyaCard(status: HomeSetupStatus, today: string): string {
  const state = status.tuya.keys ? `<p class="status ok">Keys saved</p>` : `<p class="status warn">Not set up</p>`;
  const days = status.tuya.daysLeft;
  const renew =
    status.tuya.renewBy === null
      ? `<p class="note"><strong>No end date saved.</strong> Tuya's free plan ends every few months. Save the date the Tuya site shows, so the wall can warn you.</p>`
      : days !== null && days < 0
        ? `<p class="status warn">Free plan ended on ${escape(status.tuya.renewBy)}</p>`
        : days !== null && days <= RENEW_WARN_DAYS
          ? `<p class="status warn">Free plan ends on ${escape(status.tuya.renewBy)} (${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`})</p>`
          : `<p>Free plan ends on ${escape(status.tuya.renewBy)}${days !== null ? ` (in ${days} days)` : ""}.</p>`;
  return (
    `<h2>Lights and plugs (Smart Life)</h2>${state}` +
    `<form method="post" action="${BASE}/tuya-keys" autocomplete="off"><div class="card">` +
    `<label class="field" for="accessId"><span class="field-label">Tuya Access ID</span></label><input type="text" id="accessId" name="accessId" autocomplete="off" spellcheck="false" required>` +
    `<label class="field" for="accessSecret"><span class="field-label">Tuya Access secret</span></label><input type="password" id="accessSecret" name="accessSecret" autocomplete="off" required>` +
    `</div><button type="submit" class="btn">${status.tuya.keys ? "Replace Tuya keys" : "Save Tuya keys"}</button></form>` +
    `<h2>Tuya free plan</h2>${renew}${TUYA_RENEW_HELP}` +
    `<form method="post" action="${BASE}/tuya-renew"><div class="card"><label class="field" for="renewBy"><span class="field-label">Free plan ends on</span></label>` +
    `<input type="date" id="renewBy" name="renewBy" min="${today}" required${status.tuya.renewBy ? ` value="${escape(status.tuya.renewBy)}"` : ""}></div><button type="submit" class="btn">Save date</button></form>`
  );
}

export async function handleHomeSetup(request: Request, env: Env, pathname: string): Promise<Response> {
  const route = pathname.slice(BASE.length);
  const posts = new Set(["/nest-keys", "/nest/begin", "/tuya-keys", "/tuya-renew"]);
  const allowed = route === "" || route === "/nest/done" ? "GET" : posts.has(route) ? "POST" : null;
  if (allowed === null) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (request.method !== allowed) return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: allowed } });
  const home = homeFor(env);
  if (!home) return page(503, "<p>Home control is not configured for this Worker.</p>");
  if (allowed === "POST" && !sameOrigin(request)) return page(403, "<p>Request refused.</p>");

  if (route === "") {
    const status = await home.setupStatus();
    const code = new URL(request.url).searchParams.get("m") ?? "";
    const message = MESSAGES[code];
    const top = message ? `<p class="${message.good ? "done" : "note"}">${escape(message.text)}</p>` : "";
    const today = new Date().toISOString().slice(0, 10);
    return page(200, top + nestCard(status, redirectUri(request)) + tuyaCard(status, today));
  }

  if (route === "/nest/done") {
    const params = new URL(request.url).searchParams;
    if (params.get("error") !== null) {
      // Use up the pending state, so the same try cannot be finished later.
      await home.completeNest(null, null);
      return see("denied");
    }
    const done = await home.completeNest(params.get("code"), params.get("state"));
    return see(done.ok ? "nest_connected" : MESSAGES[done.code] ? done.code : "unavailable");
  }

  if (route === "/nest/begin") {
    const begun = await home.beginNest(redirectUri(request));
    if (!begun.ok) return see(MESSAGES[begun.code] ? begun.code : "unavailable");
    return page(
      200,
      `<h2>Connect Nest</h2><ol><li><a href="${escape(begun.data.url)}" rel="noreferrer">Open Google and allow the thermostats</a>. Sign in with the Google account the thermostats are in, choose the home, and turn on each thermostat.</li>` +
        `<li>Google brings you back here by itself.</li></ol><p class="note">The link works once, for 10 minutes. If it fails, go back and press Connect Nest again.</p>`,
    );
  }

  const body = await form(request);
  if (!body) return see("invalid");
  if (route === "/nest-keys") {
    const r = await home.saveNestClient({ clientId: body.get("clientId"), clientSecret: body.get("clientSecret"), projectId: body.get("projectId") });
    return see(r.ok ? "nest_saved" : "invalid");
  }
  if (route === "/tuya-keys") {
    const r = await home.saveTuyaKeys({ accessId: body.get("accessId"), accessSecret: body.get("accessSecret") });
    return see(r.ok ? "tuya_saved" : r.code === "refused" ? "refused" : r.code === "invalid" ? "invalid" : "unavailable");
  }
  const r = await home.setTuyaRenewBy(body.get("renewBy"));
  return see(r.ok ? "renew_saved" : "bad_date");
}
