/**
 * The Skylight sign-in page: /app/setup/skylight.
 *
 * Flow: the person opens this page (behind Cloudflare Access, which index.ts checks first),
 * starts a sign-in, signs in at Skylight in their browser, then pastes the address Skylight
 * ends on into the password field. The Worker hands that address to the session object and
 * shows a fixed message. The credential never leaves the object.
 *
 * Rules:
 * - Every POST must carry an Origin header equal to this Worker's own origin (the CSRF check).
 * - The pasted address comes from a POST body only, never the query string.
 * - Nothing the person typed, and nothing from Skylight, is echoed. Messages are fixed text.
 * - The page is static HTML with no script; a strict CSP keeps it that way. Referrer-Policy is
 *   same-origin (nothing goes to other sites; the outbound link also has noreferrer).
 */
import type { Env } from "./env";
import { sessionFor } from "./session";

const MAX_BODY = 4096;

const HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  // "same-origin", not "no-referrer": with no-referrer browsers send "Origin: null" on form POSTs, which the Origin check must refuse.
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

const escape = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function page(status: number, body: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Mantel sign-in</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:2rem auto;padding:0 1rem}input[type=password]{display:block;width:100%;box-sizing:border-box;padding:.5rem;margin:.5rem 0}button{padding:.5rem 1rem}.note{color:#555}.check{display:block;margin:.4rem 0}.check input{margin:0 .5rem 0 0}fieldset{border:0;padding:0;margin:.5rem 0 1rem}</style></head><body><h1>Skylight sign-in</h1>${body}</body></html>`;
  return new Response(html, { status, headers: HEADERS });
}

const MESSAGES: Record<string, string> = {
  expired: "That sign-in took too long. Start again.",
  no_pending_login: "There is no sign-in in progress. Start again.",
  bad_redirect_url: "That is not the address Skylight shows after signing in. Start again and paste the whole address.",
  state_mismatch: "That address belongs to a different sign-in. Start again.",
  skylight_refused: "Skylight did not accept that sign-in. Start again.",
  store_failed: "The sign-in could not be saved. Start again.",
};

function statusBlock(signedIn: boolean, expired: boolean): string {
  if (!signedIn) return "<p><strong>Signed out.</strong> Mantel has no Skylight sign-in.</p>";
  return expired
    ? "<p><strong>Signed in, token expired.</strong> It refreshes itself on the next read; sign in again only if reads fail.</p>"
    : "<p><strong>Signed in.</strong></p>";
}

const startForm =
  `<p>Do this in a desktop browser, in two tabs of the same browser. It takes a few minutes and you only need to do it once.</p>` +
  `<form method="post" action="/app/setup/skylight/begin"><button type="submit">Start sign-in</button></form>`;

const pasteForm = (loginUrl: string) =>
  `<p>Use a desktop browser. The Skylight phone app is not involved. This page and the Skylight page are both web pages; keep them in two tabs of the same browser.</p>` +
  `<ol><li><a href="${escape(loginUrl)}" target="_blank" rel="noopener noreferrer">Open Skylight and sign in</a> (opens a new tab). Sign in with the account you use for Skylight.</li>` +
  `<li>Skylight then loads a page at an address starting <code>https://ourskylight.com/welcome?code=</code>. If you were already signed in to Skylight in this browser it may skip the sign-in screen, and it may move on to its main page so fast that the address bar no longer shows it. If the address bar still shows it, click it, select all and copy. If not, open your browser history (Cmd-Y on a Mac, Ctrl-H on Windows), search for <code>welcome?code</code>, and right-click the newest Skylight entry, dated today and at the top of the list. Choose Copy link address. Older entries are earlier, used sign-ins and will not work.</li><li>Come back to this tab, paste into the field below (it is hidden as dots), and press Finish sign-in.</li></ol>` +
  `<form method="post" action="/app/setup/skylight/complete" autocomplete="off"><label>Address<input type="password" name="redirect" autocomplete="off" required></label><button type="submit">Finish sign-in</button></form>` +
  `<p class="note">The address works once and expires 10 minutes after you pressed Start sign-in. If you cannot find the address, or anything fails, press Start sign-in again for a fresh one.</p>`;

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  return origin !== null && origin === new URL(request.url).origin;
}

const SAVED: Record<string, string> = {
  saved: "Default calendar saved.",
  unknown_calendar: "That calendar is no longer in Skylight. Pick again.",
  unreadable: "Mantel could not read Skylight's calendars, so nothing was saved. Try again in a minute.",
};

