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
import { escape, renderPage, statusLine, type Level } from "./page-shell";
import { homeRows, RENEW_SOON, type Row } from "./setup-status";
import { shortDate } from "./home-words";
import type { Env } from "./env";
import { homeFor, RENEW_WARN_DAYS, type HomeSetupStatus } from "./home";

const MAX_BODY = 4096;
const BASE = "/app/setup/home";


export const HOME_STYLE = `ol{padding-left:1.3rem}main>h2{margin-top:1.8rem}li{margin:.4rem 0}code{font-size:.9em;overflow-wrap:anywhere}main a:not(.btn):not(.item){color:var(--accent);font-weight:700}.card+.card{margin-top:.8rem}h3{margin:1.2rem 0 .3rem;font-size:1rem}.copy{font-family:ui-monospace,monospace;font-size:.85rem}`;

function page(status: number, body: string): Response {
  return renderPage(status, { title: "Home control", heading: "Home control", section: "setup", body, style: HOME_STYLE });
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

/** Password managers ignore autocomplete="off"; these ask LastPass and 1Password to leave the field alone (finding 12). */
const IGNORE = ` data-lpignore="true" data-1p-ignore`;

const redirectUri = (request: Request): string => `${new URL(request.url).origin}${BASE}/nest/done`;

function see(code: string): Response {
  return new Response(null, { status: 303, headers: { Location: `/app/setup?tab=home&m=${code}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

/**
 * The live check Set up makes, in its words and colours (rubric re-score 2026-12-05). If the check itself couldn't
 * run, the saved state stands in, never as Working.
 */
function stateOf(rows: Row[], name: string, fallback: [Level, string]): string {
  const row = rows.find((r) => r.name === name);
  return row ? statusLine(row.level, row.words, row.state) : statusLine(...fallback);
}

function nestCard(status: HomeSetupStatus, uri: string, rows: Row[]): string {
  const state = stateOf(rows, "Thermostats (Nest)", status.nest.client ? ["bad", "Couldn't be checked."] : ["off", "Not connected."]);
  const connect = status.nest.client
    ? `<form method="post" action="${BASE}/nest/begin"><button type="submit" class="btn${status.nest.connected ? "" : " main"}">${status.nest.connected ? "Connect Nest again" : "Connect Nest"}</button></form>` +
      `<p class="note">Only needed once, or if the wall says the thermostats are signed out.</p>`
    : "";
  // The redirect address sits in a read-only field so one tap selects all of it (design review finding 14).
  const keys =
    `<p>The address Google must send you back to. Add it under Authorized redirect URIs on the Google web client:</p>` +
    `<input type="text" class="copy" readonly value="${escape(uri)}" aria-label="Redirect address" spellcheck="false"${IGNORE}>` +
    `<form method="post" action="${BASE}/nest-keys" autocomplete="off"><div class="card">` +
    `<label class="field" for="clientId"><span class="field-label">Google client ID</span></label><input type="text" id="clientId" name="clientId" autocomplete="off"${IGNORE} spellcheck="false" required>` +
    `<label class="field" for="clientSecret"><span class="field-label">Google client secret</span></label><input type="password" id="clientSecret" name="clientSecret" autocomplete="off"${IGNORE} required>` +
    `<label class="field" for="projectId"><span class="field-label">Device Access project ID</span></label><input type="text" id="projectId" name="projectId" autocomplete="off"${IGNORE} spellcheck="false" required>` +
    `</div><button type="submit" class="btn">${status.nest.client ? "Replace Google keys" : "Save Google keys"}</button></form>` +
    (status.nest.client ? `<p class="note">Replacing the keys ends the Nest connection; connect again after.</p>` : "");
  // Status and Connect first, then the keys, always open: nothing folded (David, 2026-12-06: "lets not make this
  // collapsable, its not obvious they are there or what to do").
  return `<h2>Thermostats (Nest)</h2>${state}${connect}<h3>Redirect address and Google keys</h3>${keys}`;
}

/** How to renew, always shown under the plan's status (David, 2026-12-02). */
const TUYA_RENEW_HELP =
  `<p class="note">To renew: on <a href="https://us.platform.tuya.com/cloud/products" rel="noreferrer">Tuya Cloud Services</a> (or Cloud, then Cloud Services), open IoT Core and apply to extend. Then save the new date here.</p>`;

function tuyaCard(status: HomeSetupStatus, today: string, rows: Row[]): string {
  const state = stateOf(rows, "Lights and plugs (Smart Life)", status.tuya.keys ? ["bad", "Couldn't be checked."] : ["off", "No keys saved."]);
  const days = status.tuya.daysLeft;
  // The same "Jan 2, 2027" as the status line above it (David's screenshot, 2026-12-05), not the stored YYYY-MM-DD.
  const on = status.tuya.renewBy === null ? "" : shortDate(status.tuya.renewBy, Number(today.slice(0, 4)));
  const renew =
    status.tuya.renewBy === null
      ? `<p class="note"><strong>No end date saved.</strong> Tuya's free plan ends every few months. Save the date the Tuya site shows, so the wall can warn you.</p>`
      : days !== null && days < 0
        ? statusLine("warn", `Free plan ended on ${on}.`, RENEW_SOON)
        : days !== null && days <= RENEW_WARN_DAYS
          ? statusLine("warn", `Free plan ends on ${on} (${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}).`, RENEW_SOON)
          : `<p>Free plan ends on ${escape(on)}${days !== null ? ` (in ${days} days)` : ""}.</p>`;
  return (
    `<h2>Lights and plugs (Smart Life)</h2>${state}` +
    `<h3>Tuya keys</h3>` +
    `<form method="post" action="${BASE}/tuya-keys" autocomplete="off"><div class="card">` +
    `<label class="field" for="accessId"><span class="field-label">Tuya Access ID</span></label><input type="text" id="accessId" name="accessId" autocomplete="off" data-lpignore="true" data-1p-ignore spellcheck="false" required>` +
    `<label class="field" for="accessSecret"><span class="field-label">Tuya Access secret</span></label><input type="password" id="accessSecret" name="accessSecret" autocomplete="off" data-lpignore="true" data-1p-ignore required>` +
    `</div><button type="submit" class="btn">${status.tuya.keys ? "Replace Tuya keys" : "Save Tuya keys"}</button></form>` +
    `<h2>Tuya free plan</h2>${renew}${TUYA_RENEW_HELP}` +
    `<form method="post" action="${BASE}/tuya-renew"><div class="card"><label class="field" for="renewBy"><span class="field-label">Free plan ends on</span></label>` +
    `<input type="date" id="renewBy" name="renewBy" min="${today}" required${status.tuya.renewBy ? ` value="${escape(status.tuya.renewBy)}"` : ""}></div><button type="submit" class="btn">Save Date</button></form>`
  );
}

/**
 * Nest and Smart Life: connect, keys and the Tuya plan date, as Set up's Home tab shows them (David's card,
 * 2026-12-05: "Tabs"). A result code in ?m= shows its fixed message at the top. Never throws.
 */
export async function homePanel(request: Request, env: Env, known?: Row[]): Promise<string> {
  const home = homeFor(env);
  if (!home) return "<p>Home control is not configured for this Worker.</p>";
  try {
    const status = await home.setupStatus();
    const code = new URL(request.url).searchParams.get("m") ?? "";
    const message = MESSAGES[code];
    const top = message ? `<p class="${message.good ? "done" : "note"}">${escape(message.text)}</p>` : "";
    const today = new Date().toISOString().slice(0, 10);
    const rows = known ?? (await homeRows(env, Date.now()).catch((): Row[] => []));
    return top + nestCard(status, redirectUri(request), rows) + tuyaCard(status, today, rows);
  } catch {
    return `<p class="error">Home control didn't answer just now.</p>`;
  }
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

  if (route === "") return page(200, await homePanel(request, env));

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