/**
 * The default calendar form: every calendar Mantel can add to, plus "No calendar" (Skylight's own,
 * not synced to Google), with the saved default marked. The add forms open on it. Ids never appear:
 * the choices are opaque keys. Empty if Skylight cannot be asked.
 */
async function defaultForm(stub: NonNullable<ReturnType<typeof sessionFor>>, message?: string): Promise<string> {
  try {
    const read = await stub.calendarChoices();
    if (!read.ok) return message ? `<p>${escape(message)}</p>` : "";
    const { choices, defaultKey, defaultState, sameLabels } = read.data;
    const state =
      defaultState === "set" ? "" : defaultState === "missing" ? `<p class="note"><strong>The saved default is gone from Skylight.</strong> Add forms open with no calendar chosen until you pick a new one.</p>` : `<p class="note">No default is set. Add forms open with no calendar chosen until you pick one.</p>`;
    const rows = choices
      .map((c) => `<label class="check"><input type="radio" name="calendar" value="${escape(c.key)}"${c.key === defaultKey ? " checked" : ""} required>${escape(c.label)}${c.key === defaultKey ? " (default)" : ""}${c.kind === "skylight" ? ` <span class="note">Stays in Skylight only. It does not reach Google.</span>` : ""}</label>`)
      .join("");
    return (
      (message ? `<p><strong>${escape(message)}</strong></p>` : "") +
      `<h2>Default calendar</h2><p>New events open on this calendar, on the wall and on the phone. Calendars you add in Skylight show up here by themselves.</p>${state}` +
      (sameLabels ? `<p class="note">Two calendars have the same name, so their rows look alike. Rename one in the Skylight app.</p>` : "") +
      `<form method="post" action="/app/setup/skylight/default"><fieldset><legend class="note">Pick one, then Save default.</legend>${rows}</fieldset><button type="submit">Save default</button></form>`
    );
  } catch {
    return "";
  }
}

export async function handleSetup(request: Request, env: Env, pathname: string): Promise<Response> {
  const route = pathname.slice("/app/setup/skylight".length);
  const allowed = route === "" ? "GET" : route === "/begin" || route === "/complete" || route === "/default" ? "POST" : null;
  if (allowed === null) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (request.method !== allowed) return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: allowed } });

  const stub = sessionFor(env);
  if (!stub) return page(503, "<p>Skylight is not configured for this Worker (frame id missing).</p>");
  if (allowed === "POST" && !sameOrigin(request)) return page(403, "<p>Request refused.</p>");

  if (route === "") {
    const status = await stub.status();
    return page(200, statusBlock(status.signedIn, status.expired) + (status.signedIn ? await defaultForm(stub) : "") + startForm);
  }

  if (route === "/default") {
    // The key is read from the body only, size-capped, never echoed. Skylight is asked again before it is stored.
    let key: string | null = null;
    if ((request.headers.get("Content-Type") ?? "").startsWith("application/x-www-form-urlencoded")) {
      const text = await request.text();
      if (text.length <= MAX_BODY) key = new URLSearchParams(text).get("calendar");
    }
    const saved = key === null || key === "" ? null : await stub.setDefaultCalendar(key);
    const code = saved === null ? "unknown_calendar" : saved.ok ? "saved" : saved.error.code === "unknown_calendar" ? "unknown_calendar" : "unreadable";
    return page(code === "saved" ? 200 : code === "unknown_calendar" ? 409 : 503, (await defaultForm(stub, SAVED[code])) || `<p>${escape(SAVED[code]!)}</p>`);
  }

  if (route === "/begin") {
    const begun = await stub.beginLogin();
    if (!begun.ok) return page(500, `<p>${escape(MESSAGES[begun.error.code] ?? "Could not start a sign-in.")}</p>` + startForm);
    return page(200, pasteForm(begun.data.loginUrl));
  }

  // /complete: the address is read from the body only, size-capped, and never echoed.
  let redirect: string | null = null;
  const type = request.headers.get("Content-Type") ?? "";
  if (type.startsWith("application/x-www-form-urlencoded")) {
    const text = await request.text();
    if (text.length <= MAX_BODY) redirect = new URLSearchParams(text).get("redirect");
  }
  if (!redirect) return page(400, `<p>${escape(MESSAGES.bad_redirect_url!)}</p>` + startForm);
  const done = await stub.completeLogin(redirect);
  if (!done.ok) return page(400, `<p>${escape(MESSAGES[done.error.code] ?? "Sign-in failed. Start again.")}</p>` + startForm);
  return page(200, statusBlock(true, false) + "<p>Mantel can now read Skylight.</p>");
}
